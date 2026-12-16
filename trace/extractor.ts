import * as fs from "fs";
import * as path from "path";
import * as acorn from "acorn";
import * as walk from "acorn-walk";
import { CapabilityKind } from "./types";

// Secret files, config files and secret env names: one definition shared with the
// runtime gate, so TRACE and the gate agree on what a secret is.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const patterns: {
  isSecretPath(p: string): boolean;
  isConfigPath(p: string): boolean;
  isSecretEnv(name: string): boolean;
} = require("../guard/runtime/lib/patterns.js");

export interface RawCapability {
  kind: CapabilityKind;
  target: string; // canonical target, see types.ts
  detail?: string; // the source form, for people (URL, command line, script)
  file: string;
  line: number; // line of the call
  lines: number[]; // the call line plus the lines that define its target (a const host, a path)
  snippet: string; // normalised call text, for people
  via: string; // what was called ("http.request", "child_process.exec"); identifies a call whose target is "dynamic"
}

// ---------- targets ----------

const DEFAULT_PORT: Record<string, string> = { "http:": "80", "https:": "443", "ws:": "80", "wss:": "443" };

export function normHost(h: string): string {
  h = String(h).trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (h === "localhost" || h === "::1" || /^127\.\d+\.\d+\.\d+$/.test(h) || h.endsWith(".localhost")) return "localhost";
  return h;
}

export function hostPort(host: unknown, port: unknown): string | null {
  if (typeof host !== "string" || !host || host.includes("*") || /\s/.test(host)) return null;
  let h = host;
  let p = port === undefined || port === null || port === "" ? undefined : String(port);
  // "host:port" in a host field
  const m = /^([^:[\]]+):(\d+)$/.exec(h);
  if (m) { h = m[1]; p = p ?? m[2]; }
  if (p !== undefined && !/^\d+$/.test(p)) p = "*";
  const n = normHost(h);
  return `${n.includes(":") ? `[${n}]` : n}:${p ?? "*"}`;
}

