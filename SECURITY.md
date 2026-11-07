# Security policy

Umbra protects people's traffic in hostile networks, so security reports are taken seriously.

## Reporting a vulnerability

**Please don't open a public issue.** Report privately through
[GitHub's private vulnerability reporting](https://github.com/SwiftAkira/umbra/security/advisories/new)
("Report a vulnerability" on the Security tab).

Include what's affected (app, server installer, config builder), how to reproduce it, and the
impact you expect. You'll get a reply as soon as possible, and credit in the fix if you'd like.

## In scope

- Leaks: traffic, DNS or the real IP escaping the tunnel when it shouldn't
- Anything that makes an Umbra server or client easier to fingerprint than intended
- The server installer: privilege, permission or key-handling problems
- Secrets ending up somewhere they shouldn't (logs, disk, crash reports)

Weaknesses in Xray-core itself should go to [XTLS/Xray-core](https://github.com/XTLS/Xray-core) as well.
