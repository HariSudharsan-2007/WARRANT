// Append-only, hash-chained ledger (one JSON object per line).
// Each entry stores prev_hash and hash = sha256(prev_hash + canonical JSON of the entry body),
// so editing or deleting any earlier line breaks every hash after it.
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, mkdirSync } from "node:fs";
import path from "node:path";

const GENESIS = "0".repeat(64);

// Canonical JSON: keys sorted at every level, so the hash doesn't depend on key order.
export function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`;
  return JSON.stringify(v);
}

const sha = (s) => createHash("sha256").update(s).digest("hex");

function readEntries(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

export function append(file, type, data, now = new Date()) {
  mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const entries = readEntries(file);
  const prev = entries.length ? entries[entries.length - 1].hash : GENESIS;
  const body = { seq: entries.length, ts: now.toISOString(), type, data, prev_hash: prev };
  const entry = { ...body, hash: sha(prev + canonical(body)) };
  appendFileSync(file, JSON.stringify(entry) + "\n");
  return entry;
}

export function verify(file) {
  const entries = readEntries(file);
  let prev = GENESIS;
  for (const [i, e] of entries.entries()) {
    const { hash, ...body } = e;
    if (e.seq !== i) return { ok: false, at: i, error: "sequence gap" };
    if (e.prev_hash !== prev) return { ok: false, at: i, error: "prev_hash mismatch" };
    if (sha(prev + canonical(body)) !== hash) return { ok: false, at: i, error: "hash mismatch (entry edited)" };
    prev = hash;
  }
  return { ok: true, entries: entries.length, head: prev };
}
