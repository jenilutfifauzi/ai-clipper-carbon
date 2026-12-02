// Ported from frontend/src/pages/job/editor/CaptionTextEditor.tsx (keep in step with the web).
import { LinearGradient } from "expo-linear-gradient";
import { ChevronDown, CornerDownLeft, RotateCcw, Trash2, X } from "lucide-react-native";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Animated, Easing, Pressable, Text, TextInput, View } from "react-native";

import type { PreviewPlan, PreviewWord, WordEdit } from "@/shared/api";
import { formatPrecise } from "@/shared/format";
import { keyText, sameKey } from "@/shared/pages/job/editor/timelineKey";
import { editKey, withWordEdit, WORD_EDIT_MAX_CHARS } from "@/shared/pages/job/editor/wordEdits";
import { Button, raised, T, TYPE, useReducedMotion } from "@/ui/components";
import { RADIUS, useTokens, hitSlopFor } from "@/ui/theme";

/**
 * What the editor needs of the preview's playback (playback.ts's Playback, or the native preview's):
 * its time, in seconds into the Clip, told of as it changes, and a seek.
 */
export interface CaptionPlayback {
  time: number;
  seek: (time: number) => void;
  subscribe: (listener: () => void) => () => void;
}

/**
 * The captions' Words, as the plan breaks them into lines, for correcting: tap a Word to hear it
 * and edit it. An edit gives it new text, removes it, or starts a line at it; each is saved at once
 * as the Candidate's Word Edits. `focus` (seconds into the Clip) opens the Word spoken then, e.g.
 * from the timeline. With `only` (a picked Cue's, in the Advanced Edit), just those Words, and
 * Restore all restores just theirs.
 */
