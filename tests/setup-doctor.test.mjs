import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { runSetup } from "../scripts/setup.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const moduleSource = readFileSync(
  join(__dirname, "..", "setup-doctor.js"),
  "utf8",
);
const pipelineSchema = JSON.parse(
  readFileSync(join(__dirname, "..", "schemas", "pipeline-row.v1.json"), "utf8"),
);

/**
 * The setup-doctor module attaches to `window`. To test it without a real
 * browser we evaluate the source in a fresh sandbox per test, exposing a
 * fake window where we can plant test doubles for accessToken, getOAuthClientId,
 * fetch, etc.
 */
function loadDoctor(env = {}) {
  const win = Object.assign(
    {
      gisLoaded: false,
      gisInitStartedAt: 0,
      accessToken: "",
      getOAuthClientId: () => "",
      getSheetId: () => "",
      location: { hostname: "localhost", origin: "http://localhost:8080" },
      navigator: { clipboard: { writeText: async () => {} } },
      document: {
        createElement: () => ({ appendChild() {}, addEventListener() {} }),
        head: { appendChild() {} },
        querySelector: () => null,
      },
      fetch: () => Promise.reject(new Error("no fetch in sandbox")),
      open: () => null,
      showToast: () => {},
      console,
      setTimeout,
    },
    env,
  );
  // Run the IIFE against our fake window.
  const wrapper = new Function(
    "window",
    "globalThis",
    "module",
    moduleSource +
      "\n;return window.SetupDoctor || (typeof module !== 'undefined' ? module.exports : null);",
  );
  const fakeModule = { exports: null };
  const api = wrapper(win, win, fakeModule);
  return { api, win };
}

