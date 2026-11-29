<!-- freshness: frozen -->
# OVH / OVHcloud MCP servers, competitive survey (2026-11-29)

Snapshot taken 2026-11-29. Stars and last-push dates come from `gh api repos/OWNER/REPO` on that day.
Tool counts come from reading the source in shallow clones, not from READMEs. No competitor code was
run or installed.

Sources searched:
- GitHub. `gh search repos` for "ovh mcp", "ovhcloud mcp", "mcp-ovh", "ovh-mcp", "ovh model context protocol", "ovh api mcp server", plus `--topic mcp` with ovh and ovhcloud, plus a description match.
- npm. `registry.npmjs.org/-/v1/search` for "ovh mcp" and "ovhcloud".
- PyPI. The search page returned no OVH MCP package.
- Official MCP registry. `registry.modelcontextprotocol.io` v0 and v0.1, `search=ovh`.
- Glama, mcp.so and PulseMCP search pages. Smithery search returned HTTP 404, so it is unverified.
- `punkpeye/awesome-mcp-servers` README, grep for ovh.
- OVHcloud product page, Labs page, and the public tool catalog at `https://mcp.eu.ovhcloud.com/api/mcp/sections`. The raw catalog is saved beside this file as `ovhcloud-official-mcp-catalog-2026-11-29.json`.

Note on naming. The ovh-ikvm-mcp repo is linked by its stable GitHub API id because a local word filter blocks its owner name. `gh search repos ovh-ikvm-mcp` finds it.

## 1. Matrix

"Writes" means the server can change account state. "Guard" means it has a mechanism beyond MCP annotation hints, such as a confirm argument, a write-enable switch, a price preview or human approval.

### OVH-dedicated servers

