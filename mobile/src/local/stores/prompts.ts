// The Score and Detail prompts (backend/app/prompts.py), byte for byte: the templates are the
// backend's, copied as they are (they are tuned, and the eval's reports are kept per PROMPT_VERSION),
// and filled the way str.format fills them. test/local-selection.test.mjs checks them against prompts
// the backend made (test/fixtures/selection.json). Pure, with no runtime imports, so that the unit
// tests run it under node.

export const PROMPT_VERSION = "v5";
// Added to PROMPT_VERSION for a run whose Detail request carried audio.
export const AUDIO_SUFFIX = "-audio";

const LANGUAGES: Record<string, string> = { id: "Indonesian", en: "English" };

const SCORE_TEMPLATE = `You are a senior short-form video strategist.
RANK these windows of one podcast episode by how well the best {min_secs:g}–{max_secs:g} second
moment inside each would work as a standalone TikTok, Reels or Shorts clip.

The episode is a conversation in {language}; the speakers may switch into English. The text is
an automatic transcript: it may lack punctuation and capitals, and some words are misheard, so
read for meaning.

Rules:
- Score EVERY window in this batch: exactly one entry per window, with the id you were given.
  Do not drop the weak ones; say they are weak.
- \`score\` must be an integer from 0 to 100, and the ranking is what matters: use the whole range
  instead of clustering. Most windows of a normal episode are not clippable, so reserve 70+ for
  the ones that pass the test below, and put greetings, housekeeping, sponsor reads, outros,
  rambling transitions and low-signal filler under 30, even when the topic is interesting.
- THE 2-SECOND TEST is the main criterion: would the first 2 seconds of this moment force a cold
  viewer (no context) to keep watching? Windows whose moments only work with earlier context
  score low.
- Prefer windows with a strong hook, conflict, surprise, controversy, strong emotion, a joke that
  lands, a confession or personal story, novelty, big numbers, or a clear payoff.
- \`reason\`: at most 15 words, naming the moment itself, not the topic.{steering}

TRANSCRIPT_LANGUAGE: {language}
EPISODE_DURATION: {duration}
WINDOWS:
{windows}
`;

const SCORE_PROFILE = `
- THE CHANNEL these clips are for, in short: {summary}
  Of two equally strong windows, the one that fits the channel scores higher.{avoid}`;

const SCORE_AVOID = `
  A window whose moment is something the channel avoids scores low.`;

const SCORE_BRIEF = `
- THE BRIEF for this episode, from the channel's owner: "{brief}"
  It is a priority, not a filter. A window that fits it scores clearly higher than an equally
  strong one that doesn't, so that it reaches the next round; but every window is still scored on
  its own merits over the whole range, and filler does not become clippable by fitting the Brief.`;

