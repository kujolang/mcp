# MCP Ability compatibility hardening

Audit base was `main` at `0a9c18f0ab902936b3363853fa45f6384c24316f`. Verified evidence commit is `df14dd36caeced10682e93f748d57d9dd47d03d0`. This repository supplies portable MCP integrations and host compatibility receipts. The relevant boundaries are the release package, exact-revision host evidence and the generated compatibility matrix.

| ID | Priority | Area | Finding and remediation | Status |
| --- | --- | --- | --- | --- |
| MCP-01 | P1 | Release verification | The compatibility gate correctly rejected the older Agents SDK source revision once a current sibling checkout was present. Re-run the existing certification suite against current compatible siblings and regenerate the matrix. | Fixed |

All nine certifications passed, covering the portable package, protocol fixtures, installed-host registration, existing managed evidence and native conforming consumers. The new receipt preserves source revisions, tiers, limitations, and hashes. Runtime, auth, adapter behavior, supported capabilities, dependency surface and public schemas are unchanged. No new host permissions or live mutations were used. This does not add host tiers.

| Command | Result |
| --- | --- |
| `KUJO_MODULE_PATH=<Ability checkout> bash tests/run_all_tests.sh` | Baseline stopped at stale sibling evidence. Full suite passed after recertification. |
| `node scripts/certify-ability-hosts.mjs <receipt-path>` | 9 checks passed again after updating the Kujo Pi lockfile, with current Agents SDK and Kujo Pi revisions recorded. |
| `node scripts/generate-ability-compatibility.mjs`, `node tests/ability_compatibility_matrix_test.mjs`, `git diff --check` | Passed against the final receipt. |
