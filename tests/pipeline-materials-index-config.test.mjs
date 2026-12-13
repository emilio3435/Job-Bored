/**
 * pipeline.js must not read the materials index before config.js has run.
 *
 * index.html loads pipeline.js (deferred) before config.js, so when init()
 * runs window.COMMAND_CENTER_CONFIG is still undefined and the API address
 * falls back to the default http://127.0.0.1:3847. In the Mac app on another
 * port that is the wrong server. The first read waits for the config (or for
 * DOMContentLoaded, after every deferred script has run).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { createBoardEnv } from "./holes-board-dom.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const pipelineJs = readFileSync(join(repoRoot, "pipeline.js"), "utf8");
const CHECK_API = "http://127.0.0.1:18581";

function loadPipeline({ readyState, config }) {
  const env = createBoardEnv({ html: '<section data-region="pipeline"></section>' });
  const w = env.window;
  const requests = [];
  w.fetch = (url) => {
    requests.push(String(url));
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ applications: [] }) });
  };
  w.JobBoredDawn = { data: { getPipelineViewModel: () => ({ stages: [], untriaged: [], empty: true }) } };
  w.JobBored = { getPipelineJobs: () => [] };
  if (config) w.COMMAND_CENTER_CONFIG = config;
  env.document.readyState = readyState;
  vm.runInNewContext(pipelineJs, w, { filename: "pipeline.js" });
  env.flush();
  return { ...env, w, requests };
}

describe("pipeline.js materials index waits for config.js", () => {
  it("requests nothing at init while COMMAND_CENTER_CONFIG is undefined", () => {
    // Deferred scripts run while readyState is "interactive", before DOMContentLoaded.
    const page = loadPipeline({ readyState: "interactive" });
    assert.deepEqual(page.requests, [], "init() must not read the materials index before the config exists");
  });

  it("reads from the configured API once config.js has run, never the default port", () => {
    const page = loadPipeline({ readyState: "interactive" });
    page.w.COMMAND_CENTER_CONFIG = { jobPostingScrapeUrl: CHECK_API };
    page.document.readyState = "complete";
    page.fire(page.document, "DOMContentLoaded", { bubbles: false });
    page.fire(page.w, "load", { bubbles: false });
    page.flush();
    assert.deepEqual(page.requests, [`${CHECK_API}/api/applications`], "one read, from the configured API");
    assert.ok(!page.requests.some((u) => u.includes(":3847")), "never the hard-coded default");
  });

  it("reads at once when the config already exists", () => {
    const page = loadPipeline({ readyState: "interactive", config: { jobPostingScrapeUrl: CHECK_API } });
    assert.deepEqual(page.requests, [`${CHECK_API}/api/applications`]);
  });

  it("still reads after DOMContentLoaded when no config.js was served", () => {
    const page = loadPipeline({ readyState: "interactive" });
    page.fire(page.document, "DOMContentLoaded", { bubbles: false });
    page.flush();
    assert.equal(page.requests.length, 1, "without a config the old default applies, but only after the deferred scripts ran");
  });
});