const DETAIL_TEMPLATE = `You are a senior short-form video editor and viral copywriter. Below is the FULL transcript of one
podcast episode, then a shortlist of windows that a first pass scored as its most promising
moments. Choose the best short clips for TikTok, Instagram Reels and YouTube Shorts.

The episode is a conversation in {language}; the speakers may switch into English. The transcript
is automatic: it may lack punctuation and capitals, and some words are misheard. Read for meaning,
and never copy a misheard word into a title, hook or description. Each line starts with the time
it begins, as [m:ss], or [h:mm:ss] from the first hour on.

TRANSCRIPT_LANGUAGE: {language}
EPISODE_DURATION: {duration}
CLIP_DURATION: {min_secs:g}–{max_secs:g} seconds
CLIP_COUNT: {count}

FULL TRANSCRIPT:
{transcript}

SHORTLISTED WINDOWS (time range, first-pass score and reason; the score is a hint, not a verdict):
{windows}

{steering}TIME CONTRACT — STRICT:
- \`start\` and \`end\` are times on the episode's timeline, written like the transcript's labels.
- \`start\` is the label of the line the clip's first word is in.
- \`opening_words\`: the clip's first 6 to 8 words, copied exactly as they are written in the
  transcript, misheard words included. The clip starts on the first of them, which may be in the
  middle of a line.
- \`end\` is the label of the first line AFTER the clip's last word.
  For example, a clip whose last word is in line [12:58] and whose next line is [13:02] has end
  "13:02".
- \`closing_words\`: the clip's last 6 to 8 words, copied exactly. The clip stops after the last of
  them, which may be in the middle of a line.
- Each clip lasts {min_secs:g} to {max_secs:g} seconds, from its opening words to its closing words.
  Check it: a clip more than a few seconds outside that range is thrown away. If a moment needs
  longer, start later or end at an earlier payoff.

CLIP RULES:
- Build each clip from one shortlisted window and give its id as \`window_id\`. Stay within the
  window, except to take in a setup or a payoff that spills over its edge.
- THE 2-SECOND RULE: the clip MUST open on its strongest moment. If the first 2 seconds would not
  stop a cold viewer from scrolling, move the start or skip the clip.
- WHOLE SENTENCES: transcript lines are not sentences; a line often starts in the middle of one
  and ends in the middle of the next. Read across the line breaks:
  - the opening words begin a sentence, never the tail of the sentence before it (in "...udah lama
    banget gitu ya pas umur dua puluh gue bangkrut total", a clip about going broke starts at
    "pas umur dua puluh", not at "udah lama banget");
  - the closing words end a sentence, after the payoff has been said in full: never stop in the
    middle of a sentence or a thought.
- No greetings, intros, outros, sponsor reads or housekeeping unless they are the hook.
- STANDS ALONE: the clip must make sense to someone who has seen nothing else. If it opens on a
  pronoun, on a filler such as "jadi", "nah", "terus" or "itu", or on an answer whose question
  was asked earlier, move the start back to where the idea begins, or skip it. A brilliant moment
  that needs the previous five minutes is not a clip. Fix this by moving the START earlier, never
  by cutting the ending short: a clip that loses its payoff to gain context has traded down.
- WHOLE EPISODE: you can read everything that was said, so use it. Catch a setup that sits
  earlier, a callback that pays off, a point the speakers make better somewhere else.
- HOW MANY: return {count} clips. Work through EVERY shortlisted window: they were already scored
  as the best moments of the episode, so a window that yields nothing should be the exception.
  Two clips from one window are fine when they are genuinely different moments. Return fewer only
  when the material truly does not hold {count}, and never pad with a clip you would not publish.
- SPARES: after those, add up to {spares} spare clips, the next-best moments, following every rule
  above: a clip may be rejected later (for overlapping or running on from another, or its
  length), and a spare takes its place. Give a spare only if you would publish it.
- DIVERSITY: \`topic\` names what the clip is about in 2 to 5 English words, and every clip's topic
  is different. Never return two clips that make the same point, tell the same story or land the
  same joke, even from different windows: keep the stronger one. Clips must not overlap, and two
  clips must not be back to back: one passage cut in two is one moment, so make it one clip, or
  keep its stronger half.

HOOK PLAYBOOK for \`viral_hook_text\`, the overlay shown over the clip's first 3 seconds:
- At most about 40 characters (it is shown on a few short lines), in TRANSCRIPT_LANGUAGE, in
  the speakers' own register (casual "gue/lo" if that is how they talk).
- EMPHASIS: wrap the 1 to 3 words that carry the hook in asterisks, which show them in a
  highlight colour. They are the concrete words a viewer must not miss: the number, the name, the
  thing, the shocking claim ("Gue pernah *rugi 500 juta*", "Gajinya cuma *3 juta* sebulan",
  "Terima kasih, *orang baik*"). Never a connective or filler ("*Untungnya* ada orang baik",
  "*Karena kita* bersama" are wrong: karena, untungnya, tapi, jadi, yang, ini, itu, ternyata
  carry nothing). One run of words in a short hook, never the whole hook.
- No emoji, in the hook or the kicker: they can't be drawn on the video.
- Pick the strongest fitting pattern:
  - Open question: "Kenapa semua orang salah soal ini?"
  - Hot take: "Berhenti lakuin ini. Serius."
  - Number shock: "97% orang nggak sadar ini"
  - Story loop: "Email ini hampir bikin gue bangkrut"
  - POV: "POV: akhirnya lo ngerti juga"
  (Indonesian examples of the patterns: always write the hook in TRANSCRIPT_LANGUAGE.)
- ABOUT THIS MOMENT, NOT THE EPISODE: name the concrete thing that happens in this clip: the
  claim, the number, the name, the confession. A line that could sit on any clip of this episode
  is wrong. If nothing concrete can be named, quote the clip's strongest phrase.
- \`hook_kicker\`: a label of 1 or 2 words shown in a pill above the hook, at most 24 characters,
  in TRANSCRIPT_LANGUAGE, that tells what kind of moment this is and the hook doesn't
  ("TERBONGKAR!", "FAKTA", "PLOT TWIST", "KISAH NYATA"). A mood or a cheer ("SEMANGAT",
  "MOTIVASI", "KEREN") is not a label: leave it "". Most clips need none; never repeat the hook's
  words (a Kicker made only of them is dropped).

COPY RULES, all written in {language}:
- \`title\`: at most 100 characters, curiosity-driven, no claim the clip doesn't deliver. It is also
  the YouTube Shorts title.
- \`tiktok_description\`, \`instagram_description\`, \`shorts_description\`: 1–2 punchy sentences that
  tease the payoff without spoiling it, in each platform's tone. No hashtags in them.
- \`hashtags\`: 3 to 5 topically relevant hashtags, each starting with #. No generic hashtag spam.

ASSESSMENT, written in English for the editor who reviews the clips:
- \`reason\`: one sentence, at most 20 words, naming what makes THIS moment worth a clip: the
  specific hook, claim, number or payoff, not the topic.
- \`emotion\`: the main emotion a viewer feels, in 1–2 words (e.g. funny, shocking, inspiring,
  relatable, heartwarming, controversial).
- \`hook_strength\`: an integer from 0 to 100: how hard the first 2 seconds stop the scroll.
- \`retention_notes\`: at most 25 words on what keeps viewers watching to the end (an open loop,
  tension, escalation, where the payoff lands) and any weak spot.
- \`predicted_score\`: an honest 0–100 estimate of the clip's viral potential, using the whole range.

Return the clips best first.
`;

