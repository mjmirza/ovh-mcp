# Industry benchmark. Cloud MCP servers, the MCP spec, and the TS SDK

Researched 2026-11-29, live. Sources are GitHub API star counts, upstream READMEs, shallow read-only clones grepped for feature usage (nothing installed or run), the official spec site, and the spec repo `schema/2026-07-28/schema.ts`. Items not confirmed from source are marked "unverified".

## 1. Headline findings

1. The latest MCP spec is **2026-07-28** (release tag published 2026-07-28 at 16.47 UTC; RC 2026-05-29). It is a breaking revision. It removes the `initialize` handshake and protocol sessions, makes every request stateless with version and capabilities in `_meta`, adds a mandatory `server/discover`, replaces server-initiated elicitation with Multi Round-Trip Requests (`InputRequiredResult`), and deprecates Logging, Sampling and Roots.
2. The installed SDK in ovh-mcp, `@modelcontextprotocol/sdk` **1.32.2** (also the current npm `latest`), declares `LATEST_PROTOCOL_VERSION = "2025-11-25"`. It does not speak 2026-07-28.
3. The split v2 SDK, `@modelcontextprotocol/server` **2.4.0** (with `@modelcontextprotocol/core` 2.4.0, published 2026-10-23), still declares `LATEST_PROTOCOL_VERSION = "2025-11-25"` for the legacy wire but ships `MODERN_WIRE_REVISION = "2026-07-28"`, `isInputRequiredResult`, `inputResponse`, cache-hint helpers and `LOG_LEVEL_META_KEY`, so it handles both. Cloudflare's product servers already run "a fresh SDK v2 server factory" with a stateless Streamable HTTP handler (cf-products README).
4. The strongest agent-ergonomics pattern in 2026 is **not exposing hundreds of tools**. Cloudflare (Code Mode, 3 tools for about 2,500 endpoints), DigitalOcean (router with `find_tools` / `retrieve_schema` / `invoke_tool`), Azure (namespace mode with `learn`), AWS (`suggest_aws_commands` + `call_aws`) and gcloud (`run_gcloud_command` + denylist) all collapse the tool list.
5. Our own `hetzner-mcp` leads the field on cost safety (live price + confirm before billed creates, billed creates off by default) and onboarding (`setup` / `doctor`), but emits **no MCP tool annotations, no outputSchema, no resources, no prompts, no elicitation** (grep of `src/` found zero hits). Those are the gaps to close in ovh-mcp.

## 2. Server matrix

Stars from `gh api repos/...` on 2026-11-29. Pattern cells. Y = verified in README or source, N = searched and not found, ? = unverified.

