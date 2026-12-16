// TRACE output types. They follow schemas/trace.schema.json, which JUDGE validates
// every trace against before it decides anything.

export type CapabilityKind =
  | "net.connect"
  | "proc.spawn"
  | "fs.read.secret"
  | "code.load"
  | "install.hook"
  | "config.write";

// Who approved the pull request that brought a line to the default branch.
// JUDGE counts an approver only if kind is "human", write is true, and the
// login is neither the author nor the pusher of the commit.
export interface Approver {
  login: string;
  kind: "human" | "bot" | "ai";
  write: boolean;
}

// Evidence for one source line behind a capability.
export interface LineEvidence {
  line: number;
  commit: string | null; // null: the line is in no commit (W0)
  on_main: boolean; // the commit is reachable from the default branch
  author: string | null;
  pusher: string | null; // who merged the PR, or who committed a direct push
  pr: number | null;
  approvers: Approver[];
  names_target: boolean; // the PR text or CHANGELOG names this exact host or command (W4)
}

// Canonical targets (the same shapes the runtime gate and approved-scope.yaml use):
//   net.connect     host:port      ("localhost:8443"; loopback names become localhost)
//   proc.spawn      program name   ("curl"; the full command is in detail)
//   fs.read.secret  path or env    ("~/.npmrc", ".npmrc", "env:NPM_TOKEN", "env:*")
//   config.write    path           (".claude/settings.json", "~/.vscode/tasks.json")
//   code.load       eval | new Function | dynamic-require | dynamic-import | vm
//   install.hook    hook name      ("preinstall"; the script is in detail)
// "dynamic" means the target could not be worked out statically.
export interface Capability {
  id: string;
  kind: CapabilityKind;
  target: string;
  detail?: string;
  file: string;
  line: number;
  new: boolean;
  level: 0 | 1 | 2 | 3 | 4; // TRACE's own estimate; JUDGE ignores it and recomputes from lines
  lines: LineEvidence[];
}

export interface TraceOutput {
  package: string;
  from: string;
  to: string;
  capabilities: Capability[];
}
