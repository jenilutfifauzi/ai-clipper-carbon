// Ported from frontend/src/pages/job/advanced/agent/Composer.tsx (keep in step with the web).
import { ArrowUp, Bot, Check, ChevronDown, ChevronLeft, Clapperboard, FileText, ImageUp, Plus, Settings2, Square, UserRound } from "lucide-react-native";
import { forwardRef, useImperativeHandle, useRef, useState, type ReactNode } from "react";
import { Pressable, TextInput, type TextInputInstance, View } from "react-native";

import type { AgentProviderListing, NativeFile } from "@/shared/api";
import { Button, Sheet, T, TYPE } from "@/ui/components";
import { TAP, useTokens } from "@/ui/theme";
import {
  attach,
  attachImages,
  attachmentName,
  attachTextFiles,
  clipChoices,
  pickImages,
  pickTextFiles,
  withoutSent,
  type DraftAttachment,
  type ReferableClip,
} from "./attachments";
import { AttachmentChips } from "./AttachmentChips";
import { ActionSheet } from "./menu";
import { ThinkingOrb } from "./ThinkingOrb";

// The message box grows with its text up to this, then scrolls.
const MAX_HEIGHT_PX = 160;

/**
 * The chat's framed message box: the keyboard's Send sends (as Enter does on the web). Above its text,
 * the Agent Attachments going with it as chips (the first ones `defaultAttachments`); under it a
 * toolbar with the + that attaches them (images from the phone's library, a text file, one of
 * `candidates`, the Job's other Candidates, or the Channel Profile), the Provider pill, then the Model
 * pill (each opening its picker), the provider's setup and Send, or Stop while a turn runs. Its text
 * and attachments are its own state, emptied once `onSend` says they went (but for attachments added
 * meanwhile); its ref's `send` sends them as Send does, for the chat's "Try again". Upload image is
 * off for an API provider that can't see images. While the provider is being set up (`setup`) it is
 * only the toolbar, so that another provider can still be picked.
 *
 * Not on a phone: pasting or dropping images, and the web's Esc and ⌘. to stop (Stop is the button).
 */
