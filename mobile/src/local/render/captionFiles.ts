// Caption files (backend/app/caption_files.py): a Render Plan's Cues as SRT or VTT subtitles. Each
// Cue is one subtitle cue, numbered in order, from its start to its end (to the millisecond) with its
// `plain` lines; a Cue moved at a Layout change (two entries, one key, the second from where the first
// ends) is one cue.

import type { Cue, CueKey } from "./plannerText.ts";
import { pyRound } from "./py.ts";

export type CaptionFormat = "srt" | "vtt";
export const CAPTION_FORMATS: CaptionFormat[] = ["srt", "vtt"];

// A Cue's entries touch when one ends within this of the next's start.
const TOUCHING_SECS = 0.001;

interface Subtitle {
  start: number;
  end: number;
  lines: string[];
  key: CueKey;
}

// The text of the caption file in `format` of a plan's `cues`.
export function captionFile(cues: Cue[], format: CaptionFormat): string {
  const blocks = subtitles(cues).map(
    (cue, i) =>
      `${i + 1}\n${time(cue.start, format)} --> ${time(cue.end, format)}\n` + cue.lines.map((line) => `${escaped(line, format)}\n`).join(""),
  );
  return [...(format === "vtt" ? ["WEBVTT\n"] : []), ...blocks].join("\n");
}

const sameKey = (a: CueKey, b: CueKey) => JSON.stringify(a) === JSON.stringify(b);

function subtitles(cues: Cue[]): Subtitle[] {
  const found: Subtitle[] = [];
  // sorted() is stable, as Array.prototype.sort is.
  for (const cue of [...cues].sort((a, b) => a.start - b.start)) {
    const lines = cue.plain.map((line) => pyStrip(line)).filter((line) => line);
    if (!lines.length) continue;
    const last = found.length ? found[found.length - 1] : null;
    if (last !== null && sameKey(last.key, cue.key) && Math.abs(cue.start - last.end) <= TOUCHING_SECS) {
      found[found.length - 1] = { start: last.start, end: cue.end, lines: last.lines, key: last.key };
    } else {
      found.push({ start: cue.start, end: cue.end, lines, key: cue.key });
    }
  }
  return found;
}

// str.strip(): Python's whitespace, which JavaScript's trim() mostly shares (both strip Unicode spaces).
const pyStrip = (text: string) => text.replace(/^[\s\x1c-\x1f\x85]+|[\s\x1c-\x1f\x85]+$/g, "");

function time(secs: number, format: CaptionFormat): string {
  let ms = Math.max(0, pyRound(secs * 1000));
  const hours = Math.floor(ms / 3_600_000);
  ms -= hours * 3_600_000;
  const minutes = Math.floor(ms / 60_000);
  ms -= minutes * 60_000;
  const seconds = Math.floor(ms / 1000);
  ms -= seconds * 1000;
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(hours)}:${two(minutes)}:${two(seconds)}${format === "srt" ? "," : "."}${String(ms).padStart(3, "0")}`;
}

function escaped(line: string, format: CaptionFormat): string {
  if (format === "srt") return line;
  return line.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export const SUBTITLE_TYPES: Record<CaptionFormat, string> = { srt: "application/x-subrip", vtt: "text/vtt" };
