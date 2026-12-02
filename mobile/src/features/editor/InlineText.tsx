import { useEffect, useRef, useState } from "react";
import { TextInput, type TextInputInstance } from "react-native";

import { HOOK_MAX, KICKER_MAX } from "@/features/job/HookEditor";
import type { Box, FontInfo, PreviewPlan } from "@/shared/api";
import { cssFontSize } from "@/shared/fonts";
import { cueWords } from "@/shared/pages/job/editor/cues";
import type { Editing, Retype } from "@/shared/pages/job/editor/InlineText";
import { layerStagePicture } from "@/shared/pages/job/editor/layerStage";
import { cueWordsOf, retypedLine } from "@/shared/pages/job/editor/wordEdits";
import { familyIn, useLoadedFaces } from "./clipFonts";

export type { Editing, Retype } from "@/shared/pages/job/editor/InlineText";

// Ported from frontend/src/pages/job/editor/InlineText.tsx. A phone has no Cmd/Ctrl+B: the hook's
// Emphasis marks (*…*) are kept as typed (HookEditor marks them); Escape is the back gesture, which
// closes the keyboard and saves as leaving the field does.

const TEXT_MAX_CHARS = 300;
const LINE_MAX_CHARS = 200;

/**
 * A text field over what `editing` names, in its font at its size on the stage (`scale` dp per output
 * pixel), to retype it: the return key (or leaving it) saves. A Text Layer takes new lines. Nothing
 * when what it names is no longer in the plan.
 */
export function InlineText({
  preview,
  fontById,
  editing,
  retype,
  scale,
  onClose,
}: {
  preview: PreviewPlan;
  fontById: Map<string, FontInfo>;
  editing: Editing;
  retype: Retype;
  scale: number;
  onClose: () => void;
}) {
  const field = fieldFor(preview, fontById, editing, retype);
  if (!field) return null;
  return <TextField key={JSON.stringify(editing)} {...field} scale={scale} onClose={onClose} />;
}

interface Field {
  area: Box;
  rotation?: number;
  initial: string;
  font: FontInfo | undefined;
  size: number;
  uppercase: boolean;
  maxLength: number;
  label: string;
  multiline?: boolean;
  save: (text: string) => void;
}

function fieldFor(preview: PreviewPlan, fontById: Map<string, FontInfo>, editing: Editing, retype: Retype): Field | null {
  const plan = preview.plan;
  const hook = plan.hook;
  switch (editing.kind) {
    case "hook": {
      if (!hook) return null;
      const initial = retype.textOf("hook");
      return {
        area: hook.area,
        initial,
        font: fontById.get(plan.hook_style.font),
        size: hook.size,
        uppercase: plan.hook_style.uppercase,
        maxLength: HOOK_MAX,
        label: "Hook text",
        save: (text) => text.trim() !== initial.trim() && retype.onText("hook", text),
      };
    }
    case "kicker": {
      if (!hook?.kicker) return null;
      const initial = retype.textOf("kicker");
      return {
        area: hook.kicker.box,
        initial,
        font: fontById.get(plan.hook_style.font),
        size: hook.kicker.size,
        uppercase: plan.hook_style.uppercase,
        maxLength: KICKER_MAX,
        label: "Kicker",
        save: (text) => text.trim() !== initial.trim() && retype.onText("kicker", text.trim()),
      };
    }
    case "captions": {
      const line = plan.captions[editing.line];
      if (!line) return null;
      const shown = cueWords(line).map((word) => word.text);
      const initial = shown.join(" ");
      return {
        area: line.area,
        initial,
        font: fontById.get(plan.caption_style.font),
        size: line.size,
        uppercase: plan.caption_style.uppercase,
        maxLength: LINE_MAX_CHARS,
        label: "Caption line",
        save: (typed) => {
          if (typed.trim().split(/\s+/).join(" ") === initial) return;
          const words = cueWordsOf(line, preview.words);
          retype.onWords((edits) => retypedLine(edits, words, shown, typed, plan.caption_style.uppercase));
        },
      };
    }
    case "text": {
      const event = plan.texts.find((other) => other.layer.id === editing.id);
      if (!event) return null;
      const { picture } = layerStagePicture(event);
      const [x, y] = picture.centre;
      return {
        area: { x: x - picture.width / 2, y: y - picture.height / 2, width: picture.width, height: picture.height },
        rotation: picture.rotation,
        initial: event.layer.text,
        font: fontById.get(event.layer.style.font),
        size: event.layer.style.size * event.layer.transform.scale,
        uppercase: false,
        maxLength: TEXT_MAX_CHARS,
        label: "Text",
        multiline: true,
        save: (text) => text !== event.layer.text && retype.onText(`text:${editing.id}`, text),
      };
    }
  }
}

function TextField({ area, rotation, initial, font, size, uppercase, maxLength, label, multiline, save, scale, onClose }: Field & { scale: number; onClose: () => void }) {
  const [text, setText] = useState(initial);
  const faces = useLoadedFaces();
  const over = useRef(false);
  const input = useRef<TextInputInstance>(null);
  useEffect(() => {
    const timer = setTimeout(() => input.current?.focus(), 50);
    return () => clearTimeout(timer);
  }, []);

  function close(saving: boolean) {
    if (over.current) return;
    over.current = true;
    if (saving) save(text);
    onClose();
  }

  const fontSize = Math.max(16, (font ? cssFontSize(font, size) : size) * scale);
  const width = area.width * scale;
  return (
    <TextInput
      ref={input}
      accessibilityLabel={label}
      value={text}
      maxLength={maxLength}
      multiline={multiline}
      autoCorrect={false}
      spellCheck={false}
      selectTextOnFocus
      autoCapitalize={uppercase ? "characters" : "sentences"}
      submitBehavior={multiline ? "newline" : "blurAndSubmit"}
      onChangeText={setText}
      onSubmitEditing={() => close(true)}
      onBlur={() => close(true)}
      selectionColor="#ff9f0a"
      cursorColor="#ff9f0a"
      style={{
        position: "absolute",
        top: area.y * scale,
        left: Math.max(4, (area.x + area.width / 2) * scale - Math.max(width, 120) / 2),
        minWidth: Math.max(width, 120),
        maxWidth: "96%",
        fontSize,
        fontFamily: familyIn(faces, font) ?? undefined,
        textTransform: uppercase ? "uppercase" : undefined,
        textAlign: "center",
        color: "#ffffff",
        backgroundColor: "rgba(0,0,0,0.75)",
        borderRadius: 6,
        borderWidth: 2,
        borderColor: "#ff9f0a",
        paddingHorizontal: 8,
        paddingVertical: 4,
        zIndex: 10,
        transform: rotation ? [{ rotate: `${rotation}deg` }] : undefined,
      }}
    />
  );
}
