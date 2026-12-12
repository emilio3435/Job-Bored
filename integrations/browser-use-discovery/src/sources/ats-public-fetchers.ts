import type { AtsSourceId, RawListing } from "../contracts.ts";
import { ATS_SOURCE_IDS } from "../contracts.ts";
import type { AtsProviderRegistry } from "../browser/providers/types.ts";
import { toPlainText } from "../browser/selectors/shared.ts";
import { buildJobSummary } from "../normalize/job-summary.ts";
import { safeFetch } from "../net/safe-fetch.ts";

type FetchImpl = typeof globalThis.fetch;

export type FetchAtsJobFailureReason =
  | "not_found"
  | "http_error"
  | "parse_error"
  | "unsupported"
  | "unknown";

export type FetchAtsJobResult =
  | { ok: true; rawListing: RawListing }
  | {
      ok: false;
      reason: FetchAtsJobFailureReason;
      message: string;
      httpStatus?: number;
    };

export type RegisteredAtsSelection = {
  selected: AtsSourceId[];
  unknown: string[];
};

export function isRegisteredAtsSourceId(sourceId: string): sourceId is AtsSourceId {
  return (ATS_SOURCE_IDS as readonly string[]).includes(sourceId);
}

export function selectRegisteredAtsSources(
  requested: readonly string[],
  registry?: Pick<AtsProviderRegistry, "getProvider">,
): RegisteredAtsSelection {
  const selected: AtsSourceId[] = [];
  const unknown: string[] = [];
  const seen = new Set<string>();
  for (const raw of requested) {
    const sourceId = String(raw || "").trim();
    if (!sourceId || seen.has(sourceId)) continue;
    seen.add(sourceId);
    const registered = registry
      ? !!registry.getProvider(sourceId as AtsSourceId)
      : isRegisteredAtsSourceId(sourceId);
    if (registered && isRegisteredAtsSourceId(sourceId)) {
      selected.push(sourceId);
      continue;
    }
    unknown.push(sourceId);
  }
  return { selected, unknown };
}

export function hasRegisteredAtsExecutionLane(
  effectiveSources: readonly string[],
  registry?: Pick<AtsProviderRegistry, "getProvider">,
): boolean {
  return selectRegisteredAtsSources(effectiveSources, registry).selected.length > 0;
}

export async function fetchGreenhouseJob(
  input: { slug: string; jobId: string },
  deps: { fetchImpl?: typeof fetch } = {},
): Promise<FetchAtsJobResult> {
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const endpoint = `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(input.slug)}/jobs/${encodeURIComponent(input.jobId)}?pay_transparency=true`;
  const fetched = await fetchJson(endpoint, fetchImpl);
  if (!fetched.ok) return fetched;

  const body = fetched.body;
  const title = stringField(body, "title");
  if (!title) {
    return {
      ok: false,
      reason: "parse_error",
      message: "Greenhouse response missing title.",
    };
  }

  const applyUrl =
    stringField(body, "absolute_url") ||
    `https://boards.greenhouse.io/${encodeURIComponent(input.slug)}/jobs/${encodeURIComponent(input.jobId)}`;
  const locationObject = objectField(body, "location");
  const location = locationObject ? stringField(locationObject, "name") : "";
  const company =
    stringField(body, "company_name") ||
    stringField(body, "company") ||
    input.slug;
  const descriptionText =
    toPlainText(stringField(body, "content")) ||
    toPlainText(stringField(body, "description"));
  const summaryText = buildJobSummary(
    stringField(body, "content") || stringField(body, "description"),
    { company },
  );
  const compensationText = greenhouseCompensation(body);

  return {
    ok: true,
    rawListing: {
      sourceId: "greenhouse",
      sourceLabel: "Greenhouse",
      providerType: "greenhouse",
      sourceLane: "company_surface",
      title,
      company,
      location: location || undefined,
      url: applyUrl,
      canonicalUrl: applyUrl,
      finalUrl: applyUrl,
      descriptionText: descriptionText || undefined,
      ...(summaryText ? { summaryText } : {}),
      ...(compensationText ? { compensationText } : {}),
      externalJobId: String(input.jobId),
      tags: sanitizeTags([
        ...deriveTitleTags(title),
        ...collectNameFields(arrayObjectsField(body, "departments")),
      ]),
    },
  };
}