| Server | Repo / docs | Stars | Transport | Auth | Annotations | Read-only mode | Dry-run / plan / explain | Cost estimate | Confirm / elicitation | Structured output | Resources | Prompts | Lean / selectable toolset | Docs search tool | Error codes + hints | Multi-account | OAuth remote |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| AWS API MCP (awslabs) | github.com/awslabs/mcp `src/aws-api-mcp-server` | 9,972 (monorepo) | stdio, streamable HTTP | AWS creds/profile; OAuth (JWT) on HTTP | Y (monorepo) | Y `READ_OPERATIONS_ONLY` | Y `get_execution_plan` (experimental) | via separate pricing server | Y `REQUIRE_MUTATION_CONSENT`, `elicitList` | ? | ? | ? | Y `suggest_aws_commands` + `call_aws` | N (in new managed server) | ? | Y `AWS_API_MCP_PROFILE_NAME` | Y AgentCore hosting |
| AWS Cloud Control (awslabs) | `src/ccapi-mcp-server` | (monorepo) | stdio | profile, SSO | Y (monorepo) | Y `--readonly`, cannot be bypassed by env | Y mandatory `explain()` step, server-validated tokens | N | Y informed consent via explain token | ? | ? | ? | N | N | ? | Y profile | N |
| AWS MCP Server (managed) | docs.aws.amazon.com/agent-toolkit/latest/userguide/mcp-server.html | n/a | remote | IAM; docs tools unauthenticated | ? | IAM-based | ? | ? | ? | ? | ? | ? | ? | Y docs search | ? | ? | Y |
| Cloudflare API MCP | github.com/cloudflare/mcp, `mcp.cloudflare.com/mcp` | 1,207 | streamable HTTP (remote) | OAuth or API token | Y (code search, 50+ files) | ? | N | N | Y scope step-up re-auth | Y | ? | ? | Y Code Mode `search` + `execute` (about 1,100 tokens vs about 244k) | Y `docs` | Y result caps with truncation markers | Y user or account token, `whoami` | Y |
| Cloudflare product servers | github.com/cloudflare/mcp-server-cloudflare | 4,506 | stateless streamable HTTP, `/sse` retired | OAuth | ? | ? | N | N | ? | ? | ? | ? | split per product | Y docs server | ? | ? | Y |
| Google gcloud MCP | github.com/googleapis/gcloud-mcp | 959 | stdio | gcloud account, SA impersonation | N | via IAM + denylist | N | N | N | N | N | N | Y one `run_gcloud_command` | N | Y `suggest.ts` near-miss hints | Y impersonation | N |
| GKE MCP | github.com/GoogleCloudPlatform/gke-mcp | 170 | stdio, streamable HTTP | gcloud ADC | Y readOnly, idempotent | N | N | Y `gke:cost` (natural language) | N | Y | Y | Y | N | Y via Developer Knowledge API | ? | ? | N |
| Azure MCP | github.com/microsoft/mcp `servers/Azure.Mcp.Server` (old Azure/azure-mcp archived) | 3,904 (monorepo) | stdio, HTTP remote | Entra ID, RBAC | Y all four hints | Y `--read-only` | N | N | Y elicitation for sensitive or destructive commands, `--dangerously-disable-elicitation` | Y `StructuredOutputHelper` | N | N | Y `--mode single / namespace / all`, `learn` | Y documentation tools | ? | Y subscription param | Y azd remote templates |
| DigitalOcean | github.com/digitalocean-labs/mcp-digitalocean, `mcp.digitalocean.com/mcp` | 139 | stdio, remote HTTP | OAuth 2.0 or PAT | Y all four, with a test guard requiring every tool to set them | ? | N | N | Y elicit (1 file) | Y plus `projection` field filter | Y | Y | Y router `find_tools` / `retrieve_schema` / `invoke_tool`, per-service endpoints | ? | ? | ? | Y |
| Hetzner (ours) | github.com/mjmirza/hetzner-mcp | 22 | stdio | API tokens | N | Y read-only mode | N | Y live price from pricing endpoint | Y per-call `confirm`, billed creates off by default | N | N | N | Y lean tool set | N | Y redacted typed errors | N | N |
| Hetzner (dkruyt) | github.com/dkruyt/mcp-hetzner | 158, last push 2025-04 | stdio | token | N | N | N | N | N | N | N | N | N | N | N | N | N |
| Hetzner (lazyants) | github.com/lazyants/hetzner-mcp-server | 9 | stdio | token | Y (23 files) | via token scope | N | N | N | N | ? | ? | Y split commands per resource group | N | ? | N | N |
| Vercel | vercel.com/docs/agent-resources/vercel-mcp, `mcp.vercel.com` | n/a (hosted) | streamable HTTP | OAuth, CIMD or reviewed clients | ? | via connection grant | N | N | relies on client confirmation | ? | ? | ? | N | Y docs search | ? | Y team scope | Y |
| Fly.io | `fly mcp server` in github.com/superfly/flyctl (`internal/command/mcp`) | 1,726 (flyctl) | stdio, `--stream`, `--sse` | fly access token; HTTP mode unauthenticated | N | N | N | N | CLI `--yes` only | N | proxy relays them | proxy relays them | N | N | N | ? | separate hosted server via `fly setup agent` |
| Linode / Akamai | github.com/takashito/linode-mcp-server (community; no official Akamai server found) | 21 | stdio, streamable HTTP | token, OAuth | N | N | N | N | N | N | N | N | Y `--categories`, token-cost table | N | ? | Y | ? |
| Scaleway | github.com/sndpl/scaleway-mcp (community, beta) | 1 | stdio | API key | N | Y deletes only mounted with `SCW_ENABLE_DELETE` | N | N | managed-tag guard, refuses untagged deletes | Y JSON | N | N | Y namespaced, `scaleway_list_products` | Y docs | ? | ? | N |
| Terraform (HashiCorp) | github.com/hashicorp/terraform-mcp-server | 1,563 | stdio, streamable HTTP, stateful or stateless | TFE token; org allowlist | Y readOnly, destructive, openWorld | via `--toolsets` | unverified | N | Y elicitation for no-code workspace variables; agent confirms source before query | Y | Y | N | Y `--toolsets` / `--tools` | Y provider docs search | Y `unauthorized` / `not_found` / `rate_limited` / `unavailable` with retry guidance | Y org args | N |
| Pulumi | pulumi.com/docs/iac/guides/ai-integration/mcp-server, `mcp.ai.pulumi.com/mcp` | n/a (hosted) | streamable HTTP | OAuth browser flow, bearer + `X-Pulumi-Org` | ? | N (deny `neo-bridge` client-side) | N on that page | N | N | ? | N | Y prompts | N | Y registry tools | ? | Y org header (silent fallback to first org) | Y |

