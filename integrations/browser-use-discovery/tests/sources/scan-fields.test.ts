// Discovery keeps salary, work mode and schedule data the sources already return.
import assert from "node:assert/strict";
import test from "node:test";

import type { WorkerRuntimeConfig } from "../../src/config.ts";
import {
  fetchAshbyJob,
  fetchGreenhouseJob,
  fetchLeverJob,
  formatCompensationRange,
} from "../../src/sources/ats-public-fetchers.ts";
import { collectSerpApiGoogleJobsListings } from "../../src/sources/serpapi-google-jobs.ts";
import { looksLikeCompensation, sanitizeCompensationText } from "../../src/browser/selectors/shared.ts";

function runtimeConfig(): WorkerRuntimeConfig {
  return { serpApiKey: "test-key" } as unknown as WorkerRuntimeConfig;
}

async function serpApiRawListings(jobs: unknown[]) {
  const result = await collectSerpApiGoogleJobsListings({
    profile: { targetRoles: ["Product Manager"], locations: [], remotePolicy: "" },
    runtimeConfig: runtimeConfig(),
    fetchImpl: (async () =>
      ({ ok: true, status: 200, json: async () => ({ jobs_results: jobs }) }) as Response),
  });
  return result.rawListings;
}

function serpJob(overrides: Record<string, unknown>) {
  return {
    title: "Product Manager",
    company_name: "Acme",
    location: "Chicago, IL",
    description: "Own the roadmap.",
    apply_options: [{ link: "https://boards.greenhouse.io/acme/jobs/1" }],
    ...overrides,
  };
}

test("SerpApi: salary, work-from-home and schedule type are kept", async () => {
  const [listing] = await serpApiRawListings([
    serpJob({
      detected_extensions: {
        posted_at: "2 days ago",
        salary: "  120K–150K a year ",
        work_from_home: true,
        schedule_type: "Full-time",
      },
    }),
  ]);
  assert.equal(listing.compensationText, "120K–150K a year");
  assert.equal(listing.remoteBucket, "remote");
  assert.deepEqual(listing.tags, ["Full-time"]);
  assert.equal(listing.descriptionText, "Own the roadmap.");
});

test("SerpApi: absent or empty extensions add nothing", async () => {
  const [listing] = await serpApiRawListings([
    serpJob({ detected_extensions: { salary: "   ", work_from_home: false, schedule_type: "" } }),
  ]);
  assert.equal("compensationText" in listing, false);
  assert.equal("remoteBucket" in listing, false);
  assert.equal("tags" in listing, false);
  const [bare] = await serpApiRawListings([serpJob({})]);
  assert.equal("compensationText" in bare, false);
});

test("formatCompensationRange formats currency, range and non-annual interval", () => {
  assert.equal(formatCompensationRange({ currency: "USD", min: 135000, max: 180000 }), "$135,000–$180,000");
  assert.equal(
    formatCompensationRange({ currency: "usd", min: 135000, max: 180000, interval: "per-year-salary" }),
    "$135,000–$180,000",
  );
  assert.equal(formatCompensationRange({ currency: "USD", min: 60, max: 75, interval: "per-hour-wage" }), "$60–$75 / hour");
  assert.equal(formatCompensationRange({ currency: "EUR", min: 90000, max: 90000 }), "€90,000");
  assert.equal(formatCompensationRange({ currency: "USD", max: 150000 }), "$150,000");
  // Conservative: no currency, no amounts, or an unreadable interval give nothing.
  assert.equal(formatCompensationRange({ min: 100000, max: 150000 }), "");
  assert.equal(formatCompensationRange({ currency: "USD" }), "");
  assert.equal(formatCompensationRange({ currency: "USD", min: 0, max: -5 }), "");
  assert.equal(formatCompensationRange({ currency: "USD", min: 5000, max: 9000, interval: "one-time" }), "");
});

function fetchCapturing(body: unknown) {
  const urls: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL) => {
    urls.push(String(input));
    return { ok: true, status: 200, json: async () => body } as Response;
  }) as typeof fetch;
  return { fetchImpl, urls };
}

