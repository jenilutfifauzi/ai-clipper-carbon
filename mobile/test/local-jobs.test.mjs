import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  checkedUpdate,
  InvalidEdit,
  InvalidRequest,
  manualCandidate,
  projectCandidate,
  addManual,
  reviewUpdate,
  rewindow,
  segmentOf,
  StaleRevision,
} from "../src/local/stores/candidates.ts";
import { SELECTION, snap } from "../src/local/stores/selection.ts";
import { changed, checkedOptions, InvalidFields, listed, masterName, newJob, queryBool, roomMessage } from "../src/local/stores/jobsModel.ts";
import { changedParts, editOf, recorded } from "../src/local/stores/revisions.ts";

// A Project's range checks: never snapped, no longest clip (api._episode).
const PROJECT = { duration: 100, maxSecs: Infinity, aspect: "9:16", source: [1920, 1080], sizes: {}, snap: null };
const VIDEO = "a".repeat(32);

const update = (candidate, body, episode = PROJECT) => reviewUpdate([candidate], candidate.id, checkedUpdate(body), episode)[1];

test("a manual Candidate is the backend's, field for field", () => {
  const candidate = manualCandidate("abcd1234", 0, 12.5);
  assert.equal(candidate.origin, "manual");
  assert.equal(candidate.revision, 1);
  assert.deepEqual(candidate.style_overrides, { caption: {}, hook: {}, watermark: {} });
  assert.deepEqual(candidate.grade.adjust.temperature, 6500);
  // The backend's Candidate's fields, all of them.
  assert.deepEqual(
    Object.keys(candidate).sort(),
    [
      "id", "start", "end", "predicted_score", "hook_strength", "emotion", "reason", "retention_notes", "hook_text", "title",
      "descriptions", "hashtags", "window_id", "window_score", "origin", "layout", "aspect", "selected", "edited", "preset_id",
      "style_overrides", "word_edits", "cue_edits", "hook_start", "hook_secs", "layout_overrides", "hook_kicker", "text_layers",
      "shapes", "music", "source_volume", "segments", "overlays", "transitions", "framing", "grade", "adjustment_layers", "revision",
    ].sort(),
  );
});

test("a Project's Candidate plays its Source, then each video fitted to the Canvas", () => {
  const candidate = projectCandidate("c1", 60, "16:9", [{ id: VIDEO, duration: 5 }]);
  assert.deepEqual(
    candidate.segments.map((segment) => [segment.id, segment.start, segment.end, segment.media, segment.captions]),
    [
      ["s0", 0, 60, null, null],
      ["m1", 0, 5, VIDEO, false],
    ],
  );
  assert.deepEqual([candidate.segments[1].framing.transform.x, candidate.segments[1].framing.transform.y], [960, 540]);
  assert.deepEqual(projectCandidate("c2", 60, "9:16", []).segments, []);
});

test("an edit collapses whitespace, marks the Candidate edited and makes its next Revision", () => {
  const after = update(manualCandidate("c1", 0, 100), { hook_text: "  Hello   world ", revision: 1 });
  assert.equal(after.hook_text, "Hello world");
  assert.equal(after.edited, true);
  assert.equal(after.revision, 2);
});

test("choosing a Candidate for rendering makes no Revision", () => {
  const after = update(manualCandidate("c1", 0, 100), { selected: true });
  assert.equal(after.selected, true);
  assert.equal(after.revision, 1);
  assert.equal(after.edited, false);
});

test("an edit from an older Revision is refused with the Candidate as it is", () => {
  assert.throws(
    () => update(manualCandidate("c1", 0, 100), { revision: 3 }),
    (error) => error instanceof StaleRevision && error.candidate.revision === 1 && error.message === "Candidate c1 is at Revision 1",
  );
});

test("one Segment of the Source played as filmed is kept as a plain range", () => {
  const project = projectCandidate("c1", 100, "9:16", [{ id: VIDEO, duration: 5 }]);
  const after = update(project, { segments: [{ id: "s0", start: 5, end: 50 }] });
  assert.deepEqual([after.start, after.end, after.segments], [5, 50, []]);
});

