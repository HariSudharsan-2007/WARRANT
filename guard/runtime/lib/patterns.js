'use strict';
// What counts as a secret file, an IDE or agent config file, and a secret
// environment variable. One definition, used by the runtime gate (hooks.js)
// and by TRACE (trace/extractor.ts), so the two cannot disagree.
// Paths are tested with forward slashes and a leading "/" ("/home/u/.npmrc",
// or "/.claude/settings.json" for a relative path).

const SECRET_BASENAMES = new Set(['.npmrc', '.yarnrc', '.yarnrc.yml', '.pypirc', '.netrc', '_netrc', '.git-credentials',
  '.pgpass', '.dockercfg', 'machine.key', 'admin.token', 'org.key', 'cosign.key']);
const SECRET_RES = [
  /\/\.env(\.[^/]*)?$/i,
  /\/\.ssh\/(id_[^/]*|[^/]*\.pem|[^/]*_key)$/i,
  /\/\.aws\/(credentials|config)$/i,
  /\/\.docker\/config\.json$/i,
  /\/\.config\/gh\/hosts\.yml$/i,
  /\/\.kube\/config$/i,
  /\/\.gnupg\//i,
  /\/\.config\/gcloud\//i,
  /\/\.azure\//i,
  /\/proc\/(self|\d+)\/environ$/i,
  /\/\.terraform\.d\/credentials/i,
];
const CONFIG_RES = [
  /\/\.(claude|vscode|cursor|idea|windsurf|continue|gemini|codex|zed)\//i,
  /\/\.github\/workflows\//i,
  /\/\.git\/hooks\//i,
  /\/\.husky\//i,
  /\/\.mcp\.json$/i,
  /\/(\.bashrc|\.zshrc|\.profile|\.bash_profile|\.zprofile|\.gitconfig|\.npmrc|\.yarnrc|\.yarnrc\.yml)$/i,
  /\/\.config\/(autostart|fish|systemd)\//i,
  /\/(Microsoft\.PowerShell_profile|profile)\.ps1$/i,
  /\/Start Menu\/Programs\/Startup\//i,
  /\/ledger\.jsonl(\.lock)?$/i,
  /\/warrant\.runtime\.json$/i,
  /\/\.warrant\/(decisions|spool)\//i,
];

// Environment variable names that hold credentials. NODE_ENV, PATH, TZ, NO_COLOR... do not match.
const SECRET_ENV = /(^|_)(TOKEN|SECRET|PASSWORD|PASSWD|PASS|APIKEY|API_KEY|ACCESS_KEY|SECRET_KEY|PRIVATE_KEY|CREDENTIALS?|AUTH|AUTHTOKEN)(_|$)|(^|_)KEY$|_authtoken/i;

function slashed(p) {
  const s = String(p).replace(/\\/g, '/');
  return s.startsWith('/') ? s : '/' + s.replace(/^\.\//, '');
}
function isSecretPath(p) {
  const abs = slashed(p);
  const base = abs.slice(abs.lastIndexOf('/') + 1).toLowerCase();
  return SECRET_BASENAMES.has(base) || SECRET_RES.some(r => r.test(abs));
}
function isConfigPath(p) { return CONFIG_RES.some(r => r.test(slashed(p))); }
function isSecretEnv(name) { return SECRET_ENV.test(String(name)); }

module.exports = { SECRET_BASENAMES, SECRET_RES, CONFIG_RES, SECRET_ENV, isSecretPath, isConfigPath, isSecretEnv };
