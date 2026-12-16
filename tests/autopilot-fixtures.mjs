/* Shared fakes for the unattended-run tests: a temp workflow folder, fake operations that count calls, and
   rows shaped like the page's candidate list. Nothing here touches ~/.jobbored, a Sheet or a model. */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { buildRoleDossier } from "../server/role-dossier.mjs";
import {
  composeWorkflowHandoff, inspectWorkflowForm, validateWorkflowApproval, validateWorkflowReceipt,
} from "../server/workflow-applying.mjs";
import { fetchWorkflowPreview } from "../server/workflow-preview-fixture.mjs";
import { hashValue } from "../server/workflow-state.mjs";
import { createWorkflowService } from "../server/workflow-service.mjs";
import { createAutopilotStore } from "../server/autopilot-store.mjs";
import { createAutopilot } from "../server/autopilot.mjs";

export const SHEET = "autopilot-test-sheet";
export const GROWTH = "posting:https://example.invalid/jobs/preview-growth-analyst";
export const CEDAR = "posting:https://example.invalid/jobs/preview-revenue-operations";
export const HARBOR = "posting:https://example.invalid/jobs/preview-market-operations";

/** @param {string} roleId @param {Record<string, unknown>} [extra] */
export function row(roleId, extra = {}) {
  const url = roleId.replace(/^posting:/, "");
  const names = {
    [GROWTH]: ["Growth Analyst", "Northwind Studio"],
    [CEDAR]: ["Revenue Operations Lead", "Cedar Relay"],
    [HARBOR]: ["Market Operations Manager", "Harbor Array"],
  }[roleId] ?? ["Sample Role", "Sample Employer"];
  return {
    roleId, title: names[0], company: names[1], url, stage: "New", fitScore: 8, favorite: false,
    dateFound: "2026-12-10", dismissed: false, location: "Remote", source: "Preview board", ...extra,
  };
}

/** Fake operations in the style of tests/workflow-service.test.mjs, counting calls per role. */
export function fakeOperations() {
  /** @type {Map<string, number>} */
  const calls = new Map();
  /** @type {Map<string, (args: any) => Promise<any>>} */
  const researchFor = new Map();
  /** @type {Map<string, (args: any) => Promise<any>>} */
  const formFor = new Map();
  /** @type {Map<string, number>} */
  const drafts = new Map();
  const operations = {
    calls,
    researchFor,
    formFor,
    drafts,
    /** The approved evidence version drafting would use now; null means no evidence files. @type {string|null} */
    evidence: /** @type {string|null} */ ("test-evidence"),
    /** @param {string} roleId */
    count(roleId) { return calls.get(roleId) ?? 0; },
    /** @param {string} roleId */
    draftCount(roleId) { return drafts.get(roleId) ?? 0; },
    /** @param {any} args */
    research(args) {
      calls.set(args.role.id, (calls.get(args.role.id) ?? 0) + 1);
      const custom = researchFor.get(args.role.id);
      if (custom) return custom(args);
      return buildRoleDossier({ ...args, fetchImpl: fetchWorkflowPreview });
    },
    /** @param {any} args */
    async draft({ role, dossier, workDir, version, packetId }) {
      drafts.set(role.id, (drafts.get(role.id) ?? 0) + 1);
      const files = [];
      await mkdir(workDir, { recursive: true });
      for (const kind of ["resume", "coverLetter"]) {
        for (const format of ["html", "pdf", "docx"]) {
          const id = `${kind}-${format}`;
          const bytes = Buffer.from(`Synthetic artifact ${id}`);
          const name = `${kind}.${format}`;
          await writeFile(join(workDir, name), bytes);
          files.push({ id, name, kind, format, sha256: hashValue(bytes) });
        }
      }
      return { id: packetId, version, evidenceVersion: operations.evidence ?? "test-evidence", dossierVersion: dossier.version, files };
    },
    /** @param {any} args */
    form: (args) => formFor.get(args.role.id)?.(args) ?? inspectWorkflowForm({ ...args, fetchImpl: fetchWorkflowPreview }),
    /** @param {any} args */
    audit: async ({ packet, dossier, answers }) => ({
      status: "verified", packetVersion: packet.version, evidenceRevision: packet.evidenceVersion, dossierVersion: dossier.version,
      files: packet.files, answers, ownerWording: 0,
    }),
    activeEvidenceVersion: async () => operations.evidence,
    composeHandoff: composeWorkflowHandoff,
    validateApproval: validateWorkflowApproval,
    validateReceipt: validateWorkflowReceipt,
  };
  return operations;
}

