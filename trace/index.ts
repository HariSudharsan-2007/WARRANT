import * as fs from "fs";
import { extractCapabilities } from "./extractor";
import { diffCapabilities } from "./diff";
import { evaluateCapabilityEvidence, GitHostConfig } from "./blame";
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
  approvedScopePath?: string;
  hostConfig?: GitHostConfig;
}): Promise<TraceOutput> {
  const oldCaps = extractCapabilities(params.oldDir);
  const newCaps = extractCapabilities(params.newDir);
  const diffed = diffCapabilities(
    params.pkgName,
    oldCaps,
    newCaps,
    params.approvedScopePath
  );

  const capabilities: Capability[] = [];
  for (const cap of diffed) {
    const evidence = await evaluateCapabilityEvidence(
      cap.file,
      cap.line,
      cap.target,
      cap.new,
      params.repoDir,
      params.hostConfig
    );

    capabilities.push({
      id: cap.id,
      kind: cap.kind,
      target: cap.target,
      file: cap.file,
      line: cap.line,
      new: cap.new,
      level: evidence.level,
      lines: evidence.lines,
    });
  }

  return {
    package: params.pkgName,
    from: params.fromVersion,
    to: params.toVersion,
    capabilities,
  };
}

// CLI execution:
// npx tsx index.ts --pkg stats-client --from 1.2.0 --to 1.3.0 --old ./v1 --new ./v2 --repo ./repo --out trace.json
if (require.main === module) {
  (async () => {
    const pkgName = getArg("--pkg") || "unknown-package";
    const fromVersion = getArg("--from") || "0.0.0";
    const toVersion = getArg("--to") || "0.0.1";
    const oldDir = getArg("--old");
    const newDir = getArg("--new");
    const repoDir = getArg("--repo");
    const scopePath = getArg("--scope");
    const outPath = getArg("--out");
    const localPrFile = getArg("--pr-file");

    if (!oldDir || !newDir) {
      console.error(
        "Usage: npx tsx index.ts --pkg <name> --from <v1> --to <v2> --old <dir1> --new <dir2> [--repo <gitDir>] [--pr-file <json>] [--out trace.json]"
      );
      process.exit(1);
    }

    const hostConfig: GitHostConfig | undefined = localPrFile
      ? { provider: "local", localPrFile }
      : process.env.GITHUB_TOKEN && getArg("--github-repo")
      ? {
          provider: "github",
          owner: getArg("--github-repo")!.split("/")[0],
          repo: getArg("--github-repo")!.split("/")[1],
          token: process.env.GITHUB_TOKEN,
        }
      : undefined;

    const result = await runTrace({
      pkgName,
      fromVersion,
      toVersion,
      oldDir,
      newDir,
      repoDir,
      approvedScopePath: scopePath,
      hostConfig,
    });

    const json = JSON.stringify(result, null, 2);
    if (outPath) {
      fs.writeFileSync(outPath, json, "utf-8");
      console.log(`Wrote ${outPath} (${result.capabilities.length} capabilities)`);
    } else {
      console.log(json);
    }
  })();
}