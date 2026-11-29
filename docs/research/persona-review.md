# Ten-persona review, and what changed (2026-11-29)

Each persona was asked to attack the server, not praise it, and to name the one blocker it could confirm in the code. The review ran against the `feat/superpowers` working tree.

| # | Persona | Blocker found | What changed | Test |
|---|---|---|---|---|
| 1 | Solo developer | `vps_get` and `vps_backup_info` reported a 403 on backups as "not ordered", so recovery facts could be wrong | A 404 still means "not ordered"; any other failure now says "unknown, it could not be read" | existing read suites, plus `backups_overview` "unreadable backup state is unknown" |
| 2 | DevOps / SRE | A `dns_apply` retry after a failed zone refresh returned "nothing to change" and left records unpublished | A confirmed `dns_apply` with nothing to change refreshes the zone anyway | `test/superpowers.ts` "a no-op dns_apply still refreshes" |
| 3 | Security engineer | A raw `ovh_request` checkout skipped the human confirmation that `vps_order` asks for | Any billed raw write now asks the person through elicitation too, and says that no price check is possible there | "a raw billed ovh_request also asks the person" |
| 4 | FinOps / cost owner | `cloud_create_instance` with `confirm` true skipped the price lookup, so the person was asked without a price | The price is looked up whenever billed operations are on, and goes into the question | "a confirmed instance create puts the price in the question" |
| 5 | Agency with many client accounts | Write tools act on the main account only; workspaces scope the map, audit and spend views, not writes | Not changed in this branch. Recorded as a known limit in the README. Writes for a client need that client's keys in the MCP config | none, deferred |
| 6 | EU compliance, GDPR | `ovh_request GET /me` returns profile fields such as email and phone unchanged | Not changed in this branch. `ovh_account` already returns a minimal field set; a configurable redaction filter for raw reads is the planned fix | none, deferred |
| 7 | First-time OVH user | The key link pre-fills POST and PUT rights, and free writes are on by default | The README now offers a GET-only key for a first look. The default stays as it is, because changing it breaks existing setups; billed writes stay off by default | none, docs |
| 8 | AI-agent power user | `backups_overview` bypassed the shared answer cap | It now goes through the same capped formatter as every other tool, and reports truncation | "backups_overview says when it checked only part" |
| 9 | QA / tester | A cart with no price compared as "unchanged" because `NaN` comparisons are false, so it could be ordered | A missing or non-numeric price is refused before and after the person answers | "a cart with no price is never ordered" |
| 10 | Maintainer | The tool search index was global, so a second server changed the first one's results | Each server keeps its own index | "each server keeps its own tool index" |

## What the code review found beyond the personas

The diff was also reviewed line by line, with the instruction to break it rather than approve it, and to name a code change that would leave each test still passing. Every finding below was fixed with a test, and each such code change was then made by hand to confirm the test now fails.

| Area | What was wrong before the fix |
|---|---|
| Ordering | the price was not read again after the person answered; a cart with no price matched any quote |
| DNS | a failed record read became a plan of creates; owner names compared by case; PTR and NAPTR targets mishandled; a retry after a failed refresh left records unpublished; a silent cap at 200 records |
| Backups | coverage matched by name; failed snapshots counted; an unreadable or missing inventory looked clean and empty |
| Money | termination dates and commitments that cancel a service were missed; bills past the read cap and unread bills hid a spike |
| Coverage | DNS and database enums narrower than the official schema; regions after the fortieth ignored; schema lookup dropped body fields |
| Transport and safety | a short HTTP token replaced silently; reverse DNS deletion advertised as non-destructive; a raw checkout skipped the human question |
| Tests | several assertions that a broken implementation would still pass, rewritten until the broken version fails |
