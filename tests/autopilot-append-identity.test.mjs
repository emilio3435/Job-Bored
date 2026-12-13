// NIGHTLY-SEARCH-CONTRACT r5: the Mac app's timer de-duplicates writtenRows and uncertainRows by the identity the
// API's append route gives a row. The app bundle carries its own copy (desktop/autopilot-timer.mjs appendIdentity,
// since the bundle does not ship server/); this keeps it equal to server/autopilot-plan.mjs postingRoleId.
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendIdentity } from "../desktop/autopilot-timer.mjs";
import { postingRoleId } from "../server/autopilot-plan.mjs";

test("r5: the timer's appendIdentity is the API's postingRoleId", () => {
  for (const link of [
    "https://example.invalid/jobs/growth", "https://example.invalid/jobs/growth/?utm_source=nightly#top", "HTTPS://Example.invalid:443/a?b=1&ref=x",
    "http://example.invalid:80/", "https://example.invalid:8443/x/", "https://user:pw@example.invalid/x", "mailto:hr@example.invalid", "not a link", "",
    "  https://example.invalid/x  ", "https://example.invalid/a b", "https://example.invalid/?gclid=1&fbclid=2&lever-source=x&q=ok",
    `https://example.invalid/${"a".repeat(1600)}`, 42, null, undefined,
  ]) assert.equal(appendIdentity(link), postingRoleId(link), String(link).slice(0, 80));
});