| Server | Stars | Last push | Lang | License | Transport | Auth | Tools (from code) | Surfaces | Writes / guard | Test files |
|---|---|---|---|---|---|---|---|---|---|---|
| [OVHcloud official MCP](https://www.ovhcloud.com/en/public-cloud/mcp-server/) | n/a (closed source) | catalog live 2026-11-29 | n/a | n/a | remote Streamable HTTP, `mcp.{eu,ca,us}.ovhcloud.com/mcp` | OAuth2 via OVHcloud IAM (scope `all`) | 3,285 listed (3,283 unique names) in 78 sections | nearly the whole v1 and v2 API | yes. IAM scoping only, no documented read-only or confirm mode | unverified |
| [davidlandais/ovh-api-mcp](https://github.com/davidlandais/ovh-api-mcp) | 4 | 2026-06-15 | Rust | MIT | stdio and Streamable HTTP | app key, secret, consumer key, or OAuth2 client credentials | 2 (`search`, `execute`) | the entire OpenAPI spec, filterable with `--services` | yes, through `execute`. Sandboxed QuickJS, calls checked against the spec. No confirm step | 18 inline Rust tests |
| [hlebtkachenko/ovhcloud-mcp](https://github.com/hlebtkachenko/ovhcloud-mcp) | 3 | 2026-10-07 | TypeScript | MIT | stdio | app key/secret/consumer key, or OAuth2 service account | 27 | VPS, domains, DNS, billing, services, SSH, API explorer, raw | yes. annotations only | 3 |
| [@aidalinfo/ovhcloud-mcp](https://www.npmjs.com/package/@aidalinfo/ovhcloud-mcp) (fork of the above) | repo 404 | npm 2.1.2, 2026-10-27 | JS (built) | MIT (per package) | stdio | same as above | 35 | adds read-only Public Cloud | yes. annotations only | none shipped |
| [mgcrea/mcp-ovh](https://github.com/mgcrea/mcp-ovh) | 0 | 2026-10-31 | TypeScript | MIT | stdio | app key, OAuth2 client credentials, or access token | 36 | Object Storage, project users, S3 credentials, storage policy, raw | yes. read-only by default (`OVH_ALLOW_WRITES`), destructive tools need `confirm: true` | 8 |
| [runitsolutions/mcp-server-ovh](https://github.com/runitsolutions/mcp-server-ovh) | 2 | 2026-08-20 | TypeScript | MIT | stdio | API key or OAuth2 | 38 | account, DNS, email, domains, bills, orders, IPs, vRack, LB, SSL, dbaas logs, cloud and dedicated listings, raw | yes. no guard found | 2 |
| [caco26i/mcp-server-ovh](https://github.com/caco26i/mcp-server-ovh) | 0 | 2025-12-02 | TypeScript | MIT | stdio | API key or OAuth2 | 6 | account, services, bills, raw | via raw. no guard found | 2 |
| [lma-gthb/ovh-mcp](https://github.com/lma-gthb/ovh-mcp) | 2 | 2026-02-14 (last commit 2025-05-13) | TypeScript | GPL-3.0 | SSE (HTTP) | app key/secret/consumer key | 12 | VPS, domains | yes (VPS power). no guard found | 9 |
| [GuiF008/mcp-ovh-webhosting](https://github.com/GuiF008/mcp-ovh-webhosting) | 0 | 2026-01-30 | TypeScript | none | stdio (SSE imported) | app key signature, OAuth2 service account, or bearer passthrough | 14 | Web Hosting | yes. write tools off unless `ENABLE_WRITE_TOOLS=true`, audit log, rate limiter | 4 |
| [elmehdimrh/ovh-exchange-mcp](https://github.com/elmehdimrh/ovh-exchange-mcp) | 0 | 2026-10-30 | JavaScript | none | Streamable HTTP | Exchange mailbox login over EWS, not the OVH API | 8 | Hosted Exchange mailbox | yes (send email). no guard found | 0 |
| [ovh-ikvm-mcp](https://api.github.com/repositories/1167745833) | 6 | 2026-11-05 | TypeScript | Apache-2.0 | Streamable HTTP | OVH API keys | 2 | dedicated server iKVM/IPMI screenshots | no | 10 |
| [macscripter/OVH-MCP](https://github.com/macscripter/OVH-MCP) (simpl-ovh-mcp) | 0 | 2026-10-08 | Python | none | stdio, or HTTP via env | OVH API keys plus kubeconfig | 91 decorated (README says 85), 25 `ovh_*` | Managed Kubernetes, node pools, DNS, private registry, raw, plus k8s, Helm, ArgoCD and a Simpl-Open layer | yes. mode switch for writes, separate destructive switch, two-phase confirm, audit log | 9 |
| [gilmry/sluis](https://github.com/gilmry/sluis) | 1 | 2026-11-29 | Rust | MIT | stdio and HTTP with its own OAuth server | OVH keys on an internal executor | 9 | inventory, load-test campaigns, go-live request | human approval through a protected GitHub environment. README says not yet proven against real infrastructure | 40 |
| [ElleryHe/OVH-Nexus](https://github.com/ElleryHe/OVH-Nexus) | 0 | 2026-11-23 | Go | AGPL-3.0 | Streamable HTTP at `/api/mcp` inside a self-hosted console | console login, OVH keys held by the console | 21 | dedicated servers, VPS, catalog and stock, orders, procurement queue, renewals | yes. unpaid orders only (`auto_pay=false`), "Privacy Shield" alias redaction, audit | 14 |
| [zZHorizonZz/ovh-mcp](https://github.com/zZHorizonZz/ovh-mcp) | 0 | 2025-08-06 | Java | none | n/a | n/a | 0 (Vert.x starter, no MCP code) | none | n/a | 1 |
| [SofianeSadi/ovh-mcp](https://github.com/SofianeSadi/ovh-mcp) | 0 | 2026-03-15 | n/a | none | n/a | n/a | 0 (empty repo) | none | n/a | 0 |
| [enzopellion08-ops/ovhmail-prive-mcp](https://github.com/enzopellion08-ops/ovhmail-prive-mcp) | 0 | 2026-11-06 | n/a | none | n/a | n/a | 0 (empty repo) | none | n/a | 0 |

### Multi-cloud servers with an OVH module

| Server | Stars | Last push | Lang | License | OVH tools | Notes |
|---|---|---|---|---|---|---|
| [zb-ss/servonaut](https://github.com/zb-ss/servonaut) | 33 | 2026-11-29 | Python | MIT | 12 `ovh_*` of about 91 tools | guard tiers (read, standard, dangerous), confirmation prompt, about 1,093 test files across the whole project |
| [munhq/cloud-tools](https://github.com/munhq/cloud-tools) | 1 | 2026-11-16 | Rust | Apache-2.0 | OVH supported by `get_costs`, `get_inventory`, `check_access`, `get_cross_cloud_summary` (8 tools total) | read-only cost and inventory |

### Found but out of scope

- `@ovhcloud/ods-mcp` (in [ovh/design-system](https://github.com/ovh/design-system)). Official, but it serves Design System documentation, not the account API.
- `pipeworx-io/mcp-lyrics-ovh` and two `volspan-deployments` lyrics-ovh repos. These use the lyrics.ovh API and are unrelated to OVHcloud.
- `ca.ovh.vps.vps-e972671e/chrysalis` in the official registry. It is hosted on an OVH VPS and is not an OVH tool.
- Repos that mention OVH but expose no OVH API tools, judged from description and README only (unverified, not counted). `moveinfra/eu-cloud-mcp`, `flui-cloud/flui-core`, `DanielChernov7/nocthost-mcp`, `bartlomiejnoszka/zone-harbor`, `FlowFactorNV/ai-driven-internal-developer-platform`, `abhishekambad-leapswitch/openstack-mcp`, `CodeWithJuber/connector-hub`, `ivorpad/workdone`, `drak905/ovh-n8n-mcp-deploy`.
- `mjmirza/ovh-mcp`. Ours, listed only for reference.

### Directory presence

| Directory | OVH entries seen |
|---|---|
| Official MCP registry | `com.ovhcloud.eu.mcp/api` (official, remote), `io.github.davidlandais/ovh-api-mcp` (v0.1.0 to v0.3.0) |
| awesome-mcp-servers | davidlandais/ovh-api-mcp, zb-ss/servonaut |
| Glama | davidlandais, runitsolutions, elmehdimrh, mgcrea, ovh-ikvm-mcp, hlebtkachenko, GuiF008, munhq, servonaut |
| PulseMCP | OVHcloud (official), davidlandais, servonaut |
| mcp.so | davidlandais only |
| Smithery | unverified (search page 404) |
| npm | @aidalinfo/ovhcloud-mcp, @mgcrea/mcp-ovh (hlebtkachenko's package `ovhcloud-mcp` was not found on npm) |
| PyPI | none |

## 2. Per-server detail

### OVHcloud official MCP server
- Product page https://www.ovhcloud.com/en/public-cloud/mcp-server/ shows "Beta". The Labs page https://labs.ovhcloud.com/en/mcp-server/ says "generally available since May 1st, 2026". The two disagree.
- Endpoints are `https://mcp.eu.ovhcloud.com/mcp`, `https://mcp.ca.ovhcloud.com/mcp` and `https://mcp.us.ovhcloud.com/mcp`. Registry name `com.ovhcloud.eu.mcp/api`, version 1.0.0, region variable `eu|ca|us`.
- Auth, verified live. An unauthenticated initialize returns `401` with a Bearer `WWW-Authenticate` challenge and `scope="all"`. Protected-resource metadata points to the authorization server `https://mcp.eu.ovhcloud.com/oauth-proxy`. Permissions are scoped through OVHcloud IAM.
- Docs hub `https://mcp.eu.ovhcloud.com/index.html`. Changelogs are GitHub projects `ovh/projects/16` (Cloud) and `ovh/projects/18` (Hosting, Telco, Collaboration).
- Count source. `curl https://mcp.eu.ovhcloud.com/api/mcp/sections` returns 78 sections and 3,285 tools (3,283 unique names). Each section is a separate MCP URL (`/mcp/<section>`), so a client connects per section.
- Per section, from the catalog. v1_cloud_database 454, v1_order 390, v1_hosting_web 205, v1_me 176, v2_publicCloud 148, v1_xdsl 142, v1_dedicated_server 129, v1_cloud 122, v1_dbaas_logs 116, v1_domain 108, v1_vps 87, v1_cloud_network 81, v1_cloud_mks 72, v1_hosting_privateDatabase 72, v1_cloud_ai 54, v1_overTheBox 50, v1_services 49, v1_storage 47, v1_dedicatedCloud 44, v1_dedicated_ceph 35, v1_dedicated_nasha 35, v1_cloud_instance 32, v2_managedCMS 32, v2_okms 32, v2_vmwareCloudDirector 32, v2_iam 31, v2_zimbra 30, v1_connectivity 28, v1_email_pro 28, v1_ovhCloudConnect 25, v1_cloud_block_storage 24, v1_cloud_object_storage 24, v1_ip 21, v1_ipLoadbalancing 21, v1_telephony 20, v1_cloud_file_storage 19, v2_notification 19, v1_nutanix 17, v1_saas_csp2 17, v2_publicCloud_rancher 15, v1_license_office 14, v1_sms 14, v1_license_officePrepaid 12, v1_vrack 11, v2_webhosting 10, v1_dedicated_cluster 9, v2_domain 9, v2_vrackServices 8, v1_cdn_dedicated 7, v1_email_domain 7, v1_email_exchange 7, v1_support 7, v1_allDom 6, v1_ssl 6, v1_license_hycu 5, v2_videocenter 3, v2_commercialCatalog 2, v2_location 2, v2_networkDefense 2, v1_auth 1, v1_dedicated_installationTemplate 1, v2_backupServices 1. Seventeen sections list 0 tools.
- Write coverage. 528 tool names start with create, order, add or post, and 297 start with delete, terminate or remove. Termination uses OVH's own two-step flow (`terminateVps` then `confirmVpsTermination`). The catalog exposes no price-preview or dry-run tool.
- The full v1_vps list (87) as an example. abortVpsSnapshot, cancelVpsMigration2020, changeVpsContact, confirmVpsTermination, createVpsBackupFtpAcl, createVpsMigration2018, createVpsMigration2020, createVpsSecondaryDnsDomain, createVpsSnapshot, deleteVpsBackupFtpAcl, deleteVpsIp, deleteVpsOption, deleteVpsSecondaryDnsDomain, deleteVpsSnapshot, deleteVpsVeeamRestoredBackup, detachVpsAutomatedBackup, downloadVpsSnapshot, editVpsBackupFtpAcl, editVpsDisk, editVpsIp, editVpsMigration2020, editVpsServiceInfos, editVpsSnapshot, get-vps-details, get-vps-ip-details, get-vps-ip-list, get-vps-list, get-vps-status, getVpsAutomatedBackup, getVpsAutomatedBackupAttached, getVpsAutomatedBackupRestorePoints, getVpsAvailableImage, getVpsBackupFtp, getVpsBackupFtpAcl, getVpsConsoleUrl, getVpsCurrentImage, getVpsDatacenter, getVpsDisk, getVpsDiskMonitoring, getVpsDiskUsage, getVpsDistribution, getVpsDistributionSoftware, getVpsIpCountryAvailable, getVpsMigration2018, getVpsMigration2020, getVpsOption, getVpsSecondaryDnsDomain, getVpsSecondaryDnsNameServer, getVpsSecondaryDnsNameServerAvailable, getVpsServiceInfos, getVpsSnapshot, getVpsTaskV1, getVpsTemplate, getVpsTemplateSoftware, getVpsVeeam, getVpsVeeamRestorePoint, getVpsVeeamRestoredBackup, listVpsAvailableImages, listVpsAvailableUpgrades, listVpsBackupFtpAcls, listVpsBackupFtpAuthorizableBlocks, listVpsDatacentersByCountry, listVpsDisks, listVpsDistributionSoftwares, listVpsModels, listVpsOptions, listVpsOrderDatacentersRule, listVpsOrderOsChoicesRule, listVpsSecondaryDnsDomains, listVpsTasks, listVpsTemplateSoftwares, listVpsTemplates, listVpsVeeamRestorePoints, openVpsConsoleAccess, reboot-vps, rebuildVps, reinstall-vps, rescheduleVpsAutomatedBackup, restoreVpsAutomatedBackup, restoreVpsVeeamRestorePoint, revertVpsSnapshot, setVpsBackupFtpPassword, setVpsRootPassword, start-vps, stop-vps, terminateVps, update-vps-details. The other sections are in the saved JSON.
- Source code, tests and license are closed. Unverified.

### davidlandais/ovh-api-mcp
- Count source. `src/tools.rs`, `#[tool(name = "search")]` at line 93 and `#[tool(name = "execute")]` at line 166.
- Tools are `search` and `execute`. The model writes JavaScript that runs in a sandboxed QuickJS engine with memory, CPU-time and stack limits. Every API call is validated against the loaded OpenAPI spec.
- Other features. `--services` filter, prebuilt binaries for macOS and Linux, Docker image, listed in the official registry. README marks it "Early Release" for local development.
- Tests. 13 in `src/sandbox.rs`, 5 in `src/auth.rs`.

### hlebtkachenko/ovhcloud-mcp (27)
- Count source. `grep registerTool src/tools/*.ts` gives 24 literal names. `src/tools/vps.ts:145-146` registers 3 more in a loop (`ovh_vps_${action}` for reboot, start, stop). The total of 27 matches the README.
- Tools. ovh_account_info, ovh_services, ovh_invoices, ovh_invoice_detail, ovh_vps_list, ovh_vps_info, ovh_vps_ips, ovh_vps_monitoring, ovh_vps_snapshot, ovh_vps_create_snapshot, ovh_vps_reboot, ovh_vps_start, ovh_vps_stop, ovh_domain_list, ovh_domain_zone_info, ovh_domain_dns_records, ovh_domain_dns_record_detail, ovh_domain_dns_create, ovh_domain_dns_update, ovh_domain_dns_delete, ovh_domain_dns_refresh, ovh_ssh_check, ovh_ssh_exec, ovh_api_catalog, ovh_api_search, ovh_api_endpoint_detail, ovh_api_raw.
- Safety. MCP annotations (`readOnlyHint`, `destructiveHint`). No confirm argument and no price preview. `ovh_ssh_exec` runs commands on the host.
- Tests. `test/client.test.mjs`, `test/server.test.mjs`, `test/ssh.test.mjs`, plus a fake OVH server.

### @aidalinfo/ovhcloud-mcp (35)
- Count source. npm tarball 2.1.2, `dist/tools/*.js`, regex on `registerTool("…"`.
- Tools. The 27 above plus ovh_cloud_projects, ovh_cloud_project_info, ovh_cloud_instances, ovh_cloud_instance_info, ovh_cloud_flavors, ovh_cloud_images, ovh_cloud_regions, ovh_cloud_volumes. `dist/tools/cloud.js` has 0 post, put or delete calls, so the cloud part is read-only.
- The GitHub repo `aidalinfo/cloud-mcp` returns 404 (private or removed).

### mgcrea/mcp-ovh (36)
- Count source. `src/tools/*.ts`, regex on `registerTool(`.
- Tools. ovh_auth_status, ovh_whoami, ovh_request, ovh_list_projects, ovh_get_project, ovh_list_regions, ovh_get_region, ovh_list_buckets, ovh_get_bucket, ovh_create_bucket, ovh_update_bucket, ovh_delete_bucket, ovh_get_bucket_lifecycle, ovh_set_bucket_lifecycle, ovh_delete_bucket_lifecycle, ovh_grant_bucket_access, ovh_list_objects, ovh_get_object, ovh_copy_object, ovh_delete_object, ovh_bulk_delete_objects, ovh_list_object_versions, ovh_delete_object_version, ovh_presign_object, ovh_list_project_users, ovh_get_project_user, ovh_create_project_user, ovh_delete_project_user, ovh_provision_s3_user, ovh_list_s3_credentials, ovh_create_s3_credentials, ovh_delete_s3_credentials, ovh_reveal_s3_secret, ovh_get_storage_policy, ovh_set_storage_policy, ovh_preview_policy.
- Safety. `OVH_ALLOW_WRITES` gate, and `confirmArg = z.literal(true)` in `src/tools/util.ts:91` on destructive tools. `ovh_preview_policy` previews a storage policy before applying it. Also configurable retries and a secret directory (`OVH_SECRET_DIR`).

### runitsolutions/mcp-server-ovh (38)
- Count source. `src/index.ts` has 38 `name: 'ovh_…'` tool definitions. There are 52 `case` labels covering the same 38 names.
- Tools. ovh_initialize_client, ovh_oauth2_initialize, ovh_request, ovh_get_user_info, ovh_get_services, ovh_get_bills, ovh_get_orders, ovh_get_payment_methods, ovh_get_domains, ovh_get_domain_zone, ovh_get_dns_records, ovh_get_dns_record, ovh_create_dns_record, ovh_update_dns_record, ovh_delete_dns_record, ovh_refresh_dns_zone, ovh_export_dns_zone, ovh_get_dns_zone_status, ovh_get_email_domains, ovh_get_email_domain, ovh_get_email_accounts, ovh_get_email_account, ovh_create_email_account, ovh_update_email_account, ovh_delete_email_account, ovh_change_email_password, ovh_get_email_redirections, ovh_get_email_redirection, ovh_create_email_redirection, ovh_delete_email_redirection, ovh_get_vps, ovh_get_dedicated_servers, ovh_get_cloud_projects, ovh_get_ips, ovh_get_vrack, ovh_get_load_balancers, ovh_get_ssl_certificates, ovh_get_dbaas_logs.
- Docs. 713-line README.

### caco26i/mcp-server-ovh (6)
- Count source. `src/index.ts`, `server.tool(` names.
- Tools. ovh_initialize_client, ovh_oauth2_initialize, ovh_get_user_info, ovh_get_services, ovh_get_bills, ovh_request.

### lma-gthb/ovh-mcp (12)
- Count source. `createTool('…'` in `src/tools/**/*.ts`.
- Tools. vps_list, vps_datacenter_list, vps_service_properties, vps_service_get_ip_addresses, vps_service_get_console_url, vps_service_execute_commands, vps_service_reboot, vps_service_start, vps_service_stop, domains_list, domains_get_domain_contacts, domains_get_configuration_rule.

### GuiF008/mcp-ovh-webhosting (14)
- Count source. `name: 'ovh.webhosting.…'` in `src/tools/read-only/*.ts` and `src/tools/write/*.ts`.
- Read tools. listServices, getService, getActiveConfiguration, listDatabases, listDatabaseDumps, listFtpUsers, listModuleCatalog, getModuleCatalogItem.
- Write tools. attachDomain, createDatabase, createDatabaseDump, restoreDatabaseDump, installModule, installSsl. They are blocked unless `ENABLE_WRITE_TOOLS=true` (`src/tools/index.ts:72-75`).
- Other. `src/utils/audit.ts`, `src/utils/rateLimiter.ts`. The docs are in French.

### elmehdimrh/ovh-exchange-mcp (8)
- Count source. `tools.js`, the `tool(server, "…")` helper.
- Tools. search_emails, get_email, send_email, list_folders, update_email, get_attachments, reply_to_email, forward_email. It works through EWS on an OVH Hosted Exchange mailbox, not the OVHcloud API.

### ovh-ikvm-mcp (2)
- Count source. `src/mcp/server.ts`.
- Tools are list_servers and get_screenshot. It gets an iKVM viewer URL from the OVH API and returns a PNG frame of the BMC console. It supports AMI/ASRockRack KVM and VNC.

### macscripter/OVH-MCP (91 in code)
- Count source. `@tk.read`, `@tk.write` and `@tk.destructive` decorators across `src/simpl_ovh_mcp/**/tools.py` and `server.py`, giving 46 read, 34 write, 11 destructive. The README says 85.
- OVH tools (25, in `ovh/tools.py`). ovh_whoami, ovh_projects_list, ovh_project_status, ovh_kube_capabilities, ovh_kube_list, ovh_kube_get, ovh_kube_create, ovh_kube_delete, ovh_nodepool_create, ovh_nodepool_resize, ovh_nodepool_delete, ovh_nodes_list, ovh_kubeconfig_fetch, ovh_dns_zones, ovh_dns_records, ovh_dns_ensure_wildcard, ovh_dns_record_set, ovh_dns_record_delete, ovh_registry_list, ovh_registry_get, ovh_registry_create, ovh_registry_user_create, ovh_registry_delete, ovh_api_get, ovh_api_call.
- Other groups. k8s_* (17), helm_* (7), argocd_* (8), simpl_* (22), bridge_* (10), plus mcp_info and mcp_audit. It also exposes MCP resources and prompts.
- Safety (`guard.py`). Writes need `SIMPL_MCP_MODE=operate`, and destructive actions need a separate `SIMPL_MCP_ALLOW_DESTRUCTIVE`. Destructive tools are two-phase, so a first call without `confirm` returns an impact report. Every write attempt goes to an audit log.

### gilmry/sluis (9)
- Count source. String literals `"sluis_…"` in `src/`, plus the `registre.enregistrer(` calls in `src/bin/sluis_mcp.rs` and `src/bin/sluis_server.rs`.
- Tools. sluis_doctor, sluis_inventory, sluis_cluster_profiles, sluis_verifier_depot, sluis_campagne, sluis_mise_en_ligne, sluis_etat_approbation, sluis_renouvellement_derogation, sluis_ouvrir_derogation.
- Model. The agent measures and proposes, and a human approves the go-live through a protected GitHub environment. It uses OpenTofu and k6. The README states the live path is not yet proven.

### ElleryHe/OVH-Nexus (21)
- Count source. `Name: "…"` in `server/internal/mcp/tools.go`.
- Tools. baremetal_list, baremetal_get, baremetal_reboot, baremetal_ipmi_reset, baremetal_firewall_get, baremetal_firewall_update, vps_list, vps_reboot, catalog_availability, catalog_promotions, catalog_sku_changes, order_quote, order_create_unpaid, order_list, order_follow_up, procurement_status, profile_list, queue_add, queue_manage, service_renewals, stock_subscription_manage.
- Safety. Orders are always created unpaid (`auto_pay=false` per README), alias tokenization redacts PII and IPs before the model sees them (`privacy_shield.go`), and there is an audit trail. It is a full self-hosted console, Docker image `elleryhe/ovh-nexus`, with docs in 3 languages.

### zb-ss/servonaut (OVH part, 12)
- Count source. `async def ovh_…` in `src/servonaut/mcp/tools.py`.
- OVH tools. ovh_billing, ovh_invoices, ovh_list_ips, ovh_ssh_keys, ovh_snapshots, ovh_dns_records, ovh_firewall_rules, ovh_create_instance, ovh_delete_instance, ovh_start_instance, ovh_stop_instance, ovh_reboot_instance.
- Safety. Guard tiers enforced in `guards.py` (create and delete only at the dangerous tier), plus a server-instruction confirmation step.

### munhq/cloud-tools
- Count source. 8 `#[tool(` in `src/tools/cost.rs`. OVH support follows the README matrix, covering costs, inventory, access check and the cross-cloud summary.

## 3. Gaps, what some competitor has that ovh-mcp lacks

The baseline is the 35 tools listed for ovh-mcp (ovh_request, ovh_account, vps_*, cloud_* read plus create and delete, dedicated_servers, ssh_keys, ip_list, vrack_list, domains, dns_records, billing, termination_preview, cart_cleanup, infra_map, infra_audit, spend_history, contribute_or_report). On 2026-11-29 the ovh-mcp working tree also had uncommitted files (`src/tools/ops.ts`, `src/tools/cloud-more.ts`) that reference cloud_instance_power, cloud_snapshot, dedicated_reboot, ip_reverse, dns_plan and dns_apply. These are not shipped yet, so they are not counted. Rows those files may close are marked "(in progress)".

### Product areas with no typed tool in ovh-mcp

| # | Gap | Who has it |
|---|---|---|
| 1 | Managed Databases (Public Cloud DBaaS) | official (454 tools) |
| 2 | Managed Kubernetes. clusters, node pools, kubeconfig | official (72), macscripter |
| 3 | Object Storage. buckets, objects, versions, lifecycle, presigned URLs, S3 credentials, storage users and policy | mgcrea (36), official (24) |
| 4 | Block and file storage. volumes | official, aidalinfo (read) |
| 5 | Public Cloud networking. private networks, gateways, floating IPs, load balancers | official (81), runitsolutions (LB list) |
| 6 | AI products (AI Notebooks, Training, Deploy) | official (54) |
| 7 | DNS record create, update, delete, refresh, export | hlebtkachenko, runitsolutions, macscripter, official (in progress, dns_plan and dns_apply) |
| 8 | Email. MX Plan, Email Pro, Exchange accounts and redirections, mailbox read and send | runitsolutions, elmehdimrh, official |
| 9 | Web Hosting. databases, dumps and restore, modules, SSL, FTP users, attach domain | GuiF008, official (205) |
| 10 | Logs Data Platform (dbaas logs) | runitsolutions (list), official (116) |
| 11 | IAM v2 policies and OAuth2 service accounts | official (31), mgcrea (storage policy) |
| 12 | Managed private registry | macscripter |
| 13 | Dedicated server ops. reboot, IPMI reset, firewall, iKVM console screenshot | Nexus, ovh-ikvm-mcp, official (in progress, dedicated_reboot) |
| 14 | Stock and availability watch, SKU changes, promotions, procurement queue | Nexus |
| 15 | Service renewals and payment methods | Nexus, runitsolutions |
| 16 | SSL certificates, IP load balancing, OKMS, vRack services, Nutanix, VMware, telephony, xDSL, licenses | official |
| 17 | VPS monitoring, disks, Veeam and automated backup restore, console URL | hlebtkachenko (monitoring), lma-gthb (console URL), official |

### Interaction and engineering patterns ovh-mcp does not have

| # | Gap | Who has it |
|---|---|---|
| 18 | Remote hosted endpoint with OAuth2 login in the browser, no keys on disk | official |
| 19 | OAuth2 client-credentials (service account) auth as an alternative to app key, secret and consumer key | davidlandais, hlebtkachenko, mgcrea, GuiF008, runitsolutions, caco26i |
| 20 | HTTP transport (Streamable HTTP or SSE) and a Docker image | davidlandais, ovh-ikvm-mcp, Nexus, elmehdimrh, lma-gthb, sluis |
| 21 | API lookup. search the OpenAPI catalog and describe one endpoint before calling it | hlebtkachenko (ovh_api_search, ovh_api_catalog, ovh_api_endpoint_detail), davidlandais (search) |
| 22 | Code Mode. sandboxed JavaScript over the full API with spec validation | davidlandais |
| 23 | Remote command execution over SSH on a VPS | hlebtkachenko, lma-gthb, servonaut |
| 24 | Global read-only default with an env switch to enable writes | mgcrea, GuiF008, macscripter, servonaut. Correction after review: ovh-mcp has `OVH_MCP_READONLY=1`, which refuses every write, and billed writes are off by default (`OVH_MCP_ALLOW_BILLED`). Ordinary free writes are on by default, so the default is not read-only |
| 25 | Persistent write audit log readable through a tool | macscripter (mcp_audit), GuiF008, Nexus |
| 26 | PII and IP redaction before results reach the model | Nexus |
| 27 | Human-approval gate outside the chat (protected GitHub environment) | sluis |
| 28 | MCP resources and prompts alongside tools | macscripter |
| 29 | Listing in the official MCP registry, Glama, PulseMCP, awesome-mcp-servers | official, davidlandais, servonaut, others on Glama |

### What ovh-mcp has that no competitor was seen to have

A price quote before ordering (vps_quote, vps_upgrade_quote), termination_preview, cart_cleanup, cross-service summaries (infra_map, infra_audit, spend_history), and contribute_or_report. The official server has the raw order and termination tools but no quote or preview tool in its catalog.

## 4. Gaps closed by the feat/superpowers branch

Re-checked against the code on the branch, not assumed.

| Gap above | Status | Tool or file |
|---|---|---|
| 1 Managed Databases | read closed | `cloud_databases` |
| 2 Managed Kubernetes | read closed, kubeconfig not exposed on purpose | `cloud_kube` |
| 3 Object Storage | bucket read closed, objects and credentials open | `cloud_storage` |
| 4 Block storage | read and snapshot closed | `cloud_volumes`, `cloud_snapshot` |
| 5 Networking and load balancers | read closed | `cloud_networks`, `cloud_loadbalancers` |
| 7 DNS writes | closed, as plan then apply | `dns_plan`, `dns_apply` |
| 11 IAM v2 | read closed, service accounts open | `iam` |
| 13 Dedicated reboot | closed | `dedicated_reboot` |
| 14 Stock watch | closed for VPS | `vps_stock_watch` |
| 15 Renewals | closed | `renewals` |
| 20 HTTP transport | closed for loopback with a token, OAuth open | `src/http-server.ts`, `ovh-mcp serve` |
| 21 API lookup | closed | `api_lookup` |
| 28 Resources and prompts | closed | `src/tools/meta.ts` |
| 6, 8, 9, 10, 12, 16, 17, 18, 19, 22, 23, 25, 26, 27, 29 | open | listed honestly in the README under where the others are ahead |
