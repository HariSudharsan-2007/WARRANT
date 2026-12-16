package warrant_test

import rego.v1

import data.warrant

scope := {
	"packages": {"stats-client": {"net.connect": ["api.stats.local:443"], "maintainers": ["alice", "bob"]}},
	"allowlist": {"config.write": [".vscode/settings.json"], "fs.read.secret": [".npmrc"]},
}

human(login) := {"login": login, "kind": "human", "write": true}

line(commit, on_main, approvers, names) := {
	"line": 1, "commit": commit, "on_main": on_main,
	"author": "alice", "pusher": "alice", "pr": 1,
	"approvers": approvers, "names_target": names,
}

run(caps) := d if {
	d := warrant.decision with input as {
		"trace": {"package": "stats-client", "from": "1.2.0", "to": "1.3.0", "capabilities": caps},
		"scope": scope,
	}
}

cap(id, kind, target, lines) := {"id": id, "kind": kind, "target": target, "new": true, "lines": lines}

w0 := line(null, false, [], false)

w1 := line("c1", false, [], false)

w2 := line("c2", true, [], false)

w3 := line("c3", true, [human("bob")], false)

w4 := line("c4", true, [human("bob")], true)

# headline demo: same new host, W2 denied, W3 allowed
test_new_host_w2_held if {
	d := run([cap("p1", "net.connect", "testsvc.local:8443", [w2])])
	d.verdict == "hold"
	d.deny[0].need == 3
	d.deny[0].have == 2
	d.deny[0].why == "new host"
	d.pin == "1.2.0"
}

test_new_host_w3_allowed if {
	d := run([cap("p1", "net.connect", "testsvc.local:8443", [w3])])
	d.verdict == "allow"
	d.pin == null
}

test_within_scope_w2_allowed if {
	d := run([cap("p0", "net.connect", "api.stats.local:443", [w2])])
	d.verdict == "allow"
}

test_within_scope_w1_held if {
	d := run([cap("p0", "net.connect", "api.stats.local:443", [w1])])
	d.verdict == "hold"
}

test_w0_package_only_held if {
	d := run([cap("p1", "net.connect", "testsvc.local:8443", [w0])])
	d.deny[0].have == 0
}

test_no_lines_is_w0 if {
	d := run([cap("p1", "net.connect", "testsvc.local:8443", [])])
	d.deny[0].have == 0
}

# keyv-style install hook needs W4
test_install_hook_w3_held if {
	d := run([cap("h", "install.hook", "preinstall", [w3])])
	d.deny[0].need == 4
}

test_install_hook_w4_allowed if {
	d := run([cap("h", "install.hook", "preinstall", [w4])])
	d.verdict == "allow"
}

test_secret_needs_allowlist if {
	d := run([cap("s", "fs.read.secret", "/home/u/.aws/credentials", [w4])])
	d.deny[0].why == "secret not allowlisted"
}

test_secret_allowlisted_w4_allowed if {
	d := run([cap("s", "fs.read.secret", ".npmrc", [w4])])
	d.verdict == "allow"
}

test_config_write_denied_unless_allowlisted if {
	d := run([cap("k", "config.write", ".claude/settings.json", [w4])])
	d.verdict == "hold"
	d.deny[0].why == "config write not allowlisted"
}

test_config_write_allowlisted_w3_allowed if {
	d := run([cap("k", "config.write", ".vscode/settings.json", [w3])])
	d.verdict == "allow"
}

test_unknown_kind_denied if {
	d := run([cap("x", "gpu.mine", "anything", [w4])])
	d.deny[0].why == "unrecognised capability"
}

test_weakest_line_wins if {
	d := run([cap("p1", "net.connect", "testsvc.local:8443", [w4, w2])])
	d.deny[0].have == 2
}

test_bot_approval_does_not_count if {
	l := line("c", true, [{"login": "dependabot", "kind": "bot", "write": true}], false)
	d := run([cap("p1", "net.connect", "testsvc.local:8443", [l])])
	d.deny[0].have == 2
}

test_ai_approval_does_not_count if {
	l := line("c", true, [{"login": "review-ai", "kind": "ai", "write": true}], true)
	d := run([cap("p1", "net.connect", "testsvc.local:8443", [l])])
	d.deny[0].have == 2
}

test_self_approval_does_not_count if {
	l := line("c", true, [human("alice")], false)
	d := run([cap("p1", "net.connect", "testsvc.local:8443", [l])])
	d.deny[0].have == 2
}

test_approver_without_write_does_not_count if {
	l := line("c", true, [{"login": "carol", "kind": "human", "write": false}], false)
	d := run([cap("p1", "net.connect", "testsvc.local:8443", [l])])
	d.deny[0].have == 2
}

test_claimed_level_ignored if {
	c := object.union(cap("p1", "net.connect", "testsvc.local:8443", [w2]), {"level": 4})
	d := run([c])
	d.deny[0].have == 2
}

test_mixed_allow_and_deny if {
	d := run([
		cap("p0", "net.connect", "api.stats.local:443", [w2]),
		cap("p1", "net.connect", "testsvc.local:8443", [w2]),
	])
	count(d.allow) == 1
	count(d.deny) == 1
	d.verdict == "hold"
}
