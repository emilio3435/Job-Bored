// @ts-check
/**
 * listing-prefilter.mjs — the one deterministic hard-constraint gate.
 *
 * Discovery (integrations/browser-use-discovery profile-aware-scorer.ts and
 * lead-normalizer.ts) and rescore (server/profile-rescore-worker.mjs) both
 * import this module, so the same job gets the same decision on either path.
 * The two used to be hand-mirrored copies that drifted (HOLES R2, R9, R10);
 * tests/holes-keep-prefilter-parity.test.mjs runs one fixture through all
 * three entry points.
 */

/** @typedef {"remote" | "hybrid" | "onsite" | "unknown"} RemoteBucket */

/** @param {string} code @param {number} radix */
function decodeNumericEntity(code, radix) {
  try {
    const point = Number.parseInt(code, radix);
    return Number.isInteger(point) && point >= 0 && point <= 0x10ffff
      ? String.fromCodePoint(point)
      : " ";
  } catch {
    return " ";
  }
}

/** @param {string} input */
function stripHtml(input) {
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
    .replace(/&#(\d+);/g, (_, code) => decodeNumericEntity(code, 10))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => decodeNumericEntity(code, 16))
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** @param {string} input */
function normalizeWhitespace(input) {
  return String(input || "")
    .replace(/\s+/g, " ")
    .trim();
}

/** @param {string} value */
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export const REMOTE_LOCATION_PATTERN = /\b(remote|remote-first|distributed|work from home|wfh|anywhere)\b/i;
export const HYBRID_LOCATION_PATTERN = /\bhybrid\b/i;
export const ONSITE_LOCATION_PATTERN = /\b(on[\s-]?site|in[\s-]?office|office-based)\b/i;

/** @param {string} input */
export function normalizeLocationText(input) {
  return normalizeWhitespace(input)
    .toLowerCase()
    .replace(/\bu\.?s\.?(?:a\.?)?(?![a-z0-9])/g, "united states")
    .replace(/\bu\.?k\.?\b/g, "united kingdom")
    .replace(/\bnyc\b/g, "new york")
    .replace(/[|/]+/g, " ");
}

// D4: a location mismatch is a rejection only when both countries resolve.
// Country-code collisions alone (CA, IN, DE) supply no country evidence;
// a City, ST position or full state name supplies US evidence before countries.
const US_STATE_CODE_PATTERN = /\b(?:al|ak|az|ar|co|ct|fl|ga|hi|ia|id|il|ks|ky|la|ma|md|me|mi|mn|mo|ms|mt|nc|nd|ne|nh|nj|nm|nv|ny|oh|ok|or|pa|ri|sc|sd|tn|tx|ut|va|vt|wa|wi|wv|wy|dc)\b/i;
const US_STATE_NAME_PATTERN = /\b(?:alabama|alaska|arizona|arkansas|california|colorado|connecticut|delaware|florida|georgia|hawaii|idaho|illinois|indiana|iowa|kansas|kentucky|louisiana|maine|maryland|massachusetts|michigan|minnesota|mississippi|missouri|montana|nebraska|nevada|new hampshire|new jersey|new mexico|new york|north carolina|north dakota|ohio|oklahoma|oregon|pennsylvania|rhode island|south carolina|south dakota|tennessee|texas|utah|vermont|virginia|washington|west virginia|wisconsin|wyoming|district of columbia)\b/i;
const US_CITY_STATE_PATTERN = /\b[a-z][a-z .'-]*,\s*(?:al|ak|az|ar|ca|co|ct|de|fl|ga|hi|ia|id|il|in|ks|ky|la|ma|md|me|mi|mn|mo|ms|mt|nc|nd|ne|nh|nj|nm|nv|ny|oh|ok|or|pa|ri|sc|sd|tn|tx|ut|va|vt|wa|wi|wv|wy|dc)\b/i;
const COUNTRY_NAMES = [
  "united states", "united kingdom", "india", "germany", "canada", "france",
  "australia", "japan", "kenya", "china", "singapore", "mexico", "brazil",
  "netherlands", "spain", "italy", "ireland", "south africa",
];
const COUNTRY_CITY_HINTS = new Map([
  ["united states", /\b(?:austin|denver|new york|little rock|seattle|san francisco|chicago|boston|los angeles|dallas|fort worth)\b/i],
  ["india", /\b(?:bangalore|bengaluru|mumbai|hyderabad)\b/i],
  ["germany", /\b(?:berlin|munich|hamburg)\b/i],
  ["canada", /\b(?:toronto|ottawa)\b/i],
  ["france", /\b(?:paris|lyon)\b/i],
  ["georgia", /\btbilisi\b/i],
]);

/** @param {string} location */
function locationComponents(location) {
  return location.split(/[,/|]/).map((part) =>
    normalizeLocationText(part.trim().replace(/^u\.?k\.?$/i, "united kingdom")),
  );
}

/** @param {string} location @returns {string | undefined} */
function resolveLocationCountry(location) {
  // Separate place components and conflicting evidence stay eligible. Work
  // mode labels alone do not turn a single location into multiple locations.
  if (/\b(?:or|and)\b/i.test(location)) return undefined;
  const components = location.split(/[;/|]+/)
    .filter((part) => part.trim() && normalizeRemoteBucket(part) === "unknown");
  if (components.length > 1) return undefined;
  const normalized = normalizeLocationText(location);
  const countries = new Set();
  if (US_STATE_NAME_PATTERN.test(location) || US_CITY_STATE_PATTERN.test(location) || US_STATE_CODE_PATTERN.test(location)) {
    countries.add("united states");
  }
  const countryComponents = locationComponents(location);
  for (const name of COUNTRY_NAMES) {
    if (countryComponents.includes(name)) countries.add(name);
  }
  for (const [country, cities] of COUNTRY_CITY_HINTS) {
    const remainder = normalized.replace(cities, "").replace(country, "")
      .replace(/\b[a-z]{2}\b|\d+|[\s,.-]+/g, "");
    if (cities.test(normalized) && !remainder) countries.add(country);
  }
  return countries.size === 1 ? [...countries][0] : undefined;
}

/** @param {string} location @param {string[]} acceptable */
function clearlyOutsideLocations(location, acceptable) {
  const components = locationComponents(location)
    .filter((part) => part && normalizeRemoteBucket(part) === "unknown");
  // A country in city position with an unresolved region (Italy, Tex.) stays
  // eligible. Only an entire country component can authorize the veto.
  if (!COUNTRY_NAMES.includes(components.at(-1) || "")) return false;
  const normalized = normalizeLocationText(location);
  if (acceptable.some((entry) => matchesPhrase(normalized, normalizeLocationText(entry)))) return false;
  const country = resolveLocationCountry(location);
  return Boolean(country) && acceptable.every((entry) => {
    const allowedCountry = resolveLocationCountry(entry);
    return Boolean(allowedCountry) && allowedCountry !== country;
  });
}

/**
 * @param {string | undefined} input
 * @returns {RemoteBucket}
 */
export function normalizeRemoteBucket(input) {
  const normalized = normalizeWhitespace(String(input || "")).toLowerCase();
  if (normalized === "remote") return "remote";
  if (normalized === "hybrid") return "hybrid";
  if (normalized === "onsite" || normalized === "on-site" || normalized === "on site") {
    return "onsite";
  }
  return "unknown";
}

/**
 * An explicit bucket (a source flag, or the Sheet's Work Mode cell) wins;
 * otherwise the location, description, fit assessment and title are read
 * together, remote before hybrid before onsite. No signal is "unknown".
 * @param {{ remoteBucket?: string, location?: string, descriptionText?: string, fitAssessment?: string, title?: string }} input
 * @returns {RemoteBucket}
 */
export function inferRemoteBucket(input) {
  const explicit = normalizeRemoteBucket(input.remoteBucket);
  if (explicit !== "unknown") return explicit;

  const haystack = remoteHaystack(input);
  if (!haystack) return "unknown";
  const unnegated = stripDeniedRemoteSignals(haystack);
  if (REMOTE_LOCATION_PATTERN.test(unnegated)) return "remote";
  if (HYBRID_LOCATION_PATTERN.test(unnegated)) return "hybrid";
  if (ONSITE_LOCATION_PATTERN.test(unnegated)) return "onsite";
  return "unknown";
}

/**
 * True when the listing mentions remote work only to deny it ("This is not a
 * remote position"). inferRemoteBucket reports such a listing as "unknown";
 * remote-only gates use this to reject it rather than flag it "remote not
 * stated" (Stage 2c).
 * @param {{ remoteBucket?: string, location?: string, descriptionText?: string, fitAssessment?: string, title?: string }} input
 */
export function deniesRemote(input) {
  if (normalizeRemoteBucket(input.remoteBucket) !== "unknown") return false;
  // "work-from-home" and "work from home" read the same here (r2 B4).
  const haystack = remoteHaystack(input).replace(/(?<=[a-z])-(?=[a-z])/g, " ");
  if (!haystack) return false;
  if (REMOTE_LOCATION_PATTERN.test(haystack)) {
    return !REMOTE_LOCATION_PATTERN.test(stripDeniedRemoteSignals(haystack));
  }
  // Wording the bucket patterns do not read as remote at all: a listing
  // with no positive remote signal that mentions remote work in a negated
  // sentence ("Telecommuting is prohibited", "does not provide the option
  // to work remotely") denies it (Sol r3/r1/r2 B4). Mirrored in leads-core.js.
  return deniesRemoteInSentences(haystack);
}

const REMOTE_WORD_PATTERN =
  /\b(?:remote|remotely|telecommut\w*|telework\w*|work(?:ing)? from home|wfh)\b/i;
const NEGATION_PATTERN =
  /\b(?:no|not|never|cannot|non|without|unable|prohibited|forbidden|disallowed|unavailable|ineligible)\b|n['’]t\b/i;

/**
 * True when some sentence mentions remote work and also negates something.
 * Callers use it only for a listing with no positive remote signal.
 * @param {string} text
 */
export function deniesRemoteInSentences(text) {
  return String(text || "")
    .replace(/(?<=[a-z])-(?=[a-z])/gi, " ")
    .split(/[.!?;\n\r\u2022]+/)
    .some((sentence) => REMOTE_WORD_PATTERN.test(sentence) && NEGATION_PATTERN.test(sentence));
}

/** @param {{ location?: string, descriptionText?: string, fitAssessment?: string, title?: string }} input */
function remoteHaystack(input) {
  return normalizeLocationText(
    [input.location, input.descriptionText, input.fitAssessment, input.title]
      .map((value) => stripHtml(value || ""))
      .filter(Boolean)
      .join(" "),
  );
}

/**
 * Remove denied remote signals without hiding a separate positive remote clause.
 * @param {string} haystack
 */
function stripDeniedRemoteSignals(haystack) {
  const remoteSignal = REMOTE_LOCATION_PATTERN.source;
  return haystack
    .replace(new RegExp(`\\b(?:no|not(?!\\s+only\\b)|never|without|cannot|\\w+n['’]t|non)(?:\\s+(?:eligible\\s+for|(?:currently\\s+)?be|offer)|\\s*(?:…|\\.{3}))?(?:\\s+(?:a|an))?(?:\\s+fully)?[\\s-]+${remoteSignal}`, "gi"), " ")
    .replace(new RegExp(`${remoteSignal}(?:\\s+(?:work|working|position|role))?\\s+(?:(?:is|are)\\s+(?:not|never)|(?:is|are)n['’]t)\\s+(?:available|offered|allowed|an?\\s+option)\\b`, "gi"), " ");
}

/**
 * Whole-word, case-insensitive phrase match: "intern" finds "Intern" but not
 * "International", "ny" finds "New York, NY" but not "Germany". `suffix` is a
 * regex fragment allowed straight after the phrase.
 * @param {string} text
 * @param {string} phrase
 * @param {string} [suffix]
 */
export function matchesPhrase(text, phrase, suffix = "") {
  const needle = normalizeWhitespace(phrase).toLowerCase();
  if (!needle) return false;
  const body = escapeRegExp(needle).replace(/\s+/g, "\\s+");
  return new RegExp(`(?<![a-z0-9])${body}${suffix}(?![a-z0-9])`, "i").test(String(text || ""));
}

// A skip phrase also covers its plural and "-ship" form: "intern" skips
// "Interns" and "Internship", never "International".
const SKIP_TITLE_SUFFIX = "(?:s|es|ships?)?";

const PAY_PERIOD_TO_ANNUAL = new Map([
  ["hour", 2080],
  ["hr", 2080],
  ["day", 260],
  ["week", 52],
  ["wk", 52],
  ["month", 12],
  ["mo", 12],
  ["year", 1],
  ["yr", 1],
  ["annum", 1],
]);

// "<amount>[k][ - <amount>[k]] [/|per|a|an <period>]". A period counts only
// when it is attached to the amount, so "40 hours per week" is not pay.
const PAY_AMOUNT_PATTERN =
  /(\d[\d,]*(?:\.\d+)?)\s*(k)?(?:\s*(?:-|–|—|to)\s*(\d[\d,]*(?:\.\d+)?)\s*(k)?)?(?:\s*(?:\/|\bper\b|\ban?\b)\s*(hour|hr|day|week|wk|month|mo|year|yr|annum)\b)?/g;

/**
 * The highest published pay, as annual dollars. Handles "$150k", "$150,000",
 * "150-180k", hourly, daily, weekly and monthly rates ("$45/hr", "$2,500 per
 * week"). A 401(k) or 403(b) plan is not pay. Bare numbers under 1,000 with no
 * "k" and no pay period are ignored (hours, years). Null when nothing parses.
 * @param {string} text
 * @returns {number | null}
 */
export function parseSalaryMax(text) {
  const cleaned = String(text || "")
    .replace(/\$/g, "")
    .toLowerCase()
    .replace(/\b40[13]\s*\(?\s*[kb]\s*\)?/g, " ");
  if (!cleaned.trim()) return null;

  /** @type {number[]} */
  const values = [];
  for (const match of cleaned.matchAll(PAY_AMOUNT_PATTERN)) {
    const [, low, lowK, high, highK, period] = match;
    const perYear = (period && PAY_PERIOD_TO_ANNUAL.get(period)) || 0;
    // "150-180k" carries the k on the high end only.
    const amounts = [
      { raw: low, k: Boolean(lowK || (high && highK)) },
      ...(high ? [{ raw: high, k: Boolean(highK) }] : []),
    ];
    for (const { raw, k } of amounts) {
      const parsed = Number.parseFloat(raw.replace(/,/g, ""));
      if (!Number.isFinite(parsed) || parsed <= 0) continue;
      const amount = k ? parsed * 1000 : parsed;
      if (perYear) {
        values.push(Math.round(amount * perYear));
      } else if (k || amount >= 1000) {
        values.push(amount);
      }
    }
  }
  return values.length ? Math.max(...values) : null;
}

const SPONSORSHIP_DENY_PHRASES = [
  "no sponsorship",
  "us citizens only",
  "must be authorized to work in the us without sponsorship",
  "no visa sponsorship",
];

/**
 * @typedef {object} PreFilterListing
 * @property {string} [title]
 * @property {string} [location]
 * @property {string} [remoteBucket]
 * @property {string} [descriptionText]
 * @property {string} [compensationText]
 */

/**
 * Loosely typed: rescore reads these straight from a stored profile.
 * @typedef {object} PreFilterHardConstraints
 * @property {unknown} [salaryFloor]
 * @property {unknown} [salaryRequired]
 * @property {unknown} [workMode]
 * @property {unknown[]} [acceptableLocations]
 * @property {unknown} [workAuth]
 * @property {unknown[]} [skipTitles]
 */

/**
 * A pass that the profile wants marked: `remote_not_stated` when a
 * remote_only profile keeps a listing that does not say whether it is remote.
 * @typedef {"remote_not_stated"} PreFilterFlag
 */

/**
 * @typedef {{ pass: true, flags?: PreFilterFlag[] } | {
 *   pass: false,
 *   reason: "skip_title_match" | "work_mode_mismatch" | "location_outside_acceptable" | "work_auth_mismatch" | "salary_below_floor" | "salary_missing_but_required",
 *   detail: string,
 *   matchedPhrase?: string,
 *   remoteBucket?: string,
 * }} PreFilterResult
 */

/**
 * Apply hardConstraints to a listing, cheapest checks first. Returns the
 * first violation; never aggregates.
 * @param {PreFilterListing} rawListing
 * @param {{ hardConstraints?: PreFilterHardConstraints }} profile
 * @returns {PreFilterResult}
 */
export function runPreFilter(rawListing, profile) {
  const hc = (profile && profile.hardConstraints) || {};

  // 1. skipTitles, as whole words.
  const title = String(rawListing.title || "");
  for (const phrase of hc.skipTitles || []) {
    const needle = String(phrase || "").trim();
    if (needle && matchesPhrase(title, needle, SKIP_TITLE_SUFFIX)) {
      return {
        pass: false,
        reason: "skip_title_match",
        detail: `Title contains skip phrase "${phrase}".`,
        matchedPhrase: needle,
      };
    }
  }

  // 2. remote_only rejects a listing that says it is hybrid or on-site. A
  //    listing that does not say ("unknown") is kept and flagged
  //    `remote_not_stated` (Stage 2c, owner decision 2026-12-10) instead of
  //    dropped; ranking puts flagged leads after confirmed-remote ones.
  /** @type {PreFilterFlag[]} */
  const flags = [];
  const remoteBucket = inferRemoteBucket(rawListing);
  if (hc.workMode === "remote_only") {
    if (remoteBucket === "unknown" && !deniesRemote(rawListing)) {
      flags.push("remote_not_stated");
    } else if (remoteBucket !== "remote") {
      return {
        pass: false,
        reason: "work_mode_mismatch",
        detail: `Profile requires remote_only; listing remoteBucket=${remoteBucket}.`,
        remoteBucket,
      };
    }
  }

  // 3. Location constrains non-remote roles; remote roles remain eligible.
  //    D4 keeps uncertain locations for scoring; only clear outsiders fail.
  if (remoteBucket !== "remote" && (hc.workMode === "hybrid_ok" || hc.workMode === "onsite_ok")) {
    const acceptable = (hc.acceptableLocations || [])
      .map((entry) => String(entry || "").trim().toLowerCase())
      .filter(Boolean);
    if (acceptable.length > 0) {
      const location = String(rawListing.location || "");
      if (clearlyOutsideLocations(location, acceptable)) {
        return {
          pass: false,
          reason: "location_outside_acceptable",
          detail: `Location "${rawListing.location || ""}" outside acceptableLocations [${acceptable.join(", ")}].`,
        };
      }
    }
  }

  // 4. needs_sponsorship and the description says there is none.
  if (hc.workAuth === "needs_sponsorship") {
    const descLower = String(rawListing.descriptionText || "").toLowerCase();
    for (const phrase of SPONSORSHIP_DENY_PHRASES) {
      if (descLower.includes(phrase)) {
        return {
          pass: false,
          reason: "work_auth_mismatch",
          detail: `Listing description signals "${phrase}".`,
        };
      }
    }
  }

  // 5. salaryRequired owns only the missing-salary rejection. A published
  //    salary below salaryFloor rejects independently of that checkbox.
  const parsedMax = parseSalaryMax(rawListing.compensationText || "");
  if (parsedMax === null) {
    if (hc.salaryRequired) {
      return {
        pass: false,
        reason: "salary_missing_but_required",
        detail: "Profile requires published salary; listing has none.",
      };
    }
  } else if (typeof hc.salaryFloor === "number" && parsedMax < hc.salaryFloor) {
    return {
      pass: false,
      reason: "salary_below_floor",
      detail: `Parsed salary ${parsedMax} below floor ${hc.salaryFloor}.`,
    };
  }

  return flags.length > 0 ? { pass: true, flags } : { pass: true };
}