function loadGridDoctor(headers, initialColumns, widenBeforeGrow = 0) {
  let gridColumns = initialColumns;
  let gridReads = 0;
  const order = [];
  const cells = new Map(headers.map((value, index) => [index, value]));
  const { api } = loadDoctor({
    accessToken: "tok", getSheetId: () => "SHEET",
    fetch: async (url, init = {}) => {
      if (String(url) === "schemas/pipeline-row.v1.json") return { ok: true, json: async () => pipelineSchema };
      if (String(url).includes("?fields=")) {
        if (String(url).includes("columnCount")) {
          gridReads++;
          order.push("grid read");
        }
        return { ok: true, json: async () => ({ sheets: [{ properties: { title: "Pipeline", sheetId: 7, gridProperties: { columnCount: gridColumns } } }] }) };
      }
      if (String(url).includes("/values/Pipeline!A1:Z1")) return { ok: true, json: async () => ({ values: [headers] }) };
      if (init.method === "POST" && String(url).includes(":batchUpdate")) {
        order.push("grow");
        if (widenBeforeGrow) {
          gridColumns = widenBeforeGrow;
          cells.set(26, "User data in AA");
          cells.set(27, "User data in AB");
        }
        const request = JSON.parse(init.body).requests[0];
        if (request.appendDimension) gridColumns += request.appendDimension.length;
        if (request.updateSheetProperties) {
          gridColumns = request.updateSheetProperties.properties.gridProperties.columnCount;
          for (const index of cells.keys()) if (index >= gridColumns) cells.delete(index);
        }
        return { ok: true, json: async () => ({}) };
      }
      if (init.method === "PUT") {
        const write = JSON.parse(init.body);
        order.push(write.range);
        const [, first, last] = /^Pipeline!([A-Z]+)1(?::([A-Z]+)1)?$/.exec(write.range);
        const columnNumber = (letters) => [...letters].reduce((value, letter) => value * 26 + letter.charCodeAt(0) - 64, 0);
        if (columnNumber(last || first) > gridColumns) return { ok: false, status: 400, json: async () => ({ error: { message: "Range exceeds grid limits" } }) };
        write.values[0].forEach((value, index) => cells.set(columnNumber(first) - 1 + index, value));
        return { ok: true, json: async () => ({}) };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    },
  });
  return { api, order, cells, gridColumns: () => gridColumns, gridReads: () => gridReads };
}

describe("SetupDoctor.diagnose", () => {
  it("returns no issues when nothing is wrong", async () => {
    const { api } = loadDoctor();
    const report = await api.diagnose({});
    // No globals point at trouble; expect zero or only async-detected issues = 0
    assert.equal(Array.isArray(report.issues), true);
    assert.equal(report.issues.length, 0);
  });

  it("detects insufficient scope from a Sheets API error string", async () => {
    const { api } = loadDoctor();
    const report = await api.diagnose({
      lastError: "insufficient authentication scopes",
    });
    const ids = report.issues.map((i) => i.id);
    assert.ok(ids.includes("insufficient_scope"));
  });

  it("detects origin_mismatch from OAuth error payloads", async () => {
    const { api } = loadDoctor();
    const report = await api.diagnose({
      lastError: { type: "popup_failed", message: "origin_mismatch" },
    });
    const ids = report.issues.map((i) => i.id);
    assert.ok(ids.includes("origin_mismatch"));
  });

  it("detects ngrok rotation from a diagnosis context", async () => {
    const { api } = loadDoctor();
    const report = await api.diagnose({
      diagnosis: {
        tunnel: { stale: true, status: "stale_url" },
        relay: { targetMismatch: true },
      },
    });
    const ids = report.issues.map((i) => i.id);
    assert.ok(ids.includes("ngrok_rotated"));
  });

  it("flags GIS as stuck after the 8s threshold", async () => {
    const { api } = loadDoctor({
      getOAuthClientId: () =>
        "test.apps.googleusercontent.com",
      gisLoaded: false,
      gisInitStartedAt: Date.now() - 9000,
    });
    const report = await api.diagnose({});
    const ids = report.issues.map((i) => i.id);
    assert.ok(ids.includes("gis_stuck"));
  });

  it("loads the canonical Pipeline contract from the schema with Expired status", async () => {
    const { api } = loadDoctor({
      fetch: async (url) => {
        assert.equal(url, "schemas/pipeline-row.v1.json");
        return {
          ok: true,
          async json() {
            return pipelineSchema;
          },
        };
      },
    });
    const contract = await api._loadPipelineContract();
    assert.deepEqual(contract.headerRow, pipelineSchema.headerRow);
    assert.ok(contract.statuses.includes("Expired"));
  });
});

describe("scripts/setup discovery env", () => {
  it("seeds blank OpenRouter/local worker keys while keeping Gemini for Google tools", async () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), "jobbored-setup-"));
    try {
      const repoRoot = join(tmpRoot, "repo");
      const jobBoredHome = join(tmpRoot, ".jobbored");
      mkdirSync(repoRoot, { recursive: true });
      writeFileSync(
        join(repoRoot, "config.example.js"),
        "window.COMMAND_CENTER_CONFIG = {};\n",
        "utf8",
      );

      const report = await runSetup({
        mode: "discovery",
        repoRoot,
        env: {
          JOBBORED_HOME: jobBoredHome,
          BROWSER_USE_DISCOVERY_WORKER_DIR: join(
            repoRoot,
            "integrations",
            "browser-use-discovery",
          ),
        },
        skipInstall: true,
      });
      const workerEnv = readFileSync(report.paths.workerEnv, "utf8");

      assert.match(workerEnv, /^BROWSER_USE_DISCOVERY_LLM_PROVIDER=$/m);
      assert.match(workerEnv, /^BROWSER_USE_DISCOVERY_LLM_API_KEY=$/m);
      assert.match(workerEnv, /^BROWSER_USE_DISCOVERY_OPENROUTER_API_KEY=$/m);
      assert.match(
        workerEnv,
        /^BROWSER_USE_DISCOVERY_OPENROUTER_MODEL=openai\/gpt-oss-120b:free$/m,
      );
      assert.match(
        workerEnv,
        /^BROWSER_USE_DISCOVERY_OPENROUTER_BASE_URL=https:\/\/openrouter\.ai\/api\/v1$/m,
      );
      assert.match(workerEnv, /^BROWSER_USE_DISCOVERY_LOCAL_API_KEY=$/m);
      assert.match(workerEnv, /^BROWSER_USE_DISCOVERY_LOCAL_MODEL=$/m);
      assert.match(workerEnv, /^BROWSER_USE_DISCOVERY_LOCAL_BASE_URL=$/m);
      assert.match(workerEnv, /^BROWSER_USE_DISCOVERY_GEMINI_API_KEY=$/m);
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

describe("SetupDoctor.autoHeal", () => {
  it("calls /__proxy/fix-setup for an ngrok rotation on localhost", async () => {
    let called = null;
    const { api } = loadDoctor({
      fetch: async (url, init) => {
        called = { url, init };
        return {
          ok: true,
          status: 200,
          async json() {
            return { ok: true, relayRedeployed: true };
          },
        };
      },
    });
    const out = await api.autoHeal({
      ctx: {
        diagnosis: {
          tunnel: { stale: true, status: "stale_url" },
          relay: { targetMismatch: true },
        },
      },
    });
    assert.equal(out.fixed.length, 1);
    assert.equal(out.fixed[0].id, "ngrok_rotated");
    assert.equal(called.url, "/__proxy/fix-setup");
    assert.equal(called.init.method, "POST");
  });

  it("surfaces Cloudflare auth needed and stops for user", async () => {
    const { api } = loadDoctor({
      fetch: async () => ({
        ok: true,
        status: 200,
        async json() {
          return { ok: true, needsAuth: true };
        },
      }),
    });
    const out = await api.autoHeal({
      ctx: {
        diagnosis: {
          tunnel: { stale: true, status: "stale_url" },
          relay: { targetMismatch: true },
        },
      },
    });
    assert.equal(out.fixed.length, 0);
    assert.ok(out.stoppedForUser);
    assert.equal(out.stoppedForUser.id, "ngrok_rotated");
  });

  it("a pending relay update is not reported as fixed", async () => {
    const { api } = loadDoctor({
      fetch: async () => ({
        ok: true,
        status: 200,
        async json() {
          return { ok: true, relayUpdateNeeded: true, errorCode: "relay_update_needs_confirmation" };
        },
      }),
    });
    const out = await api.autoHeal({
      ctx: {
        diagnosis: {
          tunnel: { stale: true, status: "stale_url" },
          relay: { targetMismatch: true },
        },
      },
    });
    assert.equal(out.fixed.length, 0);
    assert.ok(out.stoppedForUser);
    assert.equal(out.stoppedForUser.id, "ngrok_rotated");
  });

  it("does not auto-fix ngrok rotation when not on localhost", async () => {
    let fetchCalled = false;
    const { api } = loadDoctor({
      location: { hostname: "example.com", origin: "https://example.com" },
      fetch: async () => {
        fetchCalled = true;
        return { ok: true, status: 200, async json() { return {}; } };
      },
    });
    const out = await api.autoHeal({
      ctx: {
        diagnosis: {
          tunnel: { stale: true, status: "stale_url" },
          relay: { targetMismatch: true },
        },
      },
    });
    assert.equal(fetchCalled, false);
    assert.equal(out.fixed.length, 0);
    assert.ok(out.stoppedForUser);
  });
});

describe("SetupDoctor.handleFailure", () => {
  it("retries the original action after a successful fix", async () => {
    let retryCount = 0;
    const { api } = loadDoctor({
      fetch: async () => ({
        ok: true,
        status: 200,
        async json() {
          return { ok: true, relayRedeployed: true };
        },
      }),
    });
    const result = await api.handleFailure(
      "ngrok URL changed",
      async () => {
        retryCount += 1;
        return "retried";
      },
      {
        diagnosis: {
          tunnel: { stale: true, status: "stale_url" },
          relay: { targetMismatch: true },
        },
      },
    );
    assert.equal(result.healed, true);
    assert.equal(retryCount, 1);
    assert.equal(result.retryResult, "retried");
  });

  it("returns healed=false when no autofix applies", async () => {
    const { api } = loadDoctor();
    const result = await api.handleFailure("origin_mismatch", async () => {
      throw new Error("should not retry");
    });
    assert.equal(result.healed, false);
  });
});

describe("SetupDoctor OAuth bootstrap removal", () => {
  it("does not offer gcloud auto-create when no Web OAuth client can be minted", async () => {
    const { api } = loadDoctor({
      getOAuthClientId: () => "",
      installDoctorState: {
        ok: true,
        tools: {
          gcloud: { installed: true, loggedIn: true, version: "1" },
          wrangler: { installed: true, loggedIn: true },
          ngrok: { installed: true, hasAuthToken: true },
          node: { version: "v20", ok: true },
        },
        missing: [],
      },
    });
    const report = await api.diagnose({});
    const ids = report.issues.map((i) => i.id);
    assert.equal(ids.includes("gcloud_can_create_oauth"), false);
  });
});

describe("SetupDoctor keep_alive findings", () => {
  it("detects keep_alive_not_installed when status reports installed:false", async () => {
    const { api } = loadDoctor({
      keepAliveStatusState: { installed: false },
    });
    const report = await api.diagnose({});
    const ids = report.issues.map((i) => i.id);
    assert.ok(ids.includes("keep_alive_not_installed"));
    assert.equal(ids.includes("keep_alive_stale"), false);
  });

  it("does not fire keep-alive findings when status is unknown", async () => {
    const { api } = loadDoctor();
    const report = await api.diagnose({});
    const ids = report.issues.map((i) => i.id);
    assert.equal(ids.includes("keep_alive_not_installed"), false);
    assert.equal(ids.includes("keep_alive_stale"), false);
  });

  it("auto-fix posts to install-keep-alive", async () => {
    let seen = null;
    const { api } = loadDoctor({
      keepAliveStatusState: { installed: false },
      fetch: async (url, init) => {
        seen = { url, init };
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              ok: true,
              installedAt: "2026-05-06T12:00:00Z",
              jobLabel: "ai.jobbored.keep-alive",
              logPath: "/tmp/x.log",
            };
          },
        };
      },
    });
    const out = await api.autoHeal({ consent: true });
    assert.equal(out.fixed.length, 1);
    assert.equal(out.fixed[0].id, "keep_alive_not_installed");
    assert.equal(seen.url, "/__proxy/install-keep-alive");
    assert.equal(seen.init.method, "POST");
  });

  it("detects keep_alive_stale when lastRunAt is older than the threshold", async () => {
    const old = new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString();
    const { api } = loadDoctor({
      keepAliveStatusState: { installed: true, lastRunAt: old },
    });
    const report = await api.diagnose({});
    const ids = report.issues.map((i) => i.id);
    assert.ok(ids.includes("keep_alive_stale"));
    assert.equal(ids.includes("keep_alive_not_installed"), false);
  });

  it("does not flag keep_alive_stale when lastRunAt is recent", async () => {
    const recent = new Date(Date.now() - 60 * 1000).toISOString();
    const { api } = loadDoctor({
      keepAliveStatusState: { installed: true, lastRunAt: recent },
    });
    const report = await api.diagnose({});
    const ids = report.issues.map((i) => i.id);
    assert.equal(ids.includes("keep_alive_stale"), false);
  });

  it("auto-fix for keep_alive_stale issues a DELETE then POST", async () => {
    const calls = [];
    const old = new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString();
    const { api } = loadDoctor({
      keepAliveStatusState: { installed: true, lastRunAt: old },
      fetch: async (url, init) => {
        calls.push({ url, method: init && init.method });
        if (init && init.method === "DELETE") {
          return {
            ok: true,
            status: 200,
            async json() {
              return { ok: true, removed: true };
            },
          };
        }
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              ok: true,
              installedAt: new Date().toISOString(),
              jobLabel: "ai.jobbored.keep-alive",
            };
          },
        };
      },
    });
    const out = await api.autoHeal({ consent: true });
    assert.equal(out.fixed.length, 1);
    assert.equal(out.fixed[0].id, "keep_alive_stale");
    assert.equal(calls[0].method, "DELETE");
    assert.equal(calls[1].method, "POST");
    assert.equal(calls[0].url, "/__proxy/install-keep-alive");
    assert.equal(calls[1].url, "/__proxy/install-keep-alive");
  });
});

