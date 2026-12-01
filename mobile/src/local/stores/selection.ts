// Selection (backend/app/selection.py): a Transcript in, ranked Candidates out, steered by the Channel
// Profile and the Brief, with the backend's tuning (config.SelectionTuning) and steps:
//
// 1. The Transcript is cut into overlapping Windows, and the Score pass scores each of them, in
//    batches, with the Brief and the profile in short.
// 2. The best-scoring Windows form the shortlist.
// 3. The Detail pass reads the whole Transcript, the profile, the Brief and the few-shot examples, and
//    proposes clips from the shortlisted Windows.
// 4. Post-processing turns the proposals into Candidates (see `candidatesOf`).
//
// Also here: the Score answers kept while the stage runs (pipeline._KeptScores), the wait for a used-up
// quota (Pipeline._wait_for_gemini) and keeping the owner's review work (review.keep_reviewed). Pure,
// with no runtime imports but its sibling pure modules, so that the unit tests run it under node.
//
// Left out: audio-signal mode (off on the phone, see llm.ts).

import type { Candidate, QuotaWait, Transcript, Word } from "@/shared/api";

import { manualCandidate, pyRound, ranked } from "./candidates.ts";
import {
  detailPrompt,
  formatG,
  PROMPT_VERSION,
  promptVersion,
  scorePrompt,
  splitWords,
  timestamp,
  type ChannelProfile,
  type Example,
  type ScoredWindow,
  type Window,
} from "./prompts.ts";
import {
  Overloaded,
  parseTime,
  QuotaExceeded,
  TransientLlmError,
  type ClipProposal,
  type Llm,
  type LlmChoice,
  type LlmRequest,
  type ScoreResponse,
} from "./llm.ts";

// config.SelectionTuning, as the backend has it (see there for what each number does).
export const SELECTION = {
  window_min_secs: 90,
  window_factor: 1.5,
  window_overlap_secs: 30,
  score_batch_size: 8,
  score_temperature: 0.2,
  min_candidates: 3,
  minutes_per_candidate: 9,
  spare_clips: 2,
  shortlist_factor: 2,
  shortlist_max_overlap: 0.5,
  profile_summary_chars: 200,
  detail_temperature: 0.9,
  snap_search_secs: 1.5,
  lead_in_secs: 0.35,
  tail_secs: 0.45,
  quote_search_secs: 20,
  quote_max_words: 10,
  quote_min_match: 0.7,
  sentence_pause_secs: 0.3,
  fragment_secs: 2.5,
  complete_secs: 4,
  line_max_secs: 12,
  adjacent_secs: 5,
  topic_overlap: 0.5,
  duration_fix_secs: 15,
  llm_attempts: 5,
  llm_retry_secs: 2,
};
export type SelectionTuning = typeof SELECTION;

// config.QuotaTuning's waits (the request interval is the provider's, llm.requestInterval).
export const QUOTA = {
  wait_secs: 60,
  max_wait_secs: 15 * 60,
  retry_margin_secs: 2,
  give_up_secs: 24 * 3600,
};
export type QuotaTuning = typeof QUOTA;

// Called with a status line, and the percent done when it has moved.
export type Progress = (message: string, percent?: number) => void;

// A run of Selection, as selection.json keeps it with the Job: every Window's score, the shortlist,
// and the Detail pass's proposals as they came, before post-processing.
export interface Selection {
  prompt_version: string;
  target_count: number;
  examples: Example[];
  windows: ScoredWindow[];
  shortlist: string[];
  proposals: ClipProposal[];
  candidates: Candidate[];
  llm: LlmChoice | null;
  audio_signal: boolean;
  audio_windows: string[];
}

export interface SelectOptions {
  duration: number;
  minSecs: number;
  maxSecs: number;
  profile: ChannelProfile;
  brief: string | null;
  examples?: readonly Example[];
  progress?: Progress;
  // Waits out the pause before a retry (the Pipeline's ends early when the Job is stopped).
  sleep: (secs: number) => Promise<void>;
  // A new Candidate's id (uuid4().hex[:8]).
  newId: () => string;
}

