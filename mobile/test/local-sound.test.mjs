// The phone's port of an item's sound alone and its Effected copy (src/local/render/itemSound.ts,
// effected.ts) against the backend's own app/item_sound.py and app/effected.py, on plans the backend's
// rendering.candidate_plan made, from test/fixtures/sound.json (make_sound_fixture.py).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { copyKey, NoCopy, unvolumed } from "../src/local/render/effected.ts";
import { alone, NoItem, NoSound, soundFileName } from "../src/local/render/itemSound.ts";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/sound.json", import.meta.url)));
const media = { find: (id) => fixture.items[id] ?? null };
const plans = Object.fromEntries(fixture.cases.filter((each) => each.plan).map((each) => [each.candidate, each.plan]));
const json = (value) => JSON.parse(JSON.stringify(value));
const errorOf = (error) => {
  if (error instanceof NoItem || error instanceof NoSound || error instanceof NoCopy) return [error.constructor.name, error.message];
  throw error;
};

test("an item's sound alone, and its file's name, are the backend's", () => {
  for (const each of fixture.cases.filter((one) => one.kind)) {
    const candidate = fixture.candidates[each.candidate];
    const what = `${each.candidate} ${each.kind} ${each.id}`;
    try {
      const [plan, name] = alone(plans[each.candidate], candidate, each.kind, each.id, media);
      assert.deepEqual(json(plan), each.alone, what);
      assert.equal(name, each.what, what);
      assert.equal(soundFileName(candidate, name), each.name, what);
    } catch (error) {
      if (error instanceof assert.AssertionError) throw error;
      assert.deepEqual(errorOf(error), each.error, what);
    }
  }
});

test("an Effected copy's plan and name are the backend's", () => {
  for (const each of fixture.cases.filter((one) => one.kind)) {
    const candidate = fixture.candidates[each.candidate];
    const what = `${each.candidate} ${each.kind} ${each.id}`;
    try {
      const plan = unvolumed(plans[each.candidate], candidate, each.kind, each.id, media);
      assert.deepEqual(json(plan), each.unvolumed, what);
      assert.equal(copyKey(plan, "master.mp4", 48000), each.key, what);
    } catch (error) {
      if (error instanceof assert.AssertionError) throw error;
      assert.deepEqual(errorOf(error), each.copy_error, what);
    }
  }
});