export function netFromUrl(s: unknown): string | null {
  if (typeof s !== "string" || !/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return null;
  try {
    const u = new URL(s);
    if (!u.hostname || u.hostname.includes("*") || s.split("/")[2]?.includes("*")) return null;
    return hostPort(u.hostname, u.port || (Object.hasOwn(DEFAULT_PORT, u.protocol) ? DEFAULT_PORT[u.protocol] : "*"));
  } catch {
    return null;
  }
}

export function program(cmd: string, shell: boolean): string {
  let c = String(cmd).trim();
  if (shell) c = c.startsWith('"') ? c.slice(1, Math.max(1, c.indexOf('"', 1))) : c.split(/\s+/)[0];
  c = c.replace(/\\/g, "/");
  c = c.slice(c.lastIndexOf("/") + 1).toLowerCase().replace(/\.(exe|cmd|bat|com|ps1)$/, "");
  return !c || c.includes("*") ? "dynamic" : c;
}

// Paths from source code: "~/.npmrc" (home), otherwise relative to wherever the code
// runs (".npmrc", ".claude/settings.json"). Unresolved leading parts are dropped.
export function canonPath(s: string): string | null {
  let p = String(s).replace(/\\/g, "/").replace(/\/{2,}/g, "/").replace(/\/\.\//g, "/");
  if (p === "~" || p.startsWith("~/")) return p;
  if (/^[a-z]:\//i.test(p) || p.startsWith("/")) return p; // absolute
  p = p.replace(/^(\.\/)+/, "");
  // drop unresolved prefixes: "*/x", "*x/y" -> keep only fully known trailing segments
  const segs = p.split("/");
  let i = segs.length;
  while (i > 0 && !segs[i - 1].includes("*")) i--;
  const tail = segs.slice(i).filter((x) => x && x !== ".");
  return tail.length ? tail.join("/") : null;
}

// ---------- values: a tiny constant evaluator ----------

const STAR = "*";
type Val = { v: any; lines: number[] } | null; // objects hold Val per property

interface Ctx {
  consts: Map<string, any>; // name -> init node (null when declared more than once)
  aliases: Map<string, { mod: string; member?: string }>;
  seen: Set<any>;
}

const normMod = (m: string) => {
  m = m.replace(/^node:/, "");
  if (m === "fs/promises" || m === "graceful-fs" || m === "fs-extra") return "fs";
  if (m === "path/posix" || m === "path/win32") return "path";
  return m;
};

function keyName(k: any): string | null {
  if (!k) return null;
  if (k.type === "Identifier") return k.name;
  if (k.type === "Literal") return String(k.value);
  return null;
}

function requireOf(n: any): { mod: string; member?: string } | null {
  if (n?.type === "CallExpression" && n.callee.type === "Identifier" && n.callee.name === "require" && n.arguments[0]?.type === "Literal" && typeof n.arguments[0].value === "string")
    return { mod: normMod(n.arguments[0].value) };
  if (n?.type === "MemberExpression" && !n.computed) {
    const r = requireOf(n.object);
    if (r && !r.member) return { mod: r.mod, member: n.property.name };
  }
  if (n?.type === "AwaitExpression") return requireOf(n.argument);
  // bundler interop: __toESM(require("http")), _interopRequireDefault(require("fs")), __importStar(...)
  if (n?.type === "CallExpression" && n.callee.type === "Identifier" && INTEROP.test(n.callee.name) && n.arguments[0]) {
    const r = requireOf(n.arguments[0]);
    if (r && !r.member) return r;
  }
  return null;
}

const INTEROP = /^(__toESM|__toCommonJS|__importDefault|__importStar|_interopRequireDefault|_interopRequireWildcard|_interop_require_default|_interop_require_wildcard|interopDefault)\d*$/;

function collect(ast: any): Ctx {
  const consts = new Map<string, any>();
  const aliases = new Map<string, { mod: string; member?: string }>();
  walk.simple(ast, {
    VariableDeclarator(n: any) {
      if (!n.init) return;
      const req = requireOf(n.init);
      if (n.id.type === "Identifier") {
        if (req) aliases.set(n.id.name, req);
        consts.set(n.id.name, consts.has(n.id.name) ? null : n.init);
      } else if (n.id.type === "ObjectPattern") {
        for (const p of n.id.properties) {
          if (p.type !== "Property") continue;
          const key = keyName(p.key);
          const local = p.value.type === "Identifier" ? p.value.name : p.value.type === "AssignmentPattern" && p.value.left.type === "Identifier" ? p.value.left.name : null;
          if (!key || !local) continue;
          if (req && !req.member) aliases.set(local, { mod: req.mod, member: key });
          consts.set(local, null);
        }
      }
    },
    ImportDeclaration(n: any) {
      const mod = normMod(String(n.source.value));
      for (const s of n.specifiers) {
        if (s.type === "ImportSpecifier") aliases.set(s.local.name, { mod, member: keyName(s.imported) ?? undefined });
        else aliases.set(s.local.name, { mod });
      }
    },
  });
  // Second pass: a variable that is ever assigned a module or a module function, or a
  // choice that includes one, may be that module or function:
  //   transport = isHttpsRequest ? https : http     (axios, among other transports)
  //   const send = (isHttps ? https : http).request (node-fetch)
  //   const request = isSecure ? https.request : http.request (ws)
  // For finding capabilities "may" is enough: the call is reported, with a dynamic
  // target unless the arguments say more.
  type Alias = { mod: string; member?: string };
  const assigned = new Map<string, Alias>();
  const aliasOf = (e: any): Alias | null => {
    if (!e) return null;
    if (e.type === "Identifier") return aliases.get(e.name) ?? null;
    if (e.type === "MemberExpression" && !e.computed && e.property.type === "Identifier") {
      const o = aliasOf(e.object);
      return o && !o.member ? { mod: o.mod, member: e.property.name } : null;
    }
    if (e.type === "ConditionalExpression") return aliasOf(e.consequent) ?? aliasOf(e.alternate);
    if (e.type === "LogicalExpression") return aliasOf(e.left) ?? aliasOf(e.right);
    return null;
  };
  const note = (name: string, e: any) => {
    if (aliases.has(name) || assigned.has(name)) return;
    const a = aliasOf(e);
    if (a) assigned.set(name, a);
  };
  walk.simple(ast, {
    VariableDeclarator(n: any) { if (n.init && n.id.type === "Identifier") note(n.id.name, n.init); },
    AssignmentExpression(n: any) { if (n.operator === "=" && n.left.type === "Identifier") note(n.left.name, n.right); },
  });
  for (const [name, a] of assigned) aliases.set(name, a);
  return { consts, aliases, seen: new Set() };
}

// "http.request", "child_process.exec", "fs.readFileSync", "path.join", "os.homedir", "globalThis.fetch"
function calleeName(c: any, ctx: Ctx): string {
  if (!c) return "";
  if (c.type === "Identifier") {
    const a = ctx.aliases.get(c.name);
    if (a) return a.member ? `${a.mod}.${a.member}` : a.mod;
    return c.name;
  }
  if (c.type === "MemberExpression" && !c.computed && c.property.type === "Identifier") {
    const req = requireOf(c.object);
    const obj = req ? (req.member ? `${req.mod}.${req.member}` : req.mod) : calleeName(c.object, ctx);
    if (c.property.name === "default" && obj && !obj.includes(".")) return obj; // import_http.default (bundler interop)
    return obj ? `${obj}.${c.property.name}` : "";
  }
  if (c.type === "CallExpression") {
    const req = requireOf(c);
    if (req) return req.mod;
  }
  return "";
}

const scalar = (x: Val): string | null => (x && (typeof x.v === "string" || typeof x.v === "number") ? String(x.v) : null);

function joinPath(parts: string[]): string {
  return parts.filter((p) => p !== "").join("/").replace(/\/{2,}/g, "/");
}

function ev(n: any, ctx: Ctx, d = 0): Val {
  if (!n || d > 10) return null;
  const ln = n.loc?.start.line ?? 0;
  switch (n.type) {
    case "Literal":
      return ["string", "number", "boolean"].includes(typeof n.value) ? { v: n.value, lines: [ln] } : null;
    case "TemplateLiteral": {
      let s = "";
      const lines = [ln];
      n.quasis.forEach((q: any, i: number) => {
        s += q.value.cooked ?? q.value.raw;
        if (i < n.expressions.length) {
          const e = ev(n.expressions[i], ctx, d + 1);
          const sv = scalar(e);
          if (sv !== null) { s += sv; lines.push(...e!.lines); } else s += STAR;
        }
      });
      return { v: s, lines };
    }
    case "Identifier": {
      const init = ctx.consts.get(n.name);
      if (!init || ctx.seen.has(init)) return null;
      ctx.seen.add(init);
      const r = ev(init, ctx, d + 1);
      ctx.seen.delete(init);
      return r;
    }
    case "MemberExpression": {
      const key = n.computed ? scalar(ev(n.property, ctx, d + 1)) : n.property.name;
      if (key === null || key === undefined) return null;
      const o = ev(n.object, ctx, d + 1);
      if (!o || !o.v || typeof o.v !== "object") return null;
      return Object.hasOwn(o.v, key) ? (o.v as Record<string, Val>)[key] ?? null : null; // own keys only (not "constructor", "__proto__")
    }
    case "ObjectExpression": {
      const o: Record<string, Val> = Object.create(null);
      for (const p of n.properties) {
        if (p.type === "SpreadElement") {
          const s = ev(p.argument, ctx, d + 1);
          if (s && s.v && typeof s.v === "object") Object.assign(o, s.v);
          continue;
        }
        const k = p.computed ? scalar(ev(p.key, ctx, d + 1)) : keyName(p.key);
        if (k === null) continue;
        const val = ev(p.value, ctx, d + 1);
        if (val) o[k] = val;
      }
      return { v: o, lines: [ln] };
    }
    case "BinaryExpression": {
      if (n.operator !== "+") return null;
      const a = ev(n.left, ctx, d + 1), b = ev(n.right, ctx, d + 1);
      const sa = scalar(a), sb = scalar(b);
      if (sa === null && sb === null) return null;
      return { v: (sa ?? STAR) + (sb ?? STAR), lines: [...(a?.lines ?? []), ...(b?.lines ?? [])] };
    }
    case "LogicalExpression":
      return ev(n.left, ctx, d + 1) ?? ev(n.right, ctx, d + 1);
    case "AwaitExpression":
      return ev(n.argument, ctx, d + 1);
    case "CallExpression": {
      const name = calleeName(n.callee, ctx);
      if (name === "os.homedir") return { v: "~", lines: [ln] };
      if (name === "process.cwd") return { v: ".", lines: [ln] };
      if (/^path(\.posix|\.win32)?\.(join|resolve)$/.test(name)) {
        const lines = [ln];
        const parts = n.arguments.map((a: any) => {
          const r = ev(a, ctx, d + 1);
          const s = scalar(r);
          if (s !== null) { lines.push(...r!.lines); return s; }
          return STAR;
        });
        return { v: joinPath(parts), lines };
      }
      if (name === "String" && n.arguments[0]) return ev(n.arguments[0], ctx, d + 1);
      return null;
    }
    case "NewExpression": {
      if (n.callee.type === "Identifier" && n.callee.name === "URL") {
        const a = ev(n.arguments[0], ctx, d + 1), b = n.arguments[1] ? ev(n.arguments[1], ctx, d + 1) : null;
        const sa = scalar(a), sb = scalar(b);
        try {
          if (sa !== null && (n.arguments.length < 2 || sb !== null)) return { v: new URL(sa, sb ?? undefined).href, lines: [...a!.lines, ...(b?.lines ?? [])] };
        } catch { /* not a URL */ }
      }
      return null;
    }
    default:
      return null;
  }
}

const unwrap = (x: Val): any => {
  if (!x) return undefined;
  if (x.v && typeof x.v === "object") {
    const o: Record<string, any> = Object.create(null);
    for (const [k, v] of Object.entries(x.v as Record<string, Val>)) o[k] = unwrap(v);
    return o;
  }
  return x.v;
};

const valLines = (x: Val): number[] => {
  if (!x) return [];
  if (x.v && typeof x.v === "object") return [...x.lines, ...Object.values(x.v as Record<string, Val>).flatMap(valLines)];
  return x.lines;
};

// ---------- what a call does ----------

const NET: Record<string, Set<string>> = {
  http: new Set(["request", "get"]),
  https: new Set(["request", "get"]),
  http2: new Set(["connect"]),
  net: new Set(["connect", "createConnection"]),
  tls: new Set(["connect"]),
  axios: new Set(["get", "post", "put", "delete", "patch", "head", "request"]),
  undici: new Set(["request", "fetch", "stream"]),
};
const NET_DEFAULT_CALL = new Set(["axios", "got", "node-fetch", "undici.fetch", "fetch", "globalThis.fetch", "global.fetch", "window.fetch", "self.fetch"]);
const FETCH_REFS = new Set(["fetch", "globalThis.fetch", "global.fetch", "window.fetch", "self.fetch", "node-fetch", "undici.fetch"]);
const PROC = new Set(["exec", "execSync", "execFile", "execFileSync", "spawn", "spawnSync", "fork"]);
const FS_READ = new Set(["readFile", "readFileSync", "createReadStream", "open", "openSync"]);
const FS_WRITE_ARG0 = new Set(["writeFile", "writeFileSync", "appendFile", "appendFileSync", "createWriteStream", "outputFile", "outputFileSync", "writeJson", "writeJsonSync"]);
const FS_WRITE_ARG1 = new Set(["copyFile", "copyFileSync", "rename", "renameSync", "symlink", "symlinkSync", "cp", "cpSync"]);
const VM = new Set(["runInThisContext", "runInNewContext", "runInContext", "compileFunction", "Script"]);

function netTarget(mod: string, args: any[], ctx: Ctx): { target: string; detail?: string; lines: number[] } {
  const a0 = ev(args[0], ctx);
  const lines = valLines(a0);
  const s0 = scalar(a0);
  if (typeof a0?.v === "number" && mod === "net") {
    const host = scalar(ev(args[1], ctx)) ?? "localhost";
    const t = hostPort(host, a0.v);
    return { target: t ?? "dynamic", lines };
  }
  if (s0 !== null) {
    const t = netFromUrl(s0) ?? (mod === "net" || mod === "tls" ? hostPort(s0, undefined) : null);
    return { target: t ?? "dynamic", detail: s0, lines };
  }
  const o = unwrap(a0);
  if (o && typeof o === "object") {
    if (typeof o.url === "string") return { target: netFromUrl(o.url) ?? "dynamic", detail: o.url, lines };
    const proto = typeof o.protocol === "string" ? o.protocol : mod === "https" || mod === "tls" ? "https:" : mod === "http" ? "http:" : "";
    const port = o.port ?? (Object.hasOwn(DEFAULT_PORT, proto) ? DEFAULT_PORT[proto] : undefined);
    const t = hostPort(o.hostname ?? o.host, port);
    if (t) return { target: t, lines };
  }
  return { target: "dynamic", lines };
}

// ---------- extraction ----------

function getJsFiles(dir: string, baseDir: string = dir): string[] {
  let results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".git") continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) results = results.concat(getJsFiles(fullPath, baseDir));
    else if (/\.(c|m)?js$/.test(entry.name)) results.push(path.relative(baseDir, fullPath).replace(/\\/g, "/"));
  }
  return results.sort();
}

