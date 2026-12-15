# WARRANT JUDGE policy.
# Input:  {"trace": <trace.json>, "scope": <approved-scope.yaml as JSON>}
# Output: data.warrant.decision (allow/deny per capability, verdict, pin)
#
# JUDGE never trusts a level claimed by TRACE or by any AI step. It recomputes each
# capability's level from the raw line evidence (commit, branch, approvers).
package warrant

import rego.v1

known_kinds := {"net.connect", "proc.spawn", "fs.read.secret", "code.load", "install.hook", "config.write"}

pkg := input.trace["package"]

pkg_scope := object.get(object.get(input, ["scope", "packages"], {}), pkg, {})

allowlist(kind) := object.get(object.get(input, ["scope", "allowlist"], {}), kind, [])

# ---------- evidence levels (W0-W4) ----------

# An approver counts only if they are a human with write access who is neither
# the author nor the pusher of the commit. Bot and AI approvals never count.
independent(line, a) if {
	a.kind == "human"
	a.write == true
	a.login != object.get(line, "author", "")
	a.login != object.get(line, "pusher", "")
}

has_independent(line) if {
	some a in object.get(line, "approvers", [])
	independent(line, a)
}

line_level(line) := 0 if not is_string(line.commit)

line_level(line) := 1 if {
	is_string(line.commit)
	line.on_main != true
}

line_level(line) := 2 if {
	is_string(line.commit)
	line.on_main == true
	not has_independent(line)
}

line_level(line) := 3 if {
	is_string(line.commit)
	line.on_main == true
	has_independent(line)
	object.get(line, "names_target", false) != true
}

line_level(line) := 4 if {
	is_string(line.commit)
	line.on_main == true
	has_independent(line)
	object.get(line, "names_target", false) == true
}

# A capability takes the level of its weakest line. No lines = no evidence = W0.
cap_level(cap) := min({line_level(l) | some l in cap.lines}) if count(cap.lines) > 0

cap_level(cap) := 0 if count(cap.lines) == 0

# ---------- required levels ----------

in_scope(cap) if cap.target in object.get(pkg_scope, cap.kind, [])

reason := {
	"net.connect": "new host",
	"proc.spawn": "new command",
	"fs.read.secret": "secret access",
	"code.load": "new code source",
	"install.hook": "install hook",
	"config.write": "IDE or AI-agent config write",
}

# hard_deny: denied whatever the evidence.
hard_deny(cap) := "unrecognised capability" if not cap.kind in known_kinds

hard_deny(cap) := "config write not allowlisted" if {
	cap.kind == "config.write"
	not in_scope(cap)
	not cap.target in allowlist("config.write")
}

hard_deny(cap) := "secret not allowlisted" if {
	cap.kind == "fs.read.secret"
	not in_scope(cap)
	not cap.target in allowlist("fs.read.secret")
}

need(cap) := 2 if in_scope(cap)

need(cap) := 4 if {
	not in_scope(cap)
	cap.kind in {"install.hook", "fs.read.secret"}
}

need(cap) := 3 if {
	not in_scope(cap)
	cap.kind in {"net.connect", "proc.spawn", "code.load", "config.write"}
}

why(cap) := "change within approved scope lacks default-branch evidence" if in_scope(cap)

why(cap) := reason[cap.kind] if not in_scope(cap)

# ---------- decision ----------

denied contains d if {
	some cap in input.trace.capabilities
	r := hard_deny(cap)
	d := {"capability": cap.id, "kind": cap.kind, "target": cap.target, "need": 99, "have": cap_level(cap), "why": r}
}

denied contains d if {
	some cap in input.trace.capabilities
	not hard_deny(cap)
	cap_level(cap) < need(cap)
	d := {"capability": cap.id, "kind": cap.kind, "target": cap.target, "need": need(cap), "have": cap_level(cap), "why": why(cap)}
}

allowed contains a if {
	some cap in input.trace.capabilities
	not hard_deny(cap)
	cap_level(cap) >= need(cap)
	a := {"capability": cap.id, "kind": cap.kind, "target": cap.target, "need": need(cap), "have": cap_level(cap)}
}

verdict := "allow" if count(denied) == 0

verdict := "hold" if count(denied) > 0

decision := {
	"package": pkg,
	"version": input.trace.to,
	"verdict": verdict,
	"allow": sort_caps(allowed),
	"deny": sort_caps(denied),
	"pin": pin,
}

pin := input.trace.from if verdict == "hold"

pin := null if verdict == "allow"

sort_caps(s) := [x | some id in sort({c.capability | some c in s}); some x in s; x.capability == id]
