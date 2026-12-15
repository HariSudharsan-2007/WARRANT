# Ledger

`ledger.jsonl`: append-only, one JSON object per line, hash-chained.

| Field | Meaning |
|---|---|
| `seq` | position in the chain, from 1 |
| `at` | time appended (ISO 8601) |
| `prev_hash` | `hash` of the previous entry; 64 zeros for the first |
| `hash` | sha256 of the canonical JSON (keys sorted, no whitespace) of the entry without `hash` |
| `type`, ... | the event (`runtime.deny`, `broker.ticket.denied`, `tripwire.fired`, `judge.decision`, ...) |

Editing, deleting or reordering a line breaks every later hash, and `verify`
reports the first bad line. A chain recomputed from scratch is caught by
comparing it against a checkpoint kept elsewhere: the broker keeps `{seq, hash}`
in its own volume (`GET /v1/ledger/checkpoint`). Anchoring the head in a public
transparency log is future work.

```bash
node ledger/ledger.js verify [.warrant/ledger.jsonl]
node ledger/ledger.js ingest [spool-dir] [ledger.jsonl]
node ledger/ledger.js tail [n] [ledger.jsonl]
```

Processes that only record (the runtime gate) write to a per-process spool
file, synchronously and without a lock. One ingester (the broker while it
runs, or `ingest`) moves spooled events into the chain in order. `append` takes
a lock file for writers on one host. Tests: `node --test ledger/test/`.
