import * as fs from "fs";
import * as path from "path";
import * as acorn from "acorn";
import * as walk from "acorn-walk";
import { CapabilityKind } from "./types";

export interface RawCapability {
  kind: CapabilityKind;
  target: string;
  file: string;
  line: number;
}

const SECRET_PATTERNS = [".npmrc", ".ssh", ".aws", ".env", "id_rsa", "credentials"];
const CONFIG_PATTERNS = [".vscode/tasks.json", ".claude/settings.json", ".cursor/", ".gitconfig"];
const NET_METHODS = new Set(["fetch", "request", "get", "connect", "post", "put"]);
const PROC_METHODS = new Set(["exec", "execSync", "spawn", "spawnSync", "fork", "execFile"]);

/** Recursively collect all .js files (skipping node_modules) */
function getJsFiles(dir: string, baseDir: string = dir): string[] {
  let results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".git") continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results = results.concat(getJsFiles(fullPath, baseDir));
    } else if (entry.name.endsWith(".js") || entry.name.endsWith(".mjs") || entry.name.endsWith(".cjs")) {
      results.push(path.relative(baseDir, fullPath).replace(/\\/g, "/"));
    }
  }
  return results;
}

/** Helper to read a string literal argument if present */
function extractStringArg(node: any): string {
  if (!node) return "dynamic";
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  if (node.type === "TemplateLiteral" && node.quasis?.length) {
    return node.quasis.map((q: any) => q.value.raw).join("*");
  }
  return "dynamic";
}

/** Extract all 6 capability kinds from a package directory */
export function extractCapabilities(packageDir: string): RawCapability[] {
  const found: RawCapability[] = [];

  // 1. Check package.json for install.hook
  const pkgJsonPath = path.join(packageDir, "package.json");
  if (fs.existsSync(pkgJsonPath)) {
    const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, "utf-8"));
    const scripts = pkg.scripts || {};
    for (const hook of ["preinstall", "install", "postinstall"]) {
      if (scripts[hook]) {
        found.push({
          kind: "install.hook",
          target: `${hook}: ${scripts[hook]}`,
          file: "package.json",
          line: 1,
        });
      }
    }
  }

  // 2. Parse every .js file with acorn
  const jsFiles = getJsFiles(packageDir);
  for (const relFile of jsFiles) {
    const code = fs.readFileSync(path.join(packageDir, relFile), "utf-8");
    const importsChildProcess = code.includes("child_process");
    let ast: acorn.Node;
    try {
      ast = acorn.parse(code, { ecmaVersion: "latest", sourceType: "module", locations: true });
    } catch {
      try {
        ast = acorn.parse(code, { ecmaVersion: "latest", sourceType: "script", locations: true });
      } catch {
        continue; // Skip unparseable files
      }
    }

    walk.simple(ast, {
      CallExpression(node: any) {
        const line = node.loc?.start.line ?? 0;
        const callee = node.callee;
        const firstArg = extractStringArg(node.arguments?.[0]);

        // Direct calls: fetch(...), eval(...), require(...)
        if (callee.type === "Identifier") {
          if (callee.name === "fetch") {
            found.push({ kind: "net.connect", target: firstArg, file: relFile, line });
          } else if (callee.name === "eval") {
            found.push({ kind: "code.load", target: "eval", file: relFile, line });
          } else if (callee.name === "require" && firstArg === "dynamic") {
            found.push({ kind: "code.load", target: "dynamic-require", file: relFile, line });
          }
        }

        // Member calls: http.request(...), child_process.exec(...), fs.readFileSync(...)
        if (callee.type === "MemberExpression" && callee.property.type === "Identifier") {
          const prop = callee.property.name;
          const objName = callee.object.type === "Identifier" ? callee.object.name : "";

          if (NET_METHODS.has(prop) && ["http", "https", "net", "axios", "tls"].includes(objName)) {
            found.push({ kind: "net.connect", target: firstArg, file: relFile, line });
          } else if (PROC_METHODS.has(prop) && (importsChildProcess || ["cp", "child_process", "childProcess"].includes(objName))) {
            found.push({ kind: "proc.spawn", target: firstArg, file: relFile, line });
          } else if (prop.startsWith("readFile") && SECRET_PATTERNS.some((p) => firstArg.includes(p))) {
            found.push({ kind: "fs.read.secret", target: firstArg, file: relFile, line });
          } else if (prop.startsWith("writeFile") && CONFIG_PATTERNS.some((p) => firstArg.includes(p))) {
            found.push({ kind: "config.write", target: firstArg, file: relFile, line });
          }
        }
      },

      NewExpression(node: any) {
        if (node.callee.type === "Identifier" && node.callee.name === "Function") {
          found.push({
            kind: "code.load",
            target: "new Function",
            file: relFile,
            line: node.loc?.start.line ?? 0,
          });
        }
      },

      MemberExpression(node: any) {
        // Detect process.env secret reads
        if (
          node.object.type === "MemberExpression" &&
          node.object.object.type === "Identifier" &&
          node.object.object.name === "process" &&
          node.object.property.type === "Identifier" &&
          node.object.property.name === "env"
        ) {
          const envKey = node.property.type === "Identifier" ? node.property.name : extractStringArg(node.property);
          found.push({
            kind: "fs.read.secret",
            target: `process.env.${envKey}`,
            file: relFile,
            line: node.loc?.start.line ?? 0,
          });
        }
      },
    });
  }

  return found;
}

// Quick CLI test if run directly: npx tsx extractor.ts <folder-path>
if (require.main === module) {
  const targetDir = process.argv[2] || ".";
  console.log(JSON.stringify(extractCapabilities(targetDir), null, 2));
}