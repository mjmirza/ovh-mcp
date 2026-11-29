// Error types and secret redaction, applied to anything that could reach a log or an error.

const known = new Set<string>();

/** Remember a credential value so it is scrubbed from every later message by exact match. */
export function registerSecret(value: string | undefined): void {
  if (value && value.length >= 8) known.add(value);
}

/** Strip credentials and signatures from a string before it can be logged or returned. */
export function redactSecrets(input: string): string {
  if (!input) return input;
  let out = input;
  for (const s of known) out = out.split(s).join("[REDACTED]");
  out = out.replace(/\$1\$[a-f0-9]{40}/gi, "$1$[REDACTED]");
  out = out.replace(/(X-Ovh-(Application|Consumer|Signature)["':=\s]+)[^\s"',}]+/gi, "$1[REDACTED]");
  // Opaque high-entropy tokens. OVH secrets and consumer keys are 32 characters.
  out = out.replace(/\b[A-Za-z0-9]{32,}\b/g, "[REDACTED]");
  return out;
}

export class OvhApiError extends Error {
  constructor(
    public readonly status: number,
    /** OVH error class such as Client::NotFound, or a local code like timeout. */
    public readonly errorClass: string,
    message: string,
    /** The X-Ovh-Queryid header, which OVH support asks for. */
    public readonly queryId?: string,
  ) {
    super(redactSecrets(message));
    this.name = "OvhApiError";
  }

  /** One-line description that keeps the query id for support. */
  describe(): string {
    const where = this.status ? `HTTP ${this.status} ` : "";
    const q = this.queryId ? ` (query id ${this.queryId})` : "";
    return `${where}${this.errorClass}: ${this.message}${q}`;
  }
}
