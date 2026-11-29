// Guarded write tools for VPS and Public Cloud. Billed calls need OVH_MCP_ALLOW_BILLED=1 plus
// confirm; destructive calls need confirm and show what is at stake first.
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { OvhConfig } from "../config.js";
import { ovhRequest, type Query } from "../http.js";
import { seg } from "../security.js";
import { resultBlocks } from "../format.js";
import { cloudPrices, planPrice } from "../catalog.js";
import { HUMAN_DECLINED, askHuman, fail, granted, guard, name, READ_ONLY_MSG, subsidiary, text, type ToolText } from "./common.js";
import { QUOTE_TAG } from "./vps-order.js";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const call = (cfg: OvhConfig, method: string, path: string, body?: unknown, query?: Query) => ovhRequest(cfg, { method, path, body, query }) as Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
async function maybe<T>(p: Promise<T>): Promise<T | undefined> {
  try {
    return await p;
  } catch {
    return undefined;
  }
}

/** Runs a guarded write and returns its result, or the refusal. */
async function run(cfg: OvhConfig, o: { method: string; path: string; body?: unknown; confirm?: boolean; label: string; preview?: string; done?: string; human?: McpServer }): Promise<ToolText> {
  const refused = guard(cfg, o);
  if (refused) return refused;
  if (o.human && (await askHuman(o.human, `${o.label}. ${o.preview || "This is billed."}`)) === "decline") return text(HUMAN_DECLINED, true);
  const res = await call(cfg, o.method, o.path, o.body);
  const blocks = res === null || res === undefined ? [] : resultBlocks(res, false);
  return { content: [{ type: "text", text: o.done ?? `${o.label} accepted.` }, ...blocks] };
}

/** Plain-language note on a missing right, so a 403 is explained before anything is sent. */
async function rightNote(cfg: OvhConfig, method: string, path: string): Promise<string> {
  const ok = await granted(cfg, method, path);
  return ok === false ? `The current API credential has no ${method} right on ${path}, so OVHcloud will refuse it. Create a credential that includes ${method}.` : "";
}

/** What a VPS termination loses and what it keeps, plus the renewal and commitment facts. */
async function vpsTerminationPreview(cfg: OvhConfig, service: string): Promise<Json> {
  const s = seg(service);
  const [v, info, ips, snapshot, backup, disks] = await Promise.all([
    maybe(call(cfg, "GET", `/vps/${s}`)),
    maybe(call(cfg, "GET", `/vps/${s}/serviceInfos`)),
    maybe(call(cfg, "GET", `/vps/${s}/ips`)),
    maybe(call(cfg, "GET", `/vps/${s}/snapshot`)),
    maybe(call(cfg, "GET", `/vps/${s}/automatedBackup`)),
    maybe(call(cfg, "GET", `/vps/${s}/disks`)),
  ]);
  const lost = [`the VPS ${v?.displayName ?? service} and every disk (${Array.isArray(disks) ? disks.length : "?"})`];
  if (snapshot) lost.push("its snapshot");
  if (backup) lost.push("its automated backups and restore points");
  if (Array.isArray(ips) && ips.length) lost.push(`its IPs ${ips.join(", ")}, unless you move failover IPs first`);
  return {
    service,
    state: v?.state,
    lost,
    billing: info ? { expiration: info.expiration, engagedUpTo: info.engagedUpTo ?? null, automaticRenew: info.renew?.automatic, note: "An active commitment is usually still billed until it ends." } : "unknown",
    how: "POST /vps/{serviceName}/terminate sends a confirmation email with a token; confirmTermination with that token ends the service. Both are billed-guarded in ovh_request.",
    rights: (await rightNote(cfg, "POST", `/vps/${service}/terminate`)) || "The credential may request termination.",
  };
}

/** What deleting a Public Cloud instance loses, and whether the credential may do it. */
async function cloudDeletePreview(cfg: OvhConfig, project: string, instanceId: string): Promise<Json> {
  const p = seg(project);
  const [inst, volumes] = await Promise.all([
    maybe(call(cfg, "GET", `/cloud/project/${p}/instance/${seg(instanceId)}`)),
    maybe(call(cfg, "GET", `/cloud/project/${p}/volume`)),
  ]);
  const attached = ((volumes ?? []) as Json[]).filter((vol) => (vol.attachedTo ?? []).includes(instanceId));
  return {
    instance: inst ? { id: inst.id, name: inst.name, status: inst.status, region: inst.region, flavorId: inst.flavorId, monthlyBilling: inst.monthlyBilling } : "not found",
    lost: ["the instance and its local disk"],
    kept: attached.length ? attached.map((vol) => `volume ${vol.name ?? vol.id} (${vol.size} GB, detached, still billed)`) : [],
    note: inst?.monthlyBilling ? "Monthly billing is set, so the current month stays billed." : "Hourly billing stops once it is deleted.",
    rights: (await rightNote(cfg, "DELETE", `/cloud/project/${project}/instance/${instanceId}`)) || "The credential may delete it.",
  };
}