/**
 * A real workflow service and a real autopilot store in a temp folder. `reopen` closes everything and opens it
 * again on the same folder, as an app restart would.
 * @param {import("node:test").TestContext} t
 * @param {{ operations?: ReturnType<typeof fakeOperations>, clock?: () => Date, tickMs?: number, probePdf?: import("../server/autopilot.mjs").PdfProbe }} [options]
 *   Without `probePdf` the run has no PDF check and writes no documents.
 */
export async function setupRun(t, { operations = fakeOperations(), clock = () => new Date(), tickMs = 5000, probePdf } = {}) {
  const directory = await mkdtemp(join(tmpdir(), "jobbored-autopilot-test-"));
  /** @type {string[]} */
  const logs = [];
  const open = () => {
    const service = createWorkflowService({ directory, operations, clock: () => clock().toISOString() });
    const store = createAutopilotStore(directory);
    const autopilot = createAutopilot({ service, store, clock, intervalMs: 0, tickMs, log: (line) => logs.push(line), probePdf });
    return { service, store, autopilot };
  };
  let current = open();
  const closeAll = () => {
    current.autopilot.close();
    current.store.close();
    current.service.close();
  };
  t.after(async () => {
    closeAll();
    // A stopped draft may still be writing its files.
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  });
  return {
    directory, operations, logs,
    get service() { return current.service; },
    get store() { return current.store; },
    get autopilot() { return current.autopilot; },
    reopen() {
      closeAll();
      current = open();
      return current;
    },
  };
}

/**
 * Tick until the run leaves "running", letting the workflow queue settle between ticks.
 * @param {{ autopilot: any, store: any }} fixture @param {string} runId @param {number} [maxTicks]
 */
export async function runToEnd(fixture, runId, maxTicks = 200) {
  for (let index = 0; index < maxTicks; index += 1) {
    await fixture.autopilot.tick();
    const run = fixture.store.run(runId);
    if (run && run.state !== "running") return run;
    await sleep(10);
  }
  assert.fail(`Run ${runId} did not finish.`);
}

/** @param {() => unknown} read */
export async function waitFor(read, tries = 200) {
  /* Count tries and also keep at least ten seconds of wall clock, so a starved event loop on a loaded host
     does not turn a slow settle into a failure. */
  const deadline = Date.now() + Math.max(tries * 10, 10_000);
  for (let index = 0; index < tries || Date.now() < deadline; index += 1) {
    const value = read();
    if (value) return value;
    await sleep(10);
  }
  assert.fail("The expected state did not settle.");
}

/** A PDF check that found a browser, without launching one. @type {import("../server/autopilot.mjs").PdfProbe} */
export const pdfOk = async () => ({ ok: true, browser: { name: "Test Chromium", source: "playwright" } });

/** @returns {Promise<never>} */
export const never = () => new Promise(() => {});

/**
 * Start an HTTP server for `app` on a loopback port the system picks, and resolve once it is listening.
 *
 * WAVE7 item 6: the append and Sheet-scope tests used to probe a fixed four-port band and then listen on the
 * port they found. Run side by side (the runner starts test files in parallel) two of them could take the same
 * port between the probe and the listen; the loser's server had no "error" listener, so the EADDRINUSE was
 * thrown inside a tick that Node 24 runs from a native immediate, where it is lost and leaves the async id
 * stack unbalanced, and the process died with `Assertion failed: (env_->execution_async_id()) == (0)`.
 * Port 0 removes the race, and a failed listen now rejects this promise as an ordinary test failure.
 * @param {import("node:http").RequestListener} app
 * @param {{ port?: number }} [options] `port` only for the test that proves a taken port rejects
 * @returns {Promise<{ server: import("node:http").Server, port: number }>}
 */
export function listenOnFreePort(app, { port: wanted = 0 } = {}) {
  return new Promise((resolve, reject) => {
    const server = createHttpServer(app);
    server.once("error", reject);
    server.listen(wanted, "127.0.0.1", () => {
      server.off("error", reject);
      const address = server.address();
      if (!address || typeof address === "string") return reject(new Error("the test server has no port"));
      resolve({ server, port: address.port });
    });
  });
}
