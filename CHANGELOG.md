# Changelog

All notable changes to ovh-mcp. Format follows Keep a Changelog.

## [Unreleased]

## [0.3.0] - 2026-12-05

### Added
- A duplicate-order and stock guard on every cart checkout, in `vps_order` and in a raw `POST /order/cart/{id}/checkout` through `ovh_request`. Before, a retried or repeated checkout could buy the same server twice, and a cart for an out-of-stock datacenter went straight to checkout. Now the checkout is refused, with nothing ordered, when OVHcloud already validated the cart, when the cart was already claimed for checkout on the same OVHcloud account (read from `GET /me`), when an order for the same plan, configuration and hardware was placed or claimed within `OVH_MCP_DUPLICATE_WINDOW_HOURS` (default 24, whole hours rounded up, at most 720), or when OVHcloud does not confirm stock. A missing or empty field counts as a match for duplicates, and the options of a past order count only for the server (order detail domain) they were bought with. VPS stock must read `available` from `/vps/order/rule/datacenter`. Dedicated servers such as KS-5 need a delivery time such as `72H` from `/dedicated/server/datacenter/availabilities` on a row whose memory, storage, system disk and GPU codes equal the cart's options with the plan suffix removed, compared as whole codes, so `sys-ssd-500` never stands in for `sys-ssd-5000`. Other products get the duplicate checks only. Claimed carts are kept per account in `~/.ovh-mcp/order-reservations.json` behind a lock that names its owner and is taken over only when that owner process is gone, carries this process's own pid from an earlier run, predates the last reboot, or has a pid that now belongs to a process with a different start time (read from /proc on Linux and from `ps -o lstart` in the C locale and UTC on macOS, with the owner's own start time read the same way so a suspend or clock step cannot make a live owner look restarted; if unreadable, after 10 minutes), or when the lock comes from another host and is over 10 minutes old, so other ovh-mcp processes, other key pairs on the account and restarts see them, and every entry is validated on read. The checks run again after a confirmation prompt, and `vps_order` claims the cart before its final price read. Missing or malformed account, cart, stock, history or reservation data refuses the checkout. Only a 404 on an order detail extension is read as "not a product line". An intended repeat passes `duplicate_override_reason` with at least 10 characters, which skips the recent-order checks but not the stock, reused-cart or validated-cart check, nor a claim on the same order whose checkout was never confirmed, until that claim is 15 minutes old and `/me/order` could be read in the same call. Each claim is settled on its own, and the refusal names the youngest claim still blocking and the time the override starts to work. A checkout blocked by a live lock names the lock file and how to clear it when no ovh-mcp is running. Claims are marked sent once OVHcloud accepts the checkout. The history check reads orders newest first, stops at the first one older than the window, and refuses past 100 orders with a hint to shorten the window. vRack and bandwidth addons are not counted as hardware, as the live eco catalog uses the -<plan> suffix for vRack too. A store entry dated in the future after a clock step is capped at now instead of voiding the file, and a damaged entry is named in the refusal.

### Changed
- The tool-list token budget in `test/token-budget.ts` rose by about 300 characters for the new `duplicate_override_reason` argument.

## [0.2.1] - 2026-11-30

### Fixed
- `vps_price_compare` showed CA and US as unavailable, because it asked the EU API for them. Each subsidiary's price now comes from the OVHcloud API that serves it.
- `ip_list` refuses a `type` OVHcloud does not accept, instead of passing it on and getting a 400.
- `vps_quote` stops with an error when OVHcloud answers without a usable cart or item id. Before, it sent requests to `/order/cart/undefined` and `/item/NaN` paths, and an item id of `null`, an empty string or `false` became item 0.

### Added
- `npm run validate:sweep` calls every GET operation in OVHcloud's official v1 and v2 schema with a real key, GET only. `npm run validate:schema` checks every request the tools build, writes included, against the live schema without sending anything, and `npm run validate:schema-proof` proves that check can fail, with 26 rejection cases and 5 acceptance cases. Results in `docs/research/live-sweep-2026-11-30.md`.
- `test/every-tool.ts` calls all 57 tools with every enum value, nested ones included, against a mock, and fails on any tool error.

## [0.2.0] - 2026-11-30

### Added
- Public Cloud coverage. Kubernetes, managed databases, volumes, networks, load balancers, Object Storage, quotas and IAM v2. Previously only VPS, dedicated servers, IPs, vRack, domains and bills were covered. Tools went from 35 to 57.
- Actions with the same guard as orders. Instance power, snapshots, dedicated server reboot and reverse DNS.
- DNS changes as a dry-run plan first, then an apply bound to that plan, so a change is always seen before it lands.
- Cost tools. Forecast, bill spikes, renewals at risk, backup coverage, VPS prices across subsidiaries and VPS stock across every plan.
- `tool_search` to find a tool by intent, and `api_lookup` to search the official API schema.
- MCP features. Safety annotations on every tool, structured output, resources, prompts, completions, progress reporting, and a direct question before any billed action, on top of `confirm`.
- `ovh-mcp serve`, an HTTP mode bound to 127.0.0.1 and protected by a token.
- Stable error codes, each with one next step.
- README. A numbered setup walk with a screenshot of each command, an "Only in ovh-mcp" section and an in-depth comparison with other OVHcloud MCP servers.

### Changed
- The price is checked again after the confirmation answer, and a cart with no price is refused. Before, the check ran only once.
- Backups count only when a finished snapshot or restore point exists.
- Unreadable inventories are reported as partial instead of looking empty.
- `@xyflow/react` updated from 12 to 13 for the estate map.

### Fixed
- The GitHub Packages publish job now has the permission provenance needs.

## [0.1.0] - 2026-11-29

### Added
- First public release. VPS, Public Cloud instances, dedicated servers, IPs, vRack, domains, DNS, orders and bills. Guided `setup`, `doctor`, `audit`, spend history and a local estate map.