export async function fetchLeverJob(
  input: { slug: string; jobId: string },
  deps: { fetchImpl?: typeof fetch } = {},
): Promise<FetchAtsJobResult> {
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const endpoint = `https://api.lever.co/v0/postings/${encodeURIComponent(input.slug)}/${encodeURIComponent(input.jobId)}?mode=json`;
  const fetched = await fetchJson(endpoint, fetchImpl);
  if (!fetched.ok) return fetched;

  const body = fetched.body;
  const title = stringField(body, "text");
  if (!title) {
    return {
      ok: false,
      reason: "parse_error",
      message: "Lever response missing text/title.",
    };
  }
  const categories = objectField(body, "categories");
  const location = categories ? stringField(categories, "location") : "";
  const applyUrl =
    stringField(body, "hostedUrl") ||
    `https://jobs.lever.co/${encodeURIComponent(input.slug)}/${encodeURIComponent(input.jobId)}`;
  const company =
    stringField(body, "company") ||
    stringField(body, "organization") ||
    input.slug;
  const descriptionText =
    toPlainText(stringField(body, "descriptionPlain")) ||
    toPlainText(stringField(body, "description"));
  const compensationText = leverCompensation(body);
  const summaryText = buildJobSummary(
    stringField(body, "description") || stringField(body, "descriptionPlain"),
    { company },
  );

  return {
    ok: true,
    rawListing: {
      sourceId: "lever",
      sourceLabel: "Lever",
      providerType: "lever",
      sourceLane: "company_surface",
      title,
      company,
      location: location || undefined,
      url: applyUrl,
      canonicalUrl: applyUrl,
      finalUrl: applyUrl,
      descriptionText: descriptionText || undefined,
      ...(summaryText ? { summaryText } : {}),
      ...(compensationText ? { compensationText } : {}),
      externalJobId: String(input.jobId),
      tags: sanitizeTags([
        ...deriveTitleTags(title),
        stringField(categories || {}, "team"),
        stringField(categories || {}, "department"),
        stringField(categories || {}, "commitment"),
      ]),
    },
  };
}

export async function fetchAshbyJob(
  input: { slug: string; jobId: string },
  deps: { fetchImpl?: typeof fetch } = {},
): Promise<FetchAtsJobResult> {
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  // Ashby's public posting API serves a whole board (the per-posting path
  // answers 401); the posting is found in it by id or by its job URL.
  const endpoint = `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(input.slug)}?includeCompensation=true`;
  const fetched = await fetchJson(endpoint, fetchImpl);
  if (!fetched.ok) return fetched;

  const jobId = String(input.jobId);
  const body = arrayObjectsField(fetched.body, "jobs").find((job) =>
    stringField(job, "id") === jobId ||
    [stringField(job, "jobUrl"), stringField(job, "applyUrl")].some((url) =>
      url.replace(/\/application\/?$/, "").replace(/\/+$/, "").endsWith(`/${jobId}`)),
  );
  if (!body) {
    return {
      ok: false,
      reason: "not_found",
      message: `Ashby board ${input.slug} has no posting ${jobId}.`,
    };
  }
  const title = stringField(body, "title");
  if (!title) {
    return {
      ok: false,
      reason: "parse_error",
      message: "Ashby response missing title.",
    };
  }
  const applyUrl =
    stringField(body, "jobUrl") ||
    `https://jobs.ashbyhq.com/${encodeURIComponent(input.slug)}/${encodeURIComponent(input.jobId)}`;
  const locationValue = body.location;
  const location =
    typeof locationValue === "string"
      ? locationValue.trim()
      : locationValue &&
          typeof locationValue === "object" &&
          !Array.isArray(locationValue)
        ? stringField(locationValue as Record<string, unknown>, "name")
        : "";
  const company =
    stringField(body, "companyName") ||
    stringField(body, "organizationName") ||
    input.slug;
  const descriptionText =
    toPlainText(stringField(body, "descriptionPlain")) ||
    toPlainText(stringField(body, "description"));
  const compensationText = ashbyCompensation(body);
  const summaryText = buildJobSummary(
    stringField(body, "descriptionHtml") ||
      stringField(body, "description") ||
      stringField(body, "descriptionPlain"),
    { company },
  );

  return {
    ok: true,
    rawListing: {
      sourceId: "ashby",
      sourceLabel: "Ashby",
      providerType: "ashby",
      sourceLane: "company_surface",
      title,
      company,
      location: location || undefined,
      url: applyUrl,
      canonicalUrl: applyUrl,
      finalUrl: applyUrl,
      descriptionText: descriptionText || undefined,
      ...(summaryText ? { summaryText } : {}),
      ...(compensationText ? { compensationText } : {}),
      externalJobId: String(input.jobId),
      tags: sanitizeTags([
        ...deriveTitleTags(title),
        stringField(body, "department"),
        stringField(body, "team"),
        stringField(body, "employmentType"),
      ]),
    },
  };
}

