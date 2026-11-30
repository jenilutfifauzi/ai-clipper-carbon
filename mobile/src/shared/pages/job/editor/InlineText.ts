// Ported from frontend/src/pages/job/editor/InlineText.tsx (keep in step with the web): its types,
// here so that the copied modules' `./InlineText` imports hold. The field is drawn by
// features/editor/InlineText.tsx, which re-exports these.
import type { WordEdit } from "../../../api";
import type { StageId } from "./ClipPreview";

/** What is being retyped on the preview: the hook, its Kicker, the caption line at `line`, or a Text Layer. */
export type Editing = { kind: "hook" } | { kind: "kicker" } | { kind: "captions"; line: number } | { kind: "text"; id: string };

/**
 * Retyping on the preview: the hook's and the Kicker's text as written (with its Emphasis marks,
 * which the plan doesn't keep), and what a retyping saves: a hook's, a Kicker's or a Text Layer's
 * ("text:<id>") text, or a change of the Word Edits.
 */
export interface Retype {
  textOf: (id: "hook" | "kicker") => string;
  onText: (id: StageId | "kicker", text: string) => void;
  onWords: (update: (edits: WordEdit[]) => WordEdit[]) => void;
}
