// VPS ordering. vps_quote builds a cart with every mandatory addon and reads the checkout
// price without ordering. vps_order places that exact cart, only if the price is unchanged.
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { OvhConfig } from "../config.js";
import { ovhRequest } from "../http.js";
import { seg } from "../security.js";
import { checkOrder, markSent, releaseCart, reserveCart } from "../order-guard.js";
import { BILLED_OFF_MSG, HUMAN_DECLINED, READ_ONLY_MSG, askHuman, fail, guard, overrideArg, subsidiary, subsidiaryArg, text } from "./common.js";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export const QUOTE_TAG = "ovh-mcp quote";
const call = (cfg: OvhConfig, method: string, path: string, body?: unknown, query?: Record<string, string>) => ovhRequest(cfg, { method, path, body, query }) as Promise<any>; // eslint-disable-line @typescript-eslint/no-explicit-any

interface OptionDef {
  family: string;
  planCode: string;
  mandatory: boolean;
  prices: Array<{ duration: string; pricingMode: string; price?: { value?: number } }>;
}

/** Monthly price of an option for the chosen duration and pricing mode. Unknown sorts last. */
function optionPrice(o: OptionDef, duration: string, mode: string): number {
  const p = o.prices.find((x) => x.duration === duration && x.pricingMode === mode)?.price?.value;
  return typeof p === "number" ? p : Number.POSITIVE_INFINITY;
}

/**
 * One choice per mandatory addon family. An override wins, the os family follows the chosen OS,
 * otherwise the cheapest option for the duration wins and ties keep the catalog order.
 */
function chooseAddons(options: OptionDef[], os: string, duration: string, mode: string, overrides: Record<string, string> = {}): Array<{ family: string; planCode: string; monthly: number | null; why: string }> {
  const families = new Map<string, OptionDef[]>();
  for (const o of options) if (o.mandatory) families.set(o.family, [...(families.get(o.family) ?? []), o]);
  const out: Array<{ family: string; planCode: string; monthly: number | null; why: string }> = [];
  for (const [family, opts] of families) {
    let chosen: OptionDef | undefined;
    let why = "cheapest";
    const wanted = overrides[family];
    if (wanted) {
      chosen = opts.find((o) => o.planCode === wanted);
      if (!chosen) throw new Error(`needs a valid ${family} addon. ${wanted} is not one of ${opts.map((o) => o.planCode).join(", ")}`);
      why = "requested";
    } else if (family === "os") {
      const windows = /windows/i.test(os);
      chosen = opts.find((o) => (windows ? /windows/i : /linux/i).test(o.planCode));
      why = windows ? "matches the Windows OS" : "matches the Linux OS";
    }
    chosen ??= [...opts].sort((a, b) => optionPrice(a, duration, mode) - optionPrice(b, duration, mode))[0];
    if (!chosen) continue;
    const p = optionPrice(chosen, duration, mode);
    out.push({ family, planCode: chosen.planCode, monthly: Number.isFinite(p) ? p : null, why });
  }
  return out;
}

function priceView(order: Json): Json {
  const p = order.prices ?? {};
  const v = (k: string) => p[k]?.value;
  return {
    currency: p.withTax?.currencyCode ?? p.withoutTax?.currencyCode,
    withoutTax: v("withoutTax"),
    tax: v("tax"),
    withTax: v("withTax"),
    ...(v("reduction") ? { reduction: v("reduction"), originalWithoutTax: v("originalWithoutTax") } : {}),
  };
}

const lines = (order: Json): Json[] =>
  ((order.details ?? []) as Json[]).filter((d) => (d.totalPrice?.value ?? 0) !== 0 || d.detailType === "DURATION").map((d) => ({ line: d.description, type: d.detailType, total: d.totalPrice?.value }));

/** Sum of the recurring period lines, without first-period gifts or one-off fees. */
function recurring(order: Json): number {
  const sum = ((order.details ?? []) as Json[]).filter((d) => d.detailType === "DURATION").reduce((t, d) => t + (Number(d.totalPrice?.value) || 0), 0);
  return Math.round(sum * 100) / 100;
}

interface QuoteArgs {
  plan_code: string;
  datacenter: string;
  os: string;
  duration?: string;
  pricing_mode?: string;
  subsidiary?: string;
  addons?: Record<string, string>;
  extra_options?: string[];
}

