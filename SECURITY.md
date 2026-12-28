# Security Policy

## Supported Versions

Security fixes are handled for the latest released version and the current
`main` branch.

## Reporting a Vulnerability

Please do not open a public issue with exploit details, private keys, logs with
tokens, database contents, or other sensitive information.

Preferred reporting path:

1. Use GitHub private vulnerability reporting for this repository.
2. Include the affected version or commit, operating system, a concise impact
   summary, and reproduction steps.
3. If private vulnerability reporting is not available, open a minimal public
   issue asking for a security contact without publishing technical exploit
   details.

Maintainers will acknowledge valid reports as soon as practical, triage the
impact, and coordinate a fix or mitigation before public disclosure where
appropriate.

## Scope

In scope:

- Desktop app behavior and local data handling.
- Trusted-LAN companion access, pairing, session renewal, and CSRF handling.
- Import/export, backup, and QR/link flows.
- Bambu Live and printer integration surfaces that could expose local data.

Out of scope:

- Vulnerabilities in unsupported operating systems or modified builds where the
  source changes are not available.
- Issues requiring physical access to the unlocked workstation unless they also
  expose a broader app flaw.
- Denial-of-service findings that only affect a developer test environment.

## Sensitive Data

Filament Manager is designed as a local-first app. Before sharing diagnostics,
screenshots, logs, or database exports, remove private LAN addresses, printer
serials, access codes, pairing links and tokens, full RFID/tray identifiers,
user names, notes, scannable QR payloads, and any real-world inventory data you
do not want to publish.

## Trusted-LAN Companion Safeguards

Companion is served directly by the desktop app on the selected private LAN
interface. It does not trust forwarded-client headers. Host and Origin
allowlists, pairing sessions, and CSRF checks remain the primary authorization
boundary.

Trusted-LAN Companion currently uses plain HTTP. This provides no transport
confidentiality or integrity: a party able to observe or alter traffic on that
LAN could read or modify pairing/session material and inventory data. Run it
only on a private network whose participants you trust. Never expose the
Companion port through router/NAT forwarding, public DNS, an untrusted VPN, or
a forwarding proxy to an untrusted network. Credential-bearing desktop sync
accepts HTTPS, or plain HTTP only for the Host's normalized stable `.local`
Companion address.

The HTTP boundary also applies these defense-in-depth controls:

- Every response carries a same-origin Content Security Policy, framing and
  MIME-sniffing protection, a no-referrer policy, restrictive browser feature
  permissions, and same-origin opener/resource isolation. Inline scripts are
  blocked. Inline styles remain allowed because inventory and printer swatches
  use validated dynamic color styles.
- Request bodies are buffered only up to 64 KiB and rejected with `413` when
  larger. Requests are bounded to 30 seconds and return `408` on timeout.
- Each direct TCP peer has independent, continuously refilled token buckets.
  Ordinary requests have a capacity of 240 and refill at four per second.
  Health checks have a capacity of 60 and refill at six per second. Camera
  reads have a capacity of 10 and refill at two per second. All cameras on
  the same peer share that budget. Other printer media use the ordinary
  budget. Camera reads still require a paired desktop. The fixed list of
  bundled Companion scripts, styles and images has a capacity of 1,200 and
  refills at 20 per second, because a browser checks about 70 files on each
  page load. The page itself, the script that reports a failed load and
  unknown file names use the ordinary budget.
- Pairing, renewal and access recovery requests and confirmations also share
  a limit of 10 per minute. Excess requests return `429` with `Retry-After`.
- Each bucket class retains at most 512 peers. Requests without peer metadata
  and peers beyond that bounded set share a limited fallback bucket per class.
  Rate-limit warnings in the local operational log contain the time and a
  fixed category. They omit addresses, request details and device identifiers.
  Each category is logged at most once every 30 seconds.

Do not place Companion behind a forwarding proxy without reviewing this trust
model, and never use one to extend the plain-HTTP service onto an untrusted
network. Since proxy headers are intentionally ignored, proxied clients share
the proxy peer's rate limit.
