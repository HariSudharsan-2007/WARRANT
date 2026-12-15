import * as fs from "fs";
import * as path from "path";
import { execFileSync } from "child_process";
import { LineEvidence } from "./types";

export interface GitHostConfig {
  provider: "github" | "gitea" | "local";
  baseUrl?: string; // e.g. "https://api.github.com" or "http://localhost:3000/api/v1"
  owner?: string;
  repo?: string;
  token?: string;
  localPrFile?: string; // Optional JSON file mapping commit SHA -> PR review info for offline tests
}

export interface EvidenceResult {
  level: 0 | 1 | 2 | 3 | 4;
  lines: LineEvidence[];
}

const KNOWN_BOTS = new Set(["dependabot", "renovate", "github-actions", "snyk-bot"]);

function isHumanReviewer(username: string, author: string, pusher: string): boolean {
  if (!username) return false;
  const lower = username.toLowerCase();
  if (lower === author.toLowerCase() || lower === pusher.toLowerCase()) return false;
  if (lower.endsWith("[bot]") || KNOWN_BOTS.has(lower)) return false;
  return true;
}

/** Run git blame on a single file and line to get commit SHA and author */
function runGitBlame(
  repoDir: string,
  relFile: string,
  line: number
): { commit: string; author: string } | null {
  try {
    const fullFile = path.join(repoDir, relFile);
    if (!fs.existsSync(fullFile)) return null;

    const output = execFileSync(
      "git",
      ["blame", "-L", `${line},${line}`, "--porcelain", relFile],
      { cwd: repoDir, encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] }
    );

    const lines = output.split("\n");
    const firstLine = lines[0]?.trim();
    if (!firstLine) return null;

    const commit = firstLine.split(" ")[0];
    // All-zero commit SHA means uncommitted local code -> W0
    if (!commit || /^0+$/.test(commit)) return null;

    const authorLine = lines.find((l) => l.startsWith("author "));
    const author = authorLine ? authorLine.replace("author ", "").trim() : "";

    return { commit: commit.slice(0, 7), author };
  } catch {
    return null;
  }
}

/** Check if a commit exists on the default branch (main or master) */
function isCommitOnDefaultBranch(repoDir: string, commit: string): boolean {
  for (const branch of ["main", "master", "origin/main", "origin/master"]) {
    try {
      execFileSync("git", ["merge-base", "--is-ancestor", commit, branch], {
        cwd: repoDir,
        stdio: "ignore",
      });
      return true;
    } catch {
      // Try next branch name
    }
  }
  return false;
}

