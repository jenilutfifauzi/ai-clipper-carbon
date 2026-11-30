// Ported from frontend/src/pages/job/HookEditor.tsx (keep in step with the web).
import { AlertTriangle, Highlighter } from "lucide-react-native";
import { useEffect, useRef, useState } from "react";
import { TextInput, View, type TextInputInstance, type TextInputSelectionChangeEvent } from "react-native";

import { inEmphasis, toggledEmphasis, wholeWords } from "@/shared/pages/job/editor/emphasis";
import { Button, Field, T, TYPE } from "@/ui/components";
import { Slider } from "@/ui/fields";
import { RADIUS, TAP, useTokens } from "@/ui/theme";

// The backend's limits (HOOK_MAX_CHARS and KICKER_MAX_CHARS in app/candidates.py).
export const HOOK_MAX = 200;
export const KICKER_MAX = 24;
// Typing is saved once it pauses this long, and at once when the field is left.
const SAVE_AFTER_MS = 700;

// How the Preview Plan sets the hook: how many lines, how many its style allows, and whether they
// fit at its size (the render sets them smaller when they don't).
export interface HookFit {
  lines: number;
  max_lines: number;
  fits: boolean;
}

export interface HookTiming {
  hook_start: number;
  hook_secs: number;
}

/**
 * The Candidate's hook text and Kicker, saved as they are typed. The drafts are the editor's own:
 * saves coming back never overwrite what is being changed. Key it by the Candidate's id.
 *
 * A phone has no ⌘B: the Emphasis button above the field marks (or unmarks) the selected words.
 */
export function HookEditor({
  value,
  onSave,
  onDraft,
  kicker,
  onKickerSave,
  onKickerDraft,
  fit,
}: {
  value: string;
  onSave: (text: string) => void;
  // Each change as it is typed, before it is saved: for the preview.
  onDraft?: (text: string) => void;
  kicker: string;
  onKickerSave: (text: string) => void;
  onKickerDraft?: (text: string) => void;
  // Of the text being previewed; null until it is planned.
  fit: HookFit | null;
}) {
  const t = useTokens();
  const [draft, edit, save] = useTypedText(value, onSave, onDraft);
  const [kickerDraft, editKicker, saveKicker] = useTypedText(kicker, onKickerSave, onKickerDraft);

  const field = useRef<TextInputInstance>(null);
  const [focused, setFocused] = useState(false);
  const [selection, setSelection] = useState<[number, number]>([0, 0]);
  // A selection set by the Emphasis button, given to the field until it reports it back.
  const [forced, setForced] = useState<{ start: number; end: number } | undefined>(undefined);
  // The selection, widened to whole words, and whether it is inside an Emphasis.
  const [from, to] = wholeWords(draft, selection);
  const emphasised = inEmphasis(draft, selection);

  // Unmarks the Emphasis the selected words are in, or marks them *like this*.
  function toggleEmphasis() {
    const toggled = toggledEmphasis(draft, selection);
    if (!toggled) return;
    edit(toggled.text);
    setSelection(toggled.selection);
    setForced({ start: toggled.selection[0], end: toggled.selection[1] });
    requestAnimationFrame(() => field.current?.focus());
  }

  function onSelectionChange(event: TextInputSelectionChangeEvent) {
    const { start, end } = event.nativeEvent.selection;
    setSelection([Math.min(start, end), Math.max(start, end)]);
    if (forced && forced.start === start && forced.end === end) setForced(undefined);
  }

  const blank = draft.trim() === "";
  const long = !blank && fit?.fits === false;
  const lines = (count: number) => (count === 1 ? "1 line" : `${count} lines`);
  const pressedColor = emphasised ? t.accentText : t.text;
  return (
    <View style={{ gap: 6 }}>
      <View style={{ marginBottom: 12, gap: 6 }}>
        <T size="sm" weight="500">
          Kicker
        </T>
        <T size="sm" tone="muted">
          A word or two in a pill above the hook, such as FAKTA. Empty for none.
        </T>
        <View style={{ justifyContent: "center" }}>
          <Field
            accessibilityLabel="Kicker"
            accessibilityHint="A word or two in a pill above the hook, such as FAKTA. Empty for none."
            value={kickerDraft}
            maxLength={KICKER_MAX}
            spellCheck={false}
            autoCorrect={false}
            autoComplete="off"
            onChangeText={editKicker}
            onBlur={() => saveKicker(kickerDraft)}
            style={{ minHeight: TAP, paddingVertical: 8, paddingRight: 64 }}
          />
          <T size="sm" tone="muted" tabular style={{ position: "absolute", right: 14 }}>
            {kickerDraft.length}/{KICKER_MAX}
          </T>
        </View>
      </View>
      <T size="sm" weight="500">
        Hook text
      </T>
      <T size="sm" tone="muted">
        Words marked *like this* are in the Emphasis colour.
      </T>
      <View style={{ flexDirection: "row" }}>
        <Button
          size="sm"
          onPress={toggleEmphasis}
          disabled={from === to}
          accessibilityLabel={emphasised ? "Emphasise the selected words, on" : "Emphasise the selected words"}
        >
          <Highlighter size={15} color={pressedColor} />
          <T size="sm" weight="500" style={{ color: pressedColor }}>
            Emphasis
          </T>
        </Button>
      </View>
      <TextInput
        ref={field}
        accessibilityLabel="Hook text"
        multiline
        numberOfLines={2}
        value={draft}
        maxLength={HOOK_MAX}
        spellCheck={false}
        autoCorrect={false}
        selection={forced}
        selectionColor={t.accent}
        cursorColor={t.accent}
        placeholderTextColor={t.muted}
        onChangeText={edit}
        onSelectionChange={onSelectionChange}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false);
          save(draft);
        }}
        style={[
          TYPE.base,
          {
            minHeight: 70,
            textAlignVertical: "top",
            borderRadius: RADIUS.control,
            borderWidth: 1,
            borderColor: long ? t.accent : focused ? t.focus : t.border,
            backgroundColor: t.fill,
            paddingHorizontal: 14,
            paddingVertical: 10,
            color: t.text,
          },
        ]}
      />
      <View accessibilityLiveRegion="polite" style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        {long ? <AlertTriangle size={15} color={t.accentText} /> : null}
        {blank ? (
          <T size="sm" tone="muted" style={{ flexShrink: 1 }}>
            No hook: the clip opens without one.
          </T>
        ) : long ? (
          <T size="sm" tone="accent" style={{ flexShrink: 1 }}>
            Too long for {lines(fit.max_lines)}: it will be set smaller on the video. Allow more lines in More options.
          </T>
        ) : fit ? (
          <T size="sm" tone="muted">
            Fits on {lines(fit.lines)}.
          </T>
        ) : null}
      </View>
    </View>
  );
}

/**
 * When the hook shows: from when, and for how long, kept in the Clip. `blank` is whether the hook
 * text is empty (then nothing shows, so nothing is warned of).
 */
export function HookTimingFields({
  timing,
  duration,
  onTiming,
  blank,
}: {
  // As shown (saved or a draft); the editor that owns it saves changes.
  timing: HookTiming;
  // The Clip's length: the hook is kept in it.
  duration: number;
  onTiming: (timing: HookTiming) => void;
  blank: boolean;
}) {
  const t = useTokens();
  const when = timing;
  const changeWhen = (change: Partial<HookTiming>) => onTiming({ ...when, ...change });
  const shownFor = Math.max(0, Math.min(when.hook_secs, duration - when.hook_start));
  return (
    <>
      <View style={{ gap: 12 }}>
        <Slider
          label="Comes on at"
          value={Math.min(when.hook_start, Math.max(0, duration - 0.5))}
          min={0}
          max={Math.max(0.5, duration - 0.5)}
          step={0.1}
          format={(v) => `${v.toFixed(1)} s`}
          onChange={(hook_start) => changeWhen({ hook_start })}
        />
        <Slider
          label="Stays for"
          value={when.hook_secs}
          min={0.5}
          max={Math.min(30, Math.max(0.5, duration))}
          step={0.1}
          format={(v) => `${v.toFixed(1)} s${v > shownFor + 0.05 ? ` (${shownFor.toFixed(1)} s in the clip)` : ""}`}
          onChange={(hook_secs) => changeWhen({ hook_secs })}
        />
      </View>
      {when.hook_start > 0 && !blank ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <AlertTriangle size={15} color={t.accentText} />
          <T size="sm" tone="accent" style={{ flexShrink: 1 }}>
            Not on the first frame, which the platforms show before the clip plays.
          </T>
        </View>
      ) : null}
    </>
  );
}

/**
 * Text saved as it is typed: once typing pauses, when the field is left (call `save`), and when the
 * editor unmounts. Returns the draft, the change handler and `save`.
 */
function useTypedText(
  value: string,
  onSave: (text: string) => void,
  onDraft?: (text: string) => void,
): [string, (text: string) => void, (text: string) => void] {
  const [draft, setDraft] = useState(value);
  const saved = useRef(value);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const handlers = useRef({ onSave, onDraft });
  handlers.current = { onSave, onDraft };

  function save(text: string) {
    clearTimeout(timer.current);
    // The backend collapses whitespace; compare the same way so a trailing space isn't a change.
    const collapsed = text.split(/\s+/).join(" ").trim();
    if (collapsed === saved.current) return;
    saved.current = collapsed;
    handlers.current.onSave(text);
  }

  // Leaving the Candidate (unmount) saves what was typed.
  const latest = useRef(draft);
  latest.current = draft;
  useEffect(() => () => save(latest.current), []);

  function edit(text: string) {
    setDraft(text);
    handlers.current.onDraft?.(text);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => save(text), SAVE_AFTER_MS);
  }

  return [draft, edit, save];
}