async function buildVpsQuote(cfg: OvhConfig, a: QuoteArgs): Promise<Json> {
  const sub = await subsidiary(cfg, a.subsidiary);
  const duration = a.duration ?? "P1M";
  const mode = a.pricing_mode ?? "default";
  const stock = await call(cfg, "GET", "/vps/order/rule/datacenter", undefined, { ovhSubsidiary: sub, planCode: a.plan_code, os: a.os }).catch(() => undefined);
  const dc = ((stock?.datacenters ?? []) as Json[]).find((d) => d.datacenter === a.datacenter);

  const expire = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
  const cart = await call(cfg, "POST", "/order/cart", { ovhSubsidiary: sub, description: QUOTE_TAG, expire });
  // Stop on a reply without ids rather than build /order/cart/undefined or /item/NaN paths.
  if (typeof cart?.cartId !== "string" || !cart.cartId) throw new Error("missing cart id in the OVHcloud answer, so nothing was quoted.");
  const cartId = cart.cartId;
  const c = seg(cartId);
  await call(cfg, "POST", `/order/cart/${c}/assign`);
  const item = await call(cfg, "POST", `/order/cart/${c}/vps`, { planCode: a.plan_code, duration, pricingMode: mode, quantity: 1 });
  // OVHcloud returns itemId as a number. Anything else (absent, null, "", false) must not become item 0.
  const itemId = item?.itemId;
  if (typeof itemId !== "number" || !Number.isSafeInteger(itemId)) throw new Error("missing cart item id in the OVHcloud answer, so nothing was quoted.");

  const required = ((await call(cfg, "GET", `/order/cart/${c}/item/${itemId}/requiredConfiguration`)) as Json[]) ?? [];
  const allowed = (label: string): string[] | undefined => required.find((r) => r.label === label)?.allowedValues;
  for (const [label, value] of [["vps_datacenter", a.datacenter], ["vps_os", a.os]] as const) {
    const ok = allowed(label);
    if (ok && ok.length && !ok.includes(value)) throw new Error(`needs a valid ${label}. ${value} is not one of ${ok.slice(0, 40).join(", ")}`);
  }
  await call(cfg, "POST", `/order/cart/${c}/item/${itemId}/configuration`, { label: "vps_datacenter", value: a.datacenter });
  await call(cfg, "POST", `/order/cart/${c}/item/${itemId}/configuration`, { label: "vps_os", value: a.os });

  const options = (await call(cfg, "GET", `/order/cart/${c}/vps/options`, undefined, { planCode: a.plan_code })) as OptionDef[];
  const chosen = chooseAddons(options ?? [], a.os, duration, mode, a.addons ?? {});
  const extras = (a.extra_options ?? []).map((pc) => {
    const o = (options ?? []).find((x) => x.planCode === pc);
    if (!o) throw new Error(`needs a valid extra option. ${pc} is not offered for ${a.plan_code}`);
    const p = optionPrice(o, duration, mode);
    return { family: o.family, planCode: pc, monthly: Number.isFinite(p) ? p : null, why: "requested extra" };
  });
  // Options attach to the same item, so they go one after another to keep the cart consistent.
  for (const o of [...chosen, ...extras]) {
    await call(cfg, "POST", `/order/cart/${c}/vps/options`, { itemId, planCode: o.planCode, duration, pricingMode: mode, quantity: 1 }); // BESTPRACTICE_OK each option mutates the same cart item
  }
  const checkout = await call(cfg, "GET", `/order/cart/${c}/checkout`);
  return {
    cartId,
    cartExpires: expire,
    subsidiary: sub,
    planCode: a.plan_code,
    datacenter: a.datacenter,
    os: a.os,
    duration,
    pricingMode: mode,
    addons: [...chosen, ...extras],
    price: priceView(checkout),
    recurringWithoutTax: recurring(checkout),
    lines: lines(checkout),
    stock: dc ? { status: dc.status, linux: dc.linuxStatus, windows: dc.windowsStatus } : "unknown",
    note:
      "Quote only. Nothing was ordered. price covers the first period, recurringWithoutTax is each later period once first-period offers end. " +
      (dc && dc.status !== "available" ? `This datacenter shows ${dc.status} right now, so the order may be delayed or refused. ` : "") +
      `To order, call vps_order with cart_id ${cartId} and expected_total ${priceView(checkout).withTax}.`,
  };
}

