import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { append, verify } from "../judge/lib/ledger.js";

const tmp = () => path.join(mkdtempSync(path.join(tmpdir(), "ledger-")), "ledger.jsonl");

test("a fresh chain verifies", () => {
  const f = tmp();
  append(f, "decision", { package: "a", verdict: "allow" });
  append(f, "decision", { package: "b", verdict: "hold" });
  const r = verify(f);
  assert.equal(r.ok, true);
  assert.equal(r.entries, 2);
});

test("editing an earlier entry is detected", () => {
  const f = tmp();
  append(f, "decision", { package: "a", verdict: "hold" });
  append(f, "decision", { package: "b", verdict: "allow" });
  const lines = readFileSync(f, "utf8").split("\n");
  lines[0] = lines[0].replace('"hold"', '"allow"');
  writeFileSync(f, lines.join("\n"));
  const r = verify(f);
  assert.equal(r.ok, false);
  assert.equal(r.at, 0);
});

test("deleting an entry is detected", () => {
  const f = tmp();
  append(f, "decision", { n: 1 });
  append(f, "decision", { n: 2 });
  append(f, "decision", { n: 3 });
  const lines = readFileSync(f, "utf8").split("\n").filter(Boolean);
  writeFileSync(f, [lines[0], lines[2]].join("\n") + "\n");
  assert.equal(verify(f).ok, false);
});