describe("SetupDoctor pipeline tab repair", () => {
  it("detects a missing Pipeline tab via Sheets metadata", async () => {
    const { api } = loadDoctor({
      accessToken: "tok",
      getSheetId: () => "SHEET",
      fetch: async (url) => {
        if (String(url).includes("?fields=")) {
          return {
            ok: true,
            status: 200,
            async json() {
              return {
                sheets: [
                  { properties: { title: "OtherTab", sheetId: 1 } },
                ],
              };
            },
          };
        }
        return { ok: false, status: 404, async json() { return {}; } };
      },
    });
    const report = await api.diagnose({});
    const ids = report.issues.map((i) => i.id);
    assert.ok(ids.includes("pipeline_tab_missing"));
  });

  it("detects wrong headers when first columns mismatch", async () => {
    const { api } = loadDoctor({
      accessToken: "tok",
      getSheetId: () => "SHEET",
      fetch: async (url) => {
        if (String(url).includes("?fields=")) {
          return {
            ok: true,
            status: 200,
            async json() {
              return { sheets: [{ properties: { title: "Pipeline", sheetId: 0 } }] };
            },
          };
        }
        if (String(url).includes("/values/Pipeline!A1:Z1")) {
          return {
            ok: true,
            status: 200,
            async json() {
              return { values: [["Wrong", "Headers", "Here"]] };
            },
          };
        }
        return { ok: false, status: 404, async json() { return {}; } };
      },
    });
    const report = await api.diagnose({});
    const ids = report.issues.map((i) => i.id);
    assert.ok(ids.includes("pipeline_headers_wrong"));
  });

  it("repairs stale starter headers with the schema header row", async () => {
    const writes = [];
    const staleHeaders = [
      "Date",
      "Company",
      "Role",
      "Job URL",
      "Status",
      "Priority",
      "Reply",
      "Notes",
    ];
    const { api } = loadDoctor({
      accessToken: "tok",
      getSheetId: () => "SHEET",
      fetch: async (url, init = {}) => {
        if (String(url) === "schemas/pipeline-row.v1.json") {
          return {
            ok: true,
            status: 200,
            async json() {
              return pipelineSchema;
            },
          };
        }
        if (String(url).includes("?fields=")) {
          return {
            ok: true,
            status: 200,
            async json() {
              return { sheets: [{ properties: { title: "Pipeline", sheetId: 0, gridProperties: { columnCount: 26 } } }] };
            },
          };
        }
        if (String(url).includes("/values/Pipeline!A1:Z1")) {
          return {
            ok: true,
            status: 200,
            async json() {
              return { values: [staleHeaders] };
            },
          };
        }
        if (init.method === "PUT" && String(url).includes("/values/Pipeline!")) {
          writes.push(JSON.parse(init.body));
          return {
            ok: true,
            status: 200,
            async json() {
              return { updatedCells: pipelineSchema.headerRow.length };
            },
          };
        }
        return { ok: false, status: 404, async json() { return {}; } };
      },
    });

    const out = await api.autoHeal({});
    assert.equal(out.fixed.some((finding) => finding.id === "pipeline_headers_wrong"), true);
    assert.deepEqual(writes.map((write) => write.range), ["Pipeline!A1:Y1", "Pipeline!U1", "Pipeline!Z1"]);
    const expectedCore = pipelineSchema.headerRow.slice(0, 25);
    expectedCore[20] = "";
    assert.deepEqual(writes[0].values, [expectedCore]);
    assert.deepEqual(writes[1].values, [["Search Match"]]);
    assert.deepEqual(writes[2].values, [["Work Mode"]]);
  });

  it("repairs only empty Z and leaves an occupied Z alone", async () => {
    for (const [zHeader, badCore, expectedWrites, expectFinding] of [
      ["", false, ["Pipeline!Z1"], true],
      ["Work Mode", false, [], false],
      ["Custom", false, [], false],
      ["Custom", true, ["Pipeline!A1:Y1"], true],
    ]) {
      const writes = [];
      const headers = [...pipelineSchema.headerRow.slice(0, 25), zHeader];
      if (badCore) headers[0] = "Wrong";
      const { api } = loadDoctor({
        accessToken: "tok", getSheetId: () => "SHEET",
        fetch: async (url, init = {}) => {
          if (String(url) === "schemas/pipeline-row.v1.json") return { ok: true, json: async () => pipelineSchema };
          if (String(url).includes("?fields=")) return { ok: true, json: async () => ({ sheets: [{ properties: { title: "Pipeline", sheetId: 0, gridProperties: { columnCount: 26 } } }] }) };
          if (String(url).includes("/values/Pipeline!A1:Z1")) return { ok: true, json: async () => ({ values: [headers] }) };
          if (init.method === "PUT") {
            writes.push(JSON.parse(init.body));
            return { ok: true, json: async () => ({}) };
          }
          return { ok: false, status: 404, json: async () => ({}) };
        },
      });
      const diagnosis = await api.diagnose({});
      assert.equal(diagnosis.issues.some((issue) => issue.id === "pipeline_headers_wrong"), expectFinding);
      await api.autoHeal({});
      assert.deepEqual(writes.map((write) => write.range), expectedWrites);
    }
  });

  it("migrates U1 alone and leaves a custom U header alone", async () => {
    for (const [uHeader, expectedWrites] of [
      ["Match Score", ["Pipeline!U1"]],
      ["", ["Pipeline!U1"]],
      ["Custom Match", []],
    ]) {
      const writes = [];
      const headers = [...pipelineSchema.headerRow];
      headers[20] = uHeader;
      const { api } = loadDoctor({
        accessToken: "tok", getSheetId: () => "SHEET",
        fetch: async (url, init = {}) => {
          if (String(url) === "schemas/pipeline-row.v1.json") return { ok: true, json: async () => pipelineSchema };
          if (String(url).includes("?fields=")) return { ok: true, json: async () => ({ sheets: [{ properties: { title: "Pipeline", sheetId: 0, gridProperties: { columnCount: 26 } } }] }) };
          if (String(url).includes("/values/Pipeline!A1:Z1")) return { ok: true, json: async () => ({ values: [headers] }) };
          if (init.method === "PUT") {
            writes.push(JSON.parse(init.body));
            return { ok: true, json: async () => ({}) };
          }
          return { ok: false, status: 404, json: async () => ({}) };
        },
      });
      await api.autoHeal({});
      assert.deepEqual(writes.map((write) => write.range), expectedWrites);
    }
  });

  it("grows a narrow grid before the Z1 repair", async () => {
    const order = [];
    const headers = [...pipelineSchema.headerRow.slice(0, 25), ""];
    const { api } = loadDoctor({
      accessToken: "tok", getSheetId: () => "SHEET",
      fetch: async (url, init = {}) => {
        if (String(url) === "schemas/pipeline-row.v1.json") return { ok: true, json: async () => pipelineSchema };
        if (String(url).includes("?fields=")) {
          return { ok: true, json: async () => ({ sheets: [{ properties: { title: "Pipeline", sheetId: 7, gridProperties: { columnCount: 25 } } }] }) };
        }
        if (String(url).includes("/values/Pipeline!A1:Z1")) return { ok: true, json: async () => ({ values: [headers] }) };
        if (init.method === "POST" && String(url).includes(":batchUpdate")) {
          order.push("grow");
          const body = JSON.parse(init.body);
          // The repair writes through Z; AA–AC (HOLES) are the worker's to add.
          assert.deepEqual(body.requests[0].appendDimension, {
            sheetId: 7, dimension: "COLUMNS", length: 26 - 25,
          });
          return { ok: true, json: async () => ({}) };
        }
        if (init.method === "PUT") {
          order.push(JSON.parse(init.body).range);
          return { ok: true, json: async () => ({}) };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      },
    });
    const out = await api.autoHeal({});
    assert.equal(out.fixed.some((finding) => finding.id === "pipeline_headers_wrong"), true);
    assert.deepEqual(order, ["grow", "Pipeline!Z1"]);
  });

  it("R2-3 missing or invalid columnCount refuses repair without a mutation", async () => {
    for (const columnCount of [undefined, null, 0, -1, 25.5, "25"]) {
      const mutations = [];
      const headers = pipelineSchema.headerRow.slice(0, 25);
      const { api } = loadDoctor({
        accessToken: "tok", getSheetId: () => "SHEET",
        fetch: async (url, init = {}) => {
          if (String(url) === "schemas/pipeline-row.v1.json") return { ok: true, json: async () => pipelineSchema };
          if (String(url).includes("?fields=")) return { ok: true, json: async () => ({ sheets: [{ properties: { title: "Pipeline", sheetId: 7, gridProperties: { columnCount } } }] }) };
          if (String(url).includes("/values/Pipeline!A1:Z1")) return { ok: true, json: async () => ({ values: [headers] }) };
          if (init.method && init.method !== "GET") {
            mutations.push({ url, method: init.method });
            return { ok: true, json: async () => ({}) };
          }
          return { ok: false, status: 404, json: async () => ({}) };
        },
      });
      const diagnosis = await api.diagnose({});
      const result = await diagnosis.issues.find((issue) => issue.id === "pipeline_headers_wrong").fix();
      assert.equal(result.ok, false);
      assert.match(result.error, /columnCount/);
      assert.deepEqual(mutations, []);
    }
  });

  it("preserves AA and AB when the grid widens between GET and POST", async () => {
    const routed = loadGridDoctor(pipelineSchema.headerRow.slice(0, 25), 25, 30);
    const out = await routed.api.autoHeal({});
    assert.equal(out.fixed.some((finding) => finding.id === "pipeline_headers_wrong"), true);
    assert.equal(routed.gridColumns(), 31);
    assert.equal(routed.cells.get(26), "User data in AA");
    assert.equal(routed.cells.get(27), "User data in AB");
  });

  it("ensures legacy grids once before the first write and preserves occupied Z", async () => {
    for (const width of [17, 20, 24, 26]) {
      const headers = width === 26
        ? [...pipelineSchema.headerRow.slice(0, 17), ...Array(8).fill(""), "Custom Z"]
        : pipelineSchema.headerRow.slice(0, width);
      const routed = loadGridDoctor(headers, width);
      const out = await routed.api.autoHeal({});
      assert.equal(out.fixed.some((finding) => finding.id === "pipeline_headers_wrong"), true, `width ${width}`);
      assert.equal(routed.gridReads(), 1, `width ${width}`);
      assert.equal(routed.order[0], "grid read", `width ${width}`);
      // The repair writes through Z; AA–AC (HOLES) are the worker's to add.
      assert.equal(routed.gridColumns(), Math.max(width, 26));
      if (width === 26) {
        assert.equal(routed.cells.get(25), "Custom Z");
        assert.equal(routed.order.includes("Pipeline!Z1"), false);
      } else {
        assert.equal(routed.order[1], "grow");
        assert.equal(routed.order[2], "Pipeline!A1:Y1");
      }
    }
  });

  it("surfaces Google's grid-grow error on the Z1 repair", async () => {
    const headers = [...pipelineSchema.headerRow.slice(0, 25), ""];
    let puts = 0;
    const { api } = loadDoctor({
      accessToken: "tok", getSheetId: () => "SHEET",
      fetch: async (url, init = {}) => {
        if (String(url) === "schemas/pipeline-row.v1.json") return { ok: true, json: async () => pipelineSchema };
        if (String(url).includes("?fields=")) {
          return { ok: true, json: async () => ({ sheets: [{ properties: { title: "Pipeline", sheetId: 7, gridProperties: { columnCount: 25 } } }] }) };
        }
        if (String(url).includes("/values/Pipeline!A1:Z1")) return { ok: true, json: async () => ({ values: [headers] }) };
        if (init.method === "POST" && String(url).includes(":batchUpdate")) {
          return { ok: false, status: 400, json: async () => ({ error: { message: "GRID_GROW_BOOM" } }) };
        }
        if (init.method === "PUT") {
          puts += 1;
          return { ok: true, json: async () => ({}) };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      },
    });
    const diagnosis = await api.diagnose({});
    const finding = diagnosis.issues.find((issue) => issue.id === "pipeline_headers_wrong");
    assert.ok(finding);
    const result = await finding.fix();
    assert.equal(result.ok, false);
    assert.match(String(result.error), /GRID_GROW_BOOM/);
    assert.equal(puts, 0);
  });
});

describe("F2C-P2-SCOPE: Setup Doctor previews writes and requires consent", () => {
  it("previewFixes lists exact write/delete scope without mutating", async () => {
    const { api } = loadDoctor({
      keepAliveStatusState: { installed: false },
      location: { hostname: "localhost", origin: "http://localhost:8080" },
    });
    assert.equal(typeof api.previewFixes, "function");
    const preview = await api.previewFixes({});
    assert.equal(Array.isArray(preview.actions), true);
    for (const action of preview.actions) {
      assert.ok(action.id);
      assert.ok(Array.isArray(action.writes) || Array.isArray(action.deletes));
    }
  });

  it("autoHeal refuses keep-alive install without explicit consent", async () => {
    const calls = [];
    const { api } = loadDoctor({
      keepAliveStatusState: { installed: false },
      location: { hostname: "localhost", origin: "http://localhost:8080" },
      fetch: async (url, init) => {
        calls.push({ url: String(url), method: init && init.method });
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true, installedAt: "now", jobLabel: "job" }),
        };
      },
    });
    const outcome = await api.autoHeal({ ctx: {}, consent: false });
    assert.equal(
      calls.some((c) => String(c.url).includes("install-keep-alive")),
      false,
      "keep-alive must not install without consent",
    );
    assert.equal(outcome.ok, false);
    assert.ok(outcome.needsConsent === true || (outcome.blocked && outcome.blocked.length > 0));
  });
});
