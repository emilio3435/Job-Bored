/**
 * Sample data for the release check (W4 3.4). Five fictional rows in the
 * Sheet's column order, dated relative to the day the check runs, and the
 * staged signed-in session the journey starts from. Nothing here is real:
 * RC-4 proves the page showed only these companies.
 *
 * Other workstreams add rows here (contract 5.3).
 */
import {
  DISPOSABLE_AUTH,
  PIPELINE_HEADERS,
  stageSignedInDisposableAuth,
} from "../e2e-fixtures/hermetic-harness.mjs";
import { INBOX_SAMPLE } from "./inbox-pass.mjs";

export { DISPOSABLE_AUTH, PIPELINE_HEADERS };

/** Where the dashboard keeps browser-saved config (config-overrides.js). */
export const CONFIG_OVERRIDES_KEY = "command_center_config_overrides";

/** A local calendar day, offset from today, as the Sheet writes dates. */
export function localIso(offsetDays, now = new Date()) {
  const d = new Date(now.getTime());
  d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() + offsetDays);
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

/** One Sheet row in PIPELINE_HEADERS order, from a small field bag. */
export function sheetRow(fields) {
  const byHeader = {
    "Date Found": fields.found,
    Title: fields.title,
    Company: fields.company,
    Location: fields.location || "Remote",
    Link: fields.link || `https://jobs.example.test/${fields.company.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
    Source: "Release check sample",
    "Fit Score": fields.fit == null ? "" : String(fields.fit),
    Status: fields.status,
    "Applied Date": fields.applied || "",
    "Follow-up Date": fields.followUp || "",
    "Last contact": fields.lastContact || "",
    "Did they reply?": fields.replied || "",
  };
  return PIPELINE_HEADERS.map((h) => byHeader[h] ?? "");
}

/**
 * The fifth row (conflict C-13) is a phone screen tomorrow. Today reads an
 * interview stage's Follow-up Date as the interview date, so it lands in the
 * "prep" band with an open-role action, before and after W2's morning page.
 */
export const DOSSIER_COMPANY = "Quarry Lane";

export function sampleRows(now = new Date()) {
  return [
    sheetRow({ company: "Northwind Studio", title: "Growth Analyst", status: "New", fit: 9, found: localIso(0, now) }),
    // RC-8's role: the driver pastes its posting and a prepare run drafts it (inbox-pass.mjs).
    sheetRow({
      company: INBOX_SAMPLE.company,
      title: INBOX_SAMPLE.title,
      status: INBOX_SAMPLE.stage,
      fit: INBOX_SAMPLE.fit,
      link: INBOX_SAMPLE.link,
      found: localIso(-4, now),
    }),
    sheetRow({
      company: "Fieldroom",
      title: "Customer Analytics Lead",
      status: "Applied",
      found: localIso(-14, now),
      applied: localIso(-9, now),
      followUp: localIso(-1, now),
    }),
    sheetRow({
      company: "Harbor Array",
      title: "Market Operations Manager",
      status: "Applied",
      found: localIso(-45, now),
      applied: localIso(-40, now),
      replied: "No",
    }),
    sheetRow({
      company: DOSSIER_COMPANY,
      title: "Analytics Manager",
      status: "Phone Screen",
      fit: 8,
      found: localIso(-12, now),
      applied: localIso(-10, now),
      followUp: localIso(1, now),
      lastContact: localIso(-2, now),
      replied: "Yes",
    }),
  ];
}

export const SAMPLE_COMPANIES = Object.freeze(sampleRows().map((r) => r[PIPELINE_HEADERS.indexOf("Company")]));

/** The Sheet's tab list, as `?fields=sheets(properties(...))` returns it. */
export const SHEET_TABS = Object.freeze({
  sheets: [
    { properties: { title: "Pipeline", sheetId: 100 } },
    { properties: { title: "Blacklist", sheetId: 101 } },
    { properties: { title: "DiscoveryRuns", sheetId: 102 } },
  ],
});

/**
 * Signed in without Google: a disposable session in browser storage, then
 * setup and onboarding marked done and a reload, as shell-today.spec.mjs does.
 * @param {import("@playwright/test").Page} page
 * @param {string} dashboardUrl
 */
export async function bootSignedIn(page, dashboardUrl) {
  await stageSignedInDisposableAuth(page, DISPOSABLE_AUTH);
  // The shared helper also saves the live API address (3847) as a browser
  // override, which would beat the address the app serves. The check names
  // no API address: the app must find its own (conflict C-11), and any
  // request to 3847 fails RC-7. Init scripts run in order, so this runs
  // after the helper's on every load.
  await page.addInitScript((key) => {
    const saved = JSON.parse(globalThis.localStorage.getItem(key) || "{}");
    delete saved.jobPostingScrapeUrl;
    globalThis.localStorage.setItem(key, JSON.stringify(saved));
  }, CONFIG_OVERRIDES_KEY);
  await page.goto(dashboardUrl, { waitUntil: "load" });
  await page.evaluate(async () => {
    await globalThis.CommandCenterUserContent.completeInfraSetup();
    await globalThis.CommandCenterUserContent.completeOnboarding();
  });
  await page.reload({ waitUntil: "load" });
}
