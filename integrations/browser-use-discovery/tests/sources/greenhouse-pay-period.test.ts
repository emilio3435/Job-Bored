// Greenhouse names a range's pay period only in its title or blurb. An hourly
// range must keep "/ hour", or re-discovery would turn "$23–$27 / hour" in G
// into what reads as an annual "$23–$27".
import assert from "node:assert/strict";
import test from "node:test";

import {
  DISCOVERY_WEBHOOK_EVENT,
  DISCOVERY_WEBHOOK_SCHEMA_VERSION,
} from "../../src/contracts.ts";
import { normalizeLead } from "../../src/normalize/lead-normalizer.ts";
import { createPipelineWriter } from "../../src/sheets/pipeline-writer.ts";
import { PIPELINE_COL } from "../../src/sheets/sheets-client.ts";
import { fetchGreenhouseJob, greenhousePayPeriod } from "../../src/sources/ats-public-fetchers.ts";
import { HEADER, createFakeSheets, pipelineRow, runtimeConfig } from "../sheets/fake-sheets.ts";

const JOB_URL = "https://job-boards.greenhouse.io/matherintysons/jobs/5318199007";

/** The shape of the live payload (one range, titled "Hourly Pay Range"). */
const HOURLY_PAYLOAD = {
  id: 5318199007,
  title: "Server Assistant",
  absolute_url: JOB_URL,
  company_name: "Mather",
  location: { name: "Tysons, VA" },
  content: "&lt;p&gt;Support residents at mealtimes.&lt;/p&gt;",
  pay_input_ranges: [
    {
      min_cents: 2300,
      max_cents: 2700,
      currency_type: "USD",
      title: "Hourly Pay Range",
      blurb: "",
    },
  ],
};

function fetchJson(body: unknown): typeof fetch {
  return (async () => ({ ok: true, status: 200, json: async () => body }) as Response) as typeof fetch;
}

function run() {
  return {
    runId: "run_pay",
    trigger: "manual",
    request: {
      event: DISCOVERY_WEBHOOK_EVENT,
      schemaVersion: DISCOVERY_WEBHOOK_SCHEMA_VERSION,
      sheetId: "s",
      variationKey: "v",
      requestedAt: "2026-12-11T12:00:00.000Z",
    },
    config: {
      sheetId: "s",
      mode: "hosted",
      timezone: "UTC",
      companies: [],
      includeKeywords: [],
      excludeKeywords: [],
      targetRoles: [],
      locations: [],
      remotePolicy: "",
      seniority: "",
      maxLeadsPerRun: 25,
      enabledSources: [],
      schedule: { enabled: false, cron: "" },
      variationKey: "v",
      requestedAt: "2026-12-11T12:00:00.000Z",
    },
  };
}

test("greenhousePayPeriod reads the period from a range's title or blurb", () => {
  const cases: Array<[string, string]> = [
    ["Hourly Pay Range", "hour"],
    ["Pay range per hour", "hour"],
    ["$/hr", "hour"],
    ["Annual Salary", "year"],
    ["Yearly base", "year"],
    ["Salary range", "year"],
    ["Paid per year", "year"],
    ["Monthly stipend", "month"],
    ["Weekly pay", "week"],
    ["Daily rate", "day"],
    ["Bi-weekly pay", "biweekly"],
    ["Biweekly pay", "biweekly"],
    ["US Zone A", ""],
    ["", ""],
  ];
  for (const [text, period] of cases) assert.equal(greenhousePayPeriod(text), period, text);
});

test("a single hourly Greenhouse range keeps its period", async () => {
  const result = await fetchGreenhouseJob(
    { slug: "matherintysons", jobId: "5318199007" },
    { fetchImpl: fetchJson(HOURLY_PAYLOAD) },
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.rawListing.compensationText, "$23–$27 / hour");
});

test("an unlabelled small range gives no pay rather than an unsuffixed one", async () => {
  const result = await fetchGreenhouseJob(
    { slug: "matherintysons", jobId: "5318199007" },
    {
      fetchImpl: fetchJson({
        ...HOURLY_PAYLOAD,
        pay_input_ranges: [{ min_cents: 2300, max_cents: 2700, currency_type: "USD", title: "Pay Range" }],
      }),
    },
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal("compensationText" in result.rawListing, false);
});

test("re-discovery keeps G \"$23–$27 / hour\" for the live hourly payload shape", async () => {
  const fetched = await fetchGreenhouseJob(
    { slug: "matherintysons", jobId: "5318199007" },
    { fetchImpl: fetchJson(HOURLY_PAYLOAD) },
  );
  assert.equal(fetched.ok, true);
  if (!fetched.ok) return;
  const normalized = await normalizeLead(fetched.rawListing, run() as never);
  assert.ok(normalized, "the posting normalizes to a lead");

  const sheet = createFakeSheets({
    Pipeline: [
      HEADER,
      pipelineRow({
        date: "2026-12-01", title: "Server Assistant", company: "Mather", location: "Tysons, VA",
        link: JOB_URL, source: "Greenhouse", salary: "$23–$27 / hour", status: "New",
      }),
    ],
  });
  const writer = createPipelineWriter(runtimeConfig, {
    fetchImpl: sheet.fetchImpl,
    retries: 0,
    now: () => new Date("2026-12-11T15:00:00.000Z"),
  });
  const result = await writer.write("s", [normalized]);
  assert.equal(result.updated, 1);
  assert.equal(sheet.tabs.get("Pipeline")![1][PIPELINE_COL.salary], "$23–$27 / hour");
});
