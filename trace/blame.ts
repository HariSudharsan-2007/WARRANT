import * as fs from "fs";
import * as path from "path";
import { execFileSync } from "child_process";
import { Approver, LineEvidence } from "./types";

// Where TRACE looks up pull requests and reviews.
//   github: REST API (baseUrl defaults to https://api.github.com)
//   gitea:  REST API, e.g. http://localhost:3000/api/v1 (the Docker test bed)
//   local:  a JSON file of PR records, for offline runs and the lite test bed
export interface GitHostConfig {
  provider: "github" | "gitea" | "local";
  baseUrl?: string;
  owner?: string;
  repo?: string;
  token?: string;
  localPrFile?: string;
}

// Local PR records:
//   { "pulls": [ { "number": 1, "title": "...", "body": "...", "author": "maintainer",
//                  "merged_by": "maintainer", "merge_commit": "<sha>", "commits": ["<sha>", ...],
//                  "approvers": [ { "login": "reviewer", "kind": "human", "write": true } ] } ] }
// The older map form { "<sha>": { "pr": 42, "pusher": "...", "approvers": ["bob"], ... } } is still read;
// plain-string approvers there carry no write access (fail closed).

export interface EvidenceResult {
  level: 0 | 1 | 2 | 3 | 4;
  lines: LineEvidence[];
}

interface PRInfo {
  pr: number;
  author: string | null;
  pusher: string | null;
  approvers: Approver[];
  text: string;
}

const KNOWN_BOTS = new Set(["dependabot", "renovate", "github-actions", "snyk-bot", "greenkeeper", "mergify", "gitea-actions"]);
const AI_REVIEWERS = /copilot|coderabbit|codium|qodo|sourcery|sweep|claude|gemini|devin|codex|chatgpt|openai|ellipsis|graphite-app|cursor/i;

export function classifyLogin(login: string): Approver["kind"] {
  const l = login.toLowerCase();
  if (l.endsWith("[bot]") || KNOWN_BOTS.has(l)) return "bot";
  if (AI_REVIEWERS.test(l)) return "ai";
  return "human";
}

// The same rule as judge/policy/warrant.rego: an approver counts only if they are a
// human with write access who is neither the author nor the pusher of the commit.
export function lineLevel(l: LineEvidence): 0 | 1 | 2 | 3 | 4 {
  if (typeof l.commit !== "string") return 0;
  if (!l.on_main) return 1;
  const independent = l.approvers.some((a) => a.kind === "human" && a.write === true && a.login !== (l.author ?? "") && a.login !== (l.pusher ?? ""));
  if (!independent) return 2;
  return l.names_target ? 4 : 3;
}

// ---------- git ----------

function git(repoDir: string, args: string[]): string {
  return execFileSync("git", args, { cwd: repoDir, encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 });
}

interface Blame { commit: string; author: string; committer: string }

// One repository, read with as few git calls as possible: a file and its blame once
// per (ref, file), and the default branch's history once.
class Repo {
  private files = new Map<string, string | null>();
  private blames = new Map<string, Map<number, Blame> | null>();
  private main: Set<string> | null = null;
  constructor(private dir: string, private mainBranch?: string) {}

  show(ref: string, file: string): string | null {
    const k = `${ref}:${file}`;
    if (!this.files.has(k)) {
      try { this.files.set(k, git(this.dir, ["show", k])); } catch { this.files.set(k, null); }
    }
    return this.files.get(k)!;
  }

  blame(ref: string, file: string, line: number): Blame | null {
    const k = `${ref}:${file}`;
    if (!this.blames.has(k)) {
      let map: Map<number, Blame> | null = null;
      try {
        map = new Map();
        const meta = new Map<string, { author: string; committer: string }>();
        let cur: string | null = null, final = 0;
        for (const l of git(this.dir, ["blame", "--porcelain", ref, "--", file]).split("\n")) {
          const h = /^\^?([0-9a-f]{40}) \d+ (\d+)/.exec(l);
          if (h) { cur = h[1]; final = Number(h[2]); if (!meta.has(cur)) meta.set(cur, { author: "", committer: "" }); continue; }
          if (!cur) continue;
          if (l.startsWith("author ")) meta.get(cur)!.author = l.slice(7).trim();
          else if (l.startsWith("committer ")) meta.get(cur)!.committer = l.slice(10).trim();
          else if (l.startsWith("\t")) map.set(final, { commit: cur, ...meta.get(cur)! });
        }
      } catch { map = null; }
      this.blames.set(k, map);
    }
    const b = this.blames.get(k)?.get(line) ?? null;
    return b && !/^0+$/.test(b.commit) ? b : null; // all zeros: not committed
  }