test("Greenhouse: pay_input_ranges (cents) become compensationText", async () => {
  const { fetchImpl, urls } = fetchCapturing({
    title: "Senior Engineer",
    absolute_url: "https://boards.greenhouse.io/acme/jobs/1",
    content: "<p>Build things.</p>",
    pay_input_ranges: [{ min_cents: 13500000, max_cents: 18000000, currency_type: "USD", title: "US" }],
  });
  const result = await fetchGreenhouseJob({ slug: "acme", jobId: "1" }, { fetchImpl });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.rawListing.compensationText, "$135,000–$180,000");
  assert.match(urls[0], /\/jobs\/1\?pay_transparency=true$/);
});

test("Lever: salaryRange becomes compensationText", async () => {
  const { fetchImpl } = fetchCapturing({
    text: "Backend Engineer",
    hostedUrl: "https://jobs.lever.co/acme/abc",
    salaryRange: { currency: "USD", interval: "per-year-salary", min: 140000, max: 170000 },
  });
  const result = await fetchLeverJob({ slug: "acme", jobId: "abc" }, { fetchImpl });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.rawListing.compensationText, "$140,000–$170,000");
});

test("B4: Ashby reads the public board endpoint and finds the posting by id", async () => {
  const { fetchImpl, urls } = fetchCapturing({
    jobs: [
      { id: "other", title: "Other role", jobUrl: "https://jobs.ashbyhq.com/acme/other" },
      {
        id: "a1",
        title: "Designer",
        jobUrl: "https://jobs.ashbyhq.com/acme/a1",
        compensation: {
          scrapeableCompensationSalarySummary: "$120K - $150K",
          summaryComponents: [
            { compensationType: "EquityPercentage", minValue: 0.1, maxValue: 0.2 },
            { compensationType: "Salary", interval: "1 YEAR", currencyCode: "USD", minValue: 120000, maxValue: 150000 },
          ],
        },
      },
    ],
  });
  const result = await fetchAshbyJob({ slug: "acme", jobId: "a1" }, { fetchImpl });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.rawListing.title, "Designer");
  assert.equal(result.rawListing.compensationText, "$120,000–$150,000");
  assert.equal(urls[0], "https://api.ashbyhq.com/posting-api/job-board/acme?includeCompensation=true");
});

test("B4: Ashby matches a posting by its job URL, and reports not_found when it is absent", async () => {
  const byUrl = fetchCapturing({ jobs: [{ id: "uuid-x", title: "Designer", jobUrl: "https://jobs.ashbyhq.com/acme/a1" }] });
  const found = await fetchAshbyJob({ slug: "acme", jobId: "a1" }, { fetchImpl: byUrl.fetchImpl });
  assert.equal(found.ok, true);
  const missing = fetchCapturing({ jobs: [{ id: "other", title: "Other role" }] });
  const absent = await fetchAshbyJob({ slug: "acme", jobId: "a1" }, { fetchImpl: missing.fetchImpl });
  assert.equal(absent.ok, false);
  if (absent.ok) return;
  assert.equal(absent.reason, "not_found");
});

test("ATS: postings without pay data carry no compensationText", async () => {
  for (const [fetcher, body] of [
    [fetchGreenhouseJob, { title: "Engineer", content: "x" }],
    [fetchLeverJob, { text: "Engineer" }],
    [fetchAshbyJob, { jobs: [{ id: "1", title: "Engineer", compensation: { summaryComponents: [] } }] }],
  ] as const) {
    const { fetchImpl } = fetchCapturing(body);
    const result = await fetcher({ slug: "acme", jobId: "1" }, { fetchImpl });
    assert.equal(result.ok, true);
    if (!result.ok) continue;
    assert.equal("compensationText" in result.rawListing, false);
  }
});