async function fetchJson(
  endpoint: string,
  fetchImpl: FetchImpl,
): Promise<
  | { ok: true; body: Record<string, unknown> }
  | {
      ok: false;
      reason: "not_found" | "http_error" | "parse_error";
      message: string;
      httpStatus?: number;
    }
> {
  let response: Response;
  try {
    response = await safeFetch(
      endpoint,
      {
        method: "GET",
        headers: {
          Accept: "application/json",
        },
      },
      { fetchImpl },
    );
  } catch (error) {
    return {
      ok: false,
      reason: "http_error",
      message: error instanceof Error ? error.message : String(error),
    };
  }

  if (!response.ok) {
    if (response.status === 404) {
      return {
        ok: false,
        reason: "not_found",
        message: `HTTP ${response.status}`,
        httpStatus: response.status,
      };
    }
    return {
      ok: false,
      reason: "http_error",
      message: `HTTP ${response.status}`,
      httpStatus: response.status,
    };
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return {
      ok: false,
      reason: "parse_error",
      message: "Response body was not valid JSON.",
      httpStatus: response.status,
    };
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return {
      ok: false,
      reason: "parse_error",
      message: "Response body must be a JSON object.",
      httpStatus: response.status,
    };
  }
  return { ok: true, body: body as Record<string, unknown> };
}

// Pay periods as ATS APIs name them (Lever "per-year-salary", "per-hour-wage";
// Ashby "1 YEAR", "1 HOUR"), mapped exactly. A year carries no suffix.
const COMPENSATION_INTERVALS: Array<[RegExp, string]> = [
  [/^(?:per )?(?:(?:two|2) weeks?|bi ?weekly|fortnight|fortnightly)(?: salary| wage)?$/, " / 2 weeks"],
  [/^(?:per )?(?:1 )?(?:year|yr|annum|annual|annually|yearly)(?: salary| wage)?$/, ""],
  [/^(?:per )?(?:1 )?(?:month|monthly)(?: salary| wage)?$/, " / month"],
  [/^(?:per )?(?:1 )?(?:week|weekly)(?: salary| wage)?$/, " / week"],
  [/^(?:per )?(?:1 )?(?:day|daily)(?: salary| wage)?$/, " / day"],
  [/^(?:per )?(?:1 )?(?:hour|hr|hourly)(?: salary| wage)?$/, " / hour"],
];

function currencyMinorDigits(currency: string): number {
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency })
      .resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
}

function compensationAmount(value: number, currency: string, fractionDigits: number): string {
  const options = { minimumFractionDigits: fractionDigits, maximumFractionDigits: fractionDigits };
  try {
    const withSymbol = new Intl.NumberFormat("en-US", { style: "currency", currency, ...options })
      .format(value)
      .replace(/\u00a0/g, " ");
    // Letter "symbols" (FCFA, CFPF, Cg.) read as noise and fail the pay check;
    // the ISO code ("XAF 1,000") is both clearer and recognised.
    if (/\p{Sc}/u.test(withSymbol)) return withSymbol;
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      currencyDisplay: "code",
      ...options,
    })
      .format(value)
      .replace(/\u00a0/g, " ");
  } catch {
    // An unknown currency code still keeps its letters beside the number.
    return `${currency} ${value.toLocaleString("en-US", options)}`;
  }
}