export const Composer = forwardRef<ComposerHandle, ComposerProps>(function Composer(
  {
    providers,
    listing,
    models,
    model,
    onChoose,
    setup,
    setupOpen,
    onSetup,
    busy,
    running,
    onSend,
    onStop,
    defaultAttachments = NO_ATTACHMENTS,
    candidates = NO_CLIPS,
  },
  ref,
) {
  const t = useTokens();
  const [text, setText] = useState("");
  const [attachments, setAttachments] = useState(defaultAttachments);
  // Why the last files chosen weren't all attached.
  const [attachError, setAttachError] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  const prompt = text.trim();
  const area = useRef<TextInputInstance>(null);
  // Why images can't go: an API provider whose models don't see them.
  const noImages = listing.provider.kind === "api" && !listing.provider.sees_images ? `${listing.provider.label} can't see images` : null;

  const send = async () => {
    const sent = attachments;
    if (!prompt || busy || !(await onSend(prompt, sent))) return;
    // Those attached while it was being sent stay, for the next message.
    setText("");
    setAttachments((all) => withoutSent(all, sent));
    setAttachError(null);
  };
  useImperativeHandle(ref, () => ({ send: () => void send() }));

  const attachText = async (files: NativeFile[]) => {
    const added = await attachTextFiles(attachments, files);
    setAttachments(added.attached);
    setAttachError(added.error);
  };

  const attachImageFiles = (files: NativeFile[]) => {
    if (noImages) return setAttachError(`${noImages}: choose a provider that can.`);
    const added = attachImages(attachments, files);
    setAttachments(added.attached);
    setAttachError(added.error);
  };

  const add = (attachment: DraftAttachment) => {
    const added = attach(attachments, attachment);
    setAttachments(added.attached);
    setAttachError(added.error);
  };

  const remove = (index: number) => {
    setAttachments((all) => all.filter((_, i) => i !== index));
    setAttachError(null);
  };

  return (
    <View style={{ flexShrink: 0, paddingHorizontal: 12, paddingTop: 4, paddingBottom: 12 }}>
      <View
        style={{
          borderRadius: 16,
          borderWidth: 1,
          borderColor: focused ? "rgba(128,128,128,0.6)" : t.border,
          backgroundColor: t.fill,
          shadowColor: t.shadow,
          shadowOpacity: 0.05,
          shadowRadius: 2,
          shadowOffset: { width: 0, height: 1 },
        }}
      >
        {!setup ? (
          <AttachmentChips
            attachments={attachments.map((attachment) => ({
              kind: attachment.kind,
              name: attachmentName(attachment, candidates),
              preview: attachment.kind === "image" ? attachment.preview : null,
            }))}
            onRemove={remove}
            style={{ paddingHorizontal: 12, paddingTop: 12 }}
          />
        ) : null}
        {!setup && attachError ? (
          <T size="xs" tone="danger" role="alert" style={{ paddingHorizontal: 16, paddingTop: 8 }}>
            {attachError}
          </T>
        ) : null}
        {!setup ? (
          <TextInput
            ref={area}
            accessibilityLabel="Message the Agent"
            multiline
            value={text}
            placeholder="Describe a change…"
            placeholderTextColor={t.muted}
            selectionColor={t.accent}
            cursorColor={t.accent}
            onChangeText={setText}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            // The keyboard's key sends, as Enter does on the web (which has no line break on a phone either).
            returnKeyType="send"
            submitBehavior="submit"
            onSubmitEditing={() => void send()}
            style={[TYPE.base, { maxHeight: MAX_HEIGHT_PX, color: t.text, paddingHorizontal: 16, paddingTop: 14, paddingBottom: 8, textAlignVertical: "top" }]}
          />
        ) : null}
        <View style={{ minHeight: 32 + 10 + (setup ? 10 : 0), flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 10, paddingBottom: 10, paddingTop: setup ? 10 : 0 }}>
          {!setup ? (
            <AddMenu
              clips={clipChoices(candidates, attachments)}
              profileAttached={attachments.some((attachment) => attachment.kind === "channel_profile")}
              noImages={noImages}
              onImages={attachImageFiles}
              onTextFiles={(files) => void attachText(files)}
              onAttach={add}
            />
          ) : null}
          <Pill
            title="Provider"
            icon={<Bot size={15} color={t.text} style={{ opacity: 0.8 }} />}
            text={listing.provider.label}
            value={listing.provider.id}
            options={providers.map(({ provider, status }) => ({ value: provider.id, label: status.ready ? provider.label : `${provider.label} (set up)` }))}
            onChange={(provider) => onChoose(provider, null)}
          />
          <View style={{ flex: 1 }} />
          {models.length > 0 && model ? (
            <Pill
              title="Model"
              text={models.find((option) => option.value === model)?.label ?? model}
              muted
              value={model}
              options={models}
              onChange={(name) => onChoose(listing.provider.id, name)}
            />
          ) : null}
          {listing.status.ready ? (
            <Button
              variant="ghost"
              size="icon-sm"
              accessibilityLabel={`Set up ${listing.provider.label}`}
              style={setupOpen ? { backgroundColor: t.fill, borderRadius: 6 } : undefined}
              onPress={onSetup}
            >
              <Settings2 size={15} color={setupOpen ? t.text : t.muted} />
            </Button>
          ) : null}
          {setup ? null : running ? (
            // The square says what a tap does; the orb turns small behind it while the Agent works.
            <Button variant="secondary" size="icon-round" accessibilityLabel="Stop" onPress={onStop}>
              <View style={{ width: 20, height: 20, alignItems: "center", justifyContent: "center" }}>
                <ThinkingOrb size={20} style={{ position: "absolute", opacity: 0.7 }} />
                <Square size={9} color={t.text} fill={t.text} />
              </View>
            </Button>
          ) : (
            <Button variant="solid" size="icon-round" accessibilityLabel="Send" disabled={!prompt || busy} onPress={() => void send()}>
              <ArrowUp size={16} color={t.bg} />
            </Button>
          )}
        </View>
      </View>
    </View>
  );
});

/** A model the pill offers: its id, sent with a turn, and the name it shows. */
export type ModelOption = { value: string; label: string };

/** What the chat calls on the composer: `send`, its message and attachments as Send sends them. */
export type ComposerHandle = { send: () => void };

type ComposerProps = {
  providers: AgentProviderListing[];
  listing: AgentProviderListing;
  models: ModelOption[];
  model: string | null;
  onChoose: (provider: string, model: string | null) => void;
  setup: boolean;
  setupOpen: boolean;
  onSetup: () => void;
  busy: boolean;
  running: boolean;
  onSend: (prompt: string, attachments: DraftAttachment[]) => Promise<boolean>;
  onStop: () => void;
  defaultAttachments?: DraftAttachment[];
  candidates?: ReferableClip[];
};

const NO_ATTACHMENTS: DraftAttachment[] = [];
const NO_CLIPS: ReferableClip[] = [];

