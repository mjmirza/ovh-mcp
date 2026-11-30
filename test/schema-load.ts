// Loads OVHcloud's official v1 and v2 schemas live, shared by the schema check and the live sweep.
export type ApiName = "v1" | "v2";
export type Param = { name?: string; paramType: string; required?: boolean; fullType?: string; dataType?: string };
export type Op = { httpMethod: string; parameters?: Param[]; apiStatus?: { value?: string }; noAuthentication?: boolean };
export type Model = { properties?: Record<string, { type: string; fullType?: string; required?: boolean; readOnly?: boolean }>; enum?: string[] };
type Section = { apis: Array<{ path: string; operations: Op[] }>; models?: Record<string, Model> };
export type Route = { api: ApiName; section: string; method: string; template: string; re: RegExp; specificity: number; op: Op };

const ROOTS: Record<ApiName, string> = { v1: "https://eu.api.ovh.com/1.0", v2: "https://eu.api.ovh.com/v2" };

async function getJson(url: string): Promise<unknown> {
  const r = await fetch(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(30000) });
  if (r.status !== 200) throw new Error(`HTTP ${r.status} for ${url}`);
  return r.json();
}

export async function loadSchemas(): Promise<{ ops: Route[]; models: Record<string, Model> }> {
  const ops: Route[] = [];
  const models: Record<string, Model> = {};
  const indexes = await Promise.all((["v1", "v2"] as const).map(async (api) => ({ api, idx: (await getJson(ROOTS[api] + "/")) as { apis: Array<{ path: string }> } })));
  const sections = await Promise.all(indexes.flatMap(({ api, idx }) => idx.apis.map(async (s) => ({ api, name: s.path, sec: (await getJson(`${ROOTS[api]}${s.path}.json`)) as Section }))));
  for (const { api, name, sec } of sections) {
    Object.assign(models, sec.models ?? {});
    for (const a of sec.apis) {
      const re = new RegExp("^" + a.path.replace(/[.+?^$()[\]\\|]/g, "\\$&").replace(/\{[^}]+\}/g, "[^/]+") + "$");
      const specificity = (a.path.match(/\{/g) ?? []).length;
      for (const op of a.operations) ops.push({ api, section: name, method: op.httpMethod, template: a.path, re, specificity, op });
    }
  }
  return { ops, models };
}