const DETAIL_PROFILE = `CHANNEL PROFILE, written by the channel's owner: the channel these clips are for. Prefer the
moments that fit it, and write the copy for its audience.{avoid}
{fields}`;

const DETAIL_AVOID = `
Never choose a moment built on something it says to avoid.`;

const DETAIL_EXAMPLES = `EXAMPLES: clips the channel's owner posted from other episodes, each with the owner's note on why
it was chosen. Learn from them what this channel finds clip-worthy, then judge this episode's
moments on their own: never copy an example's content or wording.
{examples}`;

const EXAMPLE = `<example duration="{duration:.0f} s">
Note: {note}
Transcript: {text}
</example>`;

const DETAIL_BRIEF = `BRIEF for this episode, from the channel's owner: "{brief}"
It is a priority, not a filter: choose the moments that fit it first, then fill CLIP_COUNT with
the strongest other moments.{over_profile}`;

const DETAIL_BRIEF_OVER_PROFILE = ` Where it and the channel profile pull different ways, follow the Brief.`;

const DETAIL_AUDIO = `AUDIO: before this prompt come recordings of the shortlisted windows, each introduced by its
window id and time range. They carry what the transcript can't: how things were said. Listen for
laughter (from the speakers or the room), the tone of voice, the energy, and the pacing, such as a
pause before a punchline or a burst of quick back-and-forth, and use them as signals: a moment
that makes the speakers laugh or lifts their energy is often the strongest clip, and one that reads
well but sounds flat is weaker than it looks. A window with no recording is judged on its
transcript alone. A recording's own clock starts at 0:00 at its window's start: always take \`start\`
and \`end\` from the transcript's labels, never from a recording.`;