// Ranked Candidates of minSecs to maxSecs from the Transcript of a `duration`-second Source.
export async function select(llm: Llm, tuning: SelectionTuning, transcript: Transcript, options: SelectOptions): Promise<Selection> {
  const { duration, minSecs, maxSecs, profile, brief, sleep, newId } = options;
  const examples = options.examples ?? [];
  const progress = options.progress ?? (() => undefined);
  const length = Math.max(tuning.window_min_secs, tuning.window_factor * maxSecs);
  const windows = windowsOf(transcript.words, length, tuning.window_overlap_secs);
  const batches = batchesOf(windows, tuning.score_batch_size);
  const steps = batches.length + 1;
  const scored: ScoredWindow[] = [];
  for (const [i, batch] of batches.entries()) {
    progress(`Scoring ${windows.length} Windows (request ${i + 1} of ${batches.length})`, (100 * i) / steps);
    const prompt = scorePrompt(batch, transcript.language, duration, minSecs, maxSecs, profile, brief, tuning.profile_summary_chars);
    const response = await retrying((request) => llm.score(request), { prompt, temperature: tuning.score_temperature }, tuning, progress, sleep);
    scored.push(...scoresOf(batch, response));
  }

  const count = targetCount(duration, tuning);
  const shortlist = shortlistOf(scored, pyRound(tuning.shortlist_factor * count), tuning.shortlist_max_overlap);
  const cutter = new Cutter(transcript, duration, tuning);
  let proposals: ClipProposal[] = [];
  if (shortlist.length) {
    const lines = detailLines(cutter);
    progress(`Choosing ${count} Candidates from ${shortlist.length} shortlisted Windows`, (100 * batches.length) / steps);
    const prompt = detailPrompt(lines, transcript.language, shortlist, count, tuning.spare_clips, duration, minSecs, maxSecs, profile, brief, examples);
    proposals = (await retrying((request) => llm.detail(request), { prompt, temperature: tuning.detail_temperature }, tuning, progress, sleep)).clips;
  }

  const candidates = candidatesOf(proposals, cutter, scored, count, minSecs, maxSecs, newId);
  return {
    prompt_version: promptVersion(false),
    target_count: count,
    examples: [...examples],
    windows: scored,
    shortlist: shortlist.map((w) => w.id),
    proposals,
    candidates,
    llm: null,
    audio_signal: false,
    audio_windows: [],
  };
}

// The owner's range start..end (a review edit, or a manual Candidate) cut on Word boundaries the way
// Selection cuts its Candidates: the Words it covers, with the lead-in and tail (`Cutter.edges`). Null
// when it covers no Word. It covers each Word that ends after `start` and starts before `end`, so a
// Candidate's own edges sent back unchanged stay where they were. Unlike a proposal's, the owner's
// edges aren't moved to whole sentences nor fitted to the duration range.
export function snap(transcript: Transcript, duration: number, tuning: SelectionTuning, start: number, end: number): [number, number] | null {
  const cutter = new Cutter(transcript, duration, tuning);
  const first = bisectRight(cutter.ends, start);
  const last = bisectLeft(cutter.starts, end) - 1;
  if (first > last) return null;
  const [from, to] = cutter.edges(first, last);
  return [pyRound(from, 3), pyRound(to, 3)];
}

// The Detail prompt's lines: each sentence's start and its Words' text.
export const detailLines = (cutter: Cutter): [number, string][] =>
  cutter.lineWords.map(([first, last]) => [
    cutter.starts[first],
    cutter.words
      .slice(first, last + 1)
      .map((w) => w.text)
      .join(" "),
  ]);

export const targetCount = (duration: number, tuning: SelectionTuning): number =>
  Math.max(tuning.min_candidates, Math.floor(duration / 60 / tuning.minutes_per_candidate + 0.5));

// ---- bisect, as CPython's (so that the same lists give the same indexes) ----

