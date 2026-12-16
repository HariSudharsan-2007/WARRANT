#!/usr/bin/env node
// Downloads the OPA policy engine into ./bin (Linux, macOS, Windows) and checks it
// against the SHA-256 that OPA publishes next to each release binary.
//   node scripts/get-opa.mjs            (skips if bin/opa[.exe] is already there)
//   OPA_VERSION=v1.4.2 node scripts/get-opa.mjs --force
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const VERSION = process.env.OPA_VERSION || "v1.4.2";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const win = process.platform === "win32";
const dest = path.join(ROOT, "bin", win ? "opa.exe" : "opa");

const arch = { x64: "amd64", arm64: "arm64" }[process.arch];
const asset = {
  linux: `opa_linux_${arch}_static`,
  darwin: `opa_darwin_${arch}_static`,
  win32: arch === "amd64" ? "opa_windows_amd64.exe" : null,
}[process.platform];
if (!arch || !asset) {
  console.error(`no OPA build for ${process.platform}/${process.arch}; install OPA and set OPA_BIN`);
  process.exit(1);
}

if (existsSync(dest) && !process.argv.includes("--force")) {
  console.log(`${path.relative(ROOT, dest)} already present (use --force to replace)`);
} else {
  const base = `https://github.com/open-policy-agent/opa/releases/download/${VERSION}/${asset}`;
  // about 100 MB on Windows: print progress so a slow network does not look like a hang
  const get = async (url, progress) => {
    const r = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(30 * 60 * 1000) });
    if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
    const total = Number(r.headers.get("content-length")) || 0;
    const chunks = [];
    let got = 0, shown = 0;
    for await (const c of r.body) {
      chunks.push(c);
      got += c.length;
      if (progress && got - shown >= 10 * 1024 * 1024) {
        shown = got;
        console.log(`  ${(got / 1048576).toFixed(0)} MB${total ? ` of ${(total / 1048576).toFixed(0)} MB` : ""}`);
      }
    }
    return Buffer.concat(chunks);
  };
  console.log(`downloading OPA ${VERSION} (${asset}); no network at the venue? copy bin/${win ? "opa.exe" : "opa"} from a laptop that has it`);
  const [bin, sum] = await Promise.all([get(base, true), get(`${base}.sha256`)]);
  const want = sum.toString("utf8").trim().split(/\s+/)[0].toLowerCase();
  const got = createHash("sha256").update(bin).digest("hex");
  if (want !== got) {
    console.error(`checksum mismatch for ${asset}: expected ${want}, got ${got}`);
    process.exit(1);
  }
  mkdirSync(path.dirname(dest), { recursive: true });
  writeFileSync(dest + ".part", bin);
  if (!win) chmodSync(dest + ".part", 0o755);
  renameSync(dest + ".part", dest);
  console.log(`checksum OK (${got.slice(0, 16)}...), saved to ${path.relative(ROOT, dest)}`);
}

const v = spawnSync(dest, ["version"], { encoding: "utf8" });
console.log((v.stdout || "").split("\n")[0] || `could not run ${dest}: ${v.error?.message || v.stderr}`);
process.exit(v.status === 0 ? 0 : 1);
