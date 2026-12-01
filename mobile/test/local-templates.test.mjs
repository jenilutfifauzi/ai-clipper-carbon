// The phone's port of Templates' capture and apply (src/local/render/templatesApply.ts) against the
// backend's own app/templates.py, from test/fixtures/templates.json (make_templates_fixture.py).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { apply, capture } from "../src/local/render/templatesApply.ts";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/templates.json", import.meta.url)));

// JSON as the server sends it, the phone's `undefined`s left out.
const json = (value) => JSON.parse(JSON.stringify(value));

test("a Template is captured from a Candidate as the backend captures it", () => {
  for (const { name, candidate, overrides, captured } of fixture.captures) {
    assert.deepEqual(json(capture(candidate, overrides)), captured, name);
  }
});

test("a Template is applied (and taken off) as the backend applies it", () => {
  const named = { tmpl1: fixture.template };
  for (const each of fixture.applies) {
    const template = each.template === null ? null : named[each.template];
    const applied = apply(template, each.candidate, each.named ? named : {}, fixture.lengths);
    // The server's CandidateChange also carries its empty defaults (no Duck unset, nothing unplaced).
    const { duck_unset: _, unplaced: __, ...expected } = each.change;
    assert.deepEqual(json(applied.change), expected, each.name);
    assert.deepEqual(applied.notices, each.notices, each.name);
  }
});