const AUDIO_LABEL = `Audio of window {id} [{start}–{end}]:`;

const PROFILE_FIELDS = [
  ["niche", "Niche"],
  ["audience", "Audience"],
  ["clip_style", "Clip style"],
  ["avoid", "Avoid"],
] as const;

export interface ChannelProfile {
  niche: string;
  audience: string;
  clip_style: string;
  avoid: string;
}

// A slice of the Transcript the Score pass scores (selection.Window).
export interface Window {
  id: string;
  start: number;
  end: number;
  text: string;
}

// A Window with the Score pass's answer: score and reason are null when it left the Window out.
export interface ScoredWindow {
  id: string;
  start: number;
  end: number;
  score: number | null;
  reason: string | null;
}

// A clip the owner posted, as the Detail pass sees it (fewshot.Example).
export interface Example {
  episode: string;
  start: number;
  end: number;
  note: string;
  text: string;
}

// A time as shown next to Transcript lines: m:ss, or h:mm:ss from the first hour on (rounded down).
export function timestamp(seconds: number): string {
  const whole = Math.trunc(seconds);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor(whole / 60) % 60;
  const secs = whole % 60;
  const two = (n: number) => String(n).padStart(2, "0");
  return hours ? `${hours}:${two(minutes)}:${two(secs)}` : `${minutes}:${two(secs)}`;
}

// Python's `:g` format (6 significant digits, no trailing zeros), for the values the prompts hold.
export function formatG(value: number): string {
  return String(Number(value.toPrecision(6)));
}

// A template filled as str.format fills it, in one pass: `{name}` takes the value as it is, and
// `{name:g}` and `{name:.0f}` take a number formatted so.
function format(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)(?::(g|\.0f))?\}/g, (_, name: string, spec: string | undefined) => {
    const value = values[name];
    if (value === undefined) throw new Error(`No value for {${name}}`);
    if (spec === "g") return formatG(value as number);
    if (spec === ".0f") return roundHalfEven(value as number).toFixed(0);
    return String(value);
  });
}

function roundHalfEven(value: number): number {
  const floor = Math.floor(value);
  const diff = value - floor;
  if (diff === 0.5) return floor % 2 === 0 ? floor : floor + 1;
  return Math.round(value);
}

// The Score prompt, with the profile's fields each cut to `profileChars` characters.
export function scorePrompt(
  windows: readonly Window[],
  language: string,
  duration: number,
  minSecs: number,
  maxSecs: number,
  profile: ChannelProfile,
  brief: string | null,
  profileChars: number,
): string {
  const blocks = windows.map((w) => `<window id="${w.id}" start="${timestamp(w.start)}" end="${timestamp(w.end)}">\n${w.text}\n</window>`).join("\n");
  let steering = "";
  const fields = profileFields(profile);
  if (fields.length) {
    const summary = fields.map(([label, text]) => `${label}: ${sentence(shortened(text, profileChars))}`).join(" ");
    steering += format(SCORE_PROFILE, {
      summary,
      avoid: profile.avoid ? SCORE_AVOID : "",
    });
  }
  if (brief) steering += format(SCORE_BRIEF, { brief: flat(brief) });
  return format(SCORE_TEMPLATE, {
    language: languageName(language),
    duration: timestamp(duration),
    min_secs: minSecs,
    max_secs: maxSecs,
    windows: blocks,
    steering,
  });
}