function parse(code: string): any | null {
  const base = { ecmaVersion: "latest" as const, locations: true, allowHashBang: true, allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true, allowImportExportEverywhere: true };
  for (const sourceType of ["module", "script"] as const) {
    try {
      return acorn.parse(code, { ...base, sourceType });
    } catch { /* try the other source type */ }
  }
  return null;
}

const isProcessEnv = (n: any) =>
  n?.type === "MemberExpression" && !n.computed && n.object.type === "Identifier" && n.object.name === "process" && n.property.name === "env";

export function extractFile(code: string, relFile: string): RawCapability[] {
  const found: RawCapability[] = [];
  const ast = parse(code);
  if (!ast) return found;
  const ctx = collect(ast);
  const snip = (n: any) => code.slice(n.start, n.end).replace(/\s+/g, " ").slice(0, 200);
  const add = (kind: CapabilityKind, target: string, n: any, extraLines: number[] = [], detail?: string) => {
    const line = n.loc?.start.line ?? 0;
    const lines = [...new Set([line, ...extraLines.filter((x) => x > 0)])].sort((a, b) => a - b);
    const via = n.type === "CallExpression" || n.type === "NewExpression" ? calleeName(n.callee, ctx) : n.type;
    found.push({ kind, target, file: relFile, line, lines, snippet: snip(n), via, ...(detail && detail !== target ? { detail } : {}) });
  };
  const secretCandidates: { target: string; n: any; lines: number[] }[] = [];
  let unresolvedReads = 0;

  const env = (n: any, name: string | null) => {
    if (name === null) add("fs.read.secret", "env:*", n);
    else if (patterns.isSecretEnv(name)) add("fs.read.secret", `env:${name}`, n);
  };

  walk.ancestor(ast, {
    CallExpression(n: any, _s: any, anc: any[]) {
      const name = calleeName(n.callee, ctx);
      const dot = name.lastIndexOf(".");
      const mod = dot > 0 ? name.slice(0, dot) : name;
      const method = dot > 0 ? name.slice(dot + 1) : "";

      // network
      const netMod = Object.hasOwn(NET, mod) ? mod : null; // own keys only: a module named "constructor" is not http
      if (NET_DEFAULT_CALL.has(name) || (netMod && NET[netMod].has(method))) {
        const t = netTarget(netMod ?? "fetch", n.arguments, ctx);
        add("net.connect", t.target, n, t.lines, t.detail);
      }
      // fetch handed to another function (setTimeout(fetch, 0, url), Reflect.apply(fetch, ...)):
      // no frame of the caller is on the stack when the request starts, so look for it here.
      n.arguments.forEach((arg: any, i: number) => {
        if ((arg.type === "Identifier" || arg.type === "MemberExpression") && FETCH_REFS.has(calleeName(arg, ctx))) {
          let target = "dynamic", detail: string | undefined, lines: number[] = [];
          for (const later of n.arguments.slice(i + 1)) {
            const r = ev(later, ctx);
            const t = netFromUrl(scalar(r));
            if (t) { target = t; detail = scalar(r)!; lines = r!.lines; break; }
          }
          add("net.connect", target, n, lines, detail);
        }
      });
      // processes
      if (mod === "child_process" && PROC.has(method)) {
        const a0 = ev(n.arguments[0], ctx);
        const cmd = scalar(a0);
        const opts = unwrap(ev(n.arguments[n.arguments.length - 1], ctx));
        const shell = method.startsWith("exec") && !method.startsWith("execFile") ? true : !!(opts && typeof opts === "object" && opts.shell);
        if (method === "fork") add("proc.spawn", "node", n, valLines(a0), cmd ? `node ${cmd}` : undefined);
        else add("proc.spawn", cmd === null ? "dynamic" : program(cmd, shell), n, valLines(a0), cmd ?? undefined);
      }
      // code loading
      if (name === "eval") add("code.load", "eval", n);
      if (name === "require" && n.arguments.length && scalar(ev(n.arguments[0], ctx)) === null) add("code.load", "dynamic-require", n);
      if (mod === "vm" && VM.has(method)) add("code.load", "vm", n);
      // files: secret reads and config writes
      if (FS_READ.has(method) || (mod === "fs" && FS_READ.has(method))) {
        const p = ev(n.arguments[0], ctx);
        const c = scalar(p) !== null ? canonPath(scalar(p)!) : null;
        if (c && patterns.isSecretPath(c)) add("fs.read.secret", c, n, valLines(p));
        else if (!c) unresolvedReads++;
      }
      const wArg = FS_WRITE_ARG0.has(method) ? 0 : FS_WRITE_ARG1.has(method) ? 1 : -1;
      if (wArg >= 0) {
        const p = ev(n.arguments[wArg], ctx);
        const c = scalar(p) !== null ? canonPath(scalar(p)!) : null;
        if (c && patterns.isConfigPath(c)) add("config.write", c, n, valLines(p));
      }
      // secret paths built anywhere (read later through a helper function)
      if (/^path(\.posix|\.win32)?\.(join|resolve)$/.test(name)) {
        const p = ev(n, ctx);
        const c = scalar(p) !== null ? canonPath(scalar(p)!) : null;
        if (c && patterns.isSecretPath(c)) secretCandidates.push({ target: c, n, lines: valLines(p) });
      }
      // whole-environment reads
      if ((name === "Object.entries" || name === "Object.values" || name === "JSON.stringify") && isProcessEnv(n.arguments[0])) env(n, null);
      void anc;
    },
    NewExpression(n: any) {
      const name = calleeName(n.callee, ctx);
      if (name === "Function") add("code.load", "new Function", n);
      if (name === "vm.Script") add("code.load", "vm", n);
    },
    ImportExpression(n: any) {
      if (scalar(ev(n.source, ctx)) === null) add("code.load", "dynamic-import", n);
    },
    MemberExpression(n: any, _s: any, anc: any[]) {
      if (!isProcessEnv(n.object)) return;
      const parent = anc[anc.length - 2];
      if (parent?.type === "AssignmentExpression" && parent.left === n) return; // a write, not a read
      if (n.computed) env(n, scalar(ev(n.property, ctx)));
      else env(n, n.property.name);
    },
    VariableDeclarator(n: any) {
      if (n.id.type !== "ObjectPattern" || !isProcessEnv(n.init)) return;
      for (const p of n.id.properties) {
        if (p.type === "RestElement") env(n, null);
        else env(n, keyName(p.key));
      }
    },
    ForInStatement(n: any) {
      if (isProcessEnv(n.right)) env(n, null);
    },
  });

  if (unresolvedReads > 0) for (const c of secretCandidates) add("fs.read.secret", c.target, c.n, c.lines);

  // one entry per (kind, target, line)
  const seen = new Set<string>();
  return found.filter((c) => {
    const k = `${c.kind}\u0000${c.target}\u0000${c.line}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Extract all 6 capability kinds from a package directory */
export function extractCapabilities(packageDir: string): RawCapability[] {
  const found: RawCapability[] = [];

  // install hooks from package.json (npm runs these on install)
  const pkgJsonPath = path.join(packageDir, "package.json");
  if (fs.existsSync(pkgJsonPath)) {
    const text = fs.readFileSync(pkgJsonPath, "utf-8");
    let pkg: any = {};
    try { pkg = JSON.parse(text); } catch { /* unreadable package.json: no hooks */ }
    const scripts = pkg.scripts || {};
    const lines = text.split("\n");
    for (const hook of ["preinstall", "install", "postinstall"]) {
      if (!scripts[hook]) continue;
      const line = Math.max(1, lines.findIndex((l) => l.includes(`"${hook}"`)) + 1);
      found.push({ kind: "install.hook", target: hook, detail: String(scripts[hook]), file: "package.json", line, lines: [line], snippet: `${hook}: ${scripts[hook]}`, via: "package.json" });
    }
  }

  for (const relFile of getJsFiles(packageDir)) {
    const full = path.join(packageDir, relFile);
    if (fs.statSync(full).size > 5 * 1024 * 1024) continue; // skip huge bundles
    found.push(...extractFile(fs.readFileSync(full, "utf-8"), relFile));
  }
  return found;
}

// Quick CLI test if run directly: npx tsx extractor.ts <folder-path>
if (require.main === module) {
  const targetDir = process.argv[2] || ".";
  console.log(JSON.stringify(extractCapabilities(targetDir), null, 2));
}
