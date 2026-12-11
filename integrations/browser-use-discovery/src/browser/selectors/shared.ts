export function slugifyCompanyName(raw: string): string {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function compactCompanyTokens(raw: string): string[] {
  const base = slugifyCompanyName(raw);
  const tokens = new Set<string>([base]);
  const stripped = base.replace(
    /-(inc|incorporated|llc|ltd|limited|corp|corporation|co|company|group|labs|systems|technologies|technology|solutions|software|ai)$/i,
    "",
  );
  if (stripped) tokens.add(stripped);
  const compact = base.replace(/-/g, "");
  if (compact) tokens.add(compact);
  return [...tokens].filter(Boolean);
}

export function extractTokenFromBoardHint(raw: string): string {
  const value = String(raw || "").trim();
  if (!value) return "";
  try {
    const url = new URL(value);
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts.length) {
      return decodeURIComponent(parts[parts.length - 1]).replace(
        /\.json$/i,
        "",
      );
    }
    return url.hostname.split(".")[0];
  } catch {
    return value
      .replace(/^https?:\/\//i, "")
      .split(/[/?#]/)[0]
      .replace(/^www\./i, "");
  }
}

export function toPlainText(input: string): string {
  return stripHtml(input).replace(/\s+/g, " ").trim();
}

// A whole value that is only an amount or range and its period, as Google
// Jobs words pay: "20–25 an hour", "67K–89K a year". Text around it ("Process
// 25 an hour") does not qualify.
const AMOUNT = String.raw`[$€£¥₹₩]?\d[\d,]*(?:\.\d+)?\s*[kK]?`;
const WHOLE_PERIOD_PAY = new RegExp(
  String.raw`^${AMOUNT}(?:\s*(?:[-–—]|to)\s*${AMOUNT})?\s+(?:an?|per)\s+(?:hour|day|week|month|year)$`,
  "i",
);
// An ISO 4217 currency code before an amount ("PLN 10,000"), as structured
// ATS pay is formatted for currencies without a listed symbol. Only real
// codes count, so a reference like "REQ 12345" is not pay.
const ISO_CURRENCY_CODES = new Set(Intl.supportedValuesOf("currency"));
function hasIsoCodeAmount(text: string): boolean {
  for (const match of text.matchAll(/\b([A-Z]{3}) \d/g)) {
    if (ISO_CURRENCY_CODES.has(match[1])) return true;
  }
  return false;
}

// A whole value that is only an amount or range in any currency symbol, with
// an optional period and region label: "₱125,000–₱375,000 / month",
// "₪30,000 (Israel)". Text around it ("Application fee: ₱500") does not count.
const SYMBOL_AMOUNT = String.raw`(?:\p{Sc}\s?)?\d[\d,]*(?:\.\d+)?\s?[kKmM]?(?:\s?\p{Sc})?`;
const SYMBOL_PAY_VALUE = new RegExp(
  String.raw`^(?=[^]*\p{Sc})${SYMBOL_AMOUNT}(?:\s*(?:[-–—]|to)\s*${SYMBOL_AMOUNT})?` +
    String.raw`(?:\s*(?:\/\s*|per\s+|an?\s+)(?:hour|day|week|month|year|2 weeks))?` +
    String.raw`(?:\s*\([^()]{1,60}\))?$`,
  "iu",
);

export function looksLikeCompensation(text: string): boolean {
  return /[$€£¥₹₩]|(?:usd|cad|eur|gbp|aud|nzd|chf|sgd|hkd|jpy|inr|sek|nok|dkk|brl|mxn)\b|salary|compensation|pay range|\bote\b|equity\s+(?:range|grant|package|vesting|refresh)|per\s+(?:hour|year|annum)|\/(?:hour|yr|year|annum)|\b\d{2,3}k\b|\b\d{2,3}(?:,\d{3})?(?:\s*-\s*|\s+to\s+)\d{2,3}(?:,\d{3})?\b/i.test(
    text,
  ) || WHOLE_PERIOD_PAY.test(text.trim()) || hasIsoCodeAmount(text) ||
    SYMBOL_PAY_VALUE.test(text.trim());
}

export function sanitizeCompensationText(input: string): string {
  const text = toPlainText(input);
  if (!text) return "";
  if (!looksLikeCompensation(text)) return "";
  if (text.length > 120) return "";
  return text;
}

/** A numeric entity outside Unicode decodes to nothing instead of throwing,
 * so one malformed description cannot abandon the rest of a source. */
function safeCodePoint(code: number): string {
  return Number.isInteger(code) && code >= 0 && code <= 0x10ffff
    ? String.fromCodePoint(code)
    : "";
}

export function stripHtml(input: string): string {
  return String(input || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_, code: string) =>
      safeCodePoint(Number.parseInt(code, 10)),
    )
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) =>
      safeCodePoint(Number.parseInt(code, 16)),
    )
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