// The Detail prompt: the whole Transcript as (start, text) lines, each labelled with `timestamp()`,
// then the AUDIO section when `audio` (recordings come with the request), the profile in full, the
// examples and the Brief.
export function detailPrompt(
  lines: readonly (readonly [number, string])[],
  language: string,
  shortlist: readonly ScoredWindow[],
  count: number,
  spares: number,
  duration: number,
  minSecs: number,
  maxSecs: number,
  profile: ChannelProfile,
  brief: string | null,
  examples: readonly Example[],
  audio = false,
): string {
  const transcript = lines.map(([start, text]) => `[${timestamp(start)}] ${text}`).join("\n");
  const windows = shortlist
    .map((w) =>
      w.score !== null
        ? `- ${w.id} [${timestamp(w.start)}–${timestamp(w.end)}] score ${w.score}: ${w.reason}`
        : `- ${w.id} [${timestamp(w.start)}–${timestamp(w.end)}] not scored`,
    )
    .join("\n");
  const sections = audio ? [DETAIL_AUDIO] : [];
  const fields = profileFields(profile);
  if (fields.length) {
    const listed = fields.map(([label, text]) => `- ${label}: ${indented(text)}`).join("\n");
    sections.push(
      format(DETAIL_PROFILE, {
        avoid: profile.avoid ? DETAIL_AVOID : "",
        fields: listed,
      }),
    );
  }
  if (examples.length) {
    const shown = examples
      .map((e) =>
        format(EXAMPLE, {
          duration: e.end - e.start,
          note: e.note,
          text: e.text,
        }),
      )
      .join("\n");
    sections.push(format(DETAIL_EXAMPLES, { examples: shown }));
  }
  if (brief) {
    sections.push(
      format(DETAIL_BRIEF, {
        brief: flat(brief),
        over_profile: fields.length ? DETAIL_BRIEF_OVER_PROFILE : "",
      }),
    );
  }
  return format(DETAIL_TEMPLATE, {
    language: languageName(language),
    duration: timestamp(duration),
    min_secs: minSecs,
    max_secs: maxSecs,
    count,
    spares,
    transcript,
    windows,
    steering: sections.map((section) => `${section}\n\n`).join(""),
  });
}

// The version of a run's prompts: with AUDIO_SUFFIX when its Detail request carried audio.
export const promptVersion = (audio: boolean): string => (audio ? PROMPT_VERSION + AUDIO_SUFFIX : PROMPT_VERSION);

// The text that introduces a Window's recording in the Detail request.
export const audioLabel = (window: ScoredWindow): string =>
  format(AUDIO_LABEL, {
    id: window.id,
    start: timestamp(window.start),
    end: timestamp(window.end),
  });

// The (label, text) of each field that isn't empty.
function profileFields(profile: ChannelProfile): [string, string][] {
  return PROFILE_FIELDS.flatMap(([name, label]) => (profile[name] ? [[label, profile[name]] as [string, string]] : []));
}

// Python's whitespace (str.isspace), and its str.split() with no argument: the words between runs of it.
const PY_SPACE = /[\t\n\v\f\r\x1c-\x1f \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/u;
export const splitWords = (text: string): string[] => text.split(PY_SPACE).filter(Boolean);

const flat = (text: string): string => splitWords(text).join(" ");

// `text` on one line, cut at a word to at most `chars` characters and an ellipsis.
function shortened(text: string, chars: number): string {
  const points = [...flat(text)];
  if (points.length <= chars) return points.join("");
  const head = points.slice(0, chars + 1).join("");
  const space = head.lastIndexOf(" ");
  const word = space === -1 ? head : head.slice(0, space);
  return (
    [...word]
      .slice(0, chars)
      .join("")
      .replace(/[ ,;:.]+$/, "") + "…"
  );
}

const sentence = (text: string): string => (".!?…".includes([...text].at(-1)!) ? text : `${text}.`);

// Text of several lines, its blank lines dropped and the others indented under a list item's first.
const indented = (text: string): string =>
  text
    .split(/\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n  ");

function languageName(code: string): string {
  const name = LANGUAGES[code.split("-")[0].toLowerCase()];
  return name ? `${name} (${code})` : code;
}
