// Run several TRACE jobs in one process (one tsx start-up instead of one per package).
//   tsx trace/batch.ts jobs.json
// jobs.json: [{ "pkgName", "fromVersion", "toVersion", "oldDir", "newDir", "repoDir"?, "repoSubdir"?, "ref"?, "mainBranch"?,
//               "approvedScopePath"?, "host"?: GitHostConfig, "out": "trace.json" }]
// Prints one JSON line per job; exit 1 if any job failed.
import * as fs from "fs";
import * as path from "path";
import { runTrace } from "./index";

(async () => {
  const jobs = JSON.parse(fs.readFileSync(process.argv[2], "utf-8"));
  let failed = 0;
  for (const j of jobs) {
    try {
      const warnings: string[] = [];
      // host.tokenEnv names an environment variable holding the forge token, so it is never in jobs.json
      const host = j.host && j.host.tokenEnv ? { ...j.host, token: process.env[j.host.tokenEnv] } : j.host;
      const t = await runTrace({ ...j, hostConfig: host, onWarning: (w) => warnings.push(w) });
      fs.mkdirSync(path.dirname(path.resolve(j.out)), { recursive: true });
      fs.writeFileSync(j.out, JSON.stringify(t, null, 2) + "\n");
      const added = t.capabilities.filter((c) => c.new);
      console.log(JSON.stringify({ package: t.package, to: t.to, out: j.out, capabilities: t.capabilities.length, new: added.length, level: added.length ? Math.min(...added.map((c) => c.level)) : null, ...(warnings.length ? { warnings } : {}) }));
    } catch (e: any) {
      failed++;
      console.log(JSON.stringify({ package: j.pkgName, to: j.toVersion, error: String(e?.message ?? e) }));
    }
  }
  process.exit(failed ? 1 : 0);
})();
