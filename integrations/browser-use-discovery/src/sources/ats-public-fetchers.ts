import type { AtsSourceId, RawListing } from "../contracts.ts";
import { ATS_SOURCE_IDS } from "../contracts.ts";
import type { AtsProviderRegistry } from "../browser/providers/types.ts";
import { toPlainText } from "../browser/selectors/shared.ts";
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
  const endpoint = `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(input.slug)}/${encodeURIComponent(input.jobId)}?includeCompensation=true`;
  const fetched = await fetchJson(endpoint, fetchImpl);
  if (!fetched.ok) return fetched;

  const body = fetched.body;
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

const COMPENSATION_INTERVAL_LABELS: Array<[RegExp, string]> = [
  [/hour/i, "hour"],
  [/day/i, "day"],
  [/week/i, "week"],
  [/month/i, "month"],
  [/year|annual|annum/i, "year"],
];

function compensationAmount(value: number, currency: string): string {
  const whole = Math.round(value);
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      maximumFractionDigits: 0,
    }).format(whole);
  } catch {
    // An unknown currency code still keeps its letters beside the number.
    return `${currency} ${whole.toLocaleString("en-US")}`;
  }
}

/**
 * Format a structured pay range from an ATS posting, e.g. "$135,000–$180,000"
 * or "$60–$75 / hour". Returns "" unless a currency and at least one positive
 * amount are present. A stated interval must be recognised; "/ hour" etc. is
 * appended for anything but a year.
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
  const range =
    Math.round(low) === Math.round(high) || high < low
      ? compensationAmount(low, currency)
      : `${compensationAmount(low, currency)}–${compensationAmount(high, currency)}`;
  const intervalText = typeof input.interval === "string" ? input.interval : "";
  const label = COMPENSATION_INTERVAL_LABELS.find(([pattern]) => pattern.test(intervalText))?.[1];
  // A stated period we cannot read (e.g. Lever "one-time") is not a pay range.
  if (intervalText.trim() && !label) return "";
  // Salaried ranges read as annual by default; only other periods are named.
  return label && label !== "year" ? `${range} / ${label}` : range;
}

/** Greenhouse `pay_input_ranges` (returned with ?pay_transparency=true); amounts are in cents. */
function greenhouseCompensation(body: Record<string, unknown>): string {
  for (const range of arrayObjectsField(body, "pay_input_ranges")) {
    const cents = (value: unknown) => (typeof value === "number" ? value / 100 : undefined);
    const text = formatCompensationRange({
      currency: range.currency_type,
      min: cents(range.min_cents),
      max: cents(range.max_cents),
    });
    if (text) return text;
  }
  return "";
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
  for (const component of arrayObjectsField(compensation, "summaryComponents")) {
    if (!/salary/i.test(stringField(component, "compensationType"))) continue;
    const text = formatCompensationRange({
      currency: component.currencyCode,
      min: component.minValue,
      max: component.maxValue,
      interval: component.interval,
    });
    if (text) return text;
  }
  return stringField(compensation, "scrapeableCompensationSalarySummary");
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