## 3. Per-server notes

### AWS
- `aws-api-mcp-server` README now carries a banner, "This MCP server is superseded by the official AWS MCP server", with a migration guide. Tools are `call_aws` (validated CLI execution) and `suggest_aws_commands` (top 5 candidate commands with full parameter sets). A fixed denylist blocks APIs that spawn subprocesses. `READ_OPERATIONS_ONLY` checks each command against a known read-only action list. `REQUIRE_MUTATION_CONSENT` and an `elicitList` force elicitation for chosen commands. HTTP mode warns against `AWS_API_MCP_STATELESS_HTTP=true` and validates `Host` and `Origin` headers.
- `ccapi-mcp-server` is the best dry-run reference. Create and update must pass through an `explain()` step and optional Checkov security scan, gated by tokens generated and validated server-side so the agent cannot skip them. `--readonly` is a CLI flag on purpose so an env var cannot undo it. `DEFAULT_TAGS` tags everything it creates.
- The managed AWS MCP Server is a single remote endpoint. Docs search without auth, IAM for API calls, sandboxed Python scripts, curated skills, CloudTrail audit, CloudWatch metrics. Tool names unverified.

### Cloudflare
- `cloudflare/mcp` Code Mode. `search` runs agent-written JS over the OpenAPI spec, `execute` runs JS calling `cloudflare.request()` inside a Worker Loader isolate, plus `docs`. About 1,100 tokens of tool definitions versus about 244k with one tool per endpoint (`?codemode=false`). Results capped at about 6,000 tokens with valid-JSON truncation markers. When a call fails for a missing OAuth scope, the server asks the client to re-authorize with that scope added. `whoami` returns a stable `user:` or `account:` id.

### Google
- gcloud MCP wraps one `run_gcloud_command` tool plus a denylist and prerelease-track handling (`denylist.ts`, `suggest.ts`). Least privilege is delegated to service-account impersonation. GKE MCP adds `ReadOnlyHint` and `IdempotentHint`, resources, prompts, a `gke:cost` capability and bundled context instructions.

### Azure
- `--mode namespace` (default) collapses each service into one tool taking `intent`, `command`, `parameters` and `learn`. `learn` returns the child commands and their parameters on demand. `single` exposes one tool, `all` exposes every tool. Elicitation is triggered for commands flagged sensitive or destructive, with a `decision` of accept or reject, and can only be turned off with `--dangerously-disable-elicitation`. SSRF protection per namespace, again only disabled with a `dangerously` flag. Tool list caching and pagination (`ToolListCache.cs`, `ToolListPaginationException.cs`).

### DigitalOcean
- Hosted router at `mcp.digitalocean.com/mcp` fronting all first-party services, plus per-service endpoints. Router tools are `find_tools` (ranked shortlist, `limit` default 5 max 25), `retrieve_schema` (input and output schema) and `invoke_tool` (with dot-path `projection` to trim structured results). A registry test (`annotations_guard_test.go`) fails the build if any tool leaves a hint unset. That is the strictest annotation enforcement found.

### Hetzner (ours, `~/repositories/hetzner-mcp`)
- Strengths. Live price note from the free pricing endpoint before a server create, billed creates blocked unless enabled AND confirmed per call, plain-language reason for each destructive action, read-only and lean modes, secret redaction in every error, `setup` and `doctor` that verify the token live, 91 live checks.
- Gaps. No MCP annotations, no outputSchema or structuredContent, no resources or prompts, no elicitation (confirmation is a tool argument, not a protocol request), stdio only.