/**
 * The toolbar's +: a sheet of what can go with the message, each kind's picker behind its item.
 * Reference a clip turns it into the list of `clips`, those attached already off; the Channel Profile
 * is off while it is attached, and Upload image while `noImages` says why images can't go.
 */
function AddMenu({
  clips,
  profileAttached,
  noImages,
  onImages,
  onTextFiles,
  onAttach,
}: {
  clips: ReturnType<typeof clipChoices>;
  profileAttached: boolean;
  noImages: string | null;
  onImages: (files: NativeFile[]) => void;
  onTextFiles: (files: NativeFile[]) => void;
  onAttach: (attachment: DraftAttachment) => void;
}) {
  const t = useTokens();
  const [open, setOpen] = useState(false);
  // The kinds of attachment, or the clips to reference.
  const [view, setView] = useState<"kinds" | "clips">("kinds");

  // A picker opens once the sheet has gone, and what it picked is attached.
  const pick = (picker: () => Promise<NativeFile[]>, then: (files: NativeFile[]) => void) => {
    setTimeout(() => {
      picker().then((files) => files.length > 0 && then(files), () => {});
    }, 250);
  };

  return (
    <>
      <Button
        variant="ghost"
        size="icon-sm"
        accessibilityLabel="Add to message"
        onPress={() => {
          setView("kinds");
          setOpen(true);
        }}
      >
        <Plus size={16} color={t.muted} />
      </Button>
      <ActionSheet
        open={open}
        onClose={() => setOpen(false)}
        title={view === "clips" ? "Reference a clip" : "Add to message"}
        items={
          view === "clips"
            ? [
                { key: "back", label: "Back", icon: ChevronLeft, keepOpen: true, onPress: () => setView("kinds") },
                ...clips.map((clip) => ({
                  key: clip.id,
                  label: clip.name,
                  detail: `${clip.range}${clip.attached ? " · attached" : ""}`,
                  disabled: clip.attached,
                  onPress: () => onAttach({ kind: "candidate", candidate_id: clip.id }),
                })),
              ]
            : [
                { label: "Upload image", detail: noImages ?? undefined, icon: ImageUp, disabled: noImages !== null, onPress: () => pick(pickImages, onImages) },
                { label: "Add text file", icon: FileText, onPress: () => pick(pickTextFiles, onTextFiles) },
                { label: "Reference a clip", icon: Clapperboard, disabled: clips.length === 0, keepOpen: true, onPress: () => setView("clips") },
                { label: "Channel Profile", icon: UserRound, disabled: profileAttached, onPress: () => onAttach({ kind: "channel_profile" }) },
              ]
        }
      />
    </>
  );
}

/**
 * A toolbar pill naming the chat's provider or model; a tap opens its picker, a sheet of `options`
 * (on the web a popover holding a Select).
 */
function Pill({
  title,
  icon,
  text,
  muted,
  value,
  options,
  onChange,
}: {
  title: string;
  icon?: ReactNode;
  text: string;
  muted?: boolean;
  value: string;
  options: ModelOption[];
  onChange: (value: string) => void;
}) {
  const t = useTokens();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${title}: ${text}`}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(true)}
        hitSlop={6}
        style={({ pressed }) => ({
          minWidth: 0,
          flexShrink: 1,
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          borderRadius: 999,
          paddingHorizontal: 10,
          paddingVertical: 4,
          backgroundColor: pressed ? t.fill : "transparent",
        })}
      >
        {icon}
        <T size="sm" numberOfLines={1} tone={muted ? "muted" : "text"} style={[{ flexShrink: 1, minWidth: 0 }, !muted && { opacity: 0.8 }]}>
          {text}
        </T>
        <ChevronDown size={13} color={t.text} style={{ opacity: 0.6 }} />
      </Pressable>
      <Sheet open={open} onClose={() => setOpen(false)} title={title}>
        {options.map((option) => (
          <Pressable
            key={option.value}
            accessibilityRole="radio"
            accessibilityState={{ checked: option.value === value }}
            onPress={() => {
              onChange(option.value);
              setOpen(false);
            }}
            style={({ pressed }) => ({ minHeight: TAP, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 12, borderRadius: 10, backgroundColor: pressed ? t.fill : "transparent" })}
          >
            <T style={{ flex: 1 }}>{option.label}</T>
            {option.value === value ? <Check size={18} color={t.accentText} /> : null}
          </Pressable>
        ))}
      </Sheet>
    </>
  );
}

