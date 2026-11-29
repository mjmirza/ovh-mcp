// Offline tests for the signed client: known signature vectors, what is actually sent,
// clock handling, error shape with the query id, redaction and the response size cap.
import { createHash } from "node:crypto";
import { signature, ovhRequest, ovhRequestFull, buildUrl, MAX_RESPONSE_BYTES } from "../src/http.js";
import { OvhApiError, redactSecrets } from "../src/errors.js";
import { loadConfig, parseIni } from "../src/config.js";
import { KEYS, assert, cfgWith, done, mockFetch, on, sent } from "./helpers.js";

// Vectors computed independently with Python hashlib.
assert("signature matches the Python vector for GET", signature(KEYS.as, KEYS.ck, "GET", "https://eu.api.ovh.com/1.0/vps", "", 1700000000) === "$1$a89d85fe1d8b6da988091bae818f400cc79fb550");
assert("signature matches the Python vector for POST with a body", signature(KEYS.as, KEYS.ck, "POST", "https://eu.api.ovh.com/1.0/order/cart", '{"ovhSubsidiary":"DE"}', 1700000000) === "$1$1d7a63ab60216cb45223a1dbe335bb3424648a1e");

const cfg = cfgWith();
mockFetch([on("GET", "/vps", ["a"]), on("POST", "/order/cart", { cartId: "c1" }), on("GET", "/location", { status: 200, body: [1], headers: { "x-pagination-cursor-next": "CUR2" } })]);
await ovhRequest(cfg, { path: "/vps", query: { x: "a b" } });
await ovhRequest(cfg, { method: "POST", path: "/order/cart", body: { ovhSubsidiary: "DE" } });
const v2 = await ovhRequestFull(cfg, { api: "v2", path: "/location", cursor: "CUR1" });
{
  const [g, p, l] = sent;
  const recompute = (s: typeof g) => "$1$" + createHash("sha1").update([KEYS.as, KEYS.ck, s!.method, s!.url, s!.body, s!.headers["X-Ovh-Timestamp"]].join("+")).digest("hex");
  assert("the signature covers exactly the URL that was fetched", g!.headers["X-Ovh-Signature"] === recompute(g));
  assert("the query string is part of the signed URL", g!.url.includes("x=a+b") && g!.headers["X-Ovh-Signature"] === recompute(g));
  assert("a POST signs its JSON body", p!.body === '{"ovhSubsidiary":"DE"}' && p!.headers["X-Ovh-Signature"] === recompute(p));
  assert("the timestamp uses the server clock delta, not the local clock", Number(g!.headers["X-Ovh-Timestamp"]) >= Math.floor(Date.now() / 1000) + 4);
  assert("app and consumer keys go in headers", g!.headers["X-Ovh-Application"] === KEYS.ak && g!.headers["X-Ovh-Consumer"] === KEYS.ck);
  assert("the secret never goes on the wire", !JSON.stringify(sent).includes(KEYS.as));
  assert("v2 requests use the /v2 prefix and send the cursor", l!.url.startsWith("https://eu.api.ovh.com/v2/location") && l!.headers["X-Pagination-Cursor"] === "CUR1");
  assert("v2 next cursor is returned", v2.nextCursor === "CUR2");
  assert("GET sends no body", g!.body === "");
}

assert("ovh-ca and ovh-us endpoints build the right base", buildUrl(loadConfig({ OVH_ENDPOINT: "ovh-ca" }, {}), "v1", "/vps").startsWith("https://ca.api.ovh.com/1.0/") && buildUrl(loadConfig({ OVH_ENDPOINT: "ovh-us" }, {}), "v1", "/vps").startsWith("https://api.us.ovhcloud.com/1.0/"));

// Errors keep the class and the X-Ovh-Queryid support asks for.
mockFetch([on("GET", "/vps/x", { status: 403, body: { class: "Client::Forbidden", message: "This call has not been granted" }, headers: { "x-ovh-queryid": "EU.ext-1.abc.123" } })]);
try {
  await ovhRequest(cfg, { path: "/vps/x" });
  assert("a 403 throws", false);
} catch (e) {
  const err = e as OvhApiError;
  assert("errors keep status, class and query id", err instanceof OvhApiError && err.status === 403 && err.errorClass === "Client::Forbidden" && err.queryId === "EU.ext-1.abc.123");
  assert("describe() carries the query id", err.describe().includes("query id EU.ext-1.abc.123"));
}