/**
 * Format a structured pay range from an ATS posting, e.g. "$135,000–$180,000",
 * "$20.05–$20.45 / hour" or "PLN 10,000–PLN 12,000 / month". Returns "" unless a
 * currency and at least one positive amount are present, and "" for a stated
 * period it does not know (e.g. Lever "one-time"). Cents are kept when any
 * amount has them; a year carries no suffix.
 */
export function formatCompensationRange(input: {
  currency?: unknown;
  min?: unknown;
  max?: unknown;
  interval?: unknown;
}): string {
  const currency = typeof input.currency === "string" ? input.currency.trim().toUpperCase() : "";
  if (!/^[A-Z]{3}$/.test(currency)) return "";
  const amount = (value: unknown) =>
    typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
  const min = amount(input.min);
  const max = amount(input.max);
  if (min == null && max == null) return "";
  const low = min ?? max!;
  const high = max ?? min!;
  const intervalText = typeof input.interval === "string"
    ? input.interval.toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim()
    : "";
  let suffix = "";
  if (intervalText) {
    const known = COMPENSATION_INTERVALS.find(([pattern]) => pattern.test(intervalText));
    if (!known) return "";
    suffix = known[1];
  }
  // Minor units follow the currency (2 for USD, 3 for KWD/BHD/JOD/OMR/TND)
  // and are shown only when an amount has them.
  const minorDigits = currencyMinorDigits(currency);
  const scale = 10 ** minorDigits;
  const hasMinor = [low, high].some((value) => Math.round(value * scale) % scale !== 0);
  const digits = hasMinor ? minorDigits : 0;
  const range =
    low === high || high < low
      ? compensationAmount(low, currency, digits)
      : `${compensationAmount(low, currency, digits)}–${compensationAmount(high, currency, digits)}`;
  return `${range}${suffix}`;
}

/**
 * The pay period a Greenhouse range names in its title or blurb ("Hourly Pay
 * Range", "Annual Salary"), as an interval formatCompensationRange reads.
 * "" when neither names one.
 */
export function greenhousePayPeriod(text: string): string {
  const value = String(text || "").toLowerCase();
  if (/\bbi-?weekly\b|\bevery (?:two|2) weeks\b/.test(value)) return "biweekly";
  if (/\bhourly\b|\bper hour\b|\bhour\b|\/\s*(?:hr|hour)\b/.test(value)) return "hour";
  if (/\bdaily\b|\bper day\b/.test(value)) return "day";
  if (/\bweekly\b|\bper week\b/.test(value)) return "week";
  if (/\bmonthly\b|\bper month\b/.test(value)) return "month";
  if (/\bannual(?:ly)?\b|\byearly\b|\bsalary\b|\bper (?:year|annum)\b/.test(value)) return "year";
  return "";
}

/**
 * Greenhouse `pay_input_ranges` (returned with ?pay_transparency=true);
 * amounts are in cents and the pay period lives only in the range's title or
 * blurb. A range with no named period whose top is under 1,000 is not a
 * salary we can label, so it is left out rather than shown as annual. One
 * range is shown as is. Several ranges (e.g. per location) keep the first,
 * labelled with its title, only when they all share one currency and period;
 * otherwise the pay is ambiguous and nothing is shown.
 */
function greenhouseCompensation(body: Record<string, unknown>): string {
  const cents = (value: unknown) => (typeof value === "number" ? value / 100 : undefined);
  let ranges = arrayObjectsField(body, "pay_input_ranges")
    .map((range) => {
      const title = stringField(range, "title").replace(/\s+/g, " ");
      const period = greenhousePayPeriod(`${title} ${toPlainText(stringField(range, "blurb"))}`);
      const amounts = [cents(range.min_cents), cents(range.max_cents)]
        .filter((value): value is number => typeof value === "number" && value > 0);
      const unlabelledSmall = !period && amounts.length > 0 && Math.max(...amounts) < 1000;
      return {
        currency: stringField(range, "currency_type").toUpperCase(),
        title,
        period,
        unlabelledSmall,
        text: unlabelledSmall
          ? ""
          : formatCompensationRange({
              currency: range.currency_type,
              min: cents(range.min_cents),
              max: cents(range.max_cents),
              interval: period || undefined,
            }),
      };
    });
  if (ranges.some((range) => range.unlabelledSmall)) return "";
  ranges = ranges.filter((range) => range.text);
  if (!ranges.length) return "";
  if (ranges.length === 1) return ranges[0].text;
  const [first] = ranges;
  if (
    !first.title ||
    ranges.some((range) => range.currency !== first.currency || range.period !== first.period)
  ) return "";
  const title = first.title.length > 40 ? `${first.title.slice(0, 39).trimEnd()}…` : first.title;
  return `${first.text} (${title})`;
}