### Terraform
- `--toolsets` (`registry`, `registry-private`, `terraform`, `all`, `default`) or `--tools` for exact selection. Documented error codes with HTTP status and the agent action (wait and retry for `rate_limited`). Org allowlist for the HTTP server. Two explicit approvals in the search workflow (confirm source, then approve query execution). Elicitation builds a form from a no-code module's variables.

### Others
- Vercel. Hosted, OAuth with CIMD, recommends client-side human confirmation, has a docs search.
- Fly. `fly mcp server` wraps flyctl commands including destructive ones, HTTP mode has no auth and the docs say so. Its proxy relays upstream resources and prompts.
- Linode. `--categories` plus an explicit token-cost table (about 416 tools, 80k to 120k tokens all-on).
- Scaleway (community). Delete tools are only mounted behind `SCW_ENABLE_DELETE` and refuse resources lacking its managed tag.
- Pulumi. Hosted, OAuth plus a CI header flow. An unknown org header silently falls back to the first org, a documented footgun to avoid.
- No official Akamai/Linode or Scaleway server was found (GitHub search, 2026-11-29). The repos `pulumi/mcp-server`, `linode/linode-mcp-server` and `scaleway/mcp-scaleway-server` returned 404.

## 4. Pattern catalogue (which servers use each)

| Pattern | Servers |
|---|---|
| Full tool annotations (all four hints) | Azure, DigitalOcean (test-enforced), Terraform (readOnly, destructive, openWorld), Cloudflare API, awslabs (some servers), lazyants Hetzner, GKE (readOnly, idempotent) |
| Read-only switch | AWS API (`READ_OPERATIONS_ONLY`), AWS CCAPI (`--readonly`, flag-only), Azure (`--read-only`), ours (read-only mode), Scaleway (deletes unmounted by default) |
| Dry-run / explain / plan before mutation | AWS CCAPI (`explain()` with server-validated token, Checkov scan), AWS API (`get_execution_plan`, experimental) |
| Cost estimation | ours (live price before create), GKE (`gke:cost`), AWS (separate pricing server) |
| Protocol elicitation for destructive actions | Azure (sensitive or destructive commands), AWS API (`REQUIRE_MUTATION_CONSENT`, `elicitList`), Terraform (form input), DigitalOcean (1 file) |
| Confirm as a tool argument | ours (`confirm`), Fly (`--yes` CLI) |
| Structured output | Azure, DigitalOcean (+ `projection`), Terraform, GKE, Cloudflare, Scaleway (JSON) |
| Resources | DigitalOcean, Terraform, GKE, Fly (relay) |
| Prompts | DigitalOcean, GKE, Pulumi, Fly (relay) |
| Lean / selectable toolsets | Terraform (`--toolsets`, `--tools`), Azure (`--mode`, namespace filter), Linode (`--categories`), lazyants (split binaries), ours (lean), Cloudflare (product servers) |
| Tool search / meta-tools | DigitalOcean (`find_tools`, `retrieve_schema`, `invoke_tool`), Cloudflare (`search` over spec), Azure (`learn`), AWS (`suggest_aws_commands`) |
| Code execution over the API spec | Cloudflare Code Mode, AWS managed server (sandboxed scripts) |
| Error codes with remediation | Terraform (named codes + retry guidance), Cloudflare (scope step-up re-auth, truncation markers), gcloud (near-miss suggestions), AWS CCAPI (SSO refresh instructions) |
| Idempotency | GKE and Azure via `idempotentHint`; AWS CCAPI `DEFAULT_TAGS`; Scaleway managed tag. No server found using client-supplied idempotency keys (searched, not found) |
| Multi-account / org | AWS (profiles, SSO), Cloudflare (user or account token), Terraform (org args + allowlist), Pulumi (org header), Linode |
| OAuth remote | Cloudflare, DigitalOcean, Vercel, Pulumi, AWS (managed / AgentCore), Azure (remote templates) |
| Progress notifications | Azure (5 files), awslabs (2 files). Others none found |
| Docs search tool | Cloudflare, Vercel, AWS managed, Terraform, GKE, Scaleway, Azure |
| Result size caps | Cloudflare (about 6,000 tokens), DigitalOcean (`projection`) |

