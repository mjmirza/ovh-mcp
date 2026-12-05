<div align="center">

<img src="https://raw.githubusercontent.com/mjmirza/ovh-mcp/main/assets/ovhcloud-logo.png" alt="OVHcloud" height="56" />

Manage your OVHcloud account from any AI assistant. VPS, Public Cloud projects and instances, dedicated servers, IP blocks, vRacks, domains and DNS, orders and bills. One Model Context Protocol server, tested live, with a hard guard so nothing is ever ordered or billed without your yes.

[![npm version](https://img.shields.io/npm/v/ovh-mcp?logo=npm)](https://www.npmjs.com/package/ovh-mcp)
[![MCP](https://img.shields.io/badge/MCP-server-000000?logo=anthropic&logoColor=white)](#quick-start)
[![License](https://img.shields.io/badge/License-OpenRoots_ORA_2.3-2ea44f)](LICENSE)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-2ea44f)](.github/CONTRIBUTING.md)
[![Node](https://img.shields.io/badge/node-%3E%3D18.18-339933?logo=nodedotjs&logoColor=white)](package.json)

[![Sponsor](https://img.shields.io/badge/Sponsor-mjmirza-ea4aaa?logo=githubsponsors)](https://github.com/sponsors/mjmirza)
[![Stars](https://img.shields.io/github/stars/mjmirza/ovh-mcp?style=social)](https://github.com/mjmirza/ovh-mcp/stargazers)
[![Forks](https://img.shields.io/github/forks/mjmirza/ovh-mcp?style=social)](https://github.com/mjmirza/ovh-mcp/fork)
[![Follow mjmirza](https://img.shields.io/github/followers/mjmirza?label=Follow&style=social)](https://github.com/mjmirza)

**If this saves you time, please [sponsor the project](https://github.com/sponsors/mjmirza), leave a star, and follow along. Sponsorship is what lets me put real hours into building this out.**

[Star](https://github.com/mjmirza/ovh-mcp) &nbsp;|&nbsp; [Sponsor](https://github.com/sponsors/mjmirza) &nbsp;|&nbsp; [Fork](https://github.com/mjmirza/ovh-mcp/fork) &nbsp;|&nbsp; [Follow on GitHub](https://github.com/mjmirza) &nbsp;|&nbsp; [Follow on X](https://twitter.com/MirzaJhanzaib) &nbsp;|&nbsp; [next8n.com](https://next8n.com)

<sub>The OVHcloud logo above is a trademark of OVH SAS (OVHcloud), shown only to identify the service this tool integrates with. This project is independent and is not affiliated with, endorsed by, or sponsored by OVH SAS (OVHcloud), and claims no rights to the logo. See <a href="docs/CREDITS.md">docs/CREDITS.md</a>.</sub>

</div>

## See it in 90 seconds

No video yet. The quickest look needs no account at all. This opens the local map on a labelled sample estate, so you can click through every view before you connect anything.

```bash
npx ovh-mcp map --demo --open
```

![Estate map on sample data, light](https://raw.githubusercontent.com/mjmirza/ovh-mcp/main/assets/map/estate-map-light.png)

## What you get

- **Answers from your real account, in plain words.** Ask "what am I running on OVHcloud and what does it cost?" and get the list with the monthly price, without clicking through the Control Panel or learning the API.
- **No surprise orders.** Reading is always free. Anything that orders or bills shows its live price, checks that price again right before ordering, and stays off until you turn it on.
- **One page for everything.** A local map shows every VPS, instance, dedicated server, volume, IP block, vRack and domain with its cost, plus a short list of what is worth fixing.
- **Setup that checks itself.** One command asks for your three keys, confirms with OVHcloud that they work, shows their rights and expiry, and connects your assistant. A second command tells you if anything stopped working.

## From zero to your first answer

About five minutes, and you need Node 18 or newer.

1. **Make the keys.** Open [the key page for Europe](https://eu.api.ovh.com/createToken/?GET=/*&POST=/*&PUT=/*), sign in, give the app a name, pick how long the keys should last, and create them. The rights GET, POST and PUT on `/*` are already filled in. You get three values, an application key, an application secret and a consumer key. Want a look-only key first? Use [the GET-only key page](https://eu.api.ovh.com/createToken/?GET=/*) instead, and every write will be refused by OVHcloud itself.
2. **Connect your assistant.** Run the command below and paste the three values when asked. It checks them with OVHcloud and sets up Claude Desktop, Claude Code, Cursor, Windsurf or VS Code for you.
   ```
   npx ovh-mcp setup
   ```
3. **Restart that app.** Setup prints the exact step for each one.
4. **Ask your first question.** For example, "List my OVHcloud services and what they cost each month."
5. **See it all at once.** Run `npx ovh-mcp map --open`. It uses the keys you saved a moment ago, so there is nothing else to set up. Curious first? `npx ovh-mcp map --demo --open` shows a sample, no account needed.

Something not working? `npx ovh-mcp doctor` checks the keys saved in each app and says what to fix.

## Please sponsor this project

This is built and maintained in the open, free for individuals and for organisations under a real revenue threshold. If your team relies on it, [becoming a sponsor](https://github.com/sponsors/mjmirza) directly buys the time to cover more OVHcloud products, keep up with API changes, and answer issues and pull requests faster. Even a small monthly amount makes a real difference. Thank you.

## Validated live, not theorized

Every read tool, every guard, and the setup and audit commands were run live against the real OVHcloud API on 29 November 2026. 57 live checks, 0 failures. A VPS-4 quote was built in a real cart and priced at 23.49 EUR a month without tax, 27.95 EUR with tax, and the order was then refused by the billed guard, as it should be. Nothing was ordered.

| Checks run live | Failures | Offline checks | Surfaces read live |
|---|---|---|---|
| 57 | 0 | 480 | account, VPS, catalogs, dedicated, Public Cloud, SSH keys, IPs, vRack, domains, DNS, orders, bills, services, carts, v2 locations |

The test account holds no running services, so the live run proves every read, every refusal and the price path, while the map, audit and spend views on a full estate are proven offline against a mocked OVHcloud. Run it yourself with `npm run validate:live`, which reads `~/.ovh.conf` and never orders anything.

## Only in ovh-mcp, what no other OVH MCP does

Checked against every OVHcloud MCP server we could find on 29 November 2026, 17 in all including OVHcloud's own. The survey, with a source link per server and the tool counts read from each server's code, is in [docs/research/competitors-2026-11-29.md](docs/research/competitors-2026-11-29.md). Each claim below names the test that proves it.

| What | Why it matters | Proven by |
|---|---|---|
| A real price before any order, then an order locked to that price | `vps_quote` reads a cart's checkout price without ordering; `vps_order` refuses if the price moved, including while you were deciding | `test/safety-guards.ts` "a changed price is refused", `test/superpowers.ts` "vps_order rechecks the price after the person answers" |
| A second human yes through MCP elicitation for billed actions | The question goes to you, not the model, and a decline sends nothing. It is added on top of `confirm`, never instead of it | `test/superpowers.ts` "elicitation decline refuses the billed action", "elicitation never replaces confirm" |
| DNS as a plan, then apply | A dry run with a `plan_id`, a refusal if the zone moved, idempotent re-runs, a failed read stops the plan | `test/superpowers.ts` "dns_apply refuses when the zone changed since the plan", "a failed record read stops dns_apply before any write" |
| What a termination would remove, before you ask for one | `termination_preview` lists what is lost and kept, the commitment, and whether the key may do it | `test/live-validate.ts`, run live |
| Bill spikes against your own history | `cost_anomalies` compares each month with the three before, and says when a bill could not be read | `test/superpowers.ts` "anomaly", "cost_anomalies says when bills could not be read" |
| Backup coverage across VPS, instances and volumes | Only finished snapshots count, and anything unreadable is "unknown", never "unprotected" | `test/superpowers.ts` "a snapshot of web2 never protects web", "unreadable backup state is unknown" |
| VPS prices across OVHcloud subsidiaries, and stock across every plan in one call | Compare FR, DE, GB and more side by side, see where a plan is in stock | `test/superpowers.ts` "price compare", "stock watch" |
| An estate map with a monthly cost on every card, and a scored audit | One local page, read-only, plus fix steps per finding | `test/map.ts`, `test/audit.ts` |

Other OVH servers do have DNS writes, renewals, stock watching for dedicated servers, resources and prompts, or tool annotations. Those are listed under [where the others are ahead or level](#where-the-others-are-ahead-or-level), so nothing above is claimed twice.

## Watch it work

`doctor` checks the keys saved in each app and says in one line what to fix. The picture below is the real command, run against a mocked OVHcloud with demo keys, so no account appears in it.

![ovh-mcp doctor](https://raw.githubusercontent.com/mjmirza/ovh-mcp/main/assets/terminal/doctor.png)

`audit` scores the estate and lists the most urgent things first, each with a monthly saving where there is one. This run uses the sample estate.

![ovh-mcp audit on the sample estate](https://raw.githubusercontent.com/mjmirza/ovh-mcp/main/assets/terminal/audit.png)

## Set up in one command, step by step

If you have Node, `npx ovh-mcp setup` is the whole setup. It asks which OVHcloud region your account lives in (Europe, Canada, or the US), then for your application key, application secret and consumer key. It checks them against the live API, shows their rights and expiry, warns if they expire within a week, wires Claude Desktop, Claude Code, Cursor, Windsurf or VS Code, backs up any existing config first, and finishes with a first audit.

Below, each command and the output it really prints. The pictures are generated by `scripts/capture-steps.ts`, which installs the packed package into a throwaway `_npx` folder exactly as `npx` would, and runs every command with demo keys, a throwaway home folder and, for doctor, a mocked OVHcloud. No real account, key, email or ID appears in any image.

**1. Check that it runs.** `npx` downloads the package the first time and prints the version. Nothing is installed globally.

```
npx ovh-mcp version
```

![Check that it runs](https://raw.githubusercontent.com/mjmirza/ovh-mcp/main/assets/terminal/steps/01-version.png)

**2. See every setup option.** The help lists the interactive path, the copy-by-hand path and the scripted path for CI.

```
npx ovh-mcp setup --help
```

![See every setup option](https://raw.githubusercontent.com/mjmirza/ovh-mcp/main/assets/terminal/steps/02-setup-help.png)

**3. Or print the block for any client.** Placeholders only, so it is safe to share. This is what `npx ovh-mcp setup` writes for you, with your real keys, when you run it interactively.

```
npx ovh-mcp setup --print --client claude-code
```

![Or print the block for any client](https://raw.githubusercontent.com/mjmirza/ovh-mcp/main/assets/terminal/steps/03-setup-print.png)

**4. Check that the keys work.** One free read per connected app. It writes nothing and says in one line what to fix.

```
npx ovh-mcp doctor
```

![Check that the keys work](https://raw.githubusercontent.com/mjmirza/ovh-mcp/main/assets/terminal/steps/04-doctor.png)

**5. Run your first audit.** Shown on the labelled sample estate. Without `--demo` it audits your own account.

```
npx ovh-mcp audit --demo
```

![Run your first audit](https://raw.githubusercontent.com/mjmirza/ovh-mcp/main/assets/terminal/steps/05-audit-demo.png)

**6. Open the map.** A local, read-only page on 127.0.0.1. Add `--open` to open the browser.

```
npx ovh-mcp map --demo
```

![Open the map](https://raw.githubusercontent.com/mjmirza/ovh-mcp/main/assets/terminal/steps/06-map-demo.png)

**7. Add client accounts, optional.** One workspace per client, imported from a CSV. Add `--verify` to check each set of keys live.

```
npx ovh-mcp accounts import clients.csv
```

![Add client accounts, optional](https://raw.githubusercontent.com/mjmirza/ovh-mcp/main/assets/terminal/steps/07-accounts-import.png)

**8. List the workspaces.** Keys are masked. Every tool and the map take a workspace argument.

```
npx ovh-mcp accounts list
```

![List the workspaces](https://raw.githubusercontent.com/mjmirza/ovh-mcp/main/assets/terminal/steps/08-accounts-list.png)

**9. What your assistant receives.** Every tool carries MCP safety hints, so a client knows which ones only read and which can change or delete.

![What your assistant receives](https://raw.githubusercontent.com/mjmirza/ovh-mcp/main/assets/terminal/steps/09-tools-in-client.png)

No keys yet? The wizard links the key page for your region with the rights already filled in. Read-only use needs only GET. Ordering and power actions need POST and PUT. Leave DELETE off unless you want quote carts cleaned up or DNS records removed. The audit flags DELETE rights so you notice them. Run setup again at any time to replace the keys, the previous config is kept as a `.bak` file.

### Where your keys are stored

Your keys go nowhere except OVHcloud. The wizard saves them locally, inside your assistant's own config file, with owner only file permissions, and never prints the secret.

| Assistant | Where the keys are written |
|---|---|
| Claude Desktop | the Claude config in your user Library (macOS), AppData (Windows), or .config (Linux) |
| Claude Code | `~/.claude.json` |
| Cursor | `~/.cursor/mcp.json` |
| Windsurf | the Windsurf `mcp_config.json` |
| VS Code | `.vscode/mcp.json` in your project (setup warns you, since this file sits in the project and could be committed) |

If you already use `~/.ovh.conf` with the official OVHcloud tools, ovh-mcp reads it too, and keys in the environment always win.

### Using a different assistant?

ovh-mcp is a standard MCP server, so it works with any MCP client. For an assistant the wizard does not write to directly, print the block and paste it where that client keeps its MCP servers.

```
npx ovh-mcp setup --print
```

The block shows placeholders, so it is safe to share or screenshot. Add `--print-secrets` to include the keys you pass in. For scripts, pipe the three values in, one per line, with `--creds-stdin` rather than putting them on the command line, where other users on the same computer can see them in the process list. The interactive prompts never echo the secret or the consumer key.

A note on ChatGPT. OpenAI's MCP support is built around remote connectors rather than a local config file, so the desktop assistants above are the most direct fit for a local server like this. Any client that speaks MCP over stdio needs only the printed block.

## Set it up by pasting one prompt

Copy the block below, paste it into Claude Code, Codex, Cursor, or any AI coding tool, and it installs the server, wires it in, and walks you through the one manual step, getting the keys.

```
Set up the ovh-mcp server from https://github.com/mjmirza/ovh-mcp so that from now on I can manage my OVHcloud account, VPS, Public Cloud instances, dedicated servers, IP blocks, vRacks, domains, DNS, orders and bills, from this AI assistant, safely.

Steps:
1. If I do not have OVHcloud API keys yet, send me to https://eu.api.ovh.com/createToken/?GET=/*&POST=/*&PUT=/* (or the ca or us page for those regions) and explain the three values I get back.
2. Register the MCP server. Run this, replacing the three values with my keys:
   claude mcp add -s user ovh -e OVH_ENDPOINT=ovh-eu -e OVH_APPLICATION_KEY=MY_APP_KEY -e OVH_APPLICATION_SECRET=MY_APP_SECRET -e OVH_CONSUMER_KEY=MY_CONSUMER_KEY -- npx -y ovh-mcp
3. Add a standing rule for yourself. never order or create anything billed without showing me the live price and getting my explicit yes.
4. Confirm it works with a free read. show my account, my VPS, and my Public Cloud projects.
5. Tell me exactly what you installed and how I check it later (npx ovh-mcp doctor).
```

Want only a one time look, no install? Paste this instead.

```
Connect to my OVHcloud account through the ovh-mcp server, run npx -y ovh-mcp with my three API keys, then show me every service I am running, with the monthly cost. Do not order, create or delete anything. Reads are free.
```

## What this is, in plain words

OVHcloud is a European cloud and hosting company. It runs virtual private servers, cloud instances, physical dedicated servers, domains and more, and it exposes an API to control all of it. This project is a small program, an MCP server, that lets an AI assistant like Claude do that controlling for you, safely. You ask in normal language, the assistant calls the right endpoint, and the result comes back. You do not need to learn the API. You do need to create API keys once, which this guide walks you through.

The single most important promise. **Reading and listing are always free, and the tool will never order or create something that costs money without asking you first and showing you the price.**

## The OVHcloud surfaces it covers

| Surface | What it does | Tools |
|---|---|---|
| Account | who you are, the rights and expiry of your keys | `ovh_account` |
| VPS | list, details, catalog and prices, datacenters with stock, backups and snapshots, power, rebuild, snapshot, upgrade quotes and upgrades, quote then order | `vps_list`, `vps_get`, `vps_catalog`, `vps_datacenters`, `vps_backup_info`, `vps_power`, `vps_images`, `vps_rebuild`, `vps_snapshot`, `vps_upgrade_quote`, `vps_upgrade`, `vps_quote`, `vps_order` |
| Public Cloud | projects, instances, flavors with prices, regions, images, create and delete instances | `cloud_projects`, `cloud_instances`, `cloud_flavors`, `cloud_regions`, `cloud_images`, `cloud_create_instance`, `cloud_delete_instance` |
| Public Cloud, beyond compute | Managed Kubernetes and node pools, managed databases, block volumes and snapshots, private networks and floating IPs, load balancers, Object Storage buckets, quotas with headroom, instance power and snapshots | `cloud_kube`, `cloud_databases`, `cloud_volumes`, `cloud_networks`, `cloud_loadbalancers`, `cloud_storage`, `cloud_quota`, `cloud_instance_power`, `cloud_snapshot` |
| Dedicated servers | list and details, reboot | `dedicated_servers`, `dedicated_reboot` |
| Network | IP blocks and where they are routed, reverse DNS, vRacks and their members | `ip_list`, `ip_reverse`, `vrack_list` |
| Domains and DNS | domains, zones, records, and changes as a dry-run plan then apply | `domains`, `dns_records`, `dns_plan`, `dns_apply` |
| Identity | IAM v2 policies, resources and resource groups | `iam` |
| Billing | orders, bills, services with renewal dates, what a termination would remove, quote cart cleanup | `billing`, `termination_preview`, `cart_cleanup` |
| Everything else | any v1 or v2 endpoint, with the same guards | `ovh_request` |
| Insight | the estate map, the audit, spend history | `infra_map`, `infra_audit`, `spend_history` |
| FinOps | end-of-month forecast from OVHcloud's own usage data, bill spikes, renewals and expiries at risk, VPS prices across subsidiaries, VPS stock across every plan, backup coverage | `cost_forecast`, `cost_anomalies`, `renewals`, `vps_price_compare`, `vps_stock_watch`, `backups_overview` |
| Finding your way | search the tools by intent, search the official API schema before an `ovh_request` | `tool_search`, `api_lookup` |

Both API generations are reachable. The typed tools use v1, where most products live, and `ovh_request` takes `api: "v2"` for the newer v2 API, for example `/location`. A gap is one `contribute_or_report` call away from an issue.

## See your whole estate on one page

Open a live map of every VPS, Public Cloud project and instance, dedicated server, volume, snapshot, IP block, vRack, domain and DNS zone on your account, with the monthly cost on every card.

```bash
npx ovh-mcp map --open        # your account, at http://127.0.0.1:43410
npx ovh-mcp map --demo --open # a labelled sample estate, nothing needed
```

With no keys in your terminal, the map uses the ones `setup` saved for your assistant and says which app they came from, so it works straight after setup. Keys in the environment always win.

The address it prints ends in a one-time key (`#k=...`) made fresh at every launch. Only a page opened with that key can call the map's API, so other users on the same computer and other web pages cannot. The key stays in the tab after you open it, so reloading works.

What you get:
- Where the money goes. Monthly cost per account, per project, per resource, from the prices OVHcloud bills your services at, and from the public catalog for hourly Public Cloud resources.
- Risks to fix. Keys that expire within a week or carry DELETE rights, services that expire soon without automatic renewal, VPS with no backup or snapshot, instances with no SSH key, domains with the transfer lock off, dedicated servers with monitoring off, unpaid orders.
- What you pay for and do not use. Stopped VPS, shut-off instances, unattached volumes, old snapshots, unrouted IP blocks, each with the monthly amount tied to it. One click takes you to it on the map.
- A layout that stays readable. Cards lay out by themselves, left to right or top to bottom, grow to fit their content, and never overlap. Drag cards where you want them, the map remembers, and Reset puts everything back. Turn on Flow to watch dots run along the lines.
- Plain names instead of codes. A location reads "Gravelines, France", not "GRA11", and an instance shows "2 vCPU · 8 GB · 50 GB disk" under its flavor.
- Three ways to look. Hierarchy shows what sits inside what, Connections also places linked resources together, such as an IP next to the VPS it is routed to, and List is a calm, flat list that works well on a phone.
- Read-only by design. The map never changes anything. Orders and changes go through your assistant, which shows the price first.

### Many clients and accounts with workspaces

A workspace groups the accounts of one client. If you only run your own account, nothing changes, everything sits in one workspace called Personal. When you manage many clients, the map loads one workspace at a time, and one broken key only marks that account as unreadable.

Import every client account in one go, from a CSV with the columns `workspace,account,endpoint,application_key,application_secret,consumer_key`, or a JSON array of the same fields.

```bash
npx ovh-mcp accounts import clients.csv --verify   # checks each account with one read call
npx ovh-mcp accounts list                          # keys shown as ****abcd only
npx ovh-mcp accounts remove "Client A/Client A GmbH"
```

Keys are saved on this computer only, in an owner-only file, never printed. Account names must be unique across workspaces. `OVH_ACCOUNT_NAME` and `OVH_WORKSPACE_NAME` rename your main account and its workspace. Ask your assistant to map one client by passing the workspace name to `infra_map`. Every other tool acts on your main keys only.

In the map, a workspace switcher sits at the top of the side panel as soon as there is more than one workspace.

| Your situation | What to set up | What you see |
|---|---|---|
| One account | `npx ovh-mcp setup`, or `~/.ovh.conf` | Everything, no switcher |
| Your own account plus a few clients | `npx ovh-mcp accounts add --workspace "Client A" --account "Client A GmbH" --creds-stdin` per client | A switcher, one workspace per client |
| An agency with many client accounts | `npx ovh-mcp accounts import clients.csv --verify` | A searchable switcher, only the active client loads |
| One account's keys stop working | Nothing, the rest keep loading | That account is marked unreadable and the audit lists it |
| An account in Canada or the US | `endpoint` set to `ovh-ca` or `ovh-us` for that row | Read from the right region |

Your assistant can open the map too. Ask it to "map my OVHcloud account" and the `infra_map` tool returns the cost summary, the risks, and the map link, or a Mermaid diagram with `mermaid: true`.

It is local and guarded. It listens on 127.0.0.1 only, refuses requests addressed to any other host name or sent from another website, answers GET only, and never sends your keys to the page. Port 43410 is unassigned in the IANA registry, set `OVH_MCP_MAP_PORT` to change it, and it moves to the next free port if that one is busy.

### An audit that runs by itself

Every time the map loads, it audits your account. Nobody has to press a button, and the first audit also runs at the end of `npx ovh-mcp setup`, so you see what is worth fixing before you ask.

- A score out of 100 and a grade, per project and overall.
- Every finding says what is wrong, why it matters, numbered steps in the OVHcloud Control Panel, and the exact sentence to ask your AI, with the monthly saving where there is one.
- Checks cover key expiry and rights, unpaid orders, open carts, expiring services without automatic renewal, VPS without backups or snapshots, stopped VPS and shut-off instances still billed, instances without an SSH key, unattached volumes, old snapshots, unrouted IP blocks, empty vRacks, domains with the transfer lock off, dedicated servers with monitoring off, and projects running everything in one region.
- It says out loud what it cannot see, such as settings inside the operating system, so silence never reads as all clear.

```bash
npx ovh-mcp audit                     # short summary
npx ovh-mcp audit --out audit.md      # full report with fix steps
npx ovh-mcp audit --json              # the whole report as JSON
npx ovh-mcp audit --fail-on high      # exit 1 in CI when a high or critical finding appears
```

In the map, open the Audit tab. From your AI, the `infra_audit` tool returns the summary first and one finding's steps on request (`finding: 3`), which keeps the conversation short.

### Spend history

Open the Spend tab to see what your account has actually been billed, month by month. Unlike some providers, OVHcloud has a billing API, so these are your real bills, not estimates.

- **From your bills.** The last 24 months of bills are read from `/me/bill`, folded into months, net, VAT and gross, with the largest bills listed. The average of the last three finished months and the change against the month before sit at the top.
- **Next to today's estimate.** The map's estimate of what your services cost per month now sits beside the bills, clearly labelled as an estimate.
- **Kept, and kept small.** Bill totals (id, date, amounts) are saved on this computer, owner-only, so the history stays visible after the OVHcloud bill list moves on. PDF links and bill passwords are never stored.

From your AI, the read-only `spend_history` tool returns the same figures. The sample map (`npx ovh-mcp map --demo`) shows twelve months of synthetic bills.

![Estate map on sample data, light](https://raw.githubusercontent.com/mjmirza/ovh-mcp/main/assets/map/estate-map-light.png)
![Estate map on sample data, dark](https://raw.githubusercontent.com/mjmirza/ovh-mcp/main/assets/map/estate-map-dark.png)

## Small on tokens, by design

Every answer is shaped to cost your AI as few tokens as possible. OVHcloud list endpoints return only ids, so the list tools fetch the details for you with a cap and bounded parallel requests, then return a compact view where nested objects collapse to their name, empty fields are dropped, and JSON is not indented. Pass `verbose: true` whenever you need everything.

The tool list itself costs tokens in every conversation. The full list has 57 tools in 51,209 characters, about 12,800 tokens, including MCP safety hints on every tool. Set `OVH_MCP_TOOLS=lean` to keep 19 tools in 18,675 characters, about 4,700 tokens. Lean keeps the guarded order and delete paths, `ovh_request`, the insight tools, `tool_search` and `api_lookup`, and drops the typed read shortcuts, which `ovh_request` with GET replaces. A test in CI fails if the tool list or the common answers grow past their budget.

## Cost safety, the part you actually worry about

A wrong API call should never cost you money you did not intend. This tool is built around that.

- Every list and get is free on OVHcloud. Use them as much as you like.
- Quotes are free too. `vps_quote` builds a cart and reads its checkout price without ordering, so you always see the real price with and without tax first.
- Anything that orders or bills, a VPS order, an upgrade, a new instance, a raw checkout through `ovh_request`, is blocked until you set `OVH_MCP_ALLOW_BILLED=1`. Even then each call needs an explicit confirm.
- `vps_order` takes the `expected_total` from the quote and checks the cart price again right before ordering. If the price moved, it refuses and shows you the new one.
- Every checkout, through `vps_order` or a raw `ovh_request`, first reads your account id, the cart, the stock and your recent orders, and is refused with "Nothing was ordered" when it would buy something twice or buy nothing at all. It refuses a cart OVHcloud already validated, a cart already claimed for checkout on your OVHcloud account, an order for the same plan in the same place with the same hardware placed or claimed in the last 24 hours (set `OVH_MCP_DUPLICATE_WINDOW_HOURS`, whole hours, up to 720), and any stock status other than a confirmed one, which is `available` for a VPS (both the datacenter status and the Linux or Windows status for the chosen OS) or a delivery time such as `72H` for a dedicated server whose listed memory, storage, system disk and GPU codes are exactly the ones in the cart (vRack and bandwidth addons are not hardware). Products other than VPS and dedicated servers get the duplicate checks but no stock check. Claimed carts are recorded per account in `~/.ovh-mcp/order-reservations.json` behind a lock. A local lock is taken over only when its owner process is gone, carries this process's own pid from an earlier run, predates the last reboot, or its pid now belongs to a process with a different start time (a container restart that reused the pid). The start time comes from `/proc` on Linux and from `ps` on macOS, and the owner records its own start time from the same source. If that start time cannot be read, the lock is taken over after 10 minutes. A live local owner otherwise keeps it however long it takes, and a checkout blocked by it is refused with the lock file's path and how to clear it when no ovh-mcp is running. A lock from another host can be taken over after 10 minutes. So a second ovh-mcp process, a second key pair or a restart sees them before OVHcloud lists the order. When the person confirming takes time, the checks run again, and the VPS price is read after the cart is claimed, right before checkout. An account id, cart, stock answer, order history or reservation file that cannot be read, or comes back incomplete, refuses the checkout. If that happens after a timeout, check your orders before retrying, because the earlier checkout may still be pending. A second identical order on purpose needs `duplicate_override_reason` saying why. It skips the recent-order checks only, never the stock, reused-cart or validated-cart check, and not a claim on the same order whose checkout was never confirmed, for example after a timeout, until that claim is 15 minutes old and `/me/order` could be read in the same call. Each such claim is settled on its own. While one is younger than that, the refusal names the youngest one and the time from which the override works, and checking billing kind orders first is the right step. The reason is echoed in the result. The order history check reads up to the 100 newest orders in the window; an account with more refuses and asks for a shorter `OVH_MCP_DUPLICATE_WINDOW_HOURS`.
- Actions that interrupt a running machine, such as reboot, stop, rebuild, or deleting an instance, need an explicit confirm. `termination_preview` lists what a termination would remove before you ask for one.
- When your assistant supports MCP elicitation, a billed action also asks you directly, outside the model, with the price in the question. It never replaces `confirm`. A decline sends nothing. `vps_order` reads the price again after you answer, because you may answer minutes later.
- DNS changes are a plan first. `dns_plan` shows every create, update and delete with a `plan_id`, changes nothing, and `dns_apply` refuses if the zone moved since that plan. Running it twice changes nothing the second time.
- `OVH_MCP_READONLY=1` turns every write off, for a pure look-only setup.
- Errors come back with the OVHcloud query id, so support can trace any call, plus a stable code and one next step, for example `[OVH_FORBIDDEN] The credential lacks this right.`

## Quick start

The fastest path is `npx ovh-mcp setup` above. The steps below are the manual path, for wiring a client by hand or scripting it in CI.

### Use it with Claude Code or any MCP client

Point your MCP client at the package and give it your keys. This uses npx, so nothing is installed permanently.

```
claude mcp add ovh \
  -e OVH_ENDPOINT=ovh-eu \
  -e OVH_APPLICATION_KEY=your-app-key \
  -e OVH_APPLICATION_SECRET=your-app-secret \
  -e OVH_CONSUMER_KEY=your-consumer-key \
  -- npx -y ovh-mcp
```

Use `ovh-ca` or `ovh-us` for accounts in those regions. Already have `~/.ovh.conf`? Then the keys can stay there and the command needs no `-e` flags at all.

### Connect over HTTP instead of stdio

Some clients connect to a URL rather than launching a command. `serve` runs the same server over Streamable HTTP on 127.0.0.1 only.

```
OVH_MCP_HTTP_TOKEN=$(openssl rand -hex 24) npx ovh-mcp serve --port 43411
```

Point the client at `http://127.0.0.1:43411/mcp` with the header `Authorization: Bearer <that token>`. Without `OVH_MCP_HTTP_TOKEN` a random token is printed at start. A token under 24 characters is refused. Requests with another Host header are refused, which blocks DNS rebinding from a web page.

### Installing from GitHub Packages instead of npm

Most people should use the npm commands above. They need no account.

The copy of this package on GitHub Packages is published as `@mjmirza/ovh-mcp`. GitHub requires a login to download any npm package, even a public one, and npm looks for the name on npmjs.com unless told otherwise. These steps work.

1. Create a GitHub token (classic) with the `read:packages` scope at https://github.com/settings/tokens
2. Tell npm where the `@mjmirza` packages live and give it the token.

```bash
npm config set @mjmirza:registry https://npm.pkg.github.com
npm config set //npm.pkg.github.com/:_authToken YOUR_GITHUB_TOKEN
```

3. Run it.

```bash
npx @mjmirza/ovh-mcp setup
```

### Install globally with npm

Install once and the ovh-mcp command is on your PATH.

```
npm install -g ovh-mcp
```

Then point your MCP client at the installed command instead of npx.

```
claude mcp add ovh -e OVH_APPLICATION_KEY=your-app-key -e OVH_APPLICATION_SECRET=your-app-secret -e OVH_CONSUMER_KEY=your-consumer-key -- ovh-mcp
```

### Run it from source

```
git clone https://github.com/mjmirza/ovh-mcp
cd ovh-mcp
npm install
npm run build
npm start
```

`npm start` reads the keys from the `OVH_*` variables or from `~/.ovh.conf`.

## Getting your credentials

OVHcloud API access takes three values. The application key and secret identify this app. The consumer key is your consent, it carries the rights you grant and an expiry you choose.

1. Open the key page for your region, with the rights already filled in. Europe, https://eu.api.ovh.com/createToken/?GET=/*&POST=/*&PUT=/* , Canada, https://ca.api.ovh.com/createToken/?GET=/*&POST=/*&PUT=/* , and the US, https://api.us.ovhcloud.com/createToken/?GET=/*&POST=/*&PUT=/*
2. Sign in, name the app, choose a validity, keep or narrow the rights, and create the keys.
3. Paste the three values into `npx ovh-mcp setup`. It shows the rights and the expiry it read back from OVHcloud.

When the keys expire, `doctor` and the audit tell you a week ahead. Create new ones the same way and run setup again.

### Visual walkthrough, getting the API keys

The key page first asks you to sign in. Only the public sign-in form is shown here, the form you see after signing in carries your account, so it is described in words above instead.

![Sign in before creating the keys](https://raw.githubusercontent.com/mjmirza/ovh-mcp/main/assets/setup/01-create-token.png)

To see what any endpoint does before you ask your assistant to call it, the public API console lists every path and its parameters. `ovh_request` can reach all of them.

![The public OVHcloud API console](https://raw.githubusercontent.com/mjmirza/ovh-mcp/main/assets/setup/02-api-console.png)

## How this compares, in depth

### What is tested

The offline suite runs on every push against a mocked OVHcloud. It covers request signing and clock sync, every safety guard, the request bodies against the official schema, the token budget, setup including Ctrl+C and a closed terminal, workspaces, the map and its server, the audit, spend history, the newer tools, MCP elicitation, structured output, resources, prompts, completions, the HTTP transport, and the command line. The live run, described above, covers the real API.

Two wider checks go past ovh-mcp's own tools. `npm run validate:sweep` calls every one of the 4,421 GET operations in OVHcloud's official v1 and v2 schema with a real key, GET only. `npm run validate:schema` checks every request the tools build, writes included, against the live schema without sending anything: route, method, path and query values, and every body field. On 30 November 2026 all 927 requests from every tool conformed, and all 79 GET routes ovh-mcp uses on the EU API answered. The sweep also found three tool bugs, fixed in 0.2.1. `npm run validate:schema-proof` proves the check can fail: 26 rejection cases and 5 acceptance cases. The full result, including the 15 schema routes that answered as an invalid URL for this account, is in [docs/research/live-sweep-2026-11-30.md](docs/research/live-sweep-2026-11-30.md).

### The matrix

Every row was read on 29 November 2026. Tool counts come from each server's code, not its README. OVHcloud's server is closed source, so its count comes from its public tool catalog. Full detail and a link per row in [docs/research/competitors-2026-11-29.md](docs/research/competitors-2026-11-29.md).

| Server | Tools | Runs as | Auth | Covers | Guard on billed or destructive calls | Price before ordering | Test files |
|---|---|---|---|---|---|---|---|
| **ovh-mcp** (this) | 57, lean 19 | local stdio, or loopback HTTP with a token | API keys | VPS, Public Cloud incl. Kubernetes, databases, storage, networks, LB, dedicated, IP, vRack, domains, DNS, IAM, billing, plus any v1 or v2 path | read-only mode, billed opt-in, confirm, elicitation, price lock | yes | 14 |
| [OVHcloud official](https://www.ovhcloud.com/en/public-cloud/mcp-server/) | 3,285 in 78 sections | remote HTTP | OAuth2 with OVHcloud IAM | nearly the whole v1 and v2 API | IAM scoping, no documented confirm or read-only mode | not in its catalog | closed |
| [davidlandais/ovh-api-mcp](https://github.com/davidlandais/ovh-api-mcp) | 2 (search, execute) | stdio, HTTP | keys or OAuth2 | the whole API through sandboxed JavaScript | calls checked against the spec, no confirm step | no | inline Rust tests |
| [hlebtkachenko/ovhcloud-mcp](https://github.com/hlebtkachenko/ovhcloud-mcp) | 27 | stdio | keys or OAuth2 | VPS, domains, DNS, billing, SSH, API explorer | annotations only | no | 3 |
| [@aidalinfo/ovhcloud-mcp](https://www.npmjs.com/package/@aidalinfo/ovhcloud-mcp) | 35 | stdio | keys or OAuth2 | the above plus read-only Public Cloud | annotations only | no | none shipped |
| [mgcrea/mcp-ovh](https://github.com/mgcrea/mcp-ovh) | 36 | stdio | keys or OAuth2 | Object Storage, S3 credentials, storage users and policy | read-only by default, confirm on destructive | no | 8 |
| [runitsolutions/mcp-server-ovh](https://github.com/runitsolutions/mcp-server-ovh) | 38 | stdio | keys or OAuth2 | DNS, email, domains, bills, orders, LB, SSL, logs | none found | no | 2 |
| [macscripter/OVH-MCP](https://github.com/macscripter/OVH-MCP) | 25 OVH of 91 | stdio or HTTP | keys | Managed Kubernetes, DNS, registry | write switch, two-phase confirm, audit log | no | 9 |
| [ElleryHe/OVH-Nexus](https://github.com/ElleryHe/OVH-Nexus) | 21 | HTTP in a console | console login | dedicated, VPS, stock, unpaid orders, renewals | unpaid orders only, redaction, audit | no | 14 |
| [zb-ss/servonaut](https://github.com/zb-ss/servonaut) | 12 OVH of about 91 | stdio | keys | instances, DNS, firewall, billing | guard tiers, confirmation prompt | no | many, across the project |
| [lma-gthb/ovh-mcp](https://github.com/lma-gthb/ovh-mcp) | 12 | SSE | keys | VPS, domains | none found | no | 9 |
| [GuiF008/mcp-ovh-webhosting](https://github.com/GuiF008/mcp-ovh-webhosting) | 14 | stdio | keys or OAuth2 | Web Hosting | writes off by default, audit log | no | 4 |
| [caco26i/mcp-server-ovh](https://github.com/caco26i/mcp-server-ovh) | 6 | stdio | keys or OAuth2 | account, bills, raw | none found | no | 2 |

Smaller or narrow servers in the survey: an iKVM screenshot server, an Exchange mailbox server, a go-live approval server, a read-only multi-cloud cost server, and three empty repositories. They are in the survey file.

### Safety

The question is what stops a model from spending money or deleting something by mistake. Here four layers stack, each tested. `OVH_MCP_READONLY=1` refuses every write. Billed writes stay off until `OVH_MCP_ALLOW_BILLED=1`. Each billed or destructive call needs `confirm: true`. When the client supports elicitation, a billed call also asks you directly. The guard matches paths after decoding, so `%63heckout` or `/x/../order` cannot slip past it. mgcrea, macscripter and GuiF008 also keep writes off by default, which is a good design. OVHcloud's server relies on IAM scoping, so a key that may order can order.

### Coverage

OVHcloud's own server is far broader. 3,285 tools, including email, web hosting, AI, logs, telephony and VMware, none of which have typed tools here. `ovh_request` reaches every v1 and v2 path under the same guards, and `api_lookup` finds the path and body fields first, so nothing is out of reach, but the typed tools here cover the infrastructure and money side, not every product.

### Token cost

A tool list is paid for in every conversation. OVHcloud splits its catalog into 78 separate MCP addresses so a client loads one section at a time. davidlandais keeps it to two tools and lets the model write code. Here the full list is about 12,800 tokens and lean mode about 4,700, with answers compacted by default and a CI test that fails on growth.

### Offline and without an account

Public catalogs and prices, `vps_price_compare`, `api_lookup`, and the demo map and audit need no keys. That makes the first look free, and lets CI test everything without a live account.

### Many accounts

Workspaces hold one or more OVHcloud accounts each, for example one per client, and the map, audit and spend views take a workspace. OVHcloud's server works per signed-in identity.

### Auditability

Every error carries the OVHcloud query id. Every billed and destructive tool says so in its MCP annotations, so a client can show it before running it. macscripter, GuiF008 and OVH-Nexus keep a write audit log readable through a tool, which this project does not have yet.

### Where the others are ahead or level

- **Breadth.** OVHcloud's server has typed tools for nearly every product.
- **Login.** OVHcloud's server uses OAuth2 in the browser, so no keys sit on disk. Six servers accept OAuth2 service accounts. This project takes API keys only.
- **Remote.** OVHcloud's server is hosted. This project runs on your machine, over stdio or loopback HTTP.
- **Code mode.** davidlandais runs model-written JavaScript in a sandbox against the full API.
- **SSH.** hlebtkachenko, lma-gthb and servonaut run commands on a VPS over SSH. This project does not.
- **Write audit log and data redaction.** macscripter, GuiF008 and OVH-Nexus log writes, and OVH-Nexus redacts personal data before it reaches the model.
- **Known limits here.** Write tools act on the account in the MCP config, while workspaces scope the map, audit and spend views. `ovh_request` returns profile fields such as email unfiltered. Both are tracked in [docs/research/persona-review.md](docs/research/persona-review.md).
- **Level.** DNS writes (hlebtkachenko, runitsolutions, macscripter), renewals (OVH-Nexus), stock watching for dedicated servers (OVH-Nexus), resources and prompts (macscripter), tool annotations (hlebtkachenko, aidalinfo).

If one of these matters to you, that is a great pull request. See below.

## MCP features used, and which spec

The server is built on the TypeScript SDK 1.32.2, which implements MCP spec version 2025-11-25. A newer spec, 2026-07-28, changes the handshake and elicitation; this project has not moved to it yet. Every feature below is used and tested here, not just listed.

| Feature | Where | Test |
|---|---|---|
| Tool annotations, readOnlyHint, destructiveHint, idempotentHint, openWorldHint | every tool, from one table that fails registration if a tool is missing | `test/superpowers.ts` "every one of 57 tools has annotations" |
| Structured output with outputSchema | `cost_forecast`, `renewals` | "cost_forecast returns structured content" |
| Resources and a resource template | `ovh://guide/safety`, `ovh://catalog/vps/{subsidiary}` | "the VPS template reads the public catalog" |
| Prompts | `provision_vps`, `monthly_cost_review`, `dns_change`, each offered only when its tools are loaded | "three prompts" |
| Completions | the subsidiary argument of the template and of `provision_vps` | "subsidiary completion suggests DE" |
| Elicitation | billed actions, as a second yes | "elicitation decline refuses the billed action" |
| Progress notifications | `vps_stock_watch` | "vps_stock_watch reports progress" |
| Streamable HTTP transport | `npx ovh-mcp serve`, loopback, bearer token, DNS rebinding protection | `test/http-transport.ts` |
| Pagination | v2 lists through `ovh_request` with `all_pages` | `test/http.ts` |

Not used yet. OAuth for the HTTP transport, sampling, roots, logging notifications and cancellation hooks.

## Why this instead of building your own

You could write your own. Most people say they will and never do, and the ones who do end up rebuilding the same things this already has, tested.

- Request signing that holds up. OVHcloud signs every call with your secret and the server time. This handles the clock offset, retries a skewed clock once, and never logs the secret.
- A guard that knows what costs money. Your own script will happily check out a cart. This one refuses without a confirm, shows the live price first, and refuses again if the price moved.
- The fan-out done for you. OVHcloud lists return ids only. This fetches the details with a cap and a limit on parallel requests per key, and tells you when a list was cut short.
- Coverage that does not rot. `ovh_request` reaches every v1 and v2 endpoint under the same guards, so it keeps working when OVHcloud adds a product.

Prefer infrastructure as code? Use Terraform or the official OVHcloud tools, they are excellent for that. This is for the other case, when your AI assistant should do the work in plain language, safely, without you writing or maintaining the glue. It is free at and below a real revenue threshold under the OpenRoots ORA 2.3 license, so if you would rather build on it than from zero, fork it.

## Missing something? The contribution loop

This server is designed to grow from real use. If you ask it for something it does not cover yet, the `contribute_or_report` tool hands you a prefilled link to open a feature request, and if you already have the fix, the steps to open a pull request. Every gap becomes a contribution.

- Open a [feature request or missing endpoint issue](https://github.com/mjmirza/ovh-mcp/issues/new/choose).
- Read [CONTRIBUTING.md](.github/CONTRIBUTING.md) for the pull request flow.
- Contributors are credited in [docs/CREDITS.md](docs/CREDITS.md).

## Quality

The build, the type checks for the server and the web page, all offline tests, and the fallow dead-code gate run in CI on every push, and must pass with no warnings. Actions are pinned to full commit SHAs, releases publish to npm with provenance, and a separate check rejects any commit with an AI attribution line. The published package ships only the built server, the built map page, LICENSE, NOTICE and this README.

## Real problems this solves

These came up while building and validating this server against the live API.

- "My keys stopped working and I did not know why." Consumer keys expire on the date you picked. Setup, doctor and the audit all read the expiry back from OVHcloud and warn a week ahead.
- "Listing my servers takes dozens of calls." OVHcloud lists return ids only. The list tools fetch the details in one call from your side, with a cap and bounded parallel requests.
- "I want a price before I order." A VPS quote is a real cart read at checkout, so the price includes the options and tax you would actually pay, and the order is checked against it.
- "Some endpoints fail for no reason." On 29 November 2026, `GET /vps/datacenter` answered HTTP 500 for every client. Errors here carry the OVHcloud query id, so you can quote it to support.

## License

OpenRoots Agent License 2.3. Free and unconditional at or below USD 20,000,000 annual revenue, and for any individual, nonprofit, school, or government body at any size. Above that threshold, a small self-reported royalty applies, capped per year. AI training on this code is not granted by either tier and needs a separate Compute license, human reading and search indexing are unaffected. The canonical text lives at [openroots.org/licenses/ora/2.3](https://openroots.org/licenses/ora/2.3). See [LICENSE](LICENSE) and [NOTICE](NOTICE).

## Disclaimer

Independent community project. Not affiliated with, endorsed by, or sponsored by OVH SAS (OVHcloud). OVHcloud and the OVHcloud logo are trademarks of their respective owner. You are responsible for your own OVHcloud account, credentials, orders, and any resources you create or pay for.

The software is provided as is, without warranty of any kind. To the extent the law allows, the author accepts no liability for costs, orders, bills, data loss, or any other damage that comes from using it, as set out in Sections 12 and 13 of the ORA 2.3 license. Check every price and every change before you confirm it.
