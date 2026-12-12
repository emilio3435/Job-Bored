/* WAVE7 item 6: the append and Sheet-scope API tests sometimes died at exit under load with
   `Assertion failed: (env_->execution_async_id()) == (0)`. Cause: both probed the same fixed band of four
   ports and then listened, so two files run side by side could take one port; the loser's server had no
   "error" listener, its EADDRINUSE was thrown inside a tick Node runs from a native immediate, and Node
   aborted. They now start through `listenOnFreePort`: a port the system picks, and a failed listen rejects.
   Loopback only, real Express and the real workflow API, fake operations. */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import express from "../server/node_modules/express/index.js";
import { registerWorkflowApi } from "../server/workflow-api.mjs";
import { fakeOperations, listenOnFreePort } from "./autopilot-fixtures.mjs";

/** @param {import("node:http").Server} server */
const closeServer = (server) => new Promise((done) => server.close(done));

test("WAVE7 item 6: eight workflow APIs started at the same moment each get their own port and answer", async (t) => {
  const started = await Promise.all(Array.from({ length: 8 }, async () => {
    const directory = await mkdtemp(join(tmpdir(), "jobbored-listen-"));
    const app = express();
    app.use(express.json());
    const { server, port } = await listenOnFreePort(app);
    const service = await registerWorkflowApi(app, {
      env: { JOBBORED_WORKFLOW: "1", JOBBORED_WORKFLOW_DIR: directory }, host: "127.0.0.1", port,
      operations: /** @type {any} */ (fakeOperations()),
      autopilot: { intervalMs: 0, log: () => {}, probePdf: async () => ({ ok: true }) },
    });
    t.after(async () => {
      await closeServer(server);
      service?.close();
      await rm(directory, { recursive: true, force: true });
    });
    return port;
  }));
  assert.equal(new Set(started).size, 8, `eight distinct ports: ${started.join(", ")}`);
  for (const port of started) {
    assert.ok(![8080, 3847, 8644].includes(port), "never one of the live app's ports");
    const response = await fetch(`http://127.0.0.1:${port}/api/workflow/health`);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).ok, true);
  }
});

test("WAVE7 item 6: a listen on a port already taken rejects the start instead of throwing on the server", async (t) => {
  const holder = await listenOnFreePort(express());
  t.after(() => closeServer(holder.server));
  /** @type {unknown[]} */
  const uncaught = [];
  const record = (/** @type {unknown} */ error) => { uncaught.push(error); };
  process.on("uncaughtExceptionMonitor", record);
  t.after(() => { process.off("uncaughtExceptionMonitor", record); });
  await assert.rejects(listenOnFreePort(express(), { port: holder.port }), { code: "EADDRINUSE" });
  await new Promise((done) => setImmediate(done));
  assert.deepEqual(uncaught, [], "the failed listen is the start's rejection, not an uncaught server error");
});