  onDefaultBranch(commit: string): boolean {
    if (!this.main) {
      this.main = new Set();
      let refs: string[] = [];
      try { refs = git(this.dir, ["for-each-ref", "--format=%(refname:short)", "refs/heads", "refs/remotes"]).split("\n").map((s) => s.trim()); } catch { /* no refs */ }
      const wanted = this.mainBranch ? [this.mainBranch, `origin/${this.mainBranch}`] : ["main", "master", "origin/main", "origin/master"];
      const ref = wanted.find((w) => refs.includes(w));
      if (ref) {
        try { for (const c of git(this.dir, ["rev-list", ref]).split("\n")) if (c.trim()) this.main.add(c.trim()); } catch { /* empty */ }
      }
    }
    return [...this.main].some((c) => c.startsWith(commit) || commit.startsWith(c));
  }
}

const repos = new Map<string, Repo>();
function repoFor(dir: string, mainBranch?: string): Repo {
  const k = `${path.resolve(dir)}#${mainBranch ?? ""}`;
  if (!repos.has(k)) repos.set(k, new Repo(dir, mainBranch));
  return repos.get(k)!;
}

// Find the published line in the repository at the release ref. Line numbers can
// differ (a tarball can carry lines the repository never had), so match on content
// and take the occurrence nearest to the published line number.
function findLine(repoText: string, text: string, hint: number): number | null {
  const want = text.trim();
  if (!want) return null;
  const lines = repoText.split("\n");
  let best: number | null = null;
  lines.forEach((l, i) => {
    if (l.trim() === want && (best === null || Math.abs(i + 1 - hint) < Math.abs(best - hint))) best = i + 1;
  });
  return best;
}


// ---------- W4: does the PR text or CHANGELOG name this exact host or command? ----------

export function namesTarget(kind: string, target: string, text: string): boolean {
  if (!target || target === "dynamic" || !text) return false;
  const t = text.toLowerCase();
  if (kind === "net.connect") {
    const [host, port] = target.toLowerCase().split(/:(?=[^:]*$)/);
    if (t.includes(target.toLowerCase())) return true;
    // a bare host counts when it is specific (has a dot, is not loopback) and the port is a default one
    return host.includes(".") && host !== "localhost" && (port === "443" || port === "80" || port === "*") && t.includes(host);
  }
  if (kind === "proc.spawn") return new RegExp(`(^|[^a-z0-9_.-])${target.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9_-]|$)`, "i").test(text);
  return false;
}

// ---------- pull requests ----------

async function getJson(url: string, token: string | undefined, provider: string): Promise<{ ok: boolean; status: number; data: any }> {
  const headers: Record<string, string> = { Accept: "application/json" };
  // Gitea: an API token, or "user:password" (Basic auth, as in the local test bed)
  if (token) headers.Authorization = provider === "gitea" ? (token.includes(":") ? `Basic ${Buffer.from(token).toString("base64")}` : `token ${token}`) : `Bearer ${token}`;
  try {
    const r = await fetch(url, { headers });
    const data = r.ok ? await r.json() : null;
    return { ok: r.ok, status: r.status, data };
  } catch {
    return { ok: false, status: 0, data: null };
  }
}

function readLocal(file: string): any[] {
  const data = JSON.parse(fs.readFileSync(file, "utf-8"));
  if (Array.isArray(data)) return data;
  if (Array.isArray(data.pulls)) return data.pulls;
  // older map form: { sha: { pr, pusher, approvers: [...], title, body } }
  return Object.entries(data).map(([sha, e]: [string, any]) => ({
    number: e.pr, title: e.title, body: e.body, author: e.author ?? null, merged_by: e.pusher ?? null, commits: [sha], approvers: e.approvers ?? [],
  }));
}

const toApprover = (a: any): Approver | null =>
  typeof a === "string"
    ? { login: a, kind: classifyLogin(a), write: false }
    : a && typeof a.login === "string"
      ? { login: a.login, kind: a.kind ?? classifyLogin(a.login), write: a.write === true }
      : null;

