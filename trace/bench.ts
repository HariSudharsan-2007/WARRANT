import * as fs from "fs";
import * as path from "path";
import * as zlib from "zlib";
import { performance } from "perf_hooks";
import { extractCapabilities } from "./extractor";
import { diffCapabilities } from "./diff";

const CACHE_DIR = path.join(__dirname, ".cache");
const TMP_EXTRACT = path.join(__dirname, ".bench-tmp");
const RESULTS_MD = path.join(__dirname, "..", "bench", "RESULTS-trace.md");
const RESULTS_JSON = path.join(__dirname, "..", "bench", "trace-bench.json");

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
  // abbreviated metadata: versions and tarball URLs only (full documents can be tens of MB)
  const res = await fetch(url, { headers: { Accept: "application/vnd.npm.install-v1+json" } });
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
  const pkgLimit = Number(process.argv[2] || 50);
  const selected = TOP_PACKAGES.slice(0, pkgLimit);
  console.log(`TRACE benchmark: ${selected.length} npm packages, last 5 releases of the latest major each (static reading only, nothing is installed or run)`);

  let totalUpdates = 0;
  let updatesWithNewCaps = 0;
  const failed: string[] = [];
  const latenciesMs: number[] = [];
  const byKind: Record<string, number> = {};
  const flagged: { pkg: string; from: string; to: string; caps: string[] }[] = [];
  // what the extractor sees in the newest version of each package (shows it is not blind)
  const present = new Map<string, { kind: string; target: string }[]>();

  for (const pkg of selected) {
    try {
      const safeName = pkg.replace("/", "__");
      const meta = await fetchCachedJson(`https://registry.npmjs.org/${pkg}`, `meta-${safeName}`);
      const allVersions = Object.keys(meta.versions || {})
        .filter((v) => /^\d+\.\d+\.\d+$/.test(v))
        .sort((a, b) => {
          const pa = a.split(".").map(Number), pb = b.split(".").map(Number);
          return pa[0] - pb[0] || pa[1] - pb[1] || pa[2] - pb[2];
        });
      const latestMajor = allVersions[allVersions.length - 1]?.split(".")[0];
      const recent = allVersions.filter((v) => v.startsWith(`${latestMajor}.`)).slice(-5); // up to 4 updates per package
      if (recent.length < 2) continue;

      for (let i = 1; i < recent.length; i++) {
        const vOld = recent[i - 1], vNew = recent[i];
        const tarOldUrl = meta.versions[vOld]?.dist?.tarball, tarNewUrl = meta.versions[vNew]?.dist?.tarball;
        if (!tarOldUrl || !tarNewUrl) continue;
        const bufOld = await fetchCachedBuffer(tarOldUrl, `tgz-${safeName}-${vOld}`);
        const bufNew = await fetchCachedBuffer(tarNewUrl, `tgz-${safeName}-${vNew}`);
        fs.rmSync(TMP_EXTRACT, { recursive: true, force: true });
        const dirOld = path.join(TMP_EXTRACT, "old"), dirNew = path.join(TMP_EXTRACT, "new");
        extractTgz(bufOld, dirOld);
        extractTgz(bufNew, dirNew);

        const t0 = performance.now();
        const diffed = diffCapabilities(pkg, extractCapabilities(dirOld), extractCapabilities(dirNew));
        latenciesMs.push(performance.now() - t0);
        totalUpdates++;

        present.set(pkg, diffed.map((c) => ({ kind: c.kind, target: c.target })));
        const added = [...new Set(diffed.filter((c) => c.new).map((c) => `${c.kind} ${c.target}`))];
        if (added.length) {
          updatesWithNewCaps++;
          for (const k of new Set(diffed.filter((c) => c.new).map((c) => c.kind))) byKind[k] = (byKind[k] ?? 0) + 1;
          flagged.push({ pkg, from: vOld, to: vNew, caps: added });
        }
      }
      process.stdout.write(".");
    } catch (e: any) {
      failed.push(`${pkg} (${String(e?.message ?? e).slice(0, 80)})`);
      process.stdout.write("x");
    }
  }
  console.log("\n");
  fs.rmSync(TMP_EXTRACT, { recursive: true, force: true });

  latenciesMs.sort((a, b) => a - b);
  const seen = { packages_with_capabilities: 0, sites: 0, resolved: 0, dynamic: 0, by_kind: {} as Record<string, number>, packages_by_kind: {} as Record<string, number> };
  for (const caps of present.values()) {
    if (caps.length) seen.packages_with_capabilities++;
    for (const c of caps) {
      seen.sites++;
      if (c.target === "dynamic") seen.dynamic++;
      else seen.resolved++;
      seen.by_kind[c.kind] = (seen.by_kind[c.kind] ?? 0) + 1;
    }
    for (const k of new Set(caps.map((c) => c.kind))) seen.packages_by_kind[k] = (seen.packages_by_kind[k] ?? 0) + 1;
  }
  const kindsLine = Object.entries(seen.packages_by_kind).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(", ");
  const result = {
    measured_at: new Date().toISOString(),
    packages_requested: selected.length,
    packages_failed: failed,
    updates: totalUpdates,
    updates_with_new_capabilities: updatesWithNewCaps,
    updates_with_no_new_capabilities: totalUpdates - updatesWithNewCaps,
    per_100_updates: totalUpdates ? Number(((updatesWithNewCaps / totalUpdates) * 100).toFixed(2)) : 0,
    updates_by_kind: byKind,
    median_ms: percentile(latenciesMs, 50),
    p95_ms: percentile(latenciesMs, 95),
    newest_versions: { packages: present.size, ...seen },
    flagged,
  };
  console.table([{ updates: result.updates, flagged: result.updates_with_new_capabilities, per100: result.per_100_updates, medianMs: result.median_ms, p95Ms: result.p95_ms, failed: failed.length }]);

  fs.mkdirSync(path.dirname(RESULTS_JSON), { recursive: true });
  fs.writeFileSync(RESULTS_JSON, JSON.stringify(result, null, 2) + "\n");
  const md = `# TRACE benchmark (Teammate 2)

Generated by \`npm run bench:trace\` (trace/bench.ts) on ${result.measured_at.slice(0, 10)}. Raw numbers: \`bench/trace-bench.json\`.

- **Dataset:** ${selected.length} popular npm packages, last 5 releases of each package's latest major: **${totalUpdates} consecutive updates** from the ${present.size} packages with at least two such releases (${failed.length} package(s) could not be read${failed.length ? `: ${failed.join("; ")}` : ""}).
- **Updates that add no new capability:** ${result.updates_with_no_new_capabilities} of ${totalUpdates}. JUDGE needs only default-branch evidence (W2) for these.
- **Updates that add at least one new capability:** ${updatesWithNewCaps} of ${totalUpdates} (**${result.per_100_updates} per 100 updates**). Each needs W3 (an independent reviewed PR) or W4; ones that have it pass without a manual review.
- **By kind (updates):** ${Object.entries(byKind).map(([k, v]) => `${k} ${v}`).join(", ") || "none"}.
- **What TRACE sees in the newest version of each package** (capabilities that are there, new or not): ${seen.packages_with_capabilities} of ${present.size} packages have at least one; ${seen.sites} capability sites, ${seen.resolved} with a resolved target and ${seen.dynamic} \`dynamic\`. Packages by kind: ${kindsLine || "none"}.
- **TRACE time (AST extraction + capability diff, both versions):** median ${result.median_ms} ms, p95 ${result.p95_ms} ms per update.

What this measures: static reading of the published tarballs only. Secret reads count only for credential-like
environment names (the runtime gate's list) and known secret files; NODE_ENV, TZ and similar are not capabilities.
Targets that cannot be worked out statically show as \`dynamic\`; a new call site with a dynamic target still counts as new.
This run does not look up git evidence, so it says how often a review would be needed, not how many updates already have one.

### Updates with new capabilities

| Package | Update | New capabilities |
| :--- | :--- | :--- |
${flagged.map((f) => `| ${f.pkg} | ${f.from} → ${f.to} | ${f.caps.slice(0, 6).map((c) => `\`${c}\``).join(", ")}${f.caps.length > 6 ? `, +${f.caps.length - 6} more` : ""} |`).join("\n") || "| none | | |"}
`;
  fs.writeFileSync(RESULTS_MD, md);
  console.log(`Saved ${path.relative(process.cwd(), RESULTS_MD)} and ${path.relative(process.cwd(), RESULTS_JSON)}`);
}

main();