/** Deterministic W4 check: does the PR/issue text or CHANGELOG name the target host/command? */
function checkTargetMentioned(target: string, prText: string, repoDir?: string): boolean {
  if (!target || target === "dynamic") return false;
  // Strip protocol (https://) or port (:8443) so "https://testsvc.local:8443" matches "testsvc.local"
  const cleanTarget = target.replace(/^https?:\/\//, "").split(":")[0].toLowerCase();
  if (cleanTarget.length < 3) return false;

  if (prText.toLowerCase().includes(cleanTarget)) return true;

  if (repoDir) {
    const changelogPath = path.join(repoDir, "CHANGELOG.md");
    if (fs.existsSync(changelogPath)) {
      const changelog = fs.readFileSync(changelogPath, "utf-8").toLowerCase();
      if (changelog.includes(cleanTarget)) return true;
    }
  }
  return false;
}

/** Query GitHub, Gitea, or local PR metadata for independent human review + PR text */
async function lookupPullRequest(
  commit: string,
  author: string,
  hostConfig?: GitHostConfig
): Promise<{ pr: number | null; approvers: string[]; prText: string }> {
  if (!hostConfig) return { pr: null, approvers: [], prText: "" };

  // 1. Offline/fixture lookup file (great for deterministic unit tests & replays)
  if (hostConfig.localPrFile && fs.existsSync(hostConfig.localPrFile)) {
    const data = JSON.parse(fs.readFileSync(hostConfig.localPrFile, "utf-8"));
    const entry = data[commit];
    if (entry) {
      const validApprovers = (entry.approvers || []).filter((u: string) =>
        isHumanReviewer(u, author, entry.pusher || author)
      );
      return {
        pr: entry.pr ?? null,
        approvers: validApprovers,
        prText: `${entry.title || ""} ${entry.body || ""}`,
      };
    }
  }

  const headers: Record<string, string> = { Accept: "application/json" };
  if (hostConfig.token) {
    headers["Authorization"] =
      hostConfig.provider === "gitea"
        ? `token ${hostConfig.token}`
        : `Bearer ${hostConfig.token}`;
  }

  // 2. GitHub REST API lookup
  if (hostConfig.provider === "github" && hostConfig.owner && hostConfig.repo) {
    const api = hostConfig.baseUrl || "https://api.github.com";
    try {
      const prRes = await fetch(
        `${api}/repos/${hostConfig.owner}/${hostConfig.repo}/commits/${commit}/pulls`,
        { headers }
      );
      if (!prRes.ok) return { pr: null, approvers: [], prText: "" };
      const prs = (await prRes.json()) as any[];
      const mergedPr = prs.find((p) => p.merged_at);
      if (!mergedPr) return { pr: null, approvers: [], prText: "" };

      const revRes = await fetch(
        `${api}/repos/${hostConfig.owner}/${hostConfig.repo}/pulls/${mergedPr.number}/reviews`,
        { headers }
      );
      const reviews = revRes.ok ? ((await revRes.json()) as any[]) : [];
      const pusher = mergedPr.merged_by?.login || author;
      const approvers = reviews
        .filter((r) => r.state === "APPROVED")
        .map((r) => r.user?.login)
        .filter((u) => isHumanReviewer(u, author, pusher));

      return {
        pr: mergedPr.number,
        approvers: Array.from(new Set(approvers)),
        prText: `${mergedPr.title || ""} ${mergedPr.body || ""}`,
      };
    } catch {
      return { pr: null, approvers: [], prText: "" };
    }
  }

  // 3. Gitea REST API lookup (Teammate 3's local test bed)
  if (hostConfig.provider === "gitea" && hostConfig.owner && hostConfig.repo && hostConfig.baseUrl) {
    try {
      const prRes = await fetch(
        `${hostConfig.baseUrl}/repos/${hostConfig.owner}/${hostConfig.repo}/pulls?state=closed`,
        { headers }
      );
      if (!prRes.ok) return { pr: null, approvers: [], prText: "" };
      const prs = (await prRes.json()) as any[];
      const matched = prs.find(
        (p) => p.merged && p.merge_commit_sha && p.merge_commit_sha.startsWith(commit)
      );
      if (!matched) return { pr: null, approvers: [], prText: "" };

      const revRes = await fetch(
        `${hostConfig.baseUrl}/repos/${hostConfig.owner}/${hostConfig.repo}/pulls/${matched.number}/reviews`,
        { headers }
      );
      const reviews = revRes.ok ? ((await revRes.json()) as any[]) : [];
      const pusher = matched.merged_by?.login || author;
      const approvers = reviews
        .filter((r) => r.state === "APPROVED")
        .map((r) => r.user?.login)
        .filter((u) => isHumanReviewer(u, author, pusher));

      return {
        pr: matched.number,
        approvers: Array.from(new Set(approvers)),
        prText: `${matched.title || ""} ${matched.body || ""}`,
      };
    } catch {
      return { pr: null, approvers: [], prText: "" };
    }
  }

  return { pr: null, approvers: [], prText: "" };
}

/** Assign W0–W4 evidence level for a single capability */
export async function evaluateCapabilityEvidence(
  file: string,
  line: number,
  target: string,
  isNew: boolean,
  repoDir?: string,
  hostConfig?: GitHostConfig
): Promise<EvidenceResult> {
  // Unchanged capabilities inherit baseline W3 approval
  if (!isNew) {
    return {
      level: 3,
      lines: [{ line, commit: "inherited", on_main: true, pr: null, approvers: ["inherited"] }],
    };
  }

  // No Git repo or file not in Git -> W0 (exists only in published package)
  if (!repoDir || !fs.existsSync(path.join(repoDir, ".git"))) {
    return {
      level: 0,
      lines: [{ line, commit: null, on_main: false, pr: null, approvers: [] }],
    };
  }

  const blame = runGitBlame(repoDir, file, line);
  if (!blame) {
    return {
      level: 0,
      lines: [{ line, commit: null, on_main: false, pr: null, approvers: [] }],
    };
  }

  // Commit exists, check if it reached main/master
  const onMain = isCommitOnDefaultBranch(repoDir, blame.commit);
  if (!onMain) {
    return {
      level: 1,
      lines: [{ line, commit: blame.commit, on_main: false, pr: null, approvers: [] }],
    };
  }

  // On main -> check PR and independent human approver
  const { pr, approvers, prText } = await lookupPullRequest(blame.commit, blame.author, hostConfig);
  const evidenceLine: LineEvidence = {
    line,
    commit: blame.commit,
    on_main: true,
    pr,
    approvers,
  };

  if (approvers.length === 0) {
    return { level: 2, lines: [evidenceLine] }; // On main, no independent human review
  }

  // Independent human approved (W3); check if destination/command is named (W4)
  const targetNamed = checkTargetMentioned(target, prText, repoDir);
  return {
    level: targetNamed ? 4 : 3,
    lines: [evidenceLine],
  };
}