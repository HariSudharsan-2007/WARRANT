# WARRANT

No new capability without independent review.

WARRANT checks every new capability an npm package update adds (network host, process spawn,
secret read, install hook, code load, config write), traces the lines behind it to their Git
review, and denies the capability unless the evidence meets the required level (W0–W4).

> Work in progress for the ActTrident AI Hackathon 2026, Round 2. Full README on 16 Dec.

## Quick start

```bash
make setup        # downloads OPA into ./bin and installs npm packages
make test         # Rego policy tests + Node tests
```
