// Ported from frontend/src/pages/job/advanced/agent/AgentTab.tsx (keep in step with the web).
import { ArrowDown } from "lucide-react-native";
import { useContext, useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, View, type NativeScrollEvent, type NativeSyntheticEvent, type ScrollViewInstance } from "react-native";

import { api, TAB_ID, type AgentAttachment, type AgentModels, type AgentProviderListing, type AgentTurnRequest, type Candidate } from "@/shared/api";
import { rememberedValue } from "@/shared/remembered";
import type { AgentTurnView } from "@/shared/pages/job/advanced/agent/agentStream";
import { openChoices } from "@/shared/pages/job/advanced/agent/choices";
import { PresenceContext } from "@/shared/pages/job/advanced/agent/presence";
import type { AgentThreads } from "@/shared/pages/job/advanced/agent/threads";
import type { AgentStream } from "@/shared/pages/job/advanced/agent/useAgentStream";
import { glass, T, useReducedMotion } from "@/ui/components";
import { useTokens } from "@/ui/theme";
import { attachmentName, encodeAttachments, type DraftAttachment, type ReferableClip } from "./attachments";
import { ChatHeader } from "./ChatHeader";
import { ChoicePopup } from "./ChoicePopup";
import { Composer, type ComposerHandle, type ModelOption } from "./Composer";
import { ErrorNote } from "./ErrorNote";
import { ProviderSetup } from "./ProviderSetup";
import { TurnView, type UndoTurn } from "./TurnView";
import { AgentUiContext, type AgentUiHost } from "./ui/GenerativeUi";

// The provider and model last chosen (for the app's life on a phone: shared/remembered.ts); versioned
// so a later shape starts afresh.
export const rememberedAgentChoice = rememberedValue<{ provider: string; model: string | null } | null>("agent.choice.v1", null);

// What the empty chat offers to send.
export const EXAMPLE_PROMPTS = ["Add a title over the first three seconds", "Tighten the pauses between sentences", "Make the captions bigger and yellow"];

/** The turn request this tab sends: a model, a Thread and attachments only when there are. */
export function turnRequest({
  provider,
  model,
  prompt,
  thread,
  attachments,
}: {
  provider: string;
  model: string | null;
  prompt: string;
  thread: string | null;
  attachments: AgentAttachment[];
}): AgentTurnRequest {
  return {
    provider,
    ...(model ? { model } : {}),
    prompt,
    tab: TAB_ID,
    ...(thread ? { thread } : {}),
    ...(attachments.length > 0 ? { attachments } : {}),
  };
}

/** The provider to show: the one last chosen while it is listed, else the first ready, else the first. */
export function chosenListing(listings: AgentProviderListing[], chosen: string | null): AgentProviderListing | null {
  return listings.find((listing) => listing.provider.id === chosen) ?? listings.find((listing) => listing.status.ready) ?? listings[0] ?? null;
}

/** An API provider's models to pick from: its saved one first, then its listed ones. None for an ACP agent. */
export function modelOptions({ provider, status }: AgentProviderListing): string[] {
  if (provider.kind !== "api") return [];
  return [...new Set([status.model, ...provider.models, provider.default_model].filter((model): model is string => !!model))];
}

/**
 * The models the composer's pill offers and the one it shows unless another is chosen: an API
 * provider's by name, or those the ACP agent's session offers (`acp`, none until they are read).
 */
export function modelChoices(listing: AgentProviderListing, acp: AgentModels | null | undefined): { options: ModelOption[]; current: string | null } {
  if (listing.provider.kind === "acp") {
    const options = (acp?.models ?? []).map(({ id, name }) => ({ value: id, label: name }));
    return { options, current: acp?.current ?? options[0]?.value ?? null };
  }
  const names = modelOptions(listing);
  return { options: names.map((name) => ({ value: name, label: name })), current: names[0] ?? null };
}

const NO_CLIPS: ReferableClip[] = [];

/**
 * The Inspector's Agent tab, laid out as open-pencil's chat panel: a header, the transcript, and the
 * composer, whose model pill picks an Agent Provider and model. Set the provider up until it is ready,
 * and chat with it about this Candidate, each Agent Turn streaming in. The chat's `stream` and its
 * Agent `threads` are the editor's (they outlive the tab; without `threads`, the header lists none and
 * a message goes to the newest), and `onUndo` reverts or restores a finished turn. `candidate` is the
 * Candidate as the editor holds it, with its name, which the Agent shows through show_ui; a choice it
 * offers is sent as the composer sends. `others` are the Job's other Candidates, which a message can
 * reference. It fills its parent (give it a height: the phone's bottom sheet or a flex: 1 parent).
 */
