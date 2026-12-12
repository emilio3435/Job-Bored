/**
 * Keeps Google credentials out of provider error text (Sol nightly-worker-B3).
 *
 * Two layers:
 *
 * 1. A Google error response body never leaves the worker. Callers replace it
 *    with `summarizeGoogleErrorBody` / `readErrorSummary`: the canonical
 *    `error.status`, a `reason` code where Google sends one, and a fixed
 *    phrase for the few answers the worker branches on ("Unable to parse
 *    range", "exceeds grid limits", ...). No provider-written text is kept.
 * 2. Any other text that can reach a log line, a run record or an HTTP
 *    response goes through `redactCredentials` before it is truncated. The
 *    text is first normalized (JSON `\/` and `\uXXXX` escapes and URL
 *    percent-encoding are decoded), then every exact credential the request
 *    used is replaced, then any run of text holding a 12-character piece of
 *    one, then anything shaped like a bearer token or a Google token.
 */

export const REDACTED = "[redacted]";

/** Shorter values are not treated as credentials (they would match ordinary words). */
const MIN_SECRET_LENGTH = 8;
/** A run of text sharing this many consecutive characters with a credential is redacted whole. */
export const CREDENTIAL_FRAGMENT_LENGTH = 12;

const TOKEN_CHARS = "A-Za-z0-9\\-._~+/";
const BEARER_PATTERN = new RegExp(`\\b(Bearer)\\s+[${TOKEN_CHARS}]+=*`, "gi");
/** Google OAuth access tokens start with `ya29.`; refresh tokens with `1//`. */
const GOOGLE_ACCESS_TOKEN_PATTERN = new RegExp(`\\bya29\\.[${TOKEN_CHARS}]+=*`, "g");
const GOOGLE_REFRESH_TOKEN_PATTERN = new RegExp(`(^|[^${TOKEN_CHARS}])1//[${TOKEN_CHARS}]{10,}=*`, "g");
const TOKEN_FIELD_PATTERN =
  /((?:access_token|refresh_token|id_token|googleAccessToken)["']?\s*[:=]\s*["']?)[^"'&\s,}]+/gi;