/** Lever `salaryRange` ({ currency, interval, min, max }). */
function leverCompensation(body: Record<string, unknown>): string {
  const range = objectField(body, "salaryRange");
  if (!range) return "";
  return formatCompensationRange({
    currency: range.currency,
    min: range.min,
    max: range.max,
    interval: range.interval,
  });
}

/** Ashby `compensation` (returned with ?includeCompensation=true). */
function ashbyCompensation(body: Record<string, unknown>): string {
  const compensation = objectField(body, "compensation");
  if (!compensation) return "";
  // Salary per tier (e.g. "United States" in USD, "Canada" in CAD).
  const tierSalaries = arrayObjectsField(compensation, "compensationTiers").flatMap((tier) =>
    arrayObjectsField(tier, "components")
      .filter((component) => /salary/i.test(stringField(component, "compensationType")))
      .map((component) => ({ title: stringField(tier, "title"), component })),
  );
  const tierCurrencies = new Set(
    tierSalaries.map(({ component }) => stringField(component, "currencyCode").toUpperCase()),
  );
  const multiCurrency = tierCurrencies.size > 1;
  for (const component of arrayObjectsField(compensation, "summaryComponents")) {
    if (!/salary/i.test(stringField(component, "compensationType"))) continue;
    const text = formatCompensationRange({
      currency: component.currencyCode,
      min: component.minValue,
      max: component.maxValue,
      interval: component.interval,
    });
    if (!text) continue;
    if (!multiCurrency) return text;
    // Pay differs by region and currency: say which region this range is,
    // or leave Salary empty rather than present one region's pay as the job's.
    const match = tierSalaries.find(
      ({ component: tier }) =>
        stringField(tier, "currencyCode").toUpperCase() ===
          stringField(component, "currencyCode").toUpperCase() &&
        tier.minValue === component.minValue &&
        tier.maxValue === component.maxValue &&
        formatCompensationRange({
          currency: tier.currencyCode,
          min: tier.minValue,
          max: tier.maxValue,
          interval: tier.interval,
        }) === text,
    );
    return match && match.title ? `${text} (${match.title})` : "";
  }
  // The scraped summary names one currency only; with several it misleads.
  return multiCurrency ? "" : stringField(compensation, "scrapeableCompensationSalarySummary");
}

function stringField(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  return typeof value === "string" ? value.trim() : "";
}

function objectField(
  record: Record<string, unknown>,
  key: string,
): Record<string, unknown> | null {
  const value = record[key];
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function arrayObjectsField(
  record: Record<string, unknown>,
  key: string,
): Record<string, unknown>[] {
  const value = record[key];
  if (!Array.isArray(value)) return [];
  return value.filter(
    (entry): entry is Record<string, unknown> =>
      !!entry && typeof entry === "object" && !Array.isArray(entry),
  );
}

function collectNameFields(entries: Record<string, unknown>[]): string[] {
  return entries
    .map((entry) => stringField(entry, "name"))
    .filter(Boolean);
}

function deriveTitleTags(title: string): string[] {
  const clean = title.trim();
  if (!clean) return [];
  const tags: string[] = [];
  const commaParts = clean.split(",").map((part) => part.trim()).filter(Boolean);
  if (commaParts.length > 1) {
    tags.push(commaParts.slice(1).join(", "));
  }
  const seniority = clean.match(
    /\b(Intern|Junior|Associate|Senior|Staff|Principal|Lead|Director|Head|VP|Vice President)\b/i,
  )?.[0];
  if (seniority) tags.push(seniority);
  return tags;
}

function sanitizeTags(tags: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tag of tags) {
    const value = String(tag || "").replace(/\s+/g, " ").trim();
    const key = value.toLowerCase();
    if (!value || seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out;
}
