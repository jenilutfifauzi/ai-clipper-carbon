// The phone's port of Retimed copies (src/local/render/retimed.ts) against the backend's own, from
// test/fixtures/pictures.json (make_pictures_fixture.py): the same names, pieces and commands.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { copiesPlayed, makeRetime, pieceSecs, retimeCommands, retimeName, retimeNamed } from "../src/local/render/retimed.ts";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/pictures.json", import.meta.url)));

test("Retimed copies are named, parsed, cut and made as the backend's", () => {
  for (const [retime, size, name] of fixture.retimed.names) assert.equal(retimeName(retime, size), name);
  for (const [name, parsed] of fixture.retimed.parsed) assert.deepEqual(retimeNamed(name), parsed, name);
  const sizes = [[1920, 1080, 30], [3840, 2160, 60], [640, 360, 25], [1280, 720, 0.5]];
  sizes.forEach(([w, h, fps], i) => assert.equal(pieceSecs(w, h, fps), fixture.retimed.pieces[i][0]));
  for (const [retime, size, fps, piece, commands] of fixture.retimed.commands) {
    const work = "/tmp/claude-retimed/.x.pieces";
    const made = retimeCommands("/v/source.mp4", retime, size, fps, piece, 2, { work, part: "/tmp/claude-retimed/.x.part.mp4" });
    const mapped = [...made.pieces, made.join].map((command) =>
      command.map((arg) => (arg.startsWith(work) ? `PIECE:${arg.slice(work.length + 1)}` : arg.startsWith("/tmp/") ? "PART" : arg)),
    );
    assert.deepEqual(mapped, commands, retimeName(retime, size));
  }
  for (const [args, played] of fixture.retimed.copies_played) assert.deepEqual(copiesPlayed(...args), played);
  assert.deepEqual(makeRetime(1, 2), { start: 1, end: 2, reverse: true, speed: 1, pitch: false });
});