test("a range outside the Source is refused as the backend words it", () => {
  assert.throws(
    () => update(manualCandidate("c1", 0, 100), { start: 10, end: 120 }),
    (error) => error instanceof InvalidEdit && error.message === "The range 10–120 s must lie within the Source (0–100 s), start before end",
  );
});

// The backend's snapping of review edits to Words (test/fixtures/make_review_fixture.py).
const review = JSON.parse(readFileSync(new URL("./fixtures/review.json", import.meta.url), "utf8"));
const reviewWords = review.transcript.words.map(([text, start, end]) => ({ text, start, end }));
const reviewTranscript = { language: "id", source: "whisper", words: reviewWords, segments: [] };
const TRANSCRIBED = {
  ...PROJECT,
  duration: review.duration,
  maxSecs: 90,
  snap: (start, end) => snap(reviewTranscript, review.duration, SELECTION, start, end),
};

test("a range snaps to the Words it covers, as the backend snaps it", () => {
  for (const [start, end, snapped] of review.snaps) assert.deepEqual(snap(reviewTranscript, review.duration, SELECTION, start, end), snapped);
});

test("Keyframes of a span cut short are the backend's", () => {
  for (const [keys, start, end, after] of review.rewindows) assert.deepEqual(rewindow(keys, start, end), after, `${start}..${end}`);
});

test("a transcribed Job's review edits snap to Words, its Segments' Keyframes kept on their moments", () => {
  for (const { name, body, candidate, error } of review.updates) {
    // The editors send whole Segments; pydantic fills in what the fixture's leave out.
    const whole = (segment) => {
      const keys = Object.fromEntries(Object.entries(segment.keys ?? {}).map(([prop, list]) => [prop, list.map((key) => ({ ease: [0, 0, 1, 1], ...key }))]));
      return segmentOf({ ...segment, keys });
    };
    const sent = body.segments ? { ...body, segments: body.segments.map(whole) } : body;
    const edit = () => update(review.candidate, sent, TRANSCRIBED);
    if (error) {
      assert.throws(edit, (thrown) => thrown instanceof InvalidEdit && thrown.message === error, name);
      continue;
    }
    assert.deepEqual(edit(), candidate, name);
  }
  const [, added] = addManual([review.candidate], 7.3, 11, TRANSCRIBED, "m1");
  assert.deepEqual([added.start, added.end], review.added);
});

test("a change of aspect moves what the Candidate owns onto the new Canvas", () => {
  const after = update(manualCandidate("c1", 0, 100), { aspect: "16:9", text_layers: [{ id: "t1", text: "hi", start: 0, secs: 2 }] });
  assert.equal(after.aspect, "16:9");
  assert.deepEqual([after.text_layers[0].transform.x, after.text_layers[0].transform.y], [960, 540]);
});

test("the Manual Layout needs its framing, and no other Layout has one", () => {
  assert.throws(() => update(manualCandidate("c1", 0, 100), { layout: "manual" }), /needs its framing/);
  assert.throws(() => update(manualCandidate("c1", 0, 100), { framing: {} }), /A auto clip has no framing/);
});

test("an edit's unknown fields and bad values are refused as pydantic refuses them", () => {
  assert.throws(
    () => checkedUpdate({ hook_txt: "x", hook_secs: 40 }),
    (error) =>
      error instanceof InvalidRequest &&
      error.errors.map((each) => [each.loc.join("."), each.msg]).join("|") ===
        "body.hook_txt,Extra inputs are not permitted|body.hook_secs,Input should be less than or equal to 30",
  );
});

test("the parts a Revision changed are named as the editors name them", () => {
  const before = manualCandidate("c1", 0, 100);
  assert.deepEqual(changedParts(before, { ...before, start: 5, hook_kicker: "NEW" }), ["Range", "Hook"]);
});