export function CaptionTextEditor({
  preview,
  edits,
  playback,
  focus,
  only,
  onChange,
}: {
  preview: PreviewPlan;
  edits: WordEdit[];
  playback: CaptionPlayback;
  focus?: { at: number } | null;
  only?: PreviewWord[];
  onChange: (edits: WordEdit[]) => void;
}) {
  const t = useTokens();
  const [open, setOpen] = useState<number | null>(null);
  // A long clip's lines start folded to their first few; the timeline focusing a Word unfolds them.
  const [expanded, setExpanded] = useState(false);
  const words = only ?? preview.words;
  const spoken = useSyncExternalStore(playback.subscribe, () =>
    words.findIndex((word) => word.start <= playback.time && playback.time < word.end),
  );
  // Where the plan starts its lines: the first Word of each Cue.
  const lineStarts = new Set(preview.plan.captions.map((event) => event.lines[0]?.[0]?.start.toFixed(3)));

  useEffect(() => {
    if (!focus) return;
    const index = words.findIndex((word) => word.end > focus.at);
    if (index !== -1) {
      setOpen(index);
      setExpanded(true);
    }
  }, [focus, words]);

  function apply(word: PreviewWord, change: Partial<Pick<WordEdit, "text" | "break_before">>) {
    onChange(withWordEdit(edits, word, change));
  }

  if (words.length === 0) {
    return (
      <T size="sm" tone="muted">
        {only ? "Its words can't be listed yet." : "No words are heard in this clip."}
      </T>
    );
  }
  const editedCount = words.filter((word) => word.edit).length;
  const grouped = lines(words, lineStarts);
  return (
    <View style={{ gap: 12 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <T size="sm" tone="muted" style={{ flexShrink: 1 }}>
          Tap a word to correct it, remove it or start a new line there.
          {!only && preview.words_source === "transcript" ? " These are the episode transcript's words until the clip is prepared." : ""}
        </T>
        {editedCount > 0 ? (
          <Button
            size="xs"
            variant="ghost"
            onPress={() => onChange(only ? edits.filter((edit) => !words.some((word) => word.edit && sameKey(word.edit, edit))) : [])}
          >
            <RotateCcw size={14} color={t.muted} />
            <T size="sm" weight="500" tone="muted">
              Restore all {editedCount}
            </T>
          </Button>
        ) : null}
      </View>
      <Fold expanded={expanded} onExpanded={setExpanded} count={grouped.length}>
        {grouped.map((line) => (
          <View
            key={line[0]}
            style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", borderRadius: 8, padding: 1, borderWidth: 1, borderColor: t.border }}
          >
            {line.map((i) => {
              const word = words[i];
              const edit = word.edit;
              const removed = edit?.text === "";
              const isOpen = open === i;
              const color = isOpen ? t.onAccent : removed ? t.muted : edit?.text ? t.accentText : t.text;
              return (
                <Pressable
                  key={i}
                  accessibilityRole="button"
                  accessibilityState={{ selected: isOpen }}
                  accessibilityLabel={edit?.break_before ? `${edit?.text || word.text}, starts a line` : undefined}
                  accessibilityHint={edit?.text != null && !removed ? `Heard as “${word.text}”` : undefined}
                  onPress={() => {
                    playback.seek(word.start);
                    setOpen(i);
                  }}
                  style={({ pressed }) => ({
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 2,
                    borderRadius: 6,
                    paddingHorizontal: 3,
                    backgroundColor: isOpen ? t.accent : spoken === i || pressed ? t.surfaceRaised : undefined,
                  })}
                >
                  {edit?.break_before ? <CornerDownLeft size={12} color={color} /> : null}
                  <Text
                    style={[
                      TYPE.sm,
                      { lineHeight: 32, color },
                      removed && !isOpen && { textDecorationLine: "line-through" },
                      !!edit?.text && !isOpen && { textDecorationLine: "underline", textDecorationStyle: "dotted" },
                    ]}
                  >
                    {edit?.text || word.text}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        ))}
      </Fold>
      {open !== null && words[open] ? (
        <WordForm
          key={keyText({ at: editKey(words[open]), media: words[open].media })}
          word={words[open]}
          onApply={(change) => apply(words[open], change)}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </View>
  );
}

// The folded height: six rows of lines and the top of the next, so it reads as cut off.
const FOLDED = 196;

// The lines' box, folded to FOLDED when they run taller, with a button to unfold or fold them. Its
// height eases between the two (300 ms, ease-out); folded, its foot fades out.
function Fold({
  expanded,
  onExpanded,
  count,
  children,
}: {
  expanded: boolean;
  onExpanded: (expanded: boolean) => void;
  count: number;
  children: ReactNode;
}) {
  const t = useTokens();
  const reduced = useReducedMotion();
  const [height, setHeight] = useState(0);
  const folds = height > FOLDED;
  const folded = folds && !expanded;
  const shown = useState(() => new Animated.Value(FOLDED))[0];
  const first = useRef(true);

  useEffect(() => {
    if (!folds) return;
    const to = folded ? FOLDED : height;
    if (first.current || reduced) {
      first.current = false;
      shown.setValue(to);
      return;
    }
    Animated.timing(shown, { toValue: to, duration: 300, easing: Easing.out(Easing.cubic), useNativeDriver: false }).start();
  }, [folds, folded, height, reduced, shown]);

  return (
    <View style={{ borderRadius: RADIUS.control, backgroundColor: t.fill }}>
      <Animated.View style={[{ overflow: "hidden" }, folds && { height: shown }]}>
        <View
          onLayout={(event) => setHeight(event.nativeEvent.layout.height)}
          style={{ flexDirection: "row", flexWrap: "wrap", gap: 4, padding: 6 }}
        >
          {children}
        </View>
        {folded ? (
          <LinearGradient
            pointerEvents="none"
            colors={["transparent", t.bg]}
            style={{ position: "absolute", left: 0, right: 0, bottom: 4, height: 44, opacity: 0.85 }}
          />
        ) : null}
      </Animated.View>
      {folds ? (
        <Pressable hitSlop={hitSlopFor(36)}
          accessibilityRole="button"
          accessibilityState={{ expanded }}
          onPress={() => onExpanded(!expanded)}
          style={({ pressed }) => ({
            minHeight: 36,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            gap: 6,
            borderBottomLeftRadius: RADIUS.control,
            borderBottomRightRadius: RADIUS.control,
            borderTopWidth: 1,
            borderTopColor: t.border,
            opacity: pressed ? 0.7 : 1,
          })}
        >
          <T size="sm" weight="500" tone="muted">
            {expanded ? "Show less" : `Show all ${count} lines`}
          </T>
          <View style={{ transform: [{ rotate: expanded ? "180deg" : "0deg" }] }}>
            <ChevronDown size={15} color={t.muted} />
          </View>
        </Pressable>
      ) : null}
    </View>
  );
}

// The Words (their indices) in lines: a line starts where the plan starts one, or where a Word is
// edited to; a removed Word stays with the line before it.
function lines(words: PreviewWord[], starts: Set<string>): number[][] {
  const grouped: number[][] = [];
  words.forEach((word, i) => {
    if (grouped.length === 0 || word.edit?.break_before || (word.edit?.text !== "" && starts.has(word.start.toFixed(3)))) grouped.push([i]);
    else grouped[grouped.length - 1].push(i);
  });
  return grouped;
}

// The open Word's correction: its text, and buttons to remove it, start a line at it, or restore it.
function WordForm({
  word,
  onApply,
  onClose,
}: {
  word: PreviewWord;
  onApply: (change: Partial<Pick<WordEdit, "text" | "break_before">>) => void;
  onClose: () => void;
}) {
  const t = useTokens();
  const edit = word.edit;
  const [text, setText] = useState(edit?.text || word.text);
  const [focused, setFocused] = useState(false);
  const label = `Word at ${formatPrecise(word.at)}${word.media ? " of the video" : ""}, heard as “${word.text}”`;

  function submit() {
    if (text.trim()) onApply({ text: text.trim() });
    onClose();
  }

  return (
    <View style={[raised(t), { gap: 12, borderRadius: RADIUS.control, padding: 12 }]}>
      <View style={{ gap: 4 }}>
        <T size="sm" weight="500">
          {label}
        </T>
        <TextInput
          accessibilityLabel={label}
          value={text}
          maxLength={WORD_EDIT_MAX_CHARS}
          autoComplete="off"
          autoCorrect={false}
          spellCheck={false}
          autoFocus
          selectTextOnFocus
          returnKeyType="done"
          submitBehavior="blurAndSubmit"
          onSubmitEditing={submit}
          onChangeText={setText}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          selectionColor={t.accent}
          cursorColor={t.accent}
          style={[
            TYPE.base,
            {
              minHeight: 40,
              borderRadius: RADIUS.inner,
              borderWidth: 1,
              borderColor: focused ? t.focus : t.border,
              backgroundColor: t.fill,
              paddingHorizontal: 12,
              paddingVertical: 8,
              color: t.text,
            },
          ]}
        />
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <Button size="sm" variant="primary" onPress={submit} disabled={!text.trim()}>
          Save
        </Button>
        <Button
          size="sm"
          onPress={() => onApply({ break_before: !edit?.break_before })}
          accessibilityLabel={edit?.break_before ? "No new line here, on" : "New line here"}
        >
          <CornerDownLeft size={15} color={t.text} />
          <T size="sm" weight="500">
            {edit?.break_before ? "No new line here" : "New line here"}
          </T>
        </Button>
        <Button
          size="sm"
          onPress={() => {
            onApply({ text: edit?.text === "" ? null : "" });
            onClose();
          }}
        >
          <Trash2 size={15} color={t.text} />
          <T size="sm" weight="500">
            {edit?.text === "" ? "Show again" : "Remove"}
          </T>
        </Button>
        {edit ? (
          <Button
            size="sm"
            variant="ghost"
            onPress={() => {
              onApply({ text: null, break_before: false });
              onClose();
            }}
          >
            <RotateCcw size={15} color={t.muted} />
            <T size="sm" weight="500" tone="muted">
              Restore
            </T>
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" onPress={onClose} accessibilityLabel="Close" style={{ marginLeft: "auto" }}>
          <X size={15} color={t.muted} />
        </Button>
      </View>
    </View>
  );
}
