/**
 * Where a URL the window meets may go (W3-S2, spec 3.5.3). Pure.
 *
 *   "app"      the app's own dashboard origin: the window may load it.
 *   "external" an ordinary web or mail link: the system browser opens it.
 *   "block"    anything else (file:, data:, javascript:, blob:, jobbored:,
 *              about:, unknown schemes, credentials, garbage): nothing opens.
 *
 * The comparison is on the parsed origin, never on a string prefix, so a
 * look-alike host (localhost.evil.test) or a userinfo trick
 * (localhost:8080@evil.test) is never the app.
 */

/**
 * @param {unknown} raw
 * @param {string} appOrigin e.g. "http://localhost:8080"
 * @returns {"app" | "external" | "block"}
 */
export function classifyUrl(raw, appOrigin) {
  if (typeof raw !== "string" || !raw || raw.length > 8_192) return "block";
  /** @type {URL} */
  let url;
  try {
    url = new URL(raw);
  } catch {
    return "block";
  }
  // A link carrying a user name or password is never followed: it is how
  // look-alike links hide their real host.
  if (url.username || url.password) return "block";
  if (url.protocol === "http:" && url.origin === appOrigin) return "app";
  if (url.protocol === "http:" || url.protocol === "https:") return url.hostname ? "external" : "block";
  if (url.protocol === "mailto:") return "external";
  return "block";
}

/**
 * The scheme alone, for logs: a blocked URL can carry tokens or personal
 * data, so only this part is ever written down.
 * @param {unknown} raw
 */
export function schemeOf(raw) {
  if (typeof raw !== "string") return "(none)";
  const match = /^([a-z][a-z0-9+.-]{0,31}):/i.exec(raw);
  return match ? `${match[1].toLowerCase()}:` : "(unparsable)";
}

/**
 * At most `max` openings per `windowMs`, so a broken page cannot spray
 * browser tabs. Refused attempts do not count.
 * @param {{ max?: number, windowMs?: number, now?: () => number }} [options]
 */
export function createRateLimit({ max = 5, windowMs = 10_000, now = Date.now } = {}) {
  /** @type {number[]} */
  const recent = [];
  return {
    tryTake() {
      const t = now();
      while (recent.length && t - recent[0] >= windowMs) recent.shift();
      if (recent.length >= max) return false;
      recent.push(t);
      return true;
    },
  };
}