export class PullRequests {
  private cache = new Map<string, Promise<PRInfo | null>>();
  private perms = new Map<string, Promise<boolean>>();
  /** Forge calls that failed (rate limit, auth, network): a missing PR then means "unknown", not "none". */
  readonly warnings: string[] = [];
  constructor(private host?: GitHostConfig) {}

  private async get(url: string, provider: string) {
    const r = await getJson(url, this.host?.token, provider);
    if (!r.ok && r.status !== 404) {
      const why = r.status === 0 ? "unreachable" : r.status === 403 || r.status === 429 ? `HTTP ${r.status} (rate limit or access; set ${provider === "github" ? "GITHUB_TOKEN" : "GITEA_TOKEN"})` : `HTTP ${r.status}`;
      const w = `${provider} API ${why}: ${url.replace(/\?.*$/, "")}`;
      if (!this.warnings.includes(w)) this.warnings.push(w);
    }
    return r;
  }

  find(commit: string): Promise<PRInfo | null> {
    if (!this.cache.has(commit)) this.cache.set(commit, this.lookup(commit));
    return this.cache.get(commit)!;
  }

  private async lookup(commit: string): Promise<PRInfo | null> {
    const h = this.host;
    if (!h) return null;
    const match = (sha: unknown) => typeof sha === "string" && sha.length >= 7 && (sha.startsWith(commit) || commit.startsWith(sha));

    if (h.provider === "local") {
      if (!h.localPrFile || !fs.existsSync(h.localPrFile)) return null;
      const p = readLocal(h.localPrFile).find((x) => match(x.merge_commit) || (x.commits ?? []).some(match));
      if (!p) return null;
      return {
        pr: p.number ?? null, author: p.author ?? null, pusher: p.merged_by ?? p.author ?? null,
        approvers: (p.approvers ?? []).map(toApprover).filter(Boolean) as Approver[], text: `${p.title ?? ""}\n${p.body ?? ""}`,
      };
    }

    if (!h.owner || !h.repo) return null;
    const repoApi = `${(h.baseUrl ?? (h.provider === "github" ? "https://api.github.com" : "")).replace(/\/$/, "")}/repos/${h.owner}/${h.repo}`;

    if (h.provider === "github") {
      const prs = await this.get(`${repoApi}/commits/${commit}/pulls`, h.provider);
      const pr = Array.isArray(prs.data) ? prs.data.find((p: any) => p.merged_at) : null;
      if (!pr) return null;
      const reviews = await this.get(`${repoApi}/pulls/${pr.number}/reviews?per_page=100`, h.provider);
      const approvers = new Map<string, Approver>();
      for (const r of Array.isArray(reviews.data) ? reviews.data : []) {
        if (r.state !== "APPROVED" || !r.user?.login) continue;
        const write = ["OWNER", "MEMBER", "COLLABORATOR"].includes(r.author_association);
        approvers.set(r.user.login, { login: r.user.login, kind: r.user.type === "Bot" ? "bot" : classifyLogin(r.user.login), write });
      }
      return { pr: pr.number, author: pr.user?.login ?? null, pusher: pr.merged_by?.login ?? pr.user?.login ?? null, approvers: [...approvers.values()], text: `${pr.title ?? ""}\n${pr.body ?? ""}` };
    }

    if (h.provider === "gitea") {
      // The commit a line blames to is usually a branch commit, not the merge commit,
      // so ask for the PR that contains it, then fall back to scanning merged PRs.
      let pr: any = null;
      const direct = await this.get(`${repoApi}/commits/${commit}/pull`, h.provider);
      if (direct.ok && direct.data?.number && direct.data.merged) pr = direct.data;
      if (!pr) {
        const list = await this.get(`${repoApi}/pulls?state=closed&limit=50`, h.provider);
        for (const p of Array.isArray(list.data) ? list.data : []) {
          if (!p.merged) continue;
          if (match(p.merge_commit_sha)) { pr = p; break; }
          const commits = await this.get(`${repoApi}/pulls/${p.number}/commits?limit=100`, h.provider);
          if (Array.isArray(commits.data) && commits.data.some((c: any) => match(c.sha))) { pr = p; break; }
        }
      }
      if (!pr) return null;
      const reviews = await this.get(`${repoApi}/pulls/${pr.number}/reviews`, h.provider);
      const approvers: Approver[] = [];
      for (const r of Array.isArray(reviews.data) ? reviews.data : []) {
        if (r.state !== "APPROVED" || r.dismissed || !r.user?.login) continue;
        const login = r.user.login;
        if (approvers.some((a) => a.login === login)) continue;
        approvers.push({ login, kind: classifyLogin(login), write: await this.canWrite(repoApi, login) });
      }
      return { pr: pr.number, author: pr.user?.login ?? null, pusher: pr.merged_by?.login ?? pr.user?.login ?? null, approvers, text: `${pr.title ?? ""}\n${pr.body ?? ""}` };
    }
    return null;
  }