export function registerVpsOrderTools(server: McpServer, cfg: OvhConfig): void {
  server.registerTool(
    "vps_quote",
    {
      title: "Quote a VPS order",
      description:
        "Build a VPS order cart, with every mandatory addon, and return the exact checkout price with and without tax. Nothing is ordered. " +
        "The cart expires after 24 hours. Use vps_catalog for plans and vps_datacenters for stock.",
      inputSchema: {
        plan_code: z.string().min(1).max(120).describe("For example vps-2027-model4."),
        datacenter: z.string().min(1).max(40).describe("For example DE, GRA, SBG, UK, WAW, EU-WEST-RBX."),
        os: z.string().min(1).max(80).describe("For example Ubuntu 24.04 or Debian 12."),
        duration: z.string().regex(/^P\d+[MY]$/).optional().describe("Billing period. Default P1M."),
        pricing_mode: z.enum(["default", "upfront6", "upfront12"]).optional().describe("default is no commitment. upfront6 and upfront12 commit and lower the price."),
        subsidiary: subsidiaryArg,
        addons: z.record(z.string(), z.string()).optional().describe('Pick a mandatory addon per family, for example {"automatedBackup":"option-auto-backup-2027-7-model4"}. Default is the cheapest.'),
        extra_options: z.array(z.string().max(120)).max(10).optional().describe("Optional addons to include, for example a snapshot or an extra disk plan code."),
      },
    },
    async (a) => {
      if (cfg.readOnly) return text(`${READ_ONLY_MSG} A quote creates a temporary cart, which is a write.`, true);
      try {
        return text(await buildVpsQuote(cfg, a));
      } catch (err) {
        return fail(err);
      }
    },
  );

  server.registerTool(
    "vps_order",
    {
      title: "Order a VPS",
      description:
        "Place the order in a cart built by vps_quote. Billed. Needs OVH_MCP_ALLOW_BILLED=1, confirm true, and expected_total equal to the fresh checkout price with tax, so a changed price is never ordered. Refuses a reused cart, no stock, or a repeat of a recent order. " +
        "The order is created unpaid unless auto_pay is true; pay it at the returned url.",
      inputSchema: {
        cart_id: z.string().regex(/^[0-9a-f-]{36}$/i).describe("The cartId from vps_quote."),
        expected_total: z.number().nonnegative().describe("The withTax total vps_quote returned."),
        auto_pay: z.boolean().optional().describe("Pay with your preferred payment method right away. Default false."),
        confirm: z.boolean().optional().describe("Must be true. This places a real, billed order."),
        duplicate_override_reason: overrideArg,
      },
    },
    async (a) => {
      if (cfg.readOnly) return text(READ_ONLY_MSG, true);
      try {
        const c = seg(a.cart_id);
        const cart = await call(cfg, "GET", `/order/cart/${c}`);
        if (cart.description !== QUOTE_TAG) return text("Refused. That cart was not built by vps_quote, so its contents are unknown. Run vps_quote first.", true);
        const fresh = priceView(await call(cfg, "GET", `/order/cart/${c}/checkout`));
        const priceLine = `Current price: ${fresh.withoutTax} ${fresh.currency} without tax, ${fresh.withTax} ${fresh.currency} with tax.`;
        if (!cfg.allowBilled) return text(`${BILLED_OFF_MSG} ${priceLine}`, true);
        if (!Number.isFinite(Number(fresh.withTax)) || fresh.withTax === undefined) return text("Refused. OVHcloud returned no price for this cart, so it cannot be matched to the quote. Run vps_quote again.", true);
        if (Math.abs(Number(fresh.withTax) - a.expected_total) > 0.005) {
          return text(`Refused. The price changed: vps_quote said ${a.expected_total}, the cart now costs ${fresh.withTax} ${fresh.currency} with tax. Run vps_quote again.`, true);
        }
        const refused = guard(cfg, { method: "POST", path: `/order/cart/${c}/checkout`, confirm: a.confirm, label: `Ordering cart ${a.cart_id}`, preview: priceLine });
        if (refused) return refused;
        const check = () => checkOrder(cfg, { cartId: a.cart_id, windowHours: cfg.duplicateWindowHours ?? 24, overrideReason: a.duplicate_override_reason, subsidiary: () => subsidiary(cfg) });
        const blocked = await check();
        if (blocked) return text(blocked, true);
        const asked = await askHuman(server, `Place a billed VPS order for ${fresh.withTax} ${fresh.currency} with tax?`);
        if (asked === "decline") return text(HUMAN_DECLINED, true);
        // The person may answer minutes later, so stock and orders are read again.
        const stale = asked === "accept" ? await check() : undefined;
        if (stale) return text(stale, true);
        // Claim first: the lock may wait, so the price read after it is the last thing before the POST.
        const claimed = reserveCart(a.cart_id, cfg.duplicateWindowHours ?? 24, a.duplicate_override_reason);
        if (claimed) return text(claimed, true);
        // Nothing is sent before the POST, so any failure here frees the claim.
        let after: Json;
        try {
          after = priceView(await call(cfg, "GET", `/order/cart/${c}/checkout`));
        } catch (err) {
          releaseCart(a.cart_id);
          throw err;
        }
        if (after.withTax === undefined || !Number.isFinite(Number(after.withTax)) || Math.abs(Number(after.withTax) - a.expected_total) > 0.005) {
          releaseCart(a.cart_id, undefined);
          return text(`Refused. The price changed before checkout: it is now ${after.withTax} ${after.currency} with tax. Nothing was ordered. Run vps_quote again.`, true);
        }
        const order = await call(cfg, "POST", `/order/cart/${c}/checkout`, { autoPayWithPreferredPaymentMethod: a.auto_pay === true, waiveRetractationPeriod: false }).catch((err) => {
          releaseCart(a.cart_id, err);
          throw err;
        });
        markSent(a.cart_id);
        return text({
          orderId: order.orderId,
          url: order.url,
          price: priceView(order),
          ...(a.duplicate_override_reason ? { duplicateOverride: a.duplicate_override_reason } : {}),
          paid: a.auto_pay === true ? "auto pay requested" : "not paid yet, pay at url",
          note: "The VPS is delivered once the order is paid and processed. Watch it with billing kind orders, then vps_list.",
        });
      } catch (err) {
        return fail(err);
      }
    },
  );
}
