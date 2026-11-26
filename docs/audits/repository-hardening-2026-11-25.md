# Repository hardening on November 25, 2026

The baseline was `8ae3218` on `main`. The review covered native HTTP routing, authentication and permissions, bulk reads and caches, the generated-server safety model, the Cloudflare catalog adapter, the Ability connector and packaging, and host certification. The baseline passed the runtime and host integration tests up to the compatibility matrix, where the October 22 certificate had expired.

- The connector CLI now starts the STDIO server for both its default and explicit `serve` commands. The CLI and bridge enforce the same gateway URL policy and reject redirects. Both enforce their 1 MiB response budget while reading the decoded byte stream and cancel an oversized response.
- Native request limits count UTF-8 bytes. The optional search cache discards previous windows, caps entries at 64, skips keys larger than 2 KiB, and skips serialized results larger than 64 KiB. Cache-disabled and refresh requests avoid building cache keys.
- The HTTP log endpoint and MCP log resource share one bounded recent-entry reader. Each reads at most 1 MiB plus a boundary byte from the log and applies `logging.max_entries`. The log remains available on disk for retention by the operator.

The connector lifecycle, controlled and ordinary STDIO transports, package reproducibility, cache integration, cache bounds in both runtime modes, and log redaction and tail parity passed. The host certification runner recorded passing checks at the amended source revision and regenerated the compatibility matrix. The recorded host tiers distinguish installed configuration, local protocol fixtures, and existing read-only managed-host evidence.
