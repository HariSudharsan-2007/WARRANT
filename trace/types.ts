export type CapabilityKind =
  | "net.connect"
  | "proc.spawn"
  | "fs.read.secret"
  | "code.load"
  | "install.hook"
  | "config.write";

export interface LineEvidence {
  line: number;
  commit: string | null;
  on_main: boolean;
  pr: number | null;
  approvers: string[];
}

export interface Capability {
  id: string;
  kind: CapabilityKind;
  target: string;
  file: string;
  line: number;
  new: boolean;
  level: 0 | 1 | 2 | 3 | 4;
  lines: LineEvidence[];
}

export interface TraceOutput {
  package: string;
  from: string;
  to: string;
  capabilities: Capability[];
}