test("B5: pay periods map exactly, including every two weeks", () => {
  const range = (interval: string) =>
    formatCompensationRange({ currency: "USD", min: 1800, max: 2200, interval });
  assert.equal(range("per-two-weeks-salary"), "$1,800–$2,200 / 2 weeks");
  assert.equal(range("biweekly"), "$1,800–$2,200 / 2 weeks");
  assert.equal(range("2 WEEK"), "$1,800–$2,200 / 2 weeks");
  assert.equal(range("per-week-salary"), "$1,800–$2,200 / week");
  assert.equal(range("per-month-salary"), "$1,800–$2,200 / month");
  assert.equal(range("1 MONTH"), "$1,800–$2,200 / month");
  assert.equal(range("per-day-wage"), "$1,800–$2,200 / day");
  assert.equal(range("1 YEAR"), "$1,800–$2,200");
  assert.equal(range("per-year-salary"), "$1,800–$2,200");
  assert.equal(range("every 3 weeks"), "", "an unknown period omits the pay");
});

test("B5: cents are kept when an amount has them", () => {
  assert.equal(
    formatCompensationRange({ currency: "USD", min: 20.05, max: 20.45, interval: "per-hour-wage" }),
    "$20.05–$20.45 / hour",
  );
  assert.equal(formatCompensationRange({ currency: "USD", min: 20, max: 20.5, interval: "1 HOUR" }), "$20.00–$20.50 / hour");
  assert.equal(formatCompensationRange({ currency: "USD", min: 20, max: 25, interval: "1 HOUR" }), "$20–$25 / hour");
});

test("B5: a non-USD range keeps its currency and survives lead normalization", async () => {
  const text = formatCompensationRange({ currency: "PLN", min: 10000, max: 12000, interval: "per-month-salary" });
  assert.equal(text, "PLN 10,000–PLN 12,000 / month");
  assert.equal(sanitizeCompensationText(text), text);
  assert.equal(formatCompensationRange({ currency: "EUR", min: 50000, max: 60000 }), "€50,000–€60,000");
  assert.equal(formatCompensationRange({ currency: "GBP", min: 50000, max: 60000 }), "£50,000–£60,000");
});

test("B5: several Greenhouse ranges keep the first, labelled, only when they share a currency", async () => {
  const fetchRanges = async (ranges: unknown[]) => {
    const { fetchImpl } = fetchCapturing({ title: "Engineer", pay_input_ranges: ranges });
    const result = await fetchGreenhouseJob({ slug: "acme", jobId: "1" }, { fetchImpl });
    assert.equal(result.ok, true);
    return result.ok ? result.rawListing.compensationText : undefined;
  };
  assert.equal(
    await fetchRanges([
      { min_cents: 13500000, max_cents: 18000000, currency_type: "USD", title: "US Zone A" },
      { min_cents: 12000000, max_cents: 16000000, currency_type: "USD", title: "US Zone B" },
    ]),
    "$135,000–$180,000 (US Zone A)",
  );
  assert.equal(
    await fetchRanges([
      { min_cents: 13500000, max_cents: 18000000, currency_type: "USD", title: "US" },
      { min_cents: 9000000, max_cents: 11000000, currency_type: "EUR", title: "EU" },
    ]),
    undefined,
    "mixed currencies are ambiguous",
  );
  assert.equal(
    await fetchRanges([
      { min_cents: 13500000, max_cents: 18000000, currency_type: "USD" },
      { min_cents: 12000000, max_cents: 16000000, currency_type: "USD" },
    ]),
    undefined,
    "unlabelled ranges are ambiguous",
  );
});

test("only a real ISO 4217 code before an amount reads as pay", () => {
  assert.ok(looksLikeCompensation("PLN 10,000–PLN 12,000 / month"));
  assert.ok(looksLikeCompensation("KWD 1,250.500"));
  assert.equal(looksLikeCompensation("REQ 12345"), false);
  assert.equal(looksLikeCompensation("Job ID ABC 123"), false);
});

test("three-decimal currencies keep three decimals when an amount has them", () => {
  assert.equal(
    formatCompensationRange({ currency: "KWD", min: 1250.5, max: 1500.25, interval: "per-month-salary" }),
    "KWD 1,250.500–KWD 1,500.250 / month",
  );
  assert.equal(formatCompensationRange({ currency: "BHD", min: 900, max: 1100 }), "BHD 900–BHD 1,100");
  assert.equal(formatCompensationRange({ currency: "JPY", min: 6000000, max: 8000000 }), "¥6,000,000–¥8,000,000");
});

