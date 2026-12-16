import * as fs from "fs";
import * as path from "path";
import { execFileSync } from "child_process";
import { extractCapabilities } from "./extractor";
import { diffCapabilities } from "./diff";
import { evaluateCapabilityEvidence, GitHostConfig, PullRequests } from "./blame";
import { Capability, TraceOutput } from "./types";

function getArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  return idx !== -1 ? process.argv[idx + 1] : undefined;
}

export async function runTrace(params: {
  pkgName: string;
  fromVersion: string;
  toVersion: string;
  oldDir: string;
  newDir: string;
  repoDir?: string;
  repoSubdir?: string; // the package's folder inside repoDir (monorepos)
  ref?: string; // release ref in repoDir (e.g. v1.3.0); default HEAD
  mainBranch?: string;
  approvedScopePath?: string;
  hostConfig?: GitHostConfig;
  onWarning?: (message: string) => void; // e.g. a forge API that rate-limited the review lookups
}): Promise<TraceOutput> {
  const oldCaps = extractCapabilities(params.oldDir);
  const newCaps = extractCapabilities(params.newDir);
  const diffed = diffCapabilities(params.pkgName, oldCaps, newCaps, params.approvedScopePath);

  const prs = new PullRequests(params.hostConfig);
  let changelog: string | undefined;
  if (params.repoDir && fs.existsSync(path.join(params.repoDir, ".git"))) {
    const sub = (params.repoSubdir ?? "").replace(/\\/g, "/").replace(/^(\.\/)+|^\/+|\/+$/g, "");
    for (const file of sub && sub !== "." ? [`${sub}/CHANGELOG.md`, "CHANGELOG.md"] : ["CHANGELOG.md"]) {
      try {
        changelog = execFileSync("git", ["show", `${params.ref ?? "HEAD"}:${file}`], { cwd: params.repoDir, encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] });
        break;
      } catch { /* no changelog here */ }
    }
  }

  const capabilities: Capability[] = [];
  for (const cap of diffed) {
    // Every capability is traced, new or not: JUDGE needs evidence for routine
    // (in-scope) capabilities too, and recomputes every level from these lines.
    const evidence = await evaluateCapabilityEvidence(cap, {
      pkgDir: params.newDir, repoDir: params.repoDir, repoSubdir: params.repoSubdir, ref: params.ref, mainBranch: params.mainBranch, prs, changelog,
    });
    capabilities.push({
      id: cap.id,
      kind: cap.kind,
      target: cap.target,
      ...(cap.detail ? { detail: cap.detail } : {}),
      file: cap.file,
      line: cap.line,
      new: cap.new,
      level: evidence.level,
      lines: evidence.lines,
    });
  }

  for (const w of prs.warnings) params.onWarning?.(w);
  return { package: params.pkgName, from: params.fromVersion, to: params.toVersion, capabilities };
}

function hostFromArgs(): GitHostConfig | undefined {
  const prFile = getArg("--pr-file");
  if (prFile) return { provider: "local", localPrFile: prFile };
  const gitea = getArg("--gitea-url");
  const giteaRepo = getArg("--gitea-repo");
  if (gitea && giteaRepo) {
    const [owner, repo] = giteaRepo.split("/");
    return { provider: "gitea", baseUrl: gitea, owner, repo, token: process.env.GITEA_TOKEN };
  }
  const gh = getArg("--github-repo");
  if (gh) {
    const [owner, repo] = gh.split("/");
    return { provider: "github", baseUrl: getArg("--github-api"), owner, repo, token: process.env.GITHUB_TOKEN };
  }
  return undefined;
}

// CLI:
//   tsx trace/index.ts --pkg stats-client --from 1.2.0 --to 1.3.0 --old ./v1 --new ./v2 \
//     [--repo ./repo --ref v1.3.0 --repo-dir packages/x] [--pr-file prs.json | --gitea-url http://localhost:3000/api/v1 --gitea-repo owner/repo
//      | --github-repo owner/repo] [--scope approved-scope.yaml] [--out trace.json]
if (require.main === module) {
  (async () => {
    const oldDir = getArg("--old");
    const newDir = getArg("--new");
    if (!oldDir || !newDir) {
      console.error(
        "usage: tsx trace/index.ts --pkg <name> --from <v1> --to <v2> --old <dir1> --new <dir2> [--repo <gitDir> --ref <tag> --repo-dir <subdir>] " +
          "[--pr-file <json> | --gitea-url <api> --gitea-repo <owner/repo> | --github-repo <owner/repo>] [--scope <yaml>] [--out trace.json]"
      );
      process.exit(64);
    }
    const result = await runTrace({
      pkgName: getArg("--pkg") || "unknown-package",
      fromVersion: getArg("--from") || "0.0.0",
      toVersion: getArg("--to") || "0.0.1",
      oldDir,
      newDir,
      repoDir: getArg("--repo"),
      repoSubdir: getArg("--repo-dir"),
      ref: getArg("--ref"),
      mainBranch: getArg("--main"),
      approvedScopePath: getArg("--scope"),
      hostConfig: hostFromArgs(),
      onWarning: (w) => console.error(`trace: warning: ${w}`),
    });
    const json = JSON.stringify(result, null, 2) + "\n";
    const outPath = getArg("--out");
    if (outPath) {
      fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
      fs.writeFileSync(outPath, json, "utf-8");
      console.log(`Wrote ${outPath} (${result.capabilities.length} capabilities, ${result.capabilities.filter((c) => c.new).length} new)`);
    } else process.stdout.write(json);
  })().catch((e) => {
    console.error(`trace: ${e.message}`);
    process.exit(1);
  });
}
