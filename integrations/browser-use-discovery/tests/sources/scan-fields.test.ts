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

test("Ashby: the salary summary component becomes compensationText", async () => {
  const { fetchImpl, urls } = fetchCapturing({
    title: "Designer",
    jobUrl: "https://jobs.ashbyhq.com/acme/a1",
    compensation: {
      scrapeableCompensationSalarySummary: "$120K - $150K",
      summaryComponents: [
        { compensationType: "EquityPercentage", minValue: 0.1, maxValue: 0.2 },
        { compensationType: "Salary", interval: "1 YEAR", currencyCode: "USD", minValue: 120000, maxValue: 150000 },
      ],
    },
  });
  const result = await fetchAshbyJob({ slug: "acme", jobId: "a1" }, { fetchImpl });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.rawListing.compensationText, "$120,000–$150,000");
  assert.match(urls[0], /\/a1\?includeCompensation=true$/);
});

test("ATS: postings without pay data carry no compensationText", async () => {
  for (const [fetcher, body] of [
    [fetchGreenhouseJob, { title: "Engineer", content: "x" }],
    [fetchLeverJob, { text: "Engineer" }],
    [fetchAshbyJob, { title: "Engineer", compensation: { summaryComponents: [] } }],
  ] as const) {
    const { fetchImpl } = fetchCapturing(body);
    const result = await fetcher({ slug: "acme", jobId: "1" }, { fetchImpl });
    assert.equal(result.ok, true);
    if (!result.ok) continue;
    assert.equal("compensationText" in result.rawListing, false);
  }
});