export function AgentTab({
  jobId,
  candidateId,
  stream,
  threads,
  onUndo,
  candidate = null,
  others = NO_CLIPS,
  initialProviders = null,
}: {
  jobId: string;
  candidateId: string;
  stream: AgentStream;
  threads?: AgentThreads;
  onUndo?: UndoTurn;
  candidate?: { value: Candidate; name: string } | null;
  others?: ReferableClip[];
  initialProviders?: AgentProviderListing[] | null;
}) {
  const [providers, setProviders] = useState(initialProviders);
  const [providersError, setProvidersError] = useState<string | null>(null);
  // Each ACP agent's models once read, by provider; null when it wouldn't list them.
  const [acpModels, setAcpModels] = useState<Record<string, AgentModels | null>>({});
  const [choice, setChoice] = useState(rememberedAgentChoice.read);
  const [setupOpen, setSetupOpen] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  // The message last sent, for "Try again" when it couldn't be: the composer's, which the composer
  // sends again as it holds it now (and empties once it goes), or a choice's or an example's words.
  const [lastSent, setLastSent] = useState<"composer" | { prompt: string } | null>(null);
  const composer = useRef<ComposerHandle>(null);
  // The choices the owner closed with ✕ (or Android's back), by their call: still answerable from their card.
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    api.listAgentProviders().then(setProviders, (reason) => setProvidersError(reason instanceof Error ? reason.message : "Couldn't list the providers"));
  }, []);

  // The Agent's cursor names its provider as listed here.
  const presence = useContext(PresenceContext);
  useEffect(() => {
    if (providers) presence?.named(Object.fromEntries(providers.map(({ provider }) => [provider.id, provider.label])));
  }, [providers, presence]);

  const listing = providers && chosenListing(providers, choice?.provider ?? null);
  const { options: models, current } = listing ? modelChoices(listing, acpModels[listing.provider.id]) : { options: [], current: null };
  const model = choice?.model && models.some((option) => option.value === choice.model) ? choice.model : current;

  // A ready ACP agent's models are read once it is chosen: it opens a session for that, unprompted.
  const acpToRead = listing?.provider.kind === "acp" && listing.status.ready && !(listing.provider.id in acpModels) ? listing.provider.id : null;
  useEffect(() => {
    if (!acpToRead) return;
    api.agentProviderModels(acpToRead).then(
      (read) => setAcpModels((all) => ({ ...all, [acpToRead]: read })),
      () => setAcpModels((all) => ({ ...all, [acpToRead]: null })),
    );
  }, [acpToRead]);
  const busy = sending || stream.running !== null;

  const choose = (provider: string, chosenModel: string | null) => {
    const next = { provider, model: chosenModel };
    setChoice(next);
    rememberedAgentChoice.set(next);
    setSetupOpen(false);
    setSendError(null);
  };

  const saved = (updated: AgentProviderListing) => {
    setProviders((all) => all?.map((each) => (each.provider.id === updated.provider.id ? updated : each)) ?? [updated]);
    if (updated.status.ready) setSetupOpen(false);
  };

  // Whether it was sent: the composer then empties.
  async function send(prompt: string, attachments: DraftAttachment[] = [], from: "composer" | "choice" = "choice"): Promise<boolean> {
    if (!listing || busy) return false;
    setLastSent(from === "composer" ? "composer" : { prompt });
    setSending(true);
    setSendError(null);
    try {
      const thread = threads?.active?.id ?? null;
      // Images go as base64, read from their files only now.
      const encoded = await encodeAttachments(attachments);
      const turn = await api.sendAgentTurn(jobId, candidateId, turnRequest({ provider: listing.provider.id, model, prompt, thread, attachments: encoded }));
      stream.prompted(
        turn,
        prompt,
        attachments.map((attachment) => ({ kind: attachment.kind, name: attachmentName(attachment, others) })),
      );
      return true;
    } catch (reason) {
      setSendError(reason instanceof Error ? reason.message : "Couldn't send it");
      return false;
    } finally {
      setSending(false);
    }
  }

  const stop = () => void api.cancelAgentTurn(jobId, candidateId, TAB_ID).catch(() => {});

  if (!providers || !listing) {
    return (
      <T size="sm" tone={providersError ? "danger" : "muted"} style={{ padding: 12 }}>
        {providersError ?? "Loading the providers…"}
      </T>
    );
  }
  const settingUp = !listing.status.ready || setupOpen;
  const error = sendError ?? stream.state.error ?? threads?.error ?? null;
  const open = busy ? null : openChoices(stream.state.turns);
  const popup = open && !dismissed.has(open.call) ? open : null;
  const host: AgentUiHost = { jobId, candidateId, candidate, busy, choose: (prompt) => void send(prompt), popup: popup?.call ?? null };
  return (
    <AgentUiContext.Provider value={host}>
      <View style={{ flex: 1, minHeight: 0, overflow: "hidden" }}>
        <ChatHeader turns={stream.state.turns} threads={threads} />
        {settingUp ? (
          <ScrollView style={{ flex: 1, minHeight: 0 }} contentContainerStyle={{ padding: 12 }} keyboardShouldPersistTaps="handled">
            <ProviderSetup listing={listing} onSaved={saved} />
          </ScrollView>
        ) : (
          <Transcript turns={stream.state.turns} onExample={(prompt) => void send(prompt)} onUndo={onUndo} />
        )}
        {!settingUp && error ? (
          <View style={{ flexShrink: 0, paddingHorizontal: 12, paddingBottom: 8 }}>
            <ErrorNote error={error} onRetry={sendError && lastSent && !busy ? () => (lastSent === "composer" ? composer.current?.send() : void send(lastSent.prompt)) : undefined} />
          </View>
        ) : null}
        {!settingUp && popup ? (
          <ChoicePopup
            key={popup.call}
            ui={popup.ui}
            onChoose={(prompt) => void send(prompt)}
            onClose={() => setDismissed((all) => new Set(all).add(popup.call))}
          />
        ) : null}
        <Composer
          ref={composer}
          providers={providers}
          listing={listing}
          models={models}
          model={model}
          onChoose={choose}
          setup={settingUp}
          setupOpen={setupOpen}
          onSetup={() => setSetupOpen(!setupOpen)}
          busy={busy}
          running={stream.running !== null}
          onSend={(prompt, attachments) => send(prompt, attachments, "composer")}
          onStop={stop}
          candidates={others}
        />
      </View>
    </AgentUiContext.Provider>
  );
}