test("#9: the relaxed pay wording accepts whole amounts or ranges only", () => {
  assert.ok(looksLikeCompensation("20–25 an hour"));
  assert.ok(looksLikeCompensation("67K–89K a year"));
  assert.ok(looksLikeCompensation("25 an hour"));
  assert.equal(looksLikeCompensation("Process 25 an hour"), false);
  assert.equal(looksLikeCompensation("Handle 20–25 an hour across queues"), false);
});

test("currencies with their own symbol survive the pay check; letter symbols show the ISO code", () => {
  for (const currency of ["PHP", "ILS", "VND", "NGN", "XAF", "XOF", "XPF", "XCG"]) {
    const text = formatCompensationRange({ currency, min: 125000, max: 375000, interval: "1 MONTH" });
    assert.ok(text, `${currency} formats`);
    assert.equal(sanitizeCompensationText(text), text, `${currency} survives normalization: ${text}`);
  }
  assert.equal(
    formatCompensationRange({ currency: "XAF", min: 1000, max: 2000, interval: "1 MONTH" }),
    "XAF 1,000–XAF 2,000 / month",
  );
  assert.equal(
    formatCompensationRange({ currency: "PHP", min: 125000, max: 375000, interval: "1 MONTH" }),
    "₱125,000–₱375,000 / month",
  );
  // A bare symbol with no amount is still not pay.
  assert.equal(looksLikeCompensation("Pricing in ₱ available on request"), false);
});

function ashbyMultiTier(summaryMin: number) {
  return {
    jobs: [
      {
        id: "a1",
        title: "Engineer",
        jobUrl: "https://jobs.ashbyhq.com/acme/a1",
        compensation: {
          scrapeableCompensationSalarySummary: "$140K - $180K",
          summaryComponents: [
            { compensationType: "Salary", interval: "1 YEAR", currencyCode: "USD", minValue: summaryMin, maxValue: 180000 },
          ],
          compensationTiers: [
            { title: "United States", components: [
              { compensationType: "Salary", interval: "1 YEAR", currencyCode: "USD", minValue: 140000, maxValue: 180000 },
            ] },
            { title: "Canada", components: [
              { compensationType: "Salary", interval: "1 YEAR", currencyCode: "CAD", minValue: 165000, maxValue: 225000 },
            ] },
          ],
        },
      },
    ],
  };
}

test("Ashby pay that differs by region and currency names the region it belongs to", async () => {
  const { fetchImpl } = fetchCapturing(ashbyMultiTier(140000));
  const result = await fetchAshbyJob({ slug: "acme", jobId: "a1" }, { fetchImpl });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.rawListing.compensationText, "$140,000–$180,000 (United States)");
});

test("Ashby multi-currency pay with no matching tier leaves Salary empty", async () => {
  const { fetchImpl } = fetchCapturing(ashbyMultiTier(150000));
  const result = await fetchAshbyJob({ slug: "acme", jobId: "a1" }, { fetchImpl });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.rawListing.compensationText || "", "");
});

test("a currency symbol inside other text is not pay; a whole symbol range is", () => {
  assert.equal(looksLikeCompensation("Application fee: ₱500"), false);
  assert.equal(sanitizeCompensationText("Application fee: ₱500"), "");
  assert.equal(looksLikeCompensation("₱125,000 / month"), true);
  assert.equal(looksLikeCompensation("₪30,000–₪40,000 (Israel)"), true);
});

test("Ashby tier must match the summary's pay period, or Salary stays empty", async () => {
  const body = ashbyMultiTier(140000);
  body.jobs[0].compensation.summaryComponents[0].interval = "1 MONTH";
  const { fetchImpl } = fetchCapturing(body);
  const result = await fetchAshbyJob({ slug: "acme", jobId: "a1" }, { fetchImpl });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.rawListing.compensationText || "", "");
});
