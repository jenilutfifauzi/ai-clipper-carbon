// Ported from frontend/src/pages/job/advanced/agent/ChatHeader.tsx (keep in step with the web).
import * as Clipboard from "expo-clipboard";
import { Check, ChevronDown, Ellipsis, LocateFixed, Plus } from "lucide-react-native";
import { useEffect, useState } from "react";
import { Modal, Pressable, View } from "react-native";

import { formatRelative } from "@/shared/format";
import type { AgentTurnView } from "@/shared/pages/job/advanced/agent/agentStream";
import { rememberedFollow } from "@/shared/pages/job/advanced/agent/follow";
import { matchingThreads, type AgentThreads } from "@/shared/pages/job/advanced/agent/threads";
import { Button, ConfirmDialog, Field, glass, Sheet, T } from "@/ui/components";
import { RADIUS, TAP, useTokens, hitSlopFor } from "@/ui/theme";
import { useStored } from "@/ui/stored";
import { ActionSheet } from "./menu";

/** The chat as text: each turn's prompt after "You:", then the Agent's text after "Agent:". */
export function transcriptText(turns: AgentTurnView[]): string {
  return turns
    .flatMap((turn) => {
      const answer = turn.parts.flatMap((part) => (part.type === "text" && part.text.trim() ? [part.text.trim()] : [])).join("\n\n");
      return [turn.prompt && `You: ${turn.prompt}`, answer && `Agent: ${answer}`].filter(Boolean);
    })
    .join("\n\n");
}

/**
 * The chat's header: the open Agent Thread's title, which lists the Threads to switch to; Follow
 * agent; + for a new Thread; and a ⋯ menu to rename it, copy its transcript or delete it. Without
 * `threads`, the title is "Agent" and only Copy transcript is offered. The web's prompt() and
 * confirm() for Rename and Delete are a small dialog and a ConfirmDialog here.
 */
export function ChatHeader({ turns, threads }: { turns: AgentTurnView[]; threads?: AgentThreads }) {
  const t = useTokens();
  const follow = useStored(rememberedFollow);
  const [more, setMore] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const active = threads?.active ?? null;

  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4, minWidth: 0, flexShrink: 0, borderBottomWidth: 1, borderBottomColor: t.border, paddingHorizontal: 8, paddingVertical: 6 }}>
      {threads ? (
        <ThreadList threads={threads} />
      ) : (
        <View style={{ flex: 1, minWidth: 0, paddingHorizontal: 6, paddingVertical: 4 }}>
          <T size="sm" weight="500" numberOfLines={1}>
            Agent
          </T>
        </View>
      )}
      {threads ? (
        <Button variant="ghost" size="icon-sm" accessibilityLabel="New chat" onPress={() => void threads.create()}>
          <Plus size={15} color={t.muted} />
        </Button>
      ) : null}
      <Button
        variant="ghost"
        size="icon-sm"
        accessibilityLabel="Follow agent"
        style={follow ? { backgroundColor: t.fill, borderRadius: 6 } : undefined}
        onPress={() => rememberedFollow.set(!follow)}
      >
        <LocateFixed size={15} color={follow ? t.text : t.muted} />
      </Button>
      <Button variant="ghost" size="icon-sm" accessibilityLabel="More" onPress={() => setMore(true)}>
        <Ellipsis size={15} color={t.muted} />
      </Button>
      <ActionSheet
        open={more}
        onClose={() => setMore(false)}
        title="Chat"
        items={[
          ...(threads ? [{ label: "Rename", disabled: !active, onPress: () => setRenaming(true) }] : []),
          { label: "Copy transcript", disabled: turns.length === 0, onPress: () => void Clipboard.setStringAsync(transcriptText(turns)).catch(() => {}) },
          ...(threads ? [{ label: "Delete chat", danger: true, disabled: !active, onPress: () => setDeleting(true) }] : []),
        ]}
      />
      {threads && active ? (
        <>
          <RenameDialog
            open={renaming}
            title={active.title}
            onClose={() => setRenaming(false)}
            onRename={(title) => {
              setRenaming(false);
              if (title && title !== active.title) void threads.rename(active.id, title);
            }}
          />
          <ConfirmDialog
            open={deleting}
            title={`Delete the chat "${active.title}"?`}
            confirmLabel="Delete chat"
            busyLabel="Deleting…"
            onCancel={() => setDeleting(false)}
            onConfirm={() => {
              setDeleting(false);
              void threads.remove(active.id);
            }}
          >
            Its messages are gone for good; what the Agent changed stays.
          </ConfirmDialog>
        </>
      ) : null}
    </View>
  );
}

