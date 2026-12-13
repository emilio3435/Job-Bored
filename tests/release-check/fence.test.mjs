/**
 * The release check's network fence, without a browser (findings F6 and the
 * W4 3.4 rules): the Sheets stub answers reads and refuses writes, the server
 * fence refuses a non-loopback socket inside a real Node process, and the
 * egress proxy records and refuses what a subprocess sends.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { LIVE_PORTS, loopbackRule, sheetsAnswer } from "./fence.mjs";
import { SAMPLE_COMPANIES, DOSSIER_COMPANY, sampleRows, PIPELINE_HEADERS, localIso } from "./fixtures.mjs";
import { connectTarget, connectionAllowed, isLoopbackHost, parseAllowedPorts } from "./server-fence.mjs";
import { startEgressProxy, proxyEnv } from "./egress-proxy.mjs";

const SHEET = "https://sheets.googleapis.com/v4/spreadsheets/hermetic-sheet-id-1234567890";

test("fixtures: five fictional rows, and the dossier row is a phone screen tomorrow (conflict C-13)", () => {
  assert.deepEqual([...SAMPLE_COMPANIES], ["Northwind Studio", "Cedar Relay", "Fieldroom", "Harbor Array", "Quarry Lane"]);
  const row = sampleRows().find((r) => r[PIPELINE_HEADERS.indexOf("Company")] === DOSSIER_COMPANY);
  assert.equal(row[PIPELINE_HEADERS.indexOf("Status")], "Phone Screen");
  assert.equal(row[PIPELINE_HEADERS.indexOf("Follow-up Date")], localIso(1));
  for (const r of sampleRows()) assert.equal(r.length, PIPELINE_HEADERS.length);
});

test("loopback rule (C-11): 3847 and 8080 are live-port failures, never re-pointed; only 8644 moves to the check worker", () => {
  const ports = { dashboard: 18580, api: 18581, worker: 18582 };
  assert.equal(LIVE_PORTS.api, 3847);
  assert.equal(loopbackRule(3847, ports), "live-port");
  assert.equal(loopbackRule(8080, ports), "live-port");
  assert.equal(loopbackRule(8644, ports), "repoint-worker");
  assert.equal(loopbackRule(18581, ports), "continue");
  assert.equal(loopbackRule(18582, ports), "continue");
  // Any other loopback port is not ours either (Sol W4-B4).
  assert.equal(loopbackRule(5432, ports), "live-port");
  const text = readFileSync(join(import.meta.dirname, "fence.mjs"), "utf8");
  assert.doesNotMatch(text, /ports\.api\]|\[LIVE_PORTS\.api\]/, "no table maps 3847 to the check API");
});

test("sheets stub: reads get the sample rows, the tab list or empty values", () => {
  const pipeline = sheetsAnswer("GET", new URL(`${SHEET}/values/Pipeline!A:ZZ`));
  assert.deepEqual(pipeline.values[0], PIPELINE_HEADERS);
  assert.equal(pipeline.values.length, 6);
  const tabs = sheetsAnswer("GET", new URL(`${SHEET}?fields=sheets(properties(sheetId,title))`));
  assert.deepEqual(tabs.sheets.map((s) => s.properties.title), ["Pipeline", "Blacklist", "DiscoveryRuns"]);
  const batch = sheetsAnswer("GET", new URL(`${SHEET}/values:batchGet?ranges=Blacklist!A:Z&ranges=DiscoveryRuns!A:Z`));
  assert.deepEqual(batch.valueRanges.map((v) => v.values), [[], []]);
  assert.deepEqual(sheetsAnswer("GET", new URL(`${SHEET}/values/Blacklist!A:Z`)).values, []);
  assert.deepEqual(sheetsAnswer("POST", new URL(`${SHEET}/developerMetadata:search`)), {});
});

test("sheets stub: every write is refused (null), so the fence records it", () => {
  assert.equal(sheetsAnswer("PUT", new URL(`${SHEET}/values/Pipeline!M2?valueInputOption=USER_ENTERED`)), null);
  assert.equal(sheetsAnswer("POST", new URL(`${SHEET}/values/Pipeline!A1:append`)), null);
  assert.equal(sheetsAnswer("POST", new URL(`${SHEET}:batchUpdate`)), null);
});

test("server fence: loopback and IPC pass; everything else is outbound", () => {
  for (const host of ["127.0.0.1", "localhost", "::1", "[::1]", "127.0.0.2", "", undefined]) assert.equal(isLoopbackHost(host), true, String(host));
  for (const host of ["example.com", "10.0.0.1", "0.0.0.0", "192.168.1.2", "128.0.0.1"]) assert.equal(isLoopbackHost(host), false, host);
  assert.deepEqual(connectTarget([[{ host: "example.com", port: 443 }, () => {}]]), { ipc: false, host: "example.com", port: 443 });
  assert.deepEqual(connectTarget([443, "example.com"]), { ipc: false, host: "example.com", port: 443 });
  assert.deepEqual(connectTarget([{ path: "/tmp/sock" }]), { ipc: true });
  assert.deepEqual(connectTarget(["/tmp/sock"]), { ipc: true });
});

test("server fence: inside a Node process it refuses fetch and net to the outside, logs them, and leaves loopback working", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rc-fence-test-"));
  try {
    const log = join(dir, "egress.jsonl");
    const script = `
      import net from "node:net";
      import { createServer } from "node:http";
      const server = createServer((_q, s) => s.end("ok")).listen(0, "127.0.0.1");
      await new Promise((r) => server.once("listening", r));
      const local = await (await fetch("http://127.0.0.1:" + server.address().port)).text();
      const out = await fetch("https://fence-test.invalid/").then(() => "reached", (e) => String(e.cause && e.cause.code));
      const sock = await new Promise((r) => net.connect({ host: "fence-test.invalid", port: 80 }).on("error", (e) => r(e.code)).on("connect", () => r("reached")));
      server.close();
      console.log(JSON.stringify({ local, out, sock }));
    `;
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      env: {
        PATH: process.env.PATH,
        NODE_OPTIONS: `--import=${pathToFileURL(join(import.meta.dirname, "server-fence.mjs")).href}`,
        JOBBORED_RELEASE_CHECK_EGRESS_LOG: log,
      },
      encoding: "utf8",
      timeout: 30_000,
    });
    assert.equal(run.status, 0, run.stderr);
    const seen = JSON.parse(run.stdout.trim().split("\n").pop());
    assert.deepEqual(seen, { local: "ok", out: "ECONNREFUSED", sock: "ECONNREFUSED" });
    const entries = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.deepEqual(entries.map((e) => `${e.kind} ${e.host}:${e.port}`).sort(), ["socket fence-test.invalid:443", "socket fence-test.invalid:80"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("egress proxy: a CONNECT tunnel and a plain proxied request are recorded and refused", async () => {
  const seen = [];
  const proxy = await startEgressProxy((e) => seen.push(e));
  try {
    const { port } = new URL(proxy.url);
    const connect = await new Promise((done, fail) => {
      const req = request({ host: "127.0.0.1", port, method: "CONNECT", path: "fence-test.invalid:443" });
      req.on("connect", (res, socket) => {
        socket.destroy();
        done(res.statusCode);
      });
      req.on("error", fail);
      req.end();
    });
    assert.equal(connect, 403);
    const plain = await new Promise((done, fail) => {
      const req = request({ host: "127.0.0.1", port, method: "POST", path: "http://fence-test.invalid/submit" }, (res) => {
        res.resume();
        done(res.statusCode);
      });
      req.on("error", fail);
      req.end("x");
    });
    assert.equal(plain, 403);
    assert.deepEqual(seen, [
      { kind: "proxy", method: "CONNECT", target: "fence-test.invalid:443" },
      { kind: "proxy", method: "POST", target: "http://fence-test.invalid/submit" },
    ]);
  } finally {
    await proxy.close();
  }
  const env = proxyEnv("http://127.0.0.1:1");
  assert.equal(env.HTTPS_PROXY, "http://127.0.0.1:1");
  // Empty on purpose (Sol W4-B4): a subprocess's loopback request goes through the refusing proxy too.
  assert.equal(env.NO_PROXY, "");
  assert.equal(env.no_proxy, "");
});

test("server fence: on loopback only the allowed ports connect; a disposable 'live' listener gets no connection (Sol W4-B4)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "rc-fence-loopback-"));
  const { createServer } = await import("node:net");
  let liveHits = 0;
  const live = createServer((sock) => {
    liveHits += 1;
    sock.destroy();
  });
  await new Promise((r) => live.listen(0, "127.0.0.1", r));
  const livePort = live.address().port;
  try {
    const log = join(dir, "egress.jsonl");
    const script = `
      import net from "node:net";
      import { createServer } from "node:http";
      const server = createServer((_q, s) => s.end("ok")).listen(Number(process.env.CHECK_PORT || 0), "127.0.0.1");
      await new Promise((r) => server.once("listening", r));
      const local = await (await fetch("http://127.0.0.1:" + server.address().port)).text();
      const liveFetch = await fetch("http://127.0.0.1:${livePort}/").then(() => "reached", (e) => String(e.cause && e.cause.code));
      const liveSock = await new Promise((r) => net.connect({ host: "localhost", port: ${livePort} }).on("error", (e) => r(e.code)).on("connect", () => r("reached")));
      server.close();
      console.log(JSON.stringify({ local, liveFetch, liveSock }));
    `;
    const { createServer: makeProbe } = await import("node:net");
    const probe = makeProbe();
    await new Promise((r) => probe.listen(0, "127.0.0.1", r));
    const checkPort = probe.address().port;
    await new Promise((r) => probe.close(r));
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      env: {
        PATH: process.env.PATH,
        CHECK_PORT: String(checkPort),
        NODE_OPTIONS: `--import=${pathToFileURL(join(import.meta.dirname, "server-fence.mjs")).href}`,
        JOBBORED_RELEASE_CHECK_EGRESS_LOG: log,
        JOBBORED_RELEASE_CHECK_ALLOWED_PORTS: String(checkPort),
      },
      encoding: "utf8",
      timeout: 30_000,
    });
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(JSON.parse(run.stdout.trim().split("\n").pop()), { local: "ok", liveFetch: "ECONNREFUSED", liveSock: "ECONNREFUSED" });
    assert.equal(liveHits, 0, "the disposable live listener was never connected to");
    const entries = readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(entries.length, 2);
    for (const e of entries) {
      assert.equal(e.kind, "loopback");
      assert.equal(e.port, livePort);
    }
  } finally {
    await new Promise((r) => live.close(r));
    rmSync(dir, { recursive: true, force: true });
  }
});

test("server fence: the allowed-port list parses, and without one loopback stays open", () => {
  assert.equal(parseAllowedPorts(""), null);
  assert.equal(parseAllowedPorts(undefined), null);
  assert.deepEqual([...parseAllowedPorts("18580, 18581,18582,x,70000")], [18580, 18581, 18582]);
  const allowed = parseAllowedPorts("18580");
  assert.equal(connectionAllowed({ ipc: false, host: "127.0.0.1", port: 18580 }, allowed), true);
  for (const port of [8080, 3847, 8644]) assert.equal(connectionAllowed({ ipc: false, host: "127.0.0.1", port }, allowed), false, String(port));
  assert.equal(connectionAllowed({ ipc: false, host: "example.com", port: 18580 }, allowed), false);
  assert.equal(connectionAllowed({ ipc: true }, allowed), true);
  assert.equal(connectionAllowed({ ipc: false, host: "127.0.0.1", port: 8644 }, null), true);
});