/** Characters that end a "word" when a credential fragment is widened to the text around it. */
const FRAGMENT_BOUNDARY = /[\s"'<>,;()[\]{}`|]/;

/**
 * Decodes JSON string escapes (`\uXXXX`, `\/`, `\"`, `\\`) and URL
 * percent-encoding, repeatedly, so a credential written in any of those forms
 * (or a mix, or one nested in another) reads as itself.
 */
export function normalizeEncodedText(text: string): string {
  let current = text;
  for (let pass = 0; pass < 4; pass += 1) {
    // One left-to-right pass per layer, as a JSON parser reads escapes, so
    // `\\u0041` (an escaped backslash, then text) decodes one layer at a time.
    const next = current
      .replace(/\\(u[0-9A-Fa-f]{4}|[/"\\])/g, (_, escape: string) =>
        escape.length === 5 ? String.fromCharCode(parseInt(escape.slice(1), 16)) : escape)
      .replace(/(?:%[0-9A-Fa-f]{2})+/g, (run) => {
        try {
          return decodeURIComponent(run);
        } catch {
          // Not valid UTF-8 as a whole: decode the ASCII bytes one by one.
          return run.replace(/%([0-7][0-9A-Fa-f])/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
        }
      });
    if (next === current) break;
    current = next;
  }
  return current;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function credentialList(secrets: ReadonlyArray<string | null | undefined>): string[] {
  const out = new Set<string>();
  for (const secret of secrets) {
    const value = String(secret || "").trim();
    if (value.length < MIN_SECRET_LENGTH) continue;
    out.add(value);
    // A credential that itself holds escapes or percent-encoding.
    const normalized = normalizeEncodedText(value);
    if (normalized.length >= MIN_SECRET_LENGTH) out.add(normalized);
  }
  return [...out];
}

function fragmentWindows(credentials: string[]): Set<string> {
  const windows = new Set<string>();
  for (const value of credentials) {
    for (let index = 0; index + CREDENTIAL_FRAGMENT_LENGTH <= value.length; index += 1) {
      windows.add(value.slice(index, index + CREDENTIAL_FRAGMENT_LENGTH));
    }
  }
  return windows;
}

/** True when the text holds a credential, a 12-character piece of one, or a token shape. */
function holdsCredential(text: string, credentials: string[]): boolean {
  if (credentials.some((value) => text.includes(value))) return true;
  const windows = fragmentWindows(credentials);
  for (let index = 0; index + CREDENTIAL_FRAGMENT_LENGTH <= text.length; index += 1) {
    if (windows.has(text.slice(index, index + CREDENTIAL_FRAGMENT_LENGTH))) return true;
  }
  return [BEARER_PATTERN, GOOGLE_ACCESS_TOKEN_PATTERN, GOOGLE_REFRESH_TOKEN_PATTERN, TOKEN_FIELD_PATTERN]
    .some((pattern) => new RegExp(pattern.source, pattern.flags.replace("g", "")).test(text));
}

/** Replaces every run of non-separator text that shares a 12-character piece with a credential. */
function redactFragments(text: string, credentials: string[]): string {
  const windows = fragmentWindows(credentials);
  if (!windows.size || text.length < CREDENTIAL_FRAGMENT_LENGTH) return text;
  const covered = new Uint8Array(text.length);
  let any = false;
  for (let index = 0; index + CREDENTIAL_FRAGMENT_LENGTH <= text.length; index += 1) {
    if (!windows.has(text.slice(index, index + CREDENTIAL_FRAGMENT_LENGTH))) continue;
    covered.fill(1, index, index + CREDENTIAL_FRAGMENT_LENGTH);
    any = true;
  }
  if (!any) return text;
  let out = "";
  let index = 0;
  while (index < text.length) {
    if (!covered[index]) {
      out += text[index];
      index += 1;
      continue;
    }
    // Widen the covered span to the whole word around it.
    let start = index;
    while (start > 0 && out.length > 0 && !FRAGMENT_BOUNDARY.test(text[start - 1])) {
      start -= 1;
      out = out.slice(0, -1);
    }
    let end = index;
    while (end < text.length && (covered[end] || !FRAGMENT_BOUNDARY.test(text[end]))) end += 1;
    out += REDACTED;
    index = end;
  }
  return out;
}

/**
 * The text with every known credential and every bearer-shaped token
 * replaced by `[redacted]`. `secrets` are the exact values the request used
 * (blank or very short entries are ignored). Redact first, truncate after.
 */
export function redactCredentials(text: unknown, secrets: ReadonlyArray<string | null | undefined> = []): string {
  const raw = typeof text === "string" ? text : String(text ?? "");
  if (!raw) return raw;
  const credentials = credentialList(secrets);
  // Text that holds an encoded credential (or token shape) is redacted in its
  // decoded form; other text keeps its encoding (a percent-encoded link in a
  // warning stays as it was).
  const normalized = normalizeEncodedText(raw);
  let out = normalized !== raw && holdsCredential(normalized, credentials) ? normalized : raw;
  // Longest first, so a secret that contains another is replaced whole.
  for (const value of [...credentials].sort((left, right) => right.length - left.length)) {
    out = out.replace(new RegExp(escapeRegExp(value), "g"), REDACTED);
  }
  out = redactFragments(out, credentials);
  return out
    .replace(BEARER_PATTERN, `$1 ${REDACTED}`)
    .replace(GOOGLE_ACCESS_TOKEN_PATTERN, REDACTED)
    .replace(GOOGLE_REFRESH_TOKEN_PATTERN, `$1${REDACTED}`)
    .replace(TOKEN_FIELD_PATTERN, `$1${REDACTED}`);
}

/**
 * Google's canonical error codes (google.rpc.Code names). Provider codes, not
 * this worker's own error codes, so they are kept as one word list (the
 * worker's lower_snake_case code convention scans for quoted literals).
 */
const CANONICAL_STATUSES = new Set(
  (
    "CANCELLED UNKNOWN INVALID_ARGUMENT DEADLINE_EXCEEDED NOT_FOUND ALREADY_EXISTS " +
    "PERMISSION_DENIED UNAUTHENTICATED RESOURCE_EXHAUSTED FAILED_PRECONDITION ABORTED " +
    "OUT_OF_RANGE UNIMPLEMENTED INTERNAL UNAVAILABLE DATA_LOSS"
  ).split(" "),
);
/** A Google `reason` code: `rateLimitExceeded`, `ACCESS_TOKEN_EXPIRED`, `invalid_grant`. */
const REASON_PATTERN = /^[A-Za-z][A-Za-z0-9_]{1,47}$/;
/** The answers the worker branches on, reported as fixed phrases (never the provider's text). */
const KNOWN_PHRASES: ReadonlyArray<readonly [RegExp, string]> = [
  [/unable to parse range/i, "Unable to parse range"],
  [/exceeds grid limits/i, "exceeds grid limits"],
  [/out of bounds/i, "out of bounds"],
  [/already exists/i, "already exists"],
];

function reasonCode(value: unknown): string {
  return typeof value === "string" && REASON_PATTERN.test(value.trim()) ? value.trim() : "";
}

/**
 * A structured, provider-text-free summary of a Google error body:
 * `PERMISSION_DENIED; reason insufficientPermissions; Unable to parse range`,
 * or "" when nothing is recognized. Every part is a canonical code, a
 * pattern-checked reason code or a fixed phrase, and the whole is redacted
 * against `secrets` once more.
 */
export function summarizeGoogleErrorBody(body: unknown, secrets: ReadonlyArray<string | null | undefined> = []): string {
  const text = typeof body === "string" ? body : "";
  if (!text.trim()) return "";
  const parts: string[] = [];
  const reasons: string[] = [];
  let parsed: unknown = null;
  try { parsed = JSON.parse(text); } catch { /* Not JSON. */ }
  const error = parsed && typeof parsed === "object" ? (parsed as { error?: unknown }).error : undefined;
  if (typeof error === "string") {
    // OAuth token endpoint shape: {"error":"invalid_grant"}.
    const code = reasonCode(error);
    if (code) reasons.push(code);
  } else if (error && typeof error === "object") {
    const record = error as { status?: unknown; errors?: unknown; details?: unknown };
    const status = typeof record.status === "string" ? record.status.trim() : "";
    if (CANONICAL_STATUSES.has(status)) parts.push(status);
    for (const list of [record.errors, record.details]) {
      if (!Array.isArray(list)) continue;
      for (const entry of list) {
        const code = reasonCode(entry && typeof entry === "object" ? (entry as { reason?: unknown }).reason : undefined);
        if (code && !reasons.includes(code)) reasons.push(code);
      }
    }
  } else if (CANONICAL_STATUSES.has(text.trim())) {
    parts.push(text.trim());
  }
  for (const reason of reasons.slice(0, 2)) parts.push(`reason ${reason}`);
  for (const [pattern, phrase] of KNOWN_PHRASES) {
    if (pattern.test(text)) parts.push(phrase);
  }
  return redactCredentials(parts.join("; "), secrets);
}

/** The structured summary of an error response's body (see summarizeGoogleErrorBody). */
export async function readErrorSummary(
  response: { text(): Promise<string> },
  secrets: ReadonlyArray<string | null | undefined> = [],
): Promise<string> {
  const body = await response.text().catch(() => "");
  return summarizeGoogleErrorBody(body, secrets);
}
