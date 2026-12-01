// Who saved a Candidate's Revisions, which of its parts each changed, and its Revision History
// (ADR 0003): a port of backend/app/revisions.py. Pure, with no runtime imports, so that the unit
// tests (test/local-jobs.test.mjs) run it under node.

import type { Candidate, RevisionEntry, SavedBy } from "@/shared/api";

// The editors that save Candidates, as they name themselves; any other is unknown.
export const SOURCES = new Set(["advanced-edit", "clip-editor", "agent", "restore"]);
export const UNKNOWN = "unknown";
// The source of a Candidate's first state in its Revision History: as Selection (or the owner, for
// a manual one) made it.
export const ORIGINAL = "original";
// The most entries a Revision History keeps, and how long after one save from an editor its next
// still goes into the same entry.
export const HISTORY_MAX = 50;
export const GROUP_SECS = 120;

// A Candidate's parts as the editors name them, each with the fields it is made of.
export const PARTS: [string, (keyof Candidate)[]][] = [
  ["Range", ["start", "end"]],
  ["Segments", ["segments"]],
  ["Text Layers", ["text_layers"]],
  ["Shapes", ["shapes"]],
  ["Music", ["music"]],
  ["Overlays", ["overlays"]],
  ["Transitions", ["transitions"]],
  ["Hook", ["hook_text", "hook_kicker", "hook_start", "hook_secs"]],
  ["Style", ["preset_id", "style_overrides"]],
  ["Word Edits", ["word_edits"]],
  ["Cue Edits", ["cue_edits"]],
  ["Layout", ["layout", "framing", "aspect"]],
  ["Layout Overrides", ["layout_overrides"]],
  ["Source volume", ["source_volume"]],
  ["Color", ["grade"]],
  ["Adjustment Layers", ["adjustment_layers"]],
];

// Who made a save: an editor (one of SOURCES, or unknown) and, for an editor's, its tab.
export interface Edit {
  source: string;
  tab: string | null;
}

export const NO_EDIT: Edit = { source: UNKNOWN, tab: null };

export function editOf(source: string | null | undefined, tab: string | null | undefined): Edit {
  return { source: source && SOURCES.has(source) ? source : UNKNOWN, tab: tab || null };
}

// A Revision History entry as stored (revisions/<candidate id>.json): RevisionEntry and its Candidate.
export interface HistoryEntry extends RevisionEntry {
  candidate: Candidate;
}

// Whether two JSON values are equal, as the backend's dataclasses compare: field by field.
export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") {
    // A field left out of one and null in the other is the same unset value.
    return (a ?? null) === (b ?? null);
  }
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const other = b as unknown[];
    return a.length === other.length && a.every((value, i) => same(value, other[i]));
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) if (!same(left[key], right[key])) return false;
  return true;
}

// The parts `after` has changed from `before`, in the order of PARTS.
export function changedParts(before: Candidate, after: Candidate): string[] {
  return PARTS.filter(([, names]) => names.some((name) => !same(before[name], after[name]))).map(([part]) => part);
}

function union(first: string[], second: string[]): string[] {
  return PARTS.map(([part]) => part).filter((part) => first.includes(part) || second.includes(part));
}

// The Revision History (oldest first) once `edit` has saved `after` over `before`, which was saved
// by and at `beforeSaved`. A save from the editor and tab of the newest entry, soon after it, goes
// into it; any other starts an entry, and `before` is kept as one first if it isn't the newest.
export function recorded(
  history: HistoryEntry[],
  before: Candidate,
  after: Candidate,
  edit: Edit,
  beforeSaved: { edit: Edit; at: string | null },
  now: Date,
): HistoryEntry[] {
  const entries = [...history];
  const newest = entries.at(-1);
  const entry = (revision: number, at: string | null, by: Edit | { source: SavedBy; tab: string | null }, parts: string[], candidate: Candidate): HistoryEntry => ({
    revision,
    at,
    source: by.source as SavedBy,
    tab: by.tab,
    parts,
    candidate,
  });
  if (newest && newest.revision === before.revision) {
    const sameEditor = newest.source === edit.source && newest.tab === edit.tab;
    if (sameEditor && newest.at !== null && (now.getTime() - Date.parse(newest.at)) / 1000 < GROUP_SECS) {
      const since = entries.length > 1 ? entries[entries.length - 2].candidate : null;
      const parts = since ? changedParts(since, after) : union(newest.parts, changedParts(before, after));
      entries[entries.length - 1] = entry(after.revision, now.toISOString(), edit, parts, after);
      return entries.slice(-HISTORY_MAX);
    }
  } else {
    const first = before.revision === 1;
    const by = { source: (first ? ORIGINAL : beforeSaved.edit.source) as SavedBy, tab: first ? null : beforeSaved.edit.tab };
    entries.push(entry(before.revision, beforeSaved.at, by, [], before));
  }
  entries.push(entry(after.revision, now.toISOString(), edit, changedParts(before, after), after));
  return entries.slice(-HISTORY_MAX);
}