  private canWrite(repoApi: string, login: string): Promise<boolean> {
    const key = `${repoApi}#${login}`;
    if (!this.perms.has(key)) {
      this.perms.set(key, (async () => {
        if (this.host?.owner === login) return true;
        const r = await this.get(`${repoApi}/collaborators/${encodeURIComponent(login)}/permission`, "gitea");
        return ["write", "admin", "owner"].includes(String(r.data?.permission ?? "").toLowerCase());
      })());
    }
    return this.perms.get(key)!;
  }
}

// ---------- evidence for one capability ----------

export interface EvidenceOptions {
  pkgDir: string; // the published package contents
  repoDir?: string; // a clone of the package's source repository
  repoSubdir?: string; // the package's folder in that repository (monorepos), default its root
  ref?: string; // the release ref in that repository (tag), default HEAD
  mainBranch?: string;
  prs?: PullRequests;
  changelog?: string; // CHANGELOG text at the release ref, for W4
}

/** Trace every source line behind one capability to its commit and review, and give the weakest level. */
export async function evaluateCapabilityEvidence(
  cap: { kind: string; target: string; file: string; line: number; lines?: number[] },
  o: EvidenceOptions
): Promise<EvidenceResult> {
  const ref = o.ref ?? "HEAD";
  const pkgText = fs.existsSync(path.join(o.pkgDir, cap.file)) ? fs.readFileSync(path.join(o.pkgDir, cap.file), "utf-8").split("\n") : [];
  const repo = o.repoDir && fs.existsSync(path.join(o.repoDir, ".git")) ? repoFor(o.repoDir, o.mainBranch) : null;
  const sub = (o.repoSubdir ?? "").replace(/\\/g, "/").replace(/^(\.\/)+|^\/+|\/+$/g, "");
  const repoFile = sub && sub !== "." ? `${sub}/${cap.file}` : cap.file;
  const repoText = repo ? repo.show(ref, repoFile) : null;
  const out: LineEvidence[] = [];

  for (const line of cap.lines?.length ? cap.lines : [cap.line]) {
    const none: LineEvidence = { line, commit: null, on_main: false, author: null, pusher: null, pr: null, approvers: [], names_target: false };
    const at = repoText !== null ? findLine(repoText, pkgText[line - 1] ?? "", line) : null;
    const b = at !== null ? repo!.blame(ref, repoFile, at) : null;
    if (!b) { out.push(none); continue; } // in no commit of the release: W0

    const onMain = repo!.onDefaultBranch(b.commit);
    const pr = onMain && o.prs ? await o.prs.find(b.commit) : null;
    const text = `${pr?.text ?? ""}\n${o.changelog ?? ""}`;
    // The forge stops a PR's author approving their own PR, but not a reviewer approving
    // a PR that carries their own commit: then the commit's author is the one to name.
    const selfReview = pr?.approvers.find((a) => a.login.toLowerCase() === (b.author ?? "").toLowerCase());
    out.push({
      line,
      commit: b.commit.slice(0, 12),
      on_main: onMain,
      author: selfReview ? selfReview.login : pr?.author ?? b.author ?? null,
      pusher: pr ? pr.pusher : b.committer || b.author || null,
      pr: pr?.pr ?? null,
      approvers: pr?.approvers ?? [],
      names_target: !!pr && namesTarget(cap.kind, cap.target, text),
    });
  }
  const level = Math.min(...out.map(lineLevel)) as EvidenceResult["level"];
  return { level, lines: out };
}
