import * as fs from "fs";
import * as path from "path";
import * as zlib from "zlib";
import { performance } from "perf_hooks";
import { extractCapabilities } from "./extractor";
import { diffCapabilities } from "./diff";

const CACHE_DIR = path.join(__dirname, ".cache");
const TMP_EXTRACT = path.join(__dirname, ".bench-tmp");
const RESULTS_PATH = path.join(__dirname, "..", "bench", "RESULTS.md");

// Top popular npm packages to test real-world release diffs
const TOP_PACKAGES = [
  "lodash", "chalk", "debug", "commander", "express",
  "uuid", "dotenv", "semver", "glob", "mkdirp",
  "rimraf", "yargs", "inquirer", "ora", "boxen",
  "axios", "node-fetch", "ws", "jsonwebtoken", "bcrypt",
  "zod", "yup", "dayjs", "date-fns", "luxon",
  "mime-types", "cookie", "body-parser", "cors", "helmet",
  "morgan", "compression", "multer", "validator", "nanoid",
  "lru-cache", "minimist", "cross-env", "which", "execa",
  "chokidar", "fs-extra", "graceful-fs", "tar", "js-yaml",
  "acorn", "postcss", "autoprefixer", "clsx", "tailwind-merge"
];

/** Minimal POSIX tar extractor for .tgz npm tarballs (extracts only package.json and .js files) */
function extractTgz(tgzBuffer: Buffer, destDir: string) {
  const tar = zlib.gunzipSync(tgzBuffer);
  let offset = 0;

  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) break;

    const rawName = header.subarray(0, 100).toString("utf-8").replace(/\0.*$/, "");
    const sizeOctal = header.subarray(124, 136).toString("utf-8").replace(/\0.*$/, "").trim();
    const typeFlag = header.subarray(156, 157).toString("utf-8");
    const size = parseInt(sizeOctal || "0", 8) || 0;
    const dataStart = offset + 512;
    const dataEnd = dataStart + size;

    // Regular file ('0' or '\0')
    if ((typeFlag === "0" || typeFlag === "\0" || typeFlag === "") && rawName) {
      const rel = rawName.replace(/^package\//, "");
      if (
        rel === "package.json" ||
        rel.endsWith(".js") ||
        rel.endsWith(".mjs") ||
        rel.endsWith(".cjs")
      ) {
        const outPath = path.join(destDir, rel);
        fs.mkdirSync(path.dirname(outPath), { recursive: true });
        fs.writeFileSync(outPath, tar.subarray(dataStart, dataEnd));
      }
    }

    offset = dataStart + Math.ceil(size / 512) * 512;
  }
}

async function fetchCachedJson(url: string, cacheKey: string): Promise<any> {
  const cacheFile = path.join(CACHE_DIR, `${cacheKey}.json`);
  if (fs.existsSync(cacheFile)) {
    return JSON.parse(fs.readFileSync(cacheFile, "utf-8"));
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const data = await res.json();
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  fs.writeFileSync(cacheFile, JSON.stringify(data));
  return data;
}

async function fetchCachedBuffer(url: string, cacheKey: string): Promise<Buffer> {
  const cacheFile = path.join(CACHE_DIR, `${cacheKey}.tgz`);
  if (fs.existsSync(cacheFile)) {
    return fs.readFileSync(cacheFile);
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  fs.writeFileSync(cacheFile, buf);
  return buf;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Number(sorted[idx].toFixed(2));
}

async function main() {
  const pkgLimit = Number(process.argv[2] || 25); // Default 25 packages x 5 releases = 100 diffs; pass 50 for full 50
  const selected = TOP_PACKAGES.slice(0, pkgLimit);

  console.log(`Running WARRANT TRACE benchmark on ${selected.length} npm packages (last 5 releases each)...`);

  let totalUpdates = 0;
  let updatesWithNewCaps = 0;
  let updatesZeroNewCaps = 0;
  const latenciesMs: number[] = [];
  const flaggedExamples: string[] = [];

  for (const pkg of selected) {
    try {
      const safeName = pkg.replace("/", "__");
      const meta = await fetchCachedJson(`https://registry.npmjs.org/${pkg}`, `meta-${safeName}`);
      const allVersions = Object.keys(meta.versions || {})
  .filter((v) => /^\d+\.\d+\.\d+$/.test(v))
  .sort((a, b) => {
    const pa = a.split(".").map(Number);
    const pb = b.split(".").map(Number);
    return pa[0] - pb[0] || pa[1] - pb[1] || pa[2] - pb[2];
  });
const latestMajor = allVersions[allVersions.length - 1]?.split(".")[0];
const recent = allVersions.filter((v) => v.startsWith(`${latestMajor}.`)).slice(-5); // last 5 releases -> up to 4 version diffs per package // stable releases
       // last 5 releases -> up to 4 version diffs per package
      if (recent.length < 2) continue;

      for (let i = 1; i < recent.length; i++) {
        const vOld = recent[i - 1];
        const vNew = recent[i];
        const tarOldUrl = meta.versions[vOld]?.dist?.tarball;
        const tarNewUrl = meta.versions[vNew]?.dist?.tarball;
        if (!tarOldUrl || !tarNewUrl) continue;

        const bufOld = await fetchCachedBuffer(tarOldUrl, `tgz-${safeName}-${vOld}`);
        const bufNew = await fetchCachedBuffer(tarNewUrl, `tgz-${safeName}-${vNew}`);

        fs.rmSync(TMP_EXTRACT, { recursive: true, force: true });
        const dirOld = path.join(TMP_EXTRACT, "old");
        const dirNew = path.join(TMP_EXTRACT, "new");
        extractTgz(bufOld, dirOld);
        extractTgz(bufNew, dirNew);

        // Time AST extraction + capability diff
        const t0 = performance.now();
        const oldCaps = extractCapabilities(dirOld);
        const newCaps = extractCapabilities(dirNew);
        const diffed = diffCapabilities(pkg, oldCaps, newCaps);
        const elapsed = performance.now() - t0;

        latenciesMs.push(elapsed);
        totalUpdates++;

        const newlyAdded = diffed.filter((c) => c.new);
        if (newlyAdded.length === 0) {
          updatesZeroNewCaps++;
        } else {
          updatesWithNewCaps++;
          if (flaggedExamples.length < 8) {
            flaggedExamples.push(
              `- \`${pkg}\` (${vOld} → ${vNew}): ${Array.from(new Set(newlyAdded.map((c) => `\`${c.kind}\` (${c.target})`))).join(", ")}`
            );
          }
        }
      }
      process.stdout.write(".");
    } catch {
      process.stdout.write("x");
    }
  }

  console.log("\n");
  fs.rmSync(TMP_EXTRACT, { recursive: true, force: true });

  latenciesMs.sort((a, b) => a - b);
  const medianMs = percentile(latenciesMs, 50);
  const p95Ms = percentile(latenciesMs, 95);
  const flagRatePer100 = totalUpdates > 0 ? Number(((updatesWithNewCaps / totalUpdates) * 100).toFixed(2)) : 0;

  console.table([
    {
      packagesTested: selected.length,
      updatesDiffed: totalUpdates,
      autoPassedNoNewCaps: updatesZeroNewCaps,
      newCapabilityUpdates: updatesWithNewCaps,
      unfilteredFlagRatePer100: flagRatePer100,
      medianTraceMs: medianMs,
      p95TraceMs: p95Ms,
    },
  ]);

  // Write bench/RESULTS.md
  fs.mkdirSync(path.dirname(RESULTS_PATH), { recursive: true });
  const md = `# WARRANT Benchmark & Evaluation Results

## 1. TRACE Capability Diff & Interventions Metric (Teammate 2)

- **Dataset:** ${selected.length} popular npm packages × last 5 stable releases (${totalUpdates} consecutive version updates evaluated)
- **Updates with zero new capabilities (inherited automatically):** ${updatesZeroNewCaps} / ${totalUpdates}
- **Updates introducing new capabilities (sent to W0–W4 review check):** ${updatesWithNewCaps} / ${totalUpdates} (${flagRatePer100} per 100 updates before W3/W4 PR auto-approval)
- **Target comparison:** Deck target is **< 5 manual reviews per 100 updates** once reviewed PRs (W3/W4) auto-pass.

### Sample Capability Changes Detected Across Real Releases
${flaggedExamples.length > 0 ? flaggedExamples.join("\n") : "- None detected in sampled releases."}

## 2. TRACE Static Analysis Overhead (Teammate 2)

- **Median AST extraction + capability diff latency:** ${medianMs} ms per package update
- **p95 AST extraction + capability diff latency:** ${p95Ms} ms per package update

## 3. Policy, AI Non-Escalation & Runtime Security (Teammates 1 & 3)

| Metric | Target | Result |
| :--- | :--- | :--- |
| Unwarranted credential requests denied (SHIELD broker) | 100% denied | _Fill from Teammate 3 broker test_ |
| Real secrets stolen in worm replay (SHIELD decoy/tripwire) | 0 secrets | _Fill from Teammate 3 worm replay_ |
| AI proposer fuzz test (hostile prompts raising W-level) | 0 escalations | _Fill from Teammate 1 Rego/fuzz test_ |
| Runtime egress hook overhead | < 5% | _Fill from Teammate 3 runtime test_ |
`;

  fs.writeFileSync(RESULTS_PATH, md, "utf-8");
  console.log(`Saved benchmark report to ${RESULTS_PATH}`);
}

main();