const service = name.describe("VPS service name, for example vps-abc123.vps.ovh.net.");
const confirm = z.boolean().optional().describe("Must be true to proceed.");

export function registerWriteTools(server: McpServer, cfg: OvhConfig): void {
  const tool = (toolName: string, title: string, description: string, inputSchema: Record<string, z.ZodTypeAny>, fn: (a: any) => Promise<ToolText>) => // eslint-disable-line @typescript-eslint/no-explicit-any
    server.registerTool(toolName, { title, description, inputSchema }, async (a: any) => { // eslint-disable-line @typescript-eslint/no-explicit-any
      try {
        return await fn(a);
      } catch (err) {
        return fail(err);
      }
    });

  tool("vps_power", "Start, stop or reboot a VPS", "Start, stop or reboot a VPS. Free. Stop and reboot interrupt the VPS, so they need confirm true.", {
    service_name: service, action: z.enum(["start", "stop", "reboot"]), confirm,
  }, (a) => run(cfg, { method: "POST", path: `/vps/${seg(a.service_name)}/${a.action}`, confirm: a.confirm, label: `${a.action} on VPS ${a.service_name}`, done: `${a.action} of ${a.service_name} queued as a task.` }));

  tool("vps_images", "Images for a VPS rebuild", "Images a VPS can be rebuilt with, plus the current one. Read only.", { service_name: service }, async (a) => {
    const s = seg(a.service_name);
    const [ids, current] = await Promise.all([call(cfg, "GET", `/vps/${s}/images/available`), maybe(call(cfg, "GET", `/vps/${s}/images/current`))]);
    const list = await Promise.all(((ids ?? []) as string[]).slice(0, 80).map((id) => maybe(call(cfg, "GET", `/vps/${s}/images/available/${seg(id)}`))));
    return { content: resultBlocks({ current: current ? { id: current.id, name: current.name } : null, available: list.filter(Boolean).map((i: Json) => ({ id: i.id, name: i.name })) }, false) };
  });

  tool("vps_rebuild", "Rebuild a VPS", "Wipe a VPS and install a fresh image. Free but destructive: every file on the disk is lost. Needs confirm true. Pick image_id from vps_images.", {
    service_name: service,
    image_id: z.string().min(1).max(80).describe("Image id from vps_images."),
    public_ssh_key: z.string().max(4000).optional().describe("An SSH public key to install."),
    ssh_key: z.string().max(200).optional().describe("Name of an SSH key saved on your account."),
    do_not_send_password: z.boolean().optional().describe("Do not email a root password. Needs an SSH key."),
    confirm,
  }, async (a) => {
    const s = seg(a.service_name);
    let preview = "";
    if (a.confirm !== true && !cfg.readOnly) {
      const [cur, snap, bk] = await Promise.all([maybe(call(cfg, "GET", `/vps/${s}/images/current`)), maybe(call(cfg, "GET", `/vps/${s}/snapshot`)), maybe(call(cfg, "GET", `/vps/${s}/automatedBackup`))]);
      preview = `Current image: ${cur?.name ?? "unknown"}. Snapshot: ${snap ? "present" : "none"}. Automated backup: ${bk ? bk.state : "not ordered"}. Take a snapshot first if you may need the data.`;
    }
    const body: Json = { imageId: a.image_id };
    if (a.public_ssh_key) body.publicSshKey = a.public_ssh_key;
    if (a.ssh_key) body.sshKey = a.ssh_key;
    if (a.do_not_send_password !== undefined) body.doNotSendPassword = a.do_not_send_password;
    return run(cfg, { method: "POST", path: `/vps/${s}/rebuild`, body, confirm: a.confirm, label: `Rebuilding VPS ${a.service_name}`, preview, done: `Rebuild of ${a.service_name} queued.` });
  });

  tool("vps_snapshot", "VPS snapshot", "Create, revert to, or delete the VPS snapshot. Needs the snapshot option on the VPS. Revert overwrites the disk and delete removes the snapshot, so both need confirm true.", {
    service_name: service,
    action: z.enum(["create", "revert", "delete"]),
    description: z.string().max(200).optional().describe("Snapshot description, for create."),
    confirm,
  }, async (a) => {
    const s = seg(a.service_name);
    if (a.action === "create") return run(cfg, { method: "POST", path: `/vps/${s}/createSnapshot`, body: { description: a.description ?? "ovh-mcp snapshot" }, label: `Snapshot of ${a.service_name}`, done: `Snapshot of ${a.service_name} queued.` });
    if (a.action === "revert") return run(cfg, { method: "POST", path: `/vps/${s}/snapshot/revert`, confirm: a.confirm, label: `Reverting ${a.service_name} to its snapshot`, done: `Revert of ${a.service_name} queued.` });
    return run(cfg, { method: "DELETE", path: `/vps/${s}/snapshot`, confirm: a.confirm, label: `Deleting the snapshot of ${a.service_name}`, preview: await rightNote(cfg, "DELETE", `/vps/${a.service_name}/snapshot`), done: `Snapshot delete of ${a.service_name} queued.` });
  });

  tool("vps_upgrade_quote", "Quote a VPS upgrade", "Without plan_code, lists the plans a VPS can upgrade to. With plan_code, returns the price of that upgrade. Nothing is ordered. Read only.", {
    service_name: service, plan_code: z.string().max(120).optional(),
  }, async (a) => {
    const s = seg(a.service_name);
    if (!a.plan_code) {
      const rows = ((await call(cfg, "GET", `/order/upgrade/vps/${s}`)) as Json[]) ?? [];
      return { content: resultBlocks({ count: rows.length, plans: rows.map((r) => ({ planCode: r.planCode, name: r.productName, prices: (r.prices ?? []).map((p: Json) => ({ duration: p.duration, mode: p.pricingMode, price: p.price?.text })) })) }, false) };
    }
    const r = await call(cfg, "GET", `/order/upgrade/vps/${s}/${seg(a.plan_code)}`, undefined, { quantity: 1 });
    return { content: resultBlocks({ planCode: a.plan_code, price: r.order?.prices, details: (r.order?.details ?? []).map((d: Json) => ({ line: d.description, total: d.totalPrice?.text })) }, false) };
  });

  tool("vps_upgrade", "Upgrade a VPS", "Order a VPS upgrade to plan_code. Billed. Needs OVH_MCP_ALLOW_BILLED=1 and confirm true. Without confirm it shows the price.", {
    service_name: service,
    plan_code: z.string().min(1).max(120),
    auto_pay: z.boolean().optional().describe("Pay with your preferred payment method right away. Default false."),
    confirm,
  }, async (a) => {
    if (cfg.readOnly) return text(READ_ONLY_MSG, true);
    const path = `/order/upgrade/vps/${seg(a.service_name)}/${seg(a.plan_code)}`;
    let preview = "";
    if (a.confirm !== true || cfg.allowBilled) {
      const q = await maybe(call(cfg, "GET", path, undefined, { quantity: 1 }));
      const p = q?.order?.prices;
      if (p) preview = `Price: ${p.withoutTax?.text} without tax, ${p.withTax?.text} with tax.`;
    }
    return run(cfg, { method: "POST", path, body: { quantity: 1, autoPayWithPreferredPaymentMethod: a.auto_pay === true }, confirm: a.confirm, label: `Upgrading ${a.service_name} to ${a.plan_code}`, preview, done: "Upgrade ordered.", human: server });
  });

  tool("cloud_create_instance", "Create a Public Cloud instance", "Create a Public Cloud instance. Billed by the hour from creation, or monthly with monthly_billing. Needs OVH_MCP_ALLOW_BILLED=1 and confirm true; without confirm it shows the hourly and monthly price.", {
    project: name.describe("Public Cloud project id."),
    name: z.string().min(1).max(64).describe("Instance name."),
    flavor_id: z.string().min(1).max(80).describe("Flavor id from cloud_flavors with a project."),
    image_id: z.string().min(1).max(80).describe("Image id from cloud_images."),
    region: z.string().min(1).max(40).regex(/^[A-Za-z0-9-]+$/).describe("For example GRA11."),
    ssh_key_id: z.string().max(120).optional().describe("Project SSH key id from ssh_keys with project."),
    monthly_billing: z.boolean().optional().describe("Monthly instead of hourly billing. Default false."),
    user_data: z.string().max(65536).optional().describe("cloud-init user data."),
    confirm,
  }, async (a) => {
    if (cfg.readOnly) return text(READ_ONLY_MSG, true);
    const p = seg(a.project);
    let preview = "";
    if (a.confirm !== true || cfg.allowBilled) {
      const [flavor, sub] = await Promise.all([maybe(call(cfg, "GET", `/cloud/project/${p}/flavor/${seg(a.flavor_id)}`)), subsidiary(cfg)]);
      const prices = await maybe(cloudPrices(cfg, sub));
      if (flavor && prices) {
        const hourly = planPrice(prices.byPlanCode, flavor.planCodes?.hourly);
        const monthly = planPrice(prices.byPlanCode, flavor.planCodes?.monthly);
        preview = `Flavor ${flavor.name}: ${hourly ?? "?"} ${prices.currency} per hour, ${monthly ?? "?"} ${prices.currency} per month on monthly billing, net of VAT.`;
      }
    }
    const body: Json = { name: a.name, flavorId: a.flavor_id, imageId: a.image_id, region: a.region, monthlyBilling: a.monthly_billing === true };
    if (a.ssh_key_id) body.sshKeyId = a.ssh_key_id;
    if (a.user_data) body.userData = a.user_data;
    return run(cfg, { method: "POST", path: `/cloud/project/${p}/instance`, body, confirm: a.confirm, label: `Creating instance ${a.name}`, preview, human: server, done: "Instance creation accepted. It is billed while it exists. Delete it with cloud_delete_instance." });
  });

  tool("cloud_delete_instance", "Delete a Public Cloud instance", "Delete a Public Cloud instance. Destructive, needs confirm true. Without confirm it shows what is lost, what is kept, and whether the credential may delete.", {
    project: name.describe("Public Cloud project id."), instance_id: name.describe("Instance id."), confirm,
  }, async (a) => {
    if (cfg.readOnly) return text(READ_ONLY_MSG, true);
    const path = `/cloud/project/${seg(a.project)}/instance/${seg(a.instance_id)}`;
    if (a.confirm !== true) return text(`DESTRUCTIVE GUARD. Deleting instance ${a.instance_id} is permanent. Re-run with confirm set to true. ${JSON.stringify(await cloudDeletePreview(cfg, a.project, a.instance_id))}`, true);
    const note = await rightNote(cfg, "DELETE", `/cloud/project/${a.project}/instance/${a.instance_id}`);
    if (note) return text(`Refused before sending. ${note}`, true);
    return run(cfg, { method: "DELETE", path, confirm: true, label: `Deleting instance ${a.instance_id}`, done: `Instance ${a.instance_id} deletion accepted. Billing stops once it is gone.` });
  });

  tool("termination_preview", "Preview a deletion or termination", "Shows what a VPS termination or a Public Cloud instance delete would lose and keep, the billing commitment, and whether the credential may do it. Read only, changes nothing.", {
    kind: z.enum(["vps", "cloud_instance"]),
    service_name: name.optional().describe("VPS service name, for kind vps."),
    project: name.optional().describe("Project id, for kind cloud_instance."),
    instance_id: name.optional().describe("Instance id, for kind cloud_instance."),
  }, async (a) => {
    if (a.kind === "vps") {
      if (!a.service_name) throw new Error("needs service_name for kind vps");
      return { content: resultBlocks(await vpsTerminationPreview(cfg, a.service_name), true) };
    }
    if (!a.project || !a.instance_id) throw new Error("needs project and instance_id for kind cloud_instance");
    return { content: resultBlocks(await cloudDeletePreview(cfg, a.project, a.instance_id), true) };
  });

  tool("cart_cleanup", "Clean up order carts", "Lists the order carts vps_quote left behind and deletes them with confirm true. Carts expire on their own after their expire time, so this is optional. Only carts built by vps_quote are touched unless all is true.", {
    all: z.boolean().optional().describe("Include carts not built by vps_quote. Default false."),
    confirm,
  }, async (a) => {
    const ids = ((await call(cfg, "GET", "/order/cart")) as string[]) ?? [];
    const carts = (await Promise.all(ids.slice(0, 100).map((id) => maybe(call(cfg, "GET", `/order/cart/${seg(id)}`))))).filter(Boolean) as Json[];
    const mine = carts.filter((c) => a.all === true || c.description === QUOTE_TAG).map((c) => ({ cartId: c.cartId, description: c.description, expire: c.expire, items: (c.items ?? []).length }));
    if (!mine.length) return text("No matching carts.");
    if (cfg.readOnly || a.confirm !== true) return text({ wouldDelete: mine, note: cfg.readOnly ? READ_ONLY_MSG : "Re-run with confirm true to delete them. They also expire on their own." });
    const note = await rightNote(cfg, "DELETE", "/order/cart/x");
    if (note) return text({ deleted: 0, carts: mine, note: `${note} The carts expire on their own at the times shown.` });
    const results = await Promise.allSettled(mine.map((c) => call(cfg, "DELETE", `/order/cart/${seg(c.cartId)}`)));
    return text({ deleted: results.filter((r) => r.status === "fulfilled").length, failed: results.filter((r) => r.status === "rejected").length, of: mine.length });
  });
}