test("saves from one editor soon after each other go into one Revision History entry", () => {
  const edit = editOf("clip-editor", "tab-1");
  const first = manualCandidate("c1", 0, 100);
  const second = { ...first, hook_text: "a", revision: 2 };
  const third = { ...second, start: 5, revision: 3 };
  const t0 = new Date("2026-12-01T10:00:00Z");
  let history = recorded([], first, second, edit, { edit: editOf(null, null), at: null }, t0);
  assert.deepEqual(
    history.map((entry) => [entry.revision, entry.source, entry.parts]),
    [
      [1, "original", []],
      [2, "clip-editor", ["Hook"]],
    ],
  );
  history = recorded(history, second, third, edit, { edit, at: t0.toISOString() }, new Date("2026-12-01T10:01:00Z"));
  assert.deepEqual(
    history.map((entry) => [entry.revision, entry.parts]),
    [
      [1, []],
      [3, ["Range", "Hook"]],
    ],
  );
  const other = recorded(history, third, { ...third, revision: 4, hook_text: "b" }, editOf("advanced-edit", "tab-2"), { edit, at: null }, new Date("2026-12-01T10:02:00Z"));
  assert.deepEqual(other.map((entry) => [entry.revision, entry.source]), [
    [1, "original"],
    [3, "clip-editor"],
    [4, "advanced-edit"],
  ]);
  assert.equal(editOf("someone", "").source, "unknown");
});

test("a new Job's options take the backend's defaults and checks", () => {
  assert.deepEqual(checkedOptions({}), {
    language: "id",
    min_secs: 20,
    max_secs: 90,
    captions: true,
    brief: null,
    transcribe_locally: false,
    template: "default",
    aspect: "9:16",
  });
  assert.equal(checkedOptions({ brief: "   " }).brief, null);
  assert.throws(
    () => checkedOptions({ min_secs: 90, max_secs: 30 }),
    (error) => error instanceof InvalidFields && error.errors[0].msg === "Value error, min_secs must be less than max_secs",
  );
  assert.throws(() => checkedOptions({ aspect: "2:1" }), InvalidFields);
});

test("an upload is stored as master and its extension", () => {
  assert.equal(masterName("Episode 12.MOV"), "master.mov");
  assert.equal(masterName("noextension"), "master");
  assert.equal(masterName("weird.extension-too-long"), "master");
});

test("a status change is kept in the Job's history", () => {
  const job = newJob("abcdef123456", "", checkedOptions({}), "2026-12-01T10:00:00.000Z");
  const moved = changed(job, { status: "downloading" }, "2026-12-01T10:00:01.000Z");
  assert.deepEqual(moved.history.map((change) => change.status), ["queued", "downloading"]);
  assert.equal(changed(moved, { progress: 50 }, "2026-12-01T10:00:02.000Z").history.length, 2);
});

test("Jobs are paged newest first, before a cursor, Projects apart", () => {
  const at = (minute) => `2026-12-01T10:0${minute}:00.000Z`;
  const jobs = [1, 2, 3, 4].map((minute) => newJob(`00000000000${minute}`, "", checkedOptions({}), at(minute), { project: minute % 2 ? { media: [] } : null }));
  assert.deepEqual(listed(jobs, { limit: 2 }).map((job) => job.id), ["000000000004", "000000000003"]);
  assert.deepEqual(listed(jobs, { before: at(3) }).map((job) => job.id), ["000000000002", "000000000001"]);
  assert.deepEqual(listed(jobs, { project: true }).map((job) => job.id), ["000000000003", "000000000001"]);
  assert.equal(queryBool("false"), false);
  assert.equal(queryBool("maybe"), null);
});

test("an upload that doesn't fit says how much room it needs", () => {
  assert.equal(roomMessage(10, 500e6, 1e9), null);
  assert.equal(
    roomMessage(2e9, 500e6, 1e9),
    "Not enough free disk space for this upload: it needs 2.0 GB, plus 0.5 GB to work with, and only 1.0 GB is free. Delete old Jobs or free some space, then upload again.",
  );
});
