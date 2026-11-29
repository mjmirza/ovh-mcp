// Cost guard, the most important safety layer. Reads are free. Some writes place an order,
// start hourly billing or end a service, so the tool layer must ask for confirm first.
import type { ApiVersion } from "./config.js";
import { oneLine } from "./text.js";

/** v1 writes that cost money, with a plain reason for the confirm prompt. */
const BILLED_V1: Array<[RegExp, string]> = [
  [/^\/order\/cart\/[^/]+\/checkout$/, "places the order in the cart, which is billed"],
  [/^\/order\/upgrade\/.+/, "orders an upgrade, which is billed"],
  [/^\/order\/cartserviceoption\/.+/, "orders a service option, which is billed"],
  [/^\/me\/order\/[^/]+\/(pay|paywithregisteredpaymentmean)$/, "pays an order"],
  [/^\/me\/debtaccount\/.*pay.*$/, "pays an outstanding debt"],
  [/^\/services\/[^/]+\/(upgrade|options)\/?.*$/, "changes a service plan or options, which is billed"],
  [/^\/cloud\/project\/[^/]+\/instance(\/bulk)?$/, "creates a Public Cloud instance, billed by the hour"],
  [/^\/cloud\/project\/[^/]+\/instance\/[^/]+\/(resize|activemonthlybilling|unshelve)$/, "changes what a Public Cloud instance is billed"],
  [/^\/cloud\/project\/[^/]+\/(volume|ip\/failover|kube|database\/.+)$/, "creates a billed Public Cloud resource"],
  [/^\/cloud\/project\/[^/]+\/volume\/[^/]+\/(upsize|snapshot)$/, "grows a volume or stores a billed snapshot"],
  [/^\/cloud\/project\/[^/]+\/instance\/[^/]+\/snapshot$/, "stores a billed instance snapshot"],
  [/^\/cloud\/project\/[^/]+\/region\/[^/]+\/(gateway|loadbalancing\/loadbalancer|network\/[^/]+\/gateway)$/, "creates a billed Public Cloud network resource"],
  [/^\/vps\/[^/]+\/(terminate|confirmtermination)$/, "starts or confirms the termination of the VPS"],
  [/^\/dedicated\/server\/[^/]+\/(terminate|confirmtermination)$/, "starts or confirms the termination of the dedicated server"],
];

/** v2 writes that cost money. v2 has no orders, so this covers resource creation. */
const BILLED_V2: Array<[RegExp, string]> = [
  [/^\/publiccloud\/project\/[^/]+\/region\/[^/]+\/(instance|volume|loadbalancer|gateway)$/, "creates a billed Public Cloud resource"],
];

/** Free writes that still need confirm because they interrupt service, wipe data or move traffic. */
const DESTRUCTIVE_V1: Array<[RegExp, string]> = [
  [/^\/vps\/[^/]+\/(rebuild|reinstall)$/, "wipes the VPS disk and installs a fresh system"],
  [/^\/vps\/[^/]+\/(stop|reboot)$/, "interrupts the VPS and everything running on it"],
  [/^\/vps\/[^/]+\/snapshot\/revert$/, "overwrites the VPS disk with the snapshot"],
  [/^\/vps\/[^/]+\/automatedbackup\/restore$/, "restores a backup over the VPS"],
  [/^\/vps\/[^/]+\/veeam\/restorepoints\/[^/]+\/restore$/, "restores a backup over the VPS"],
  [/^\/vps\/[^/]+\/setpassword$/, "resets the root password"],
  [/^\/vps\/[^/]+\/abortsnapshot$/, "aborts a running snapshot"],
  [/^\/vps\/[^/]+\/automatedbackup\/detachbackup$/, "detaches a mounted backup"],
  [/^\/cloud\/project\/[^/]+\/instance\/[^/]+\/(reboot|reinstall|rescuemode|stop|shelve|resume)$/, "interrupts or wipes the Public Cloud instance"],
  [/^\/dedicated\/server\/[^/]+\/(reboot|install\/start|reinstall)$/, "reboots or reinstalls the dedicated server"],
  // An IP block such as 1.2.3.4/32 arrives encoded and is unescaped here, so it may span two segments.
  [/^\/ip\/[^/]+(\/\d{1,3})?\/move$/, "moves the IP to another service, which reroutes its traffic"],
  [/^\/domain\/zone\/[^/]+\/(reset|import)$/, "replaces the DNS records of the zone"],
  [/^\/domain\/[^/]+\/nameservers\/update$/, "changes where the domain is served from"],
  [/^\/me\/api\/credential\/[^/]+$/, "changes an API credential"],
];

const shown = (path: string) => oneLine(path, 120);

export interface Decision {
  hit: boolean;
  reason?: string;
}

/**
 * Canonical form of a path for guard matching: strips query and hash, decodes up to three
 * times, resolves dot segments, collapses slashes, lowercases. The guard sees what OVH sees.
 */
export function normalizeCostPath(path: string): string {
  let clean = String(path ?? "").split("?")[0]!.split("#")[0]!.trim();
  for (let i = 0; i < 3; i++) {
    try {
      const next = decodeURIComponent(clean);
      if (next === clean) break;
      clean = next.split("?")[0]!.split("#")[0]!;
    } catch {
      break;
    }
  }
  const out: string[] = [];
  for (const s of clean.split("/")) {
    if (s === "" || s === ".") continue;
    if (s === "..") out.pop();
    else out.push(s);
  }
  // A leading version prefix is not part of the resource path.
  if (out[0] && /^(1\.0|v\d+)$/i.test(out[0])) out.shift();
  return ("/" + out.join("/")).toLowerCase();
}

function match(table: Array<[RegExp, string]>, method: string, path: string): Decision {
  const p = normalizeCostPath(path);
  const hit = table.find(([re]) => re.test(p));
  return hit ? { hit: true, reason: `${method} ${shown(path)} ${hit[1]}` } : { hit: false };
}

/** Does this write cost money? Only POST and PUT can place orders or create resources. */
export function classifyCost(api: ApiVersion, method: string, path: string): Decision {
  const m = method.toUpperCase();
  if (m !== "POST" && m !== "PUT") return { hit: false };
  return match(api === "v2" ? BILLED_V2 : BILLED_V1, m, path);
}

/** DELETE always, plus the free writes listed above. */
export function classifyDestructive(api: ApiVersion, method: string, path: string): Decision {
  const m = method.toUpperCase();
  if (m === "DELETE") return { hit: true, reason: `${m} ${shown(path)} permanently deletes or terminates something and can cause data loss` };
  if (m !== "POST" && m !== "PUT") return { hit: false };
  if (api === "v2") return { hit: false };
  if (m === "PUT" && /^\/domain\/zone\/[^/]+\/record\/[^/]+$/.test(normalizeCostPath(path))) {
    return { hit: true, reason: `${m} ${shown(path)} replaces a DNS record` };
  }
  return match(DESTRUCTIVE_V1, m, path);
}