/**
 * The chat's turns, kept scrolled to the newest until the owner scrolls up, when "Jump to latest"
 * brings them back; an introduction and three examples while empty.
 */
function Transcript({ turns, onExample, onUndo }: { turns: AgentTurnView[]; onExample: (prompt: string) => void; onUndo?: UndoTurn }) {
  const t = useTokens();
  const reduced = useReducedMotion();
  const ref = useRef<ScrollViewInstance>(null);
  // Whether the view follows the newest words: until scrolled up from the bottom.
  const following = useRef(true);
  const [scrolledUp, setScrolledUp] = useState(false);

  const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    following.current = contentSize.height - contentOffset.y - layoutMeasurement.height < 24;
    setScrolledUp(!following.current);
  };

  const jump = () => {
    following.current = true;
    setScrolledUp(false);
    ref.current?.scrollToEnd({ animated: !reduced });
  };

  if (turns.length === 0) {
    return (
      <ScrollView style={{ flex: 1, minHeight: 0 }} contentContainerStyle={{ flexGrow: 1, justifyContent: "flex-end", gap: 8, padding: 12 }} keyboardShouldPersistTaps="handled">
        <T size="sm" tone="muted" style={{ paddingHorizontal: 4, paddingBottom: 4 }}>
          Ask the Agent to change this clip. It edits only this Candidate, and each change can be undone.
        </T>
        {EXAMPLE_PROMPTS.map((prompt) => (
          <Pressable
            key={prompt}
            accessibilityRole="button"
            onPress={() => onExample(prompt)}
            style={({ pressed }) => ({ borderRadius: 12, borderWidth: 1, borderColor: t.border, paddingHorizontal: 12, paddingVertical: 8, backgroundColor: pressed ? t.fill : "transparent" })}
          >
            {({ pressed }) => (
              <T size="sm" tone={pressed ? "text" : "muted"}>
                {prompt}
              </T>
            )}
          </Pressable>
        ))}
      </ScrollView>
    );
  }
  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <ScrollView
        ref={ref}
        style={{ flex: 1 }}
        contentContainerStyle={{ gap: 12, padding: 12 }}
        keyboardShouldPersistTaps="handled"
        scrollEventThrottle={32}
        onScroll={onScroll}
        // The newest words stay in view while it follows them.
        onContentSizeChange={() => {
          if (following.current) ref.current?.scrollToEnd({ animated: false });
        }}
      >
        {turns.map((turn, index) => (
          <TurnView key={turn.id} turn={turn} nextPrompt={turns[index + 1]?.prompt ?? null} onUndo={onUndo} />
        ))}
      </ScrollView>
      {scrolledUp ? (
        // A small round button, so it covers as little of the turn under it as it can.
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Jump to latest"
          onPress={jump}
          hitSlop={8}
          style={[glass(t), { backgroundColor: t.dialog, position: "absolute", right: 8, bottom: 8, width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center" }]}
        >
          <ArrowDown size={14} color={t.text} />
        </Pressable>
      ) : null}
    </View>
  );
}