export function bisectLeft(a: readonly number[], x: number, lo = 0, hi = a.length): number {
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (a[mid] < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function bisectRight(a: readonly number[], x: number, lo = 0, hi = a.length): number {
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (x < a[mid]) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

// Windows of at most `length` seconds of whole Words, each starting at the first Word that starts at
// least `overlap` before the previous one ends. The last Window reaches back a full `length` from the
// Transcript's end instead of being a short leftover.
export function windowsOf(words: readonly Word[], length: number, overlap: number): Window[] {
  const starts = words.map((w) => w.start);
  const ends = words.map((w) => w.end);
  const windows: Window[] = [];
  let first = 0;
  while (first < words.length) {
    const last = Math.max(first, bisectRight(ends, starts[first] + length) - 1);
    const text = words
      .slice(first, last + 1)
      .map((w) => w.text)
      .join(" ");
    windows.push({
      id: `w${String(windows.length + 1).padStart(3, "0")}`,
      start: starts[first],
      end: ends[last],
      text,
    });
    if (last === words.length - 1) break;
    let following = Math.min(bisectLeft(starts, ends[last] - overlap, first + 1), last + 1);
    if (ends[ends.length - 1] - starts[following] <= length) {
      following = Math.max(first + 1, bisectLeft(starts, ends[ends.length - 1] - length));
    }
    first = following;
  }
  return windows;
}

// Near-equal batches of at most `size`: 9 Windows go 5 + 4, not 8 + 1, so that no Window is scored
// alone, against nothing.
export function batchesOf<T>(windows: readonly T[], size: number): T[][] {
  const count = Math.ceil(windows.length / size);
  const n = windows.length;
  return Array.from({ length: count }, (_, i) => windows.slice(Math.floor((i * n) / count), Math.floor(((i + 1) * n) / count)));
}

export function scoresOf(batch: readonly Window[], response: ScoreResponse): ScoredWindow[] {
  const answers = new Map<string, ScoreResponse["windows"][number]>();
  for (const answer of response.windows) if (!answers.has(answer.id)) answers.set(answer.id, answer);
  const missing = batch.filter((w) => !answers.has(w.id)).map((w) => w.id);
  if (missing.length) console.warn(`The Score pass left out Windows ${missing.join(", ")}`);
  return batch.map((w) => {
    const answer = answers.get(w.id);
    return {
      id: w.id,
      start: w.start,
      end: w.end,
      score: answer ? answer.score : null,
      reason: answer ? answer.reason : null,
    };
  });
}

const rank = (w: ScoredWindow) => (w.score === null ? -1 : w.score);

// Best-scored first, ties to the earlier (a stable sort, as Python's reverse sort is).
const bestFirst = (windows: readonly ScoredWindow[]) => [...windows].sort((a, b) => rank(b) - rank(a));

// The `size` best-scoring Windows (ties to the earlier), in Transcript order. A Window that overlaps
// one already picked by more than `maxOverlap` of the shorter one's length is skipped.
export function shortlistOf(windows: readonly ScoredWindow[], size: number, maxOverlap: number): ScoredWindow[] {
  const picked: ScoredWindow[] = [];
  for (const window of bestFirst(windows)) {
    if (picked.length === size) break;
    const apart = picked.every(
      (other) =>
        Math.min(window.end, other.end) - Math.max(window.start, other.start) <= maxOverlap * Math.min(window.end - window.start, other.end - other.start),
    );
    if (apart) picked.push(window);
  }
  return picked.sort((a, b) => a.start - b.start);
}

// `call(request)`, retrying transient errors with exponential backoff. An overload that outlasts the
// retries is thrown as it came, for the Job to wait out.
export async function retrying<R>(
  call: (request: LlmRequest) => Promise<R>,
  request: LlmRequest,
  tuning: SelectionTuning,
  progress: Progress,
  sleep: (secs: number) => Promise<void>,
): Promise<R> {
  let attempt = 1;
  let delay = tuning.llm_retry_secs;
  for (;;) {
    try {
      return await call(request);
    } catch (error) {
      if (!(error instanceof TransientLlmError)) throw error;
      if (attempt === tuning.llm_attempts) {
        if (error instanceof Overloaded) throw error;
        throw new TransientLlmError(`Gave up after ${attempt} attempts: ${error.message}`);
      }
      console.warn(`Retrying in ${formatG(delay)} s: ${error.message}`);
      progress(`Retrying in ${formatG(delay)} s: ${error.message}`);
      await sleep(delay);
      attempt += 1;
      delay *= 2;
    }
  }
}

// ---- Post-processing ----

interface Clip {
  proposal: ClipProposal;
  // Indexes of its first and last Words.
  first: number;
  last: number;
}

// The proposals, made into Candidates in these steps (selection._candidates):
//
// 1. Snap: each proposal becomes a run of whole Words. Its edges are the Words its times mean, unless
//    its quoted opening and closing words are found near those. Then they are moved to whole
//    sentences. One with no Words between its edges is dropped, and so is one that can't be fitted to
//    the duration range even with no neighbours.
// 2. Overlaps: best first (predicted score, then hook strength, then the earlier), a proposal that
//    shares a Word with a better one is dropped.
// 3. Diversity: best first again, a proposal less than adjacent_secs from a better one, or whose topic
//    is close to a better one's, is dropped.
// 4. Duration range: see `Cutter.fit`. Best first again; a fitted clip never grows into a neighbour.
// 5. Target count: only the best `count` are kept.
// 6. Rank: by predicted score, as in step 2. Each Candidate gets a new id.
export function candidatesOf(
  proposals: readonly ClipProposal[],
  cutter: Cutter,
  windows: readonly ScoredWindow[],
  count: number,
  minSecs: number,
  maxSecs: number,
  newId: () => string,
): Candidate[] {
  const clips: Clip[] = [];
  for (const proposal of proposals) {
    // The quotes are looked for near the Words the times mean: an end label can sit after a long silence.
    const start = parseTime(proposal.start);
    const end = parseTime(proposal.end);
    let first = cutter.firstWord(start);
    let last = cutter.lastWord(end);
    const opening = cutter.opening(proposal.opening_words, first === null ? start : cutter.starts[first]);
    const closing = cutter.closing(proposal.closing_words, last === null ? end : cutter.ends[last]);
    const quotedStart = opening !== null;
    const quotedEnd = closing !== null;
    if (quotedStart) first = opening;
    if (quotedEnd) last = closing;
    if (first === null || last === null || last < first) {
      console.info(`Dropped the clip at ${proposal.start}–${proposal.end}: no Words between its edges`);
      continue;
    }
    [first, last] = cutter.sentences(first, last, quotedStart, quotedEnd);
    if (cutter.fit(first, last, -1, cutter.words.length, minSecs, maxSecs) === null) {
      console.info(`Dropped the clip at ${proposal.start}–${proposal.end}: too far outside ${formatG(minSecs)}–${formatG(maxSecs)} s`);
      continue;
    }
    clips.push({ proposal, first, last });
  }
  clips.sort((a, b) => b.proposal.predicted_score - a.proposal.predicted_score || b.proposal.hook_strength - a.proposal.hook_strength || a.first - b.first);

  const apart: Clip[] = [];
  for (const clip of clips) {
    if (apart.some((other) => clip.first <= other.last && other.first <= clip.last)) {
      console.info(`Dropped the clip at ${clip.proposal.start}–${clip.proposal.end}: it overlaps a better one`);
    } else apart.push(clip);
  }

  const distinct: Clip[] = [];
  const tuning = cutter.tuning;
  for (const clip of apart) {
    const where = `${clip.proposal.start}–${clip.proposal.end}`;
    if (distinct.some((other) => cutter.gap(clip, other) < tuning.adjacent_secs)) {
      console.info(`Dropped the clip at ${where}: it runs on from a better one`);
    } else if (distinct.some((other) => sameTopic(clip.proposal.topic, other.proposal.topic, tuning.topic_overlap))) {
      console.info(`Dropped the clip at ${where}: a better one has its topic`);
    } else distinct.push(clip);
  }

  const fitted: [Clip, number, number][] = [];
  for (const [i, clip] of distinct.entries()) {
    const neighbours = [...fitted.map(([other]) => other), ...distinct.slice(i + 1)];
    const lo = Math.max(-1, ...neighbours.filter((other) => other.last < clip.first).map((other) => other.last));
    const hi = Math.min(cutter.words.length, ...neighbours.filter((other) => other.first > clip.last).map((other) => other.first));
    const fit = cutter.fit(clip.first, clip.last, lo, hi, minSecs, maxSecs);
    if (fit) {
      const [first, last, start, end] = fit;
      fitted.push([{ proposal: clip.proposal, first, last }, start, end]);
    } else {
      console.info(`Dropped the clip at ${clip.proposal.start}–${clip.proposal.end}: too far outside ${formatG(minSecs)}–${formatG(maxSecs)} s`);
    }
  }

  const scores = new Map(windows.map((w) => [w.id, w.score]));
  return fitted.slice(0, count).map(([clip, start, end]) => candidateOf(clip.proposal, start, end, scores.get(clip.proposal.window_id) ?? null, newId()));
}

// Python's \w+: runs of letters, digits and underscores, in any script.
const TOKEN = /[\p{L}\p{N}_]+/gu;
const SENTENCE_END = [".", "?", "!", "…"];
const QUOTES = /["'”’»)]+$/u;

// Lowercase words without punctuation, for comparing quotes with Words: "main -main," and
// "main-main" both give ["main", "main"].
export const tokens = (text: string): string[] => text.toLowerCase().match(TOKEN) ?? [];

const points = (text: string) => [...text];

// Whether two topics share at least `overlap` of their words (Jaccard) of 4 letters or more.
export function sameTopic(topic: string, other: string, overlap: number): boolean {
  const [words, others] = [topic, other].map((text) => new Set(tokens(text).filter((t) => points(t).length >= 4)));
  if (!words.size || !others.size) return false;
  const shared = [...words].filter((word) => others.has(word)).length;
  return shared / new Set([...words, ...others]).size >= overlap;
}

// `text` cut to its whole words that fit in `limit` characters (or to `limit` characters, if even its
// first word is longer). An Emphasis cut in two loses its opening asterisk, so that no unpaired one is shown.
export function cut(text: string, limit: number): string {
  let kept = "";
  for (const word of splitWords(text)) {
    const longer = kept ? `${kept} ${word}` : word;
    if (points(longer).length > limit) {
      kept = kept || points(word).slice(0, limit).join("");
      break;
    }
    kept = longer;
  }
  if ((kept.match(/\*/g) ?? []).length % 2) {
    const at = kept.lastIndexOf("*");
    kept = splitWords(kept.slice(0, at) + kept.slice(at + 1)).join(" ");
  }
  return kept;
}

// Emoji (Unicode's Extended_Pictographic, but for ©, ® and ™) and what joins and varies them (emoji.py).
// prettier-ignore
const EMOJI: [number, number][] = [
  [0x203c, 0x203c], [0x2049, 0x2049], [0x2139, 0x2139], [0x2194, 0x2199], [0x21a9, 0x21aa], [0x231a, 0x231b],
  [0x2328, 0x2328], [0x2388, 0x2388], [0x23cf, 0x23cf], [0x23e9, 0x23f3], [0x23f8, 0x23fa], [0x24c2, 0x24c2],
  [0x25aa, 0x25ab], [0x25b6, 0x25b6], [0x25c0, 0x25c0], [0x25fb, 0x25fe], [0x2600, 0x27bf], [0x2934, 0x2935],
  [0x2b00, 0x2bff], [0x3030, 0x3030], [0x303d, 0x303d], [0x3297, 0x3297], [0x3299, 0x3299], [0x1f000, 0x1faff],
  [0x1fc00, 0x1fffd], [0xfe00, 0xfe0f], [0x200d, 0x200d], [0x20e3, 0x20e3], [0xe0020, 0xe007f],
];

const isEmoji = (char: string) => {
  const code = char.codePointAt(0)!;
  return EMOJI.some(([low, high]) => low <= code && code <= high);
};

// `text` with its emoji left out and its whitespace collapsed (planner.without_emoji).
export const withoutEmoji = (text: string): string =>
  splitWords(
    points(text)
      .filter((char) => !isEmoji(char))
      .join(""),
  ).join(" ");

// The words of `text`, in lower case, without punctuation or Emphasis marks.
const wordSet = (text: string) => new Set(tokens(text));

// Moods and cheers the AI offers as a Kicker though they say nothing of the clip.
export const MOOD_KICKERS = new Set(["semangat", "motivasi", "keren", "inspirasi", "wow", "viral", "mantap"]);
const HOOK_MAX_CHARS = 200;
const KICKER_MAX_CHARS = 24;

const subset = (words: Set<string>, of: Set<string>) => [...words].every((word) => of.has(word));

// The AI's Kicker as kept: cut to KICKER_MAX_CHARS, and "" when every word of it is in the hook (it
// would only say the hook twice) or it is only a mood.
export function kicker(text: string, hook: string): string {
  const kept = cut(withoutEmoji(text), KICKER_MAX_CHARS);
  const words = wordSet(kept);
  return subset(words, wordSet(hook)) || subset(words, MOOD_KICKERS) ? "" : kept;
}

// The AI's hook as kept: without emoji, cut to HOOK_MAX_CHARS, and without its Emphasis when that
// covers every word (it then stands out from nothing).
export function hook(text: string): string {
  const kept = cut(withoutEmoji(text), HOOK_MAX_CHARS);
  // Runs pair asterisks from the left, as the planner does.
  const outside = kept.replace(/\*[^*]*\*/g, "");
  return /[\p{L}\p{N}_]/u.test(outside) ? kept : splitWords(kept.replace(/\*/g, "")).join(" ");
}

// A proposal as an AI Candidate of `start`..`end`, with every other field at its default.
export function candidateOf(proposal: ClipProposal, start: number, end: number, windowScore: number | null, id: string): Candidate {
  const hookText = hook(proposal.viral_hook_text);
  const hashtags = proposal.hashtags.filter((tag) => tag.replace(/^[# ]+|[# ]+$/g, "")).map((tag) => "#" + tag.trim().replace(/^#+/, "").replace(/ /g, ""));
  return {
    ...manualCandidate(id, pyRound(start, 3), pyRound(end, 3)),
    predicted_score: proposal.predicted_score,
    hook_strength: proposal.hook_strength,
    emotion: proposal.emotion.trim(),
    reason: proposal.reason.trim(),
    retention_notes: proposal.retention_notes.trim(),
    hook_text: hookText,
    title: proposal.title.trim(),
    descriptions: {
      tiktok: proposal.tiktok_description.trim(),
      instagram: proposal.instagram_description.trim(),
      shorts: proposal.shorts_description.trim(),
    },
    hashtags: [...new Set(hashtags)],
    window_id: proposal.window_id,
    window_score: windowScore,
    origin: "ai",
    hook_kicker: kicker(proposal.hook_kicker, hookText),
  };
}

// difflib.SequenceMatcher(None, a, b, autojunk=False).ratio() of two lists of tokens.
export function matchRatio(a: readonly string[], b: readonly string[]): number {
  const total = a.length + b.length;
  if (!total) return 1;
  const b2j = new Map<string, number[]>();
  b.forEach((token, j) => {
    const at = b2j.get(token);
    if (at) at.push(j);
    else b2j.set(token, [j]);
  });
  const longest = (alo: number, ahi: number, blo: number, bhi: number): [number, number, number] => {
    let [besti, bestj, bestsize] = [alo, blo, 0];
    let j2len = new Map<number, number>();
    for (let i = alo; i < ahi; i++) {
      const next = new Map<number, number>();
      for (const j of b2j.get(a[i]) ?? []) {
        if (j < blo) continue;
        if (j >= bhi) break;
        const k = (j2len.get(j - 1) ?? 0) + 1;
        next.set(j, k);
        if (k > bestsize) [besti, bestj, bestsize] = [i - k + 1, j - k + 1, k];
      }
      j2len = next;
    }
    return [besti, bestj, bestsize];
  };
  let matches = 0;
  const queue: [number, number, number, number][] = [[0, a.length, 0, b.length]];
  while (queue.length) {
    const [alo, ahi, blo, bhi] = queue.pop()!;
    const [i, j, k] = longest(alo, ahi, blo, bhi);
    if (!k) continue;
    matches += k;
    if (alo < i && blo < j) queue.push([alo, i, blo, j]);
    if (i + k < ahi && j + k < bhi) queue.push([i + k, ahi, j + k, bhi]);
  }
  return (2 * matches) / total;
}

// Cuts on Word boundaries: which Words a proposed time means, and where a run of Words begins and ends.
export class Cutter {
  readonly words: readonly Word[];
  readonly duration: number;
  readonly tuning: SelectionTuning;
  readonly starts: number[];
  readonly ends: number[];
  private readonly tokens: string[][];
  readonly lineWords: [number, number][];
  // The first Word of the first line shown with each label in the Detail prompt.
  private readonly lines = new Map<string, number>();

  constructor(transcript: Transcript, duration: number, tuning: SelectionTuning) {
    this.words = transcript.words;
    this.duration = duration;
    this.tuning = tuning;
    this.starts = this.words.map((w) => w.start);
    this.ends = this.words.map((w) => w.end);
    this.tokens = this.words.map((w) => tokens(w.text));
    const segmentStarts = new Set(transcript.segments.map((segment) => bisectRight(this.ends, segment.start)));
    this.lineWords = this.linesOf(segmentStarts);
    for (const [first] of this.lineWords) {
      const label = timestamp(this.starts[first]);
      if (!this.lines.has(label)) this.lines.set(label, first);
    }
  }

  // The Detail prompt's lines, as (first, last) Word indexes: one per sentence, since a Segment often
  // starts in mid-sentence and the model tends to open a clip where a line does. A sentence still going
  // after line_max_secs, and a transcript with no sentence ends, break at the next Segment's start.
  private linesOf(segmentStarts: Set<number>): [number, number][] {
    const lines: [number, number][] = [];
    let first = 0;
    for (let i = 1; i < this.words.length; i++) {
      if (this.startsSentence(i) || (segmentStarts.has(i) && this.starts[i] - this.starts[first] >= this.tuning.line_max_secs)) {
        lines.push([first, i - 1]);
        first = i;
      }
    }
    if (this.words.length) lines.push([first, this.words.length - 1]);
    return lines;
  }

  // The Word a proposed start means: the first Word of the line with that label, else the Word starting
  // nearest it within the search range, else the first Word starting after it.
  firstWord(start: number): number | null {
    const line = this.line(start);
    if (line !== null) return line < this.words.length ? line : null;
    const nearest = this.nearest(this.starts, start);
    if (nearest !== null) return nearest;
    const after = bisectLeft(this.starts, start);
    return after < this.words.length ? after : null;
  }

  // The Word a proposed end means: the Word before the line with that label (the Detail prompt asks
  // for the label of the first line after the clip), else the Word ending nearest it within the search
  // range, else the last Word ending before it.
  lastWord(end: number): number | null {
    const line = this.line(end);
    if (line !== null) return line > 0 ? line - 1 : null;
    const nearest = this.nearest(this.ends, end);
    if (nearest !== null) return nearest;
    const before = bisectRight(this.ends, end) - 1;
    return before >= 0 ? before : null;
  }

  // The first Word of the quote's best match among the Words starting within quote_search_secs of
  // `near`: the best-matching, then the nearest. Null when nothing matches well enough.
  opening(quote: string, near: number): number | null {
    const quoted = tokens(quote).slice(0, this.tuning.quote_max_words);
    if (!quoted.length) return null;
    const lo = bisectLeft(this.starts, near - this.tuning.quote_search_secs);
    const hi = bisectRight(this.starts, near + this.tuning.quote_search_secs);
    const matches: [number, number, number][] = [];
    for (let i = lo; i < hi; i++) matches.push([matchRatio(quoted, this.tokensFrom(i, quoted.length)), -Math.abs(this.starts[i] - near), i]);
    return this.best(matches);
  }

  // The last Word of the quote's best match among the Words ending within quote_search_secs of `near`.
  closing(quote: string, near: number): number | null {
    const quoted = tokens(quote).slice(-this.tuning.quote_max_words);
    if (!quoted.length) return null;
    const lo = bisectLeft(this.ends, near - this.tuning.quote_search_secs);
    const hi = bisectRight(this.ends, near + this.tuning.quote_search_secs);
    const matches: [number, number, number][] = [];
    for (let i = lo; i < hi; i++) matches.push([matchRatio(quoted, this.tokensUntil(i, quoted.length)), -Math.abs(this.ends[i] - near), i]);
    return this.best(matches);
  }

  // The run first..last moved to whole sentences: a start in mid-sentence moves to the next sentence if
  // that starts within fragment_secs, and an end in mid-sentence moves to its sentence's end if that is
  // within complete_secs. An edge placed by a quote only moves for punctuation. Where no sentence edge
  // is near, the edges stay.
  sentences(first: number, last: number, quotedStart: boolean, quotedEnd: boolean): [number, number] {
    let start = first;
    while (!this.startsSentence(start, !quotedStart) && start < last) {
      start += 1;
      if (this.starts[start] - this.starts[first] > this.tuning.fragment_secs) {
        start = first;
        break;
      }
    }
    if (start === last && !this.startsSentence(start, !quotedStart)) start = first;
    let end = last;
    while (!this.endsSentence(end, !quotedEnd)) {
      end += 1;
      if (this.ends[end] - this.ends[last] > this.tuning.complete_secs) {
        end = last;
        break;
      }
    }
    return [start, end];
  }

  // Whether Word `i` starts a sentence: it is the first, the Word before ends in . ? ! or …, or (with
  // `pauses`) a silence of sentence_pause_secs comes before it.
  startsSentence(i: number, pauses = true): boolean {
    if (i === 0) return true;
    const before = this.words[i - 1].text.replace(QUOTES, "");
    return SENTENCE_END.some((end) => before.endsWith(end)) || (pauses && this.starts[i] - this.ends[i - 1] >= this.tuning.sentence_pause_secs);
  }

  endsSentence(i: number, pauses = true): boolean {
    return i === this.words.length - 1 || this.startsSentence(i + 1, pauses);
  }

  // The time between two clips that don't overlap.
  gap(clip: Clip, other: Clip): number {
    if (clip.first > other.last) return this.starts[clip.first] - this.ends[other.last];
    return this.starts[other.first] - this.ends[clip.last];
  }

  // Where the run of Words first..last is cut: a lead-in before the first Word and a tail after the
  // last, each cut short where it would reach into the Word before or after, and kept within the Source.
  edges(first: number, last: number): [number, number] {
    const words = this.words;
    const before = first > 0 ? words[first - 1].end : 0;
    const after = last + 1 < words.length ? words[last + 1].start : this.duration;
    const start = Math.max(0, Math.min(words[first].start, Math.max(words[first].start - this.tuning.lead_in_secs, before)));
    const end = Math.min(this.duration, Math.max(words[last].end, Math.min(words[last].end + this.tuning.tail_secs, after)));
    return [start, end];
  }

  // Fit the run of Words first..last to minSecs..maxSecs, using only the Words between `lo` and `hi`
  // (exclusive), and return its Words and edges. Too long: Words come off the end back to the last
  // sentence end that leaves it at least minSecs long, if there is one. Too short: Words are added after
  // the end, then before the start. Null when that can't reach the range, or would move the edges by
  // more than duration_fix_secs in all.
  fit(first: number, last: number, lo: number, hi: number, minSecs: number, maxSecs: number): [number, number, number, number] | null {
    const [start, end] = this.edges(first, last);
    let newFirst = first;
    let newLast = last;
    if (end - start > maxSecs) {
      while (newLast > newFirst && this.words[newLast].end - start > maxSecs) newLast -= 1;
      let sentence = newLast;
      while (sentence > newFirst && !this.endsSentence(sentence)) sentence -= 1;
      if (this.endsSentence(sentence) && this.length(newFirst, sentence) >= minSecs) newLast = sentence;
    } else if (end - start < minSecs) {
      while (newLast + 1 < hi && this.length(newFirst, newLast) < minSecs) newLast += 1;
      while (newFirst - 1 > lo && this.length(newFirst, newLast) < minSecs) newFirst -= 1;
    }
    const [newStart, edge] = this.edges(newFirst, newLast);
    const newEnd = Math.min(edge, newStart + maxSecs);
    const moved = Math.abs(newStart - start) + Math.abs(newEnd - end);
    if (newEnd < this.words[newLast].end || newEnd - newStart < minSecs || moved > this.tuning.duration_fix_secs) return null;
    return [newFirst, newLast, newStart, newEnd];
  }

  // The first `count` tokens of the Words from `first` on.
  private tokensFrom(first: number, count: number): string[] {
    const found: string[] = [];
    for (let i = first; i < this.words.length && found.length < count; i++) found.push(...this.tokens[i]);
    return found.slice(0, count);
  }

  // The last `count` tokens of the Words up to `last`.
  private tokensUntil(last: number, count: number): string[] {
    let found: string[] = [];
    for (let i = last; i >= 0 && found.length < count; i--) found = [...this.tokens[i], ...found];
    return found.slice(-count);
  }

  // The best of (match, -distance, index), compared as Python compares tuples.
  private best(matches: [number, number, number][]): number | null {
    let best: [number, number, number] | null = null;
    for (const match of matches) {
      if (best === null || match[0] > best[0] || (match[0] === best[0] && (match[1] > best[1] || (match[1] === best[1] && match[2] > best[2])))) {
        best = match;
      }
    }
    return best && best[0] >= this.tuning.quote_min_match ? best[2] : null;
  }

  private length(first: number, last: number): number {
    const [start, end] = this.edges(first, last);
    return end - start;
  }

  private line(time: number): number | null {
    return Number.isInteger(time) ? (this.lines.get(timestamp(time)) ?? null) : null;
  }

  private nearest(times: number[], time: number): number | null {
    const lo = bisectLeft(times, time - this.tuning.snap_search_secs);
    const hi = bisectRight(times, time + this.tuning.snap_search_secs);
    let nearest: number | null = null;
    for (let i = lo; i < hi; i++) if (nearest === null || Math.abs(times[i] - time) < Math.abs(times[nearest] - time)) nearest = i;
    return nearest;
  }
}

// ---- The Score answers kept while the stage runs (pipeline._KeptScores) ----

// json.dumps's spelling of a value (its default separators, non-ASCII escaped, numbers as floats), for
// the keys the Score answers are kept under, so that they are the backend's.
export function pyJson(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string") return JSON.stringify(value).replace(/[^\x20-\x7e]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
  if (typeof value === "number") return pyFloat(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  if (Array.isArray(value)) return `[${value.map(pyJson).join(", ")}]`;
  return `{${Object.entries(value as Record<string, unknown>)
    .map(([key, each]) => `${pyJson(key)}: ${pyJson(each)}`)
    .join(", ")}}`;
}

// repr() of a float (its shortest round-trip digits, as JavaScript's), the way json.dumps writes one.
function pyFloat(value: number): string {
  const text = String(value);
  const exponent = /^(-?[\d.]+)e([+-])(\d+)$/.exec(text);
  if (exponent) return `${exponent[1]}e${exponent[2]}${exponent[3].padStart(2, "0")}`;
  return text.includes(".") ? text : `${text}.0`;
}

// The key a Score answer is kept under: a hash of all that shaped it (the prompt version, the LLM, the
// temperature and the prompt, which holds the Windows, the language, the duration range, the profile
// summary and the Brief), so that a change to any of them asks again.
export const scoresKey = (choice: LlmChoice, request: LlmRequest, sha256: (text: string) => Promise<string>): Promise<string> =>
  sha256(
    pyJson([
      PROMPT_VERSION,
      {
        provider: choice.provider,
        model: choice.model,
        thinking: choice.thinking,
      },
      request.temperature,
      request.prompt,
    ]),
  );

export interface ScoreKeeper {
  load(): Record<string, ScoreResponse>;
  save(answers: Record<string, ScoreResponse>): void;
}

// The LLM, with each Score answer kept (in the Job's scores.json) as it comes in, so that a run resumed
// after a quota wait or an error doesn't send the batches it already has again. `check` is called
// before each request is sent, and throws to stop the Job.
export function keptScores(
  llm: Llm,
  keeper: ScoreKeeper,
  choice: LlmChoice,
  sha256: (text: string) => Promise<string>,
  check: () => void = () => undefined,
): Llm {
  const answers = keeper.load();
  return {
    async score(request) {
      const key = await scoresKey(choice, request, sha256);
      let answer = answers[key];
      if (answer === undefined) {
        check();
        answer = answers[key] = await llm.score(request);
        keeper.save(answers);
      }
      return answer;
    },
    async detail(request) {
      check();
      return llm.detail(request);
    },
  };
}

// ---- Waiting for the LLM (Pipeline._wait_for_gemini) ----

// A duration such as "45 s", "15 min" or "24 h".
export function durationText(seconds: number): string {
  const g3 = (value: number) => String(Number(value.toPrecision(3)));
  if (seconds < 60) return `${g3(seconds)} s`;
  if (seconds < 3600) return `${g3(seconds / 60)} min`;
  return `${g3(seconds / 3600)} h`;
}

const clock = (at: Date) => [at.getHours(), at.getMinutes(), at.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");

// How a Job waits as the LLM's quota is used up or it stays busy: for the wait the quota error
// suggests, else for one that doubles with each such error in a row; or an error once they have gone
// on for too long. A run of errors starts over when a Score batch was answered since the last one.
// `scored` is how many Score answers are kept now.
export function quotaWait(
  previous: QuotaWait | null,
  scored: number,
  error: QuotaExceeded | Overloaded,
  name: string,
  now: Date,
  tuning: QuotaTuning = QUOTA,
): { error: string } | { quota: QuotaWait; message: string } {
  const fresh = previous === null || scored > previous.scored;
  const since = fresh ? now : new Date(previous.since);
  const errors = fresh ? 0 : previous.errors;
  if ((now.getTime() - since.getTime()) / 1000 >= tuning.give_up_secs) {
    console.warn(`Gave up waiting for ${name} after ${errors + 1} errors`);
    const what = error instanceof QuotaExceeded ? `${name}'s quota` : name;
    return {
      error: `Gave up after waiting ${durationText(tuning.give_up_secs)} for ${what}. ${error.message}`,
    };
  }
  const delay =
    error instanceof QuotaExceeded && error.retryAfter !== null
      ? error.retryAfter + tuning.retry_margin_secs
      : Math.min(tuning.max_wait_secs, tuning.wait_secs * 2 ** errors);
  const retryAt = new Date(now.getTime() + delay * 1000);
  return {
    quota: {
      since: since.toISOString(),
      errors: errors + 1,
      retry_at: retryAt.toISOString(),
      scored,
    },
    message: `Trying again at ${clock(retryAt)} (in ${durationText(delay)}). ${error.message}`,
  };
}

// ---- The owner's review work (review.keep_reviewed) ----

// Whether a Candidate holds the owner's review work, which a new run of Selection must keep.
const reviewed = (candidate: Candidate) => candidate.origin === "manual" || candidate.edited || candidate.selected;

export const reviewedCount = (candidates: readonly Candidate[]): number => candidates.filter(reviewed).length;

// The Candidates after Selection has run again on a Job: the previous ones that hold the owner's review
// work are kept as they are, and the rest are replaced by the new run's, leaving out any that shares a
// Word with a kept one.
export function keepReviewed(previous: readonly Candidate[], fresh: readonly Candidate[], transcript: Transcript): Candidate[] {
  const kept = previous.filter(reviewed);
  const starts = transcript.words.map((word) => word.start);
  const shareWords = (a: Candidate, b: Candidate) => {
    const lo = Math.max(a.start, b.start);
    const hi = Math.min(a.end, b.end);
    const i = bisectLeft(starts, lo);
    return i < starts.length && starts[i] < hi;
  };
  return ranked([...kept, ...fresh.filter((candidate) => !kept.some((other) => shareWords(candidate, other)))]);
}