## 5. MCP specification. Latest version 2026-07-28

Sources are modelcontextprotocol.io/specification/latest (which points at `schema/2026-07-28/schema.ts`), the 2026-07-28 changelog, and the schema file itself. Versions in the repo `schema/` dir are 2024-11-05, 2025-03-26, 2025-06-18, 2025-11-25, 2026-07-28 and draft.

### Major changes vs 2025-11-25
1. No protocol sessions. `Mcp-Session-Id` removed. List endpoints must not vary per connection (may vary by authorization). Cross-call state uses server-minted handles passed as tool arguments.
2. Stateless. No `initialize` / `notifications/initialized`. Every request carries `_meta["io.modelcontextprotocol/protocolVersion"]` (required) and `_meta["io.modelcontextprotocol/clientCapabilities"]` (required), and should carry `io.modelcontextprotocol/clientInfo`. Results should carry `io.modelcontextprotocol/serverInfo`. A mismatch returns `UnsupportedProtocolVersionError` (code -32022).
3. `server/discover` is mandatory. It advertises versions, capabilities, identity.
4. `subscriptions/listen` replaces the HTTP GET stream and `resources/subscribe`. Clients opt into `toolsListChanged`, `promptsListChanged`, `resourcesListChanged`, `resourceSubscriptions`. Progress and log notifications stay on the response stream of their request.
5. `ping`, `logging/setLevel`, `notifications/roots/list_changed` removed. Log level is per request via `_meta["io.modelcontextprotocol/logLevel"]`. With no level the server must not send `notifications/message`.
6. Tasks moved to the `io.modelcontextprotocol/tasks` extension (`tasks/get` polling, `tasks/update`).
7. Multi Round-Trip Requests replace server-initiated requests (elicitation, sampling, roots).
8. Every result has `resultType`, either `"complete"` or `"input_required"`.
9. SSE resumability (`Last-Event-ID`) removed. A broken stream means re-issue with a new id.

Minor. `extensions` in capabilities; OpenTelemetry `traceparent` / `tracestate` / `baggage` in `_meta`; deterministic `tools/list` order; required `Mcp-Method` and `Mcp-Name` headers plus `x-mcp-header` parameter mirroring (`Mcp-Param-{name}`); `ttlMs` and `cacheScope` required on discover and list/read results; resource-not-found moves from -32002 to -32602; RFC 9207 `iss` validation; `application_type` in DCR; credentials bound to the issuing AS; full JSON Schema 2020-12 in input/output schemas and `structuredContent` may be any JSON value; elicitation `elicitationId` and `notifications/elicitation/complete` removed; error range -32020 to -32099 reserved for the spec.

Deprecated (12-month window). Roots, Sampling, Logging; HTTP+SSE transport; `includeContext` values `thisServer` / `allServers`; OAuth Dynamic Client Registration in favor of Client ID Metadata Documents.

### Shapes

**Tool**
```ts
interface Tool extends BaseMetadata, Icons {  // BaseMetadata: name, title?
  description?: string;
  inputSchema: { $schema?: string; type: "object"; [key: string]: unknown };
  outputSchema?: { $schema?: string; [key: string]: unknown };
  annotations?: ToolAnnotations;
  _meta?: MetaObject;
}
```
No-parameter tools use `{ "type": "object", "additionalProperties": false }` (recommended). Names are 1 to 128 chars, `[A-Za-z0-9_.-]`.

**ToolAnnotations** (defaults copied exactly from schema.ts; the parenthetical notes are paraphrased)
```ts
interface ToolAnnotations {
  title?: string;
  readOnlyHint?: boolean;     // Default: false
  destructiveHint?: boolean;  // Default: true  (applies only when readOnlyHint == false)
  idempotentHint?: boolean;   // Default: false (applies only when readOnlyHint == false)
  openWorldHint?: boolean;    // Default: true
}
```
Clients must treat annotations as untrusted unless the server is trusted.

**CallToolResult**. `{ resultType: "complete", content: ContentBlock[], structuredContent?: <any JSON>, isError?: boolean }`. If `outputSchema` is set, the server must return conforming `structuredContent`, and for back-compat it should also return the serialized JSON in a text block. Protocol errors (unknown tool, malformed request) are JSON-RPC errors, for example `-32602`. Execution errors (API failure, validation, business rule) are `isError: true` with concrete text so the model can self-correct.