/** "Rename the chat": the web's prompt(), as a dialog with the title to edit. */
function RenameDialog({ open, title, onClose, onRename }: { open: boolean; title: string; onClose: () => void; onRename: (title: string) => void }) {
  const t = useTokens();
  const [value, setValue] = useState(title);
  useEffect(() => {
    if (open) setValue(title);
  }, [open, title]);
  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <View style={{ flex: 1, backgroundColor: t.scrim, alignItems: "center", justifyContent: "center", padding: 16 }}>
        <View style={[glass(t), { backgroundColor: t.dialog, borderRadius: RADIUS.panel, padding: 24, gap: 16, width: "100%", maxWidth: 448 }]}>
          <T size="lg" weight="600" role="header">
            Rename the chat
          </T>
          <Field accessibilityLabel="Rename the chat" autoFocus value={value} onChangeText={setValue} returnKeyType="done" onSubmitEditing={() => onRename(value.trim())} />
          <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
            <Button onPress={onClose}>Cancel</Button>
            <Button variant="solid" onPress={() => onRename(value.trim())}>
              OK
            </Button>
          </View>
        </View>
      </View>
    </Modal>
  );
}

/** The open Thread's title, opening a sheet that searches the Threads (newest first) and switches to one. */
function ThreadList({ threads }: { threads: AgentThreads }) {
  const t = useTokens();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const active = threads.active;
  const shown = matchingThreads(threads.threads ?? [], query);

  // Opened, it starts afresh.
  useEffect(() => {
    if (open) setQuery("");
  }, [open]);

  return (
    <>
      <Pressable hitSlop={hitSlopFor(32)}
        accessibilityRole="button"
        accessibilityLabel={`Chats: ${active?.title ?? "Agent"}`}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        style={({ pressed }) => ({
          flex: 1,
          minWidth: 0,
          minHeight: 32,
          flexDirection: "row",
          alignItems: "center",
          gap: 4,
          borderRadius: 4,
          paddingHorizontal: 6,
          paddingVertical: 4,
          backgroundColor: pressed ? t.fill : "transparent",
        })}
      >
        <T size="sm" weight="500" numberOfLines={1} style={{ flex: 1, minWidth: 0 }}>
          {active?.title ?? "Agent"}
        </T>
        <ChevronDown size={14} color={t.muted} />
      </Pressable>
      <Sheet open={open} onClose={() => setOpen(false)} title="Chats">
        <View style={{ paddingHorizontal: 4, paddingBottom: 4 }}>
          <Field accessibilityLabel="Search chats" placeholder="Search chats" value={query} onChangeText={setQuery} autoCorrect={false} returnKeyType="search" />
        </View>
        {shown.map((thread) => {
          const current = thread.id === active?.id;
          return (
            <Pressable
              key={thread.id}
              accessibilityRole="button"
              accessibilityState={{ selected: current }}
              onPress={() => {
                threads.select(thread.id);
                setOpen(false);
              }}
              style={({ pressed }) => ({
                minHeight: TAP,
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                borderRadius: 6,
                paddingHorizontal: 8,
                backgroundColor: current || pressed ? t.fill : "transparent",
              })}
            >
              <View style={{ width: 13 }}>{current ? <Check size={13} color={t.text} /> : null}</View>
              <T size="sm" numberOfLines={1} style={{ flex: 1, minWidth: 0 }}>
                {thread.title}
              </T>
              <T size="xs" tone="muted" tabular>
                {formatRelative(thread.updated_at)}
              </T>
            </Pressable>
          );
        })}
        {shown.length === 0 ? (
          <T size="xs" tone="muted" style={{ paddingHorizontal: 8, paddingVertical: 6 }}>
            {threads.threads ? "No chat matches." : "Loading the chats…"}
          </T>
        ) : null}
      </Sheet>
    </>
  );
}
