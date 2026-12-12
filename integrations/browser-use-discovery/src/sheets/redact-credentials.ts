/**
 * Keeps Google credentials out of provider error text (Sol nightly-worker-B3).
 *
 * A Sheets error body can echo the request, including the access token. Any
 * such text that reaches a log line, a run record or an HTTP response goes
 * through `redactCredentials` first: the exact credentials the request used
 * are replaced wherever they appear (raw and URL-encoded), and so is anything
 * shaped like a bearer token or a Google OAuth access token.
 */

export const REDACTED = "[redacted]";

/** Shorter values are not treated as credentials (they would match ordinary words). */
const MIN_SECRET_LENGTH = 8;

const TOKEN_CHARS = "A-Za-z0-9\\-._~+/";
const BEARER_PATTERN = new RegExp(`\\b(Bearer)\\s+[${TOKEN_CHARS}]+=*`, "gi");
/** Google OAuth access tokens start with `ya29.`; refresh tokens with `1//`. */
const GOOGLE_ACCESS_TOKEN_PATTERN = new RegExp(`\\bya29\\.[${TOKEN_CHARS}]+=*`, "g");
const GOOGLE_REFRESH_TOKEN_PATTERN = new RegExp(`(^|[^${TOKEN_CHARS}])1//[${TOKEN_CHARS}]{10,}=*`, "g");
const TOKEN_FIELD_PATTERN =
  /((?:access_token|refresh_token|id_token|googleAccessToken)["']?\s*[:=]\s*["']?)[^"'&\s,}]+/gi;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * The text with every known credential and every bearer-shaped token
 * replaced by `[redacted]`. `secrets` are the exact values the request used
 * (blank or very short entries are ignored).
 */
export function redactCredentials(text: unknown, secrets: ReadonlyArray<string | null | undefined> = []): string {
  let out = typeof text === "string" ? text : String(text ?? "");
  if (!out) return out;
  const exact = new Set<string>();
  for (const secret of secrets) {
    const value = String(secret || "").trim();
    if (value.length < MIN_SECRET_LENGTH) continue;
    exact.add(value);
    const encoded = encodeURIComponent(value);
    if (encoded !== value) exact.add(encoded);
  }
  // Longest first, so a secret that contains another is replaced whole.
  for (const value of [...exact].sort((left, right) => right.length - left.length)) {
    out = out.replace(new RegExp(escapeRegExp(value), "g"), REDACTED);
  }
  return out
    .replace(BEARER_PATTERN, `$1 ${REDACTED}`)
    .replace(GOOGLE_ACCESS_TOKEN_PATTERN, REDACTED)
    .replace(GOOGLE_REFRESH_TOKEN_PATTERN, `$1${REDACTED}`)
    .replace(TOKEN_FIELD_PATTERN, `$1${REDACTED}`);
}

/** A response body for an error message, with credentials redacted. */
export async function readRedactedBody(
  response: { text(): Promise<string> },
  secrets: ReadonlyArray<string | null | undefined> = [],
): Promise<string> {
  const body = await response.text().catch(() => "");
  return redactCredentials(body, secrets);
}