**Stateful tools** (non-normative). Return an opaque handle from a create tool, accept it as an argument later, state retention in the description, return a tool execution error on an expired handle.

**Resources and templates**
```ts
interface ResourceTemplate extends BaseMetadata, Icons {
  uriTemplate: string; description?: string; mimeType?: string;
  annotations?: Annotations; _meta?: MetaObject;
}
```
Content annotations are `audience` (`user` / `assistant`), `priority` 0 to 1, and `lastModified`.

**Prompts**. `prompts/list`, `prompts/get` with arguments, cacheable list.

**Elicitation (2026-07-28)**. The client declares the capability per request.
```json
{ "_meta": { "io.modelcontextprotocol/clientCapabilities": { "elicitation": { "form": {}, "url": {} } } } }
```
An empty `elicitation: {}` means form only. The server must not use an undeclared mode. Instead of a result, the server returns this.
```json
{ "resultType": "input_required",
  "inputRequests": { "confirm_delete": { "method": "elicitation/create",
      "params": { "mode": "form", "message": "...", "requestedSchema": { "type": "object", "properties": { "...": {} }, "required": [] } } } },
  "requestState": "<opaque>" }
```
The client retries the same method with a NEW JSON-RPC id, adding `inputResponses` (for example `{ "confirm_delete": { "action": "accept", "content": {} } }`, action one of accept, decline, cancel) and echoing `requestState`. Form schemas are flat objects of string (formats email, uri, date, date-time), number/integer, boolean, single-select enum (`enum` or `oneOf` const/title) and multi-select enum arrays. Secrets must never go through form mode, use `mode: "url"`. Under 2025-11-25 the same request was a server-to-client `elicitation/create` call.

**Progress**. The request sets `_meta.progressToken`. The server sends `notifications/progress` with `{ progressToken, progress, total?, message? }`, and progress must increase.

**Completions**. `completion/complete` with `ref` (a `PromptReference` or `ResourceTemplateReference`), `argument { name, value }` and optional `context.arguments`.

**Logging**. Deprecated. `notifications/message` only when the request set `io.modelcontextprotocol/logLevel`.

**Cancellation**. `notifications/cancelled` with `{ requestId, reason? }`.

**Pagination**. `cursor?` in params, `nextCursor?` in result, opaque.

**Caching**. `ttlMs` (number) and `cacheScope` (`"public"` or `"private"`) on discover, list and read results.

**Streamable HTTP**. Single POST endpoint, response may be JSON or an SSE stream for that request. The required `MCP-Protocol-Version` header must equal the `_meta` version, else 400. `Mcp-Method` and `Mcp-Name` headers. No GET stream, no session id, no resumability.

**Authorization**. OAuth 2.1 resource-server model. Client ID Metadata Documents preferred over DCR. Validate `iss` (RFC 9207). Bind client credentials to their issuer.

## 6. TypeScript SDK in ovh-mcp

`/Users/mirzaiqbal/repositories/ovh-mcp/node_modules/@modelcontextprotocol/sdk/package.json` is version **1.32.2**. From `dist/esm/types.d.ts`.
```ts
export declare const LATEST_PROTOCOL_VERSION = "2025-11-25";
export declare const DEFAULT_NEGOTIATED_PROTOCOL_VERSION = "2025-03-26";
```
The `ToolAnnotations` schema includes `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint` (types.d.ts line 2363).

Signatures below are copied exactly from the `.d.ts` files.