// A timestamp rejection resyncs the clock and retries once.
{
  let n = 0;
  mockFetch([on("GET", "/me", () => (++n === 1 ? { status: 400, body: { class: "Client::BadRequest", message: "Query out of time" } } : { nichandle: "x" }))]);
  const r = (await ovhRequest(cfg, { path: "/me" })) as { nichandle?: string };
  assert("a stale clock is resynced and the call retried once", r.nichandle === "x" && n === 2);
}

// Secrets never leak through an error message.
mockFetch([on("GET", "/me", { status: 500, body: { class: "Server::Error", message: `bad key ${KEYS.as} sig $1$${"a".repeat(40)}` } })]);
try {
  await ovhRequest(cfg, { path: "/me" });
} catch (e) {
  const m = (e as Error).message;
  assert("a secret echoed by the server is redacted", !m.includes(KEYS.as) && !m.includes("a".repeat(40)));
}
assert("redaction scrubs header-shaped leaks", !redactSecrets(`X-Ovh-Consumer: ${"Z".repeat(10)}`).includes("Z".repeat(10)));

// Network failures give a fixed message, never fetch's own text. The clock is still cached here.
globalThis.fetch = (async () => {
  throw new TypeError(`header value ${KEYS.ck} is invalid`);
}) as typeof fetch;
try {
  await ovhRequest(cfg, { path: "/me" });
  assert("a network error throws", false);
} catch (e) {
  assert("a network error gives a fixed message", (e as Error).message === "Could not reach OVHcloud (network error).");
}

// Oversized answers are refused instead of filling memory.
mockFetch([on("GET", "/big", { status: 200, body: "x", headers: { "content-length": String(MAX_RESPONSE_BYTES + 1) } })]);
try {
  await ovhRequest(cfg, { path: "/big" });
  assert("an oversized answer is refused", false);
} catch (e) {
  assert("an oversized answer is refused", (e as OvhApiError).errorClass === "response_too_large");
}

// Missing or malformed credentials never reach fetch.
const noCreds = loadConfig({}, {});
const badKey = loadConfig({ OVH_APPLICATION_KEY: "abc\ndef12345", OVH_APPLICATION_SECRET: KEYS.as, OVH_CONSUMER_KEY: KEYS.ck }, {});
mockFetch([]);
const outcomes = await Promise.allSettled([ovhRequest(noCreds, { path: "/me" }), ovhRequest(badKey, { path: "/me" })]);
assert("no credentials or a malformed key: both refused and nothing is sent", outcomes.every((o) => o.status === "rejected") && sent.length === 0);
const leak = loadConfig({ OVH_APPLICATION_KEY: "abc\nLEAKVALUE1", OVH_APPLICATION_SECRET: KEYS.as, OVH_CONSUMER_KEY: KEYS.ck }, {});
assert("a malformed key is explained by name, never echoed", (leak.credentialError ?? "").includes("OVH_APPLICATION_KEY") && !(leak.credentialError ?? "").includes("LEAKVALUE"));
try {
  await ovhRequest(cfg, { method: "POST", path: "/x", auth: false });
  assert("unsigned writes are refused", false);
} catch (e) {
  assert("unsigned writes are refused", (e as OvhApiError).errorClass === "unsigned_write");
}

// ~/.ovh.conf parsing, and env wins over the file.
const ini = parseIni("[default]\nendpoint=ovh-ca\n\n[ovh-ca]\napplication_key = FileKey12345\napplication_secret=FileSecret12345\nconsumer_key=FileConsumer12345\n");
const fromFile = loadConfig({}, ini);
assert("the file sets endpoint and keys", fromFile.endpoint === "ovh-ca" && fromFile.appKey === "FileKey12345" && fromFile.source === "file");
const mixed = loadConfig({ OVH_CONSUMER_KEY: "EnvConsumer12345" }, ini);
assert("an env var wins over the file", mixed.consumerKey === "EnvConsumer12345" && mixed.source === "mixed");
assert("billed is off by default and only 1 turns it on", !loadConfig({}, {}).allowBilled && !loadConfig({ OVH_MCP_ALLOW_BILLED: "true" }, {}).allowBilled && loadConfig({ OVH_MCP_ALLOW_BILLED: "1" }, {}).allowBilled);
assert("read-only only with 1", !loadConfig({ OVH_MCP_READONLY: "yes" }, {}).readOnly && loadConfig({ OVH_MCP_READONLY: "1" }, {}).readOnly);

done("http");
