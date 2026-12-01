// Ported from frontend/src/pages/job/advanced/agent/TurnView.tsx (keep in step with the web).
import * as Clipboard from "expo-clipboard";
import { Check, Copy } from "lucide-react-native";
import { memo, useContext, useEffect, useState } from "react";
import { View } from "react-native";

import { agentAttachmentUrl, type AgentStop, type AgentTurnPart, type AgentTurnUndo, type AgentUi } from "@/shared/api";
import type { AgentTurnView } from "@/shared/pages/job/advanced/agent/agentStream";
import { agentStatus } from "@/shared/pages/job/advanced/agent/status";
import { Button, raised, T } from "@/ui/components";
import { useTokens } from "@/ui/theme";
import { AttachmentChips } from "./AttachmentChips";
import { ChatMarkdown } from "./ChatMarkdown";
import { ErrorNote } from "./ErrorNote";
import { ReasoningBlock } from "./ReasoningBlock";
import { StatusLine } from "./StatusLine";
import { ToolGroup } from "./ToolGroup";
import type { ToolPart } from "./ToolRow";
import { AgentUiContext, GenerativeUi } from "./ui/GenerativeUi";

// How a turn that didn't simply finish ended, under it.
const STOPPED: Partial<Record<AgentStop, string>> = {
  cancelled: "Stopped.",
  step_limit: "Stopped after its step limit.",
};

// What a turn shows, in order: each run of consecutive tool calls as one group, a show_ui call's Agent
// UI on its own (never folded), its other parts one by one.
type Shown =
  | { type: "tools"; parts: ToolPart[] }
  | { type: "ui"; call: string; ui: AgentUi }
  | { type: "part"; part: Exclude<AgentTurnPart, ToolPart>; index: number };

// The provider's own bookkeeping tools (Claude Code's), which do nothing to the clip: not shown.
const META_TOOLS = new Set(["ToolSearch", "TodoWrite"]);

/**
 * `parts` with each run of consecutive tool calls gathered into one; an Agent UI breaks a run. The
 * provider's meta tools are left out.
 */
export function grouped(parts: AgentTurnPart[]): Shown[] {
  const shown: Shown[] = [];
  parts.forEach((part, index) => {
    const last = shown.at(-1);
    if (part.type === "tool" && META_TOOLS.has(part.tool)) return;
    if (part.type !== "tool") shown.push({ type: "part", part, index });
    else if (part.ui) shown.push({ type: "ui", call: part.call, ui: part.ui });
    else if (last?.type === "tools") last.parts.push(part);
    else shown.push({ type: "tools", parts: [part] });
  });
  return shown;
}

// Undoes a finished turn (ADR 0028): Revert restores the clip as it was before it, Restore brings back
// what it made. Resolves once done; the editor says how it went.
export type UndoTurn = (turn: AgentTurnView, how: AgentTurnUndo) => Promise<void>;

// The answer's type: text-sm with leading-relaxed (1.625).
const ANSWER = { fontSize: 14, lineHeight: 22.75 };

/**
 * One Agent Turn: the owner's message in a bubble on the right, then what the Agent did in order —
 * its text on the panel itself, as Markdown (the owner's stays plain), its thoughts folded, a row per
 * tool call, a long run of them folded into "N steps" (ToolGroup), a show_ui call's Agent UI in place
 * of its row — the status line while it works, an error with "Try again", and once finished a quiet
 * footer: Copy, and with Revisions saved Undo and Redo (with `onUndo`). `nextPrompt` is the message of
 * the Thread's next turn, null while there is none: its choices are then made. Memoised: a streaming
 * turn doesn't re-render the finished ones above it.
 */
