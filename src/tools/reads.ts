// Typed read tools. Every one is a free GET. OVH lists return ids, so each tool fetches the
// details for up to `limit` ids in parallel and returns a compact, token-efficient view.
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { OvhConfig } from "../config.js";
import { ovhRequest, type Query } from "../http.js";
import { seg } from "../security.js";
import { resultBlocks } from "../format.js";
import { cloudPrices, isCurrentVpsPlan, parseVpsPlan, planPrice, vpsCatalog } from "../catalog.js";
import { fail, fanOut, fanOutView, limitArg, name, subsidiary, subsidiaryArg, verbose, type ToolText } from "./common.js";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const get = (cfg: OvhConfig, path: string, query?: Query) => ovhRequest(cfg, { path, query }) as Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Optional sub-requests: a 404 (an option not ordered, say) becomes undefined, not a failure. */
/** Like maybe, but a failure other than 404 says the state could not be read. */
async function absentOr<T>(p: Promise<T>, absent: string): Promise<T | string> {
  try {
    return await p;
  } catch (err) {
    return (err as { status?: number })?.status === 404 ? absent : "unknown, it could not be read";
  }
}

async function maybe<T>(p: Promise<T>): Promise<T | undefined> {
  try {
    return await p;
  } catch {
    return undefined;
  }
}

const out = (value: unknown, v?: boolean): ToolText => ({ content: resultBlocks(value, v ?? false) });
const pick = (o: Json | undefined, keys: string[]): Json => Object.fromEntries(keys.filter((k) => o?.[k] !== undefined && o?.[k] !== null && o?.[k] !== "").map((k) => [k, o![k]]));

function vpsView(v: Json, ips?: unknown): Json {
  return {
    ...pick(v, ["name", "displayName", "state", "zone", "offerType", "netbootMode"]),
    ...(v.model ? { model: pick(v.model, ["name", "vcore", "memory", "disk", "offer", "version"]) } : {}),
    ...(Array.isArray(ips) && ips.length ? { ips } : {}),
  };
}

// OVHcloud ip.IpTypeEnum, the only values GET /ip accepts for type (schema of 30 Nov 2026).
const IP_TYPES = ["cdn", "cloud", "dedicated", "failover", "hosted_ssl", "housing", "loadBalancing", "mail", "overthebox", "pcc", "pci", "private", "vpn", "vps", "vrack", "xdsl"] as const;

export function registerReadTools(server: McpServer, cfg: OvhConfig): void {
  const lim = (n?: number) => n ?? cfg.maxItems;
  const reg = (toolName: string, title: string, description: string, inputSchema: Record<string, z.ZodTypeAny>, run: (a: any) => Promise<unknown>) => // eslint-disable-line @typescript-eslint/no-explicit-any
    server.registerTool(toolName, { title, description: `${description} Read only.`, inputSchema }, async (a: any) => { // eslint-disable-line @typescript-eslint/no-explicit-any
      try {
        return out(await run(a), a?.verbose);
      } catch (err) {
        return fail(err);
      }
    });

  reg("ovh_account", "Account and credential", "Your OVHcloud account summary and what the current API credential may do, with its expiry.", { verbose }, async (a) => {
    const [me, cred] = await Promise.all([get(cfg, "/me"), maybe(get(cfg, "/auth/currentCredential"))]);
    const credential = cred ? pick(cred, ["status", "expiration", "rules", "allowedIPs"]) : undefined;
    if (a.verbose) return { account: me, credential };
    return { ...pick(me, ["nichandle", "ovhSubsidiary", "country", "state", "customerCode"]), currency: me.currency?.code, endpoint: cfg.endpoint, credential };
  });

  reg("vps_list", "List VPS", "List your VPS with model, state, zone and IPs.", { limit: limitArg, verbose }, async (a) => {
    const ids = await get(cfg, "/vps");
    const f = await fanOut(ids, lim(a.limit), async (s) => {
      const [v, ips] = await Promise.all([get(cfg, `/vps/${seg(s)}`), maybe(get(cfg, `/vps/${seg(s)}/ips`))]);
      return a.verbose ? { ...v, ips } : vpsView(v, ips);
    });
    return fanOutView(f);
  });

  reg("vps_get", "Get a VPS", "One VPS in detail: model, state, datacenter, IPs, disks, current image, backup option and renewal.", { service_name: name.describe("VPS service name, for example vps-abc123.vps.ovh.net."), verbose }, async (a) => {
    const s = seg(a.service_name);
    const [v, ips, dc, diskIds, image, backup, info] = await Promise.all([
      get(cfg, `/vps/${s}`),
      maybe(get(cfg, `/vps/${s}/ips`)),
      maybe(get(cfg, `/vps/${s}/datacenter`)),
      maybe(get(cfg, `/vps/${s}/disks`)),
      maybe(get(cfg, `/vps/${s}/images/current`)),
      absentOr(get(cfg, `/vps/${s}/automatedBackup`), "not ordered"),
      maybe(get(cfg, `/vps/${s}/serviceInfos`)),
    ]);
    const disks = await fanOut(diskIds, 10, (id) => get(cfg, `/vps/${s}/disks/${seg(id)}`));
    if (a.verbose) return { vps: v, ips, datacenter: dc, disks: disks.items, image, automatedBackup: backup, serviceInfos: info };
    return {
      ...vpsView(v, ips),
      ...(dc ? { datacenter: pick(dc, ["name", "longName", "country"]) } : {}),
      disks: disks.items.map((d: Json) => pick(d, ["id", "size", "type", "state"])),
      ...(image ? { image: pick(image, ["name", "id"]) } : {}),
      automatedBackup: typeof backup === "string" ? backup : pick(backup, ["state", "rotation", "schedule"]),
      ...(info ? { renewal: { expiration: info.expiration, automatic: info.renew?.automatic, period: info.renew?.period, engagedUpTo: info.engagedUpTo } } : {}),
    };
  });

  reg("vps_catalog", "VPS plans and prices", "VPS plans from the public catalog with cores, RAM, disk and the monthly price with no commitment, 6 and 12 months upfront. Prices are net of VAT. Needs no credentials.", {
    subsidiary: subsidiaryArg,
    plan_code: z.string().max(120).optional().describe("One plan, for example vps-2027-model4. Adds its datacenters and OS list."),
    all: z.boolean().optional().describe("Include legacy, promotional and Local Zone plans. Default false."),
  }, async (a) => {
    const sub = await subsidiary(cfg, a.subsidiary);
    const c = await vpsCatalog(cfg, sub);
    const plans = c.plans.filter((p: Json) => (a.plan_code ? p.planCode === a.plan_code : a.all || isCurrentVpsPlan(p.planCode)));
    if (a.plan_code && !plans.length) throw new Error(`missing plan ${a.plan_code} in the ${sub} catalog. Run vps_catalog without plan_code to list plans.`);
    const rows = plans.map((p: Json) => {
      const r = parseVpsPlan(p, c.products);
      return a.plan_code ? r : { ...r, datacenters: undefined, os: undefined };
    });
    return { subsidiary: sub, currency: c.currency, note: `Prices are net of VAT${c.taxRate ? `, VAT ${c.taxRate}%` : ""}. Some plans also need a mandatory backup option, see vps_quote.`, count: rows.length, plans: rows };
  });

  reg("vps_datacenters", "VPS stock by datacenter", "Where a VPS plan can be ordered right now: available or out of stock per datacenter, for Linux and Windows.", {
    plan_code: z.string().min(1).max(120).describe("For example vps-2027-model4."),
    subsidiary: subsidiaryArg,
    os: z.string().max(80).optional().describe("Optional OS to check, for example Ubuntu 24.04."),
  }, async (a) => {
    const sub = await subsidiary(cfg, a.subsidiary);
    const r = await get(cfg, "/vps/order/rule/datacenter", { ovhSubsidiary: sub, planCode: a.plan_code, os: a.os });
    const rows = ((r?.datacenters ?? []) as Json[]).map((d) => pick(d, ["datacenter", "code", "status", "linuxStatus", "windowsStatus", "daysBeforeDelivery"]));
    return { planCode: a.plan_code, subsidiary: sub, available: rows.filter((d) => d.status === "available").map((d) => d.datacenter), datacenters: rows };
  });

  reg("vps_backup_info", "VPS backups and snapshot", "The automated backup state with its restore points, and the snapshot of a VPS, if any.", { service_name: name.describe("VPS service name."), verbose }, async (a) => {
    const s = seg(a.service_name);
    const [backup, points, snapshot] = await Promise.all([
      absentOr(get(cfg, `/vps/${s}/automatedBackup`), "not ordered"),
      absentOr(get(cfg, `/vps/${s}/automatedBackup/restorePoints`, { state: "available" }), "none"),
      absentOr(get(cfg, `/vps/${s}/snapshot`), "none"),
    ]);
    return { automatedBackup: backup, restorePoints: points === "none" ? [] : points, snapshot };
  });

  reg("dedicated_servers", "Dedicated servers", "List your dedicated servers, or one in detail by name.", { service_name: name.optional().describe("One server by name."), limit: limitArg, verbose }, async (a) => {
    const view = (d: Json) => (a.verbose ? d : pick(d, ["name", "commercialRange", "datacenter", "os", "state", "ip", "reverse", "rack", "monitoring", "powerState"]));
    if (a.service_name) return view(await get(cfg, `/dedicated/server/${seg(a.service_name)}`));
    return fanOutView(await fanOut(await get(cfg, "/dedicated/server"), lim(a.limit), async (s) => view(await get(cfg, `/dedicated/server/${seg(s)}`))));
  });

  reg("cloud_projects", "Public Cloud projects", "List your Public Cloud projects with status and plan.", { limit: limitArg, verbose }, async (a) => {
    return fanOutView(await fanOut(await get(cfg, "/cloud/project"), lim(a.limit), async (p) => {
      const d = await get(cfg, `/cloud/project/${seg(p)}`);
      return a.verbose ? d : pick(d, ["project_id", "description", "status", "planCode", "creationDate", "expiration"]);
    }));
  });

  const project = name.describe("Public Cloud project id.");
  const region = z.string().max(40).regex(/^[A-Za-z0-9-]+$/).optional().describe("Region, for example GRA11 or DE1.");

  reg("cloud_instances", "Public Cloud instances", "List instances in a Public Cloud project, with flavor, status and IPs.", { project, region, verbose }, async (a) => {
    const rows = (await get(cfg, `/cloud/project/${seg(a.project)}/instance`, { region: a.region })) as Json[];
    if (a.verbose) return rows;
    return { count: rows.length, items: rows.map((i) => ({ ...pick(i, ["id", "name", "status", "region", "flavorId", "planCode", "monthlyBilling", "created"]), ips: (i.ipAddresses ?? []).map((x: Json) => x.ip) })) };
  });

  reg("cloud_flavors", "Public Cloud flavors and prices", "Instance flavors with vCPU, RAM, disk and the hourly and monthly price. With a project, lists the flavors that project can use. Without one, lists catalog prices. Net of VAT.", {
    project: name.optional().describe("Public Cloud project id. Optional."),
    region,
    name_prefix: z.string().max(40).optional().describe("Only flavors starting with this, for example b3 or d2."),
    subsidiary: subsidiaryArg,
  }, async (a) => {
    const sub = await subsidiary(cfg, a.subsidiary);
    const { prices, byPlanCode, currency } = await cloudPrices(cfg, sub);
    const keep = (n: string) => !a.name_prefix || n.startsWith(a.name_prefix);
    if (!a.project) {
      const rows = [...prices.values()].filter((p) => keep(p.flavor)).sort((x, y) => (x.hourly ?? 1e9) - (y.hourly ?? 1e9));
      return { source: "catalog", subsidiary: sub, currency, note: "Hourly prices. Region variants such as 3AZ or Local Zone can differ.", count: rows.length, flavors: rows.slice(0, 200) };
    }
    const rows = (await get(cfg, `/cloud/project/${seg(a.project)}/flavor`, { region: a.region })) as Json[];
    const flavors = rows.filter((f) => keep(String(f.name ?? ""))).map((f) => ({
      ...pick(f, ["id", "name", "region", "vcpus", "ram", "disk", "osType", "available", "type"]),
      hourly: planPrice(byPlanCode, f.planCodes?.hourly),
      monthly: planPrice(byPlanCode, f.planCodes?.monthly),
    }));
    return { source: "project", currency, count: flavors.length, flavors };
  });

  reg("cloud_regions", "Public Cloud regions", "Regions enabled in a Public Cloud project.", { project }, async (a) => get(cfg, `/cloud/project/${seg(a.project)}/region`));

  reg("cloud_images", "Public Cloud images", "Images available in a Public Cloud project.", {
    project, region, os_type: z.enum(["linux", "windows", "baremetal-linux", "bsd"]).optional().describe("Filter by OS type."), verbose,
  }, async (a) => {
    const rows = (await get(cfg, `/cloud/project/${seg(a.project)}/image`, { region: a.region, osType: a.os_type })) as Json[];
    return a.verbose ? rows : { count: rows.length, items: rows.map((i) => pick(i, ["id", "name", "region", "type", "visibility", "status"])) };
  });

  reg("ssh_keys", "SSH keys", "SSH keys on your account, or in a Public Cloud project when project is given.", { project: name.optional().describe("Public Cloud project id. Optional."), limit: limitArg, verbose }, async (a) => {
    const short = (k: unknown) => (typeof k === "string" && !a.verbose ? `${k.slice(0, 24)}...${k.slice(-16)}` : k);
    if (a.project) {
      const rows = (await get(cfg, `/cloud/project/${seg(a.project)}/sshkey`)) as Json[];
      return { scope: "cloud project", count: rows.length, items: rows.map((k) => ({ ...pick(k, ["id", "name", "fingerPrint", "regions"]), publicKey: short(k.publicKey) })) };
    }
    const f = await fanOut(await get(cfg, "/me/sshKey"), lim(a.limit), async (n) => {
      const k = await get(cfg, `/me/sshKey/${seg(n)}`);
      return { ...pick(k, ["keyName", "default"]), key: short(k.key) };
    });
    return { scope: "account", ...fanOutView(f) };
  });

  reg("ip_list", "IP blocks", "Your IP blocks with type, what they route to and their description.", { type: z.string().max(40).optional().describe("Filter by IP type, for example failover or vps."), limit: limitArg, verbose }, async (a) => {
    // Checked here, not in the schema, to keep the tool list small. OVHcloud would answer 400.
    if (a.type !== undefined && !(IP_TYPES as readonly string[]).includes(a.type)) throw new Error(`needs a type OVHcloud accepts: ${IP_TYPES.join(", ")}.`);
    return fanOutView(await fanOut(await get(cfg, "/ip", { type: a.type }), lim(a.limit), async (b) => {
      const d = await get(cfg, `/ip/${seg(b)}`);
      return a.verbose ? d : { ...pick(d, ["ip", "type", "description", "country", "canBeTerminated"]), routedTo: d.routedTo?.serviceName };
    }));
  });

  reg("vrack_list", "vRack private networks", "Your vRacks with name and description.", { limit: limitArg, verbose }, async (a) => {
    return fanOutView(await fanOut(await get(cfg, "/vrack"), lim(a.limit), async (s) => ({ serviceName: s, ...pick(await get(cfg, `/vrack/${seg(s)}`), ["name", "description"]) })));
  });

  reg("domains", "Domains and DNS zones", "Your domain names, or the DNS zones OVHcloud hosts for you.", { kind: z.enum(["domains", "zones"]).optional().describe("Default domains."), limit: limitArg, verbose }, async (a) => {
    const zones = a.kind === "zones";
    return fanOutView(await fanOut(await get(cfg, zones ? "/domain/zone" : "/domain"), lim(a.limit), async (d) => {
      const r = await get(cfg, zones ? `/domain/zone/${seg(d)}` : `/domain/${seg(d)}`);
      return a.verbose ? r : pick(r, zones ? ["name", "dnssecSupported", "hasDnsAnycast", "lastUpdate", "nameServers"] : ["domain", "state", "nameServerType", "transferLockStatus", "expirationDate", "offer"]);
    }));
  });

  reg("dns_records", "DNS records", "Records of a DNS zone, optionally filtered by type and subdomain.", {
    zone: name.describe("Zone name, for example example.com."),
    field_type: z.string().max(10).regex(/^[A-Z]+$/).optional().describe("A, AAAA, CNAME, MX, TXT and so on."),
    sub_domain: z.string().max(200).optional().describe("Subdomain, empty for the apex."),
    limit: limitArg,
    verbose,
  }, async (a) => {
    const z0 = seg(a.zone);
    const ids = await get(cfg, `/domain/zone/${z0}/record`, { fieldType: a.field_type, subDomain: a.sub_domain });
    return fanOutView(await fanOut(ids, lim(a.limit), async (id) => {
      const r = await get(cfg, `/domain/zone/${z0}/record/${seg(id)}`);
      return a.verbose ? r : pick(r, ["id", "fieldType", "subDomain", "target", "ttl"]);
    }));
  });

  reg("billing", "Orders, bills and services", "Your orders, bills or services, newest first. Orders and bills can be limited to a date range.", {
    kind: z.enum(["orders", "bills", "services"]).describe("What to list."),
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}/).optional().describe("Start date, YYYY-MM-DD. Orders and bills only."),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}/).optional().describe("End date, YYYY-MM-DD. Orders and bills only."),
    limit: limitArg,
    verbose,
  }, async (a) => {
    if (a.kind === "services") {
      return fanOutView(await fanOut(await get(cfg, "/services"), lim(a.limit), async (id) => {
        const s = await get(cfg, `/services/${seg(id)}`);
        return a.verbose ? s : { id, ...pick(s, ["resource", "route", "billing"]), state: s.billing?.lifecycle?.current?.state, nextBilling: s.billing?.nextBillingDate, plan: s.billing?.plan?.code };
      }));
    }
    const base = a.kind === "orders" ? "/me/order" : "/me/bill";
    const ids = ((await get(cfg, base, { "date.from": a.from, "date.to": a.to })) as unknown[]).map(String).sort((x, y) => y.localeCompare(x, undefined, { numeric: true }));
    return fanOutView(await fanOut(ids, lim(a.limit), async (id) => {
      const r = await get(cfg, `${base}/${seg(id)}`);
      return a.verbose ? r : pick(r, ["orderId", "billId", "date", "priceWithoutTax", "priceWithTax", "expirationDate", "pdfUrl", "url"]);
    }));
  });
}