`server/mcp.d.ts`
```ts
registerTool<OutputArgs extends ZodRawShapeCompat | AnySchema, InputArgs extends undefined | ZodRawShapeCompat | AnySchema = undefined>(name: string, config: {
    title?: string;
    description?: string;
    inputSchema?: InputArgs;
    outputSchema?: OutputArgs;
    annotations?: ToolAnnotations;
    _meta?: Record<string, unknown>;
}, cb: ToolCallback<InputArgs>): RegisteredTool;

registerResource(name: string, uriOrTemplate: string, config: ResourceMetadata, readCallback: ReadResourceCallback): RegisteredResource;
registerResource(name: string, uriOrTemplate: ResourceTemplate, config: ResourceMetadata, readCallback: ReadResourceTemplateCallback): RegisteredResourceTemplate;

registerPrompt<Args extends PromptArgsRawShape>(name: string, config: {
    title?: string;
    description?: string;
    argsSchema?: Args;
}, cb: PromptCallback<Args>): RegisteredPrompt;

sendLoggingMessage(params: LoggingMessageNotification['params'], sessionId?: string): Promise<void>;
sendResourceListChanged(): void;
sendToolListChanged(): void;
sendPromptListChanged(): void;

export type CompleteResourceTemplateCallback = (value: string, context?: {
    arguments?: Record<string, string>;
}) => string[] | Promise<string[]>;

export declare class ResourceTemplate {
    constructor(uriTemplate: string | UriTemplate, _callbacks: {
        list: ListResourcesCallback | undefined;
        // further optional per-variable complete callbacks follow (exact line not copied, unverified)
```

`server/index.d.ts` (the low-level `Server`, reached via `mcpServer.server`)
```ts
elicitInput(params: ElicitRequestFormParams | ElicitRequestURLParams, options?: RequestOptions): Promise<ElicitResult>;
createElicitationCompletionNotifier(elicitationId: string, options?: NotificationOptions): () => Promise<void>;
sendLoggingMessage(params: LoggingMessageNotification['params'], sessionId?: string): Promise<void>;
```

`server/completable.d.ts`
```ts
export declare function completable<T extends AnySchema>(schema: T, complete: CompleteCallback<T>): CompletableSchema<T>;
export type CompleteCallback<T extends AnySchema = AnySchema> = (value: SchemaInput<T>, context?: {
    arguments?: Record<string, string>;
}) => SchemaInput<T>[] | Promise<SchemaInput<T>[]>;
```

`server/streamableHttp.d.ts`
```ts
export type StreamableHTTPServerTransportOptions = WebStandardStreamableHTTPServerTransportOptions;
export declare class StreamableHTTPServerTransport implements Transport {
    constructor(options?: StreamableHTTPServerTransportOptions);
    get sessionId(): string | undefined;
```

Implication. On SDK 1.32.2, `elicitInput` is the 2025-11-25 server-to-client request, and the server must check `getClientCapabilities()?.elicitation` before calling it. For 2026-07-28 MRTR, use `@modelcontextprotocol/server` 2.4.0, which exports `isInputRequiredResult`, `inputResponse` and the modern wire revision. Its registration API was not inspected beyond exported names (unverified).

## 7. Agent-ergonomics patterns to adopt

| Pattern | Best reference | How it works |
|---|---|---|
| Lean / selectable toolsets | Terraform `--toolsets`/`--tools`; Azure `--mode`; Linode `--categories` with a token table | Default to a small set, let the operator pick groups by flag or env, publish the token cost of each group |
| Tool search / meta-tools | DigitalOcean `find_tools` + `retrieve_schema` + `invoke_tool`; Azure `learn`; Cloudflare `search` | Expose 2 to 3 tools, fetch full schemas only for the chosen tool |
| Code over spec | Cloudflare Code Mode | Agent writes code against the API spec in a sandbox, about 1k tokens of definitions |
| Error codes with remediation | Terraform (`unauthorized`, `not_found`, `rate_limited`, `unavailable`); Cloudflare scope step-up; gcloud suggestions | Stable machine code + HTTP status + one-line next action, returned as `isError: true` |
| Dry-run / explain gate | AWS CCAPI `explain()` with server-validated token | Mutation requires a token minted by a prior preview call over the same payload |
| Confirmation via protocol | Azure elicitation for sensitive or destructive tools; AWS `elicitList` | Elicit, and fall back to a refusal with instructions when the client lacks elicitation |
| Idempotency keys | Not found in any surveyed server | Gap and opportunity. Accept an optional `idempotency_key` on create tools and dedupe server-side |
| Result trimming | Cloudflare caps; DigitalOcean `projection` | Cap output, mark truncation, allow field projection |
| Annotation enforcement | DigitalOcean build test | A test that fails if any tool omits a hint |
| Ownership tagging | Scaleway managed tag; AWS `DEFAULT_TAGS` | Tag what the server creates, refuse deletes of untagged resources unless allowed |