export const TurnView = memo(function TurnView({
  turn,
  nextPrompt = null,
  onUndo,
}: {
  turn: AgentTurnView;
  nextPrompt?: string | null;
  onUndo?: UndoTurn;
}) {
  const t = useTokens();
  const undoable = onUndo && turn.stop !== null && turn.first_revision !== null && turn.last_revision !== null;
  const running = turn.stop === null && !turn.error;
  const last = turn.parts.at(-1);
  const status = running ? agentStatus(turn) : null;
  const host = useContext(AgentUiContext);
  const said = turn.parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n\n");
  return (
    <View style={{ gap: 8 }}>
      {turn.prompt ? (
        <View style={{ alignItems: "flex-end", gap: 6 }}>
          <AttachmentChips
            // An image's thumbnail is the picture kept with the Job, once the backend has named it.
            attachments={(turn.attachments ?? []).map((attachment) => ({
              ...attachment,
              preview: attachment.kind === "image" && attachment.id && host?.candidateId ? agentAttachmentUrl(host.jobId, host.candidateId, attachment.id) : null,
            }))}
            style={{ maxWidth: "85%", justifyContent: "flex-end" }}
          />
          <View style={[raised(t), { maxWidth: "85%", borderRadius: 12, borderBottomRightRadius: 6, paddingHorizontal: 12, paddingVertical: 8 }]}>
            <T size="sm" selectable>
              {turn.prompt}
            </T>
          </View>
        </View>
      ) : null}
      {grouped(turn.parts).map((shown) =>
        shown.type === "tools" ? (
          <ToolGroup key={shown.parts[0].call} parts={shown.parts} />
        ) : shown.type === "ui" ? (
          <GenerativeUi key={shown.call} call={shown.call} ui={shown.ui} nextPrompt={nextPrompt} />
        ) : shown.part.type === "thought" ? (
          <ReasoningBlock key={shown.index} text={shown.part.text} streaming={running && shown.part === last} />
        ) : (
          // The answer itself, on the panel: no bubble, so it outweighs the log around it.
          <View key={shown.index} style={{ paddingHorizontal: 4 }}>
            <ChatMarkdown text={shown.part.text} streaming={running && shown.part === last} textStyle={ANSWER} />
          </View>
        ),
      )}
      {status ? <StatusLine label={status} /> : null}
      {turn.error ? <ErrorNote error={turn.error} onRetry={host && !host.busy ? () => host.choose(turn.prompt) : undefined} /> : null}
      {turn.stop && STOPPED[turn.stop] ? (
        <T size="xs" tone="muted" style={{ paddingHorizontal: 4 }}>
          {STOPPED[turn.stop]}
        </T>
      ) : null}
      {turn.stop !== null && (said || undoable) ? <TurnFooter turn={turn} said={said} onUndo={undoable ? onUndo : undefined} /> : null}
    </View>
  );
});

/**
 * A finished turn's quiet footer, always shown: Copy what the Agent said, then, when it saved
 * Revisions (`onUndo`), Undo (restore the clip as it was before the turn) and Redo (bring back what
 * it made), each at once (no confirm: either is a Restore, itself undoable; ADR 0028), and the
 * Revision it left.
 */
function TurnFooter({ turn, said, onUndo }: { turn: AgentTurnView; said: string; onUndo?: UndoTurn }) {
  const t = useTokens();
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  const undo = async (how: AgentTurnUndo) => {
    if (!onUndo) return;
    setBusy(true);
    try {
      await onUndo(turn, how);
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={{ marginTop: -4, flexDirection: "row", alignItems: "center", gap: 2 }}>
      {said ? (
        <Button
          variant="ghost"
          size="icon-sm"
          accessibilityLabel={copied ? "Copied" : "Copy response"}
          onPress={() => void Clipboard.setStringAsync(said).then(() => setCopied(true), () => {})}
        >
          {copied ? <Check size={13} color={t.success} /> : <Copy size={13} color={t.muted} />}
        </Button>
      ) : null}
      {onUndo ? (
        <>
          <Button variant="ghost" size="xs" disabled={busy} accessibilityLabel="Undo: restore the clip as it was before this turn" onPress={() => void undo("revert")}>
            <T size="xs" tone="muted" weight="500">
              Undo
            </T>
          </Button>
          <Button variant="ghost" size="xs" disabled={busy} accessibilityLabel="Redo: bring back what this turn made" onPress={() => void undo("restore")}>
            <T size="xs" tone="muted" weight="500">
              Redo
            </T>
          </Button>
          <T size="xs" tone="muted" tabular style={{ marginLeft: "auto", paddingRight: 4 }}>
            rev {turn.last_revision}
          </T>
        </>
      ) : null}
    </View>
  );
}
