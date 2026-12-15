# SHIELD: credential broker, decoys and tripwire

The developer machine never holds the organisation's real registry or git
credentials. A separate broker process holds them and releases their use,
never the value, only for the package, destination and operation that the
broker allowlist and JUDGE's evidence cover. Where malware looks for tokens,
it finds decoys. Using a decoy fires a tripwire and isolates the machine.

```
 app / package code ── runtime gate signs a claim (machine key) ──> broker :7700
                        {machine, packages, destination, operation}    │ checks allowlist + decision.json
                                                                       │ issues a 60 s single-use ticket
 ── POST /v1/forward {ticket, method, path} ──────────────────────────> │ injects the real credential,
                                                                       │ calls the registry or git host,
 <── response (credential redacted) ─────────────────────────────────  │ logs to the ledger
```

## Pieces

| File | Role |
|---|---|
| `broker/server.js` | Broker. Data plane on `:7700`, admin plane on `127.0.0.1:7701` (inside its container only). State (vault, machine keys, decoys, replay cache) lives in the broker's own volume. |
| `broker/admin.js` | Admin CLI: `vault-put`, `org-key-put`, `enroll`, `isolate`, `restore`, `scan`, `status`. Secrets arrive on stdin. |
| `broker/allowlist.yaml` | Which principal (`app` = first-party code, or a package) may use which credential for which operations, and which packages the organisation may publish. |
| `client/index.js` | `brokeredFetch(url, {operation})`, `requestTicket`, `forward`, `publish`. No dependencies, so it can be vendored. |
| `org/grant.js` | Organisation publish grants: Ed25519, bound to the tarball's sha256 and package.json, approvers, expiry and a one-time id. |
| `decoy/decoys.js` | Format-preserving decoys (`npm_…`, `ghp_…`, `AKIA…`, hex stays hex), minted per machine at enrolment. |
| `decoy/tripwire.js` | Gateway in front of the registry and the git host. Checks every presented credential with the broker. A decoy gets the same 401 a wrong token gets, and its machine is isolated. If the broker cannot answer, credentialed requests get 503 (fail closed). |

## When a ticket is issued

All of these must hold, otherwise the request is denied and logged (`broker.ticket.denied` with the reason):

1. The claim is signed with the machine's key, is less than 60 s old, and its nonce has not been seen before.
2. The machine is enrolled and not isolated.
3. The broker holds a credential for the destination.
4. Every principal in the claim has an allowlist grant for that credential and operation. Mixed attributions are denied if any principal lacks one.
5. Every package principal has JUDGE evidence for the secret: an `fs.read.secret` allow entry naming the credential in its `decision.json` (W4 plus allowlist), and no matching deny entry.
6. The operation is `read` or `write`. `publish` never gets a ticket; it needs an organisation-signed grant.

Tickets are HMAC-signed, last 60 s, are single-use, and limit HTTP methods to the operation (`read`: GET/HEAD).

## Publishing

`POST /v1/publish {grant, tarball_b64}`: the broker checks the organisation
signature, expiry, approver count, publish allowlist, tarball sha256,
package.json name and version, and the one-time id. Then it builds the npm
publish document and PUTs it with the real token. A tarball changed after
approval is refused.

## Tripwire and isolation

`POST /v1/tripwire/check` (gateway only, shared key) answers whether a
credential hash is a decoy. A hit logs `tripwire.fired` (with where and how it
was used) and `machine.isolated`. After that the broker refuses tickets and
publishes for that machine until an admin runs `restore`. "No ticket" and
"decoy used" are separate ledger events.

In production the gateway role is played by the provider (registry or forge
token scanning) or the organisation's egress gateway. In the test bed it
fronts Verdaccio and Gitea.

## Tests

`node --test shield/test/broker.test.js`: decoy shapes; warranted requests
(first-party read; allowlisted package with W4 evidence); 15 unwarranted
requests denied (no allowlist entry, W3 network-only package, JUDGE-denied
secret, version without a decision, laundering through an unapproved package,
write, publish ticket, unknown destination, git write, unknown machine,
unsigned claim, wrong key, stale claim, missing claim, replayed claim); ticket
reuse, method scope, forged and malformed tickets; publish grant matrix
(tampered tarball, wrong key, no approver, expired, outside allowlist, success,
replay); tripwire (anonymous and real credentials pass, decoys get 401 and are
never forwarded, isolation, fail-closed 503); the real credential never appears
in the ledger; ledger verifies against the broker checkpoint; end to end
through the runtime gate (app code gets a ticket, a package does not).

## Limits

- The broker trusts the runtime gate's attribution. A machine with the gate turned off can still sign claims if malware reads the machine key (same OS user). Decoys cover that case: the machine holds no real credential to steal.
- Ticket forwarding covers HTTP APIs (registry, forge API). Git over HTTP through the broker is not implemented. The git credential is used for API calls.
- One broker instance. Its state is a JSON file in its volume, not an HSM.
