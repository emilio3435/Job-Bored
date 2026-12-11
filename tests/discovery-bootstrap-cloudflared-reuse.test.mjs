/**
 * Lane C (tunnel-leak repair): the cloudflared quick-tunnel path in
 * scripts/bootstrap-local-discovery.mjs must reuse a live tunnel for the port
 * (like the ngrok path does via pickNgrokPublicUrl) and, when no live tunnel
 * exists, kill only OUR OWN stale quick-tunnel processes for that port before
 * spawning — never ngrok, named tunnels, or foreign processes.
 *
 * The spawn tail of ensureCloudflareQuickTunnel is intentionally untested
 * here: it detaches a real cloudflared process. Coverage targets the reuse
 * early-return plus the ownership predicate and kill funnel every kill
 * decision flows through.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
  ensureCloudflareQuickTunnel,
  isOwnCloudflaredQuickTunnelCommand,
  killOwnStaleCloudflaredQuickTunnels,
  processStartMatchesRecord,
  parseProcessTable,
  readLoggedQuickTunnelUrl,
} from "../scripts/bootstrap-local-discovery.mjs";

describe("isOwnCloudflaredQuickTunnelCommand — ownership predicate", () => {
  it("matches our own quick tunnel argv for the port", () => {
    assert.equal(
      isOwnCloudflaredQuickTunnelCommand(
        "cloudflared tunnel --url http://127.0.0.1:8644",
        8644,
      ),
      true,
    );
    // Homebrew-style absolute binary path.
    assert.equal(
      isOwnCloudflaredQuickTunnelCommand(
        "/opt/homebrew/bin/cloudflared tunnel --url http://127.0.0.1:8644",
        8644,
      ),
      true,
    );
    // localhost spelling of the same target.
    assert.equal(
      isOwnCloudflaredQuickTunnelCommand(
        "cloudflared tunnel --url http://localhost:8644",
        8644,
      ),
      true,
    );
  });

  it("rejects named tunnels, ngrok, and foreign processes", () => {
    // User-managed NAMED tunnel: stable, never ours to kill.
    assert.equal(
      isOwnCloudflaredQuickTunnelCommand("cloudflared tunnel run jobbored-discovery", 8644),
      false,
    );
    // ngrok, even for the right port.
    assert.equal(
      isOwnCloudflaredQuickTunnelCommand("ngrok http 8644", 8644),
      false,
    );
    // Bare cloudflared invocations carry no --url.
    assert.equal(
      isOwnCloudflaredQuickTunnelCommand("cloudflared --version", 8644),
      false,
    );
    assert.equal(isOwnCloudflaredQuickTunnelCommand("", 8644), false);
    assert.equal(isOwnCloudflaredQuickTunnelCommand("node server.mjs", 8644), false);
  });

  it("rejects quick tunnels for other ports (with digit-boundary matching)", () => {
    assert.equal(
      isOwnCloudflaredQuickTunnelCommand(
        "cloudflared tunnel --url http://127.0.0.1:9999",
        8644,
      ),
      false,
    );
    // :864 must not prefix-match :8644.
    assert.equal(
      isOwnCloudflaredQuickTunnelCommand(
        "cloudflared tunnel --url http://127.0.0.1:8644",
        864,
      ),
      false,
    );
    assert.equal(
      isOwnCloudflaredQuickTunnelCommand(
        "cloudflared tunnel --url http://127.0.0.1:8644",
        "nope",
      ),
      false,
    );
  });
});

describe("parseProcessTable — ps output parsing", () => {
  it("parses pid/command rows and skips garbage plus our own PID", () => {
    const text = [
      "  123 cloudflared tunnel --url http://127.0.0.1:8644",
      ` ${process.pid} node scripts/bootstrap-local-discovery.mjs`,
      "not a row",
      "",
      "  456 ngrok http 8644",
    ].join("\n");
    assert.deepEqual(parseProcessTable(text), [
      { pid: 123, command: "cloudflared tunnel --url http://127.0.0.1:8644" },
      { pid: 456, command: "ngrok http 8644" },
    ]);
    assert.deepEqual(parseProcessTable(""), []);
  });
});

describe("killOwnStaleCloudflaredQuickTunnels — only the PID bootstrap spawned", () => {
  const OWN = "cloudflared tunnel --url http://127.0.0.1:8644";
  const RECORDED_AT = Date.parse("2026-12-11T10:00:00Z");

  function run(overrides = {}) {
    const signaled = [];
    const removed = [];
    let slept = 0;
    const killedPromise = killOwnStaleCloudflaredQuickTunnels(8644, {
      pidFile: "/tmp/never-read.pid.json",
      readPidRecord: () => ({ pid: 111, port: 8644, startedAtMs: RECORDED_AT }),
      readCommand: () => OWN,
      readProcessStartMs: () => RECORDED_AT - 1_000,
      killPid: (pid) => signaled.push(pid),
      removePidRecord: (file) => removed.push(file),
      sleepImpl: async (ms) => {
        slept += ms;
      },
      ...overrides,
    });
    return { killedPromise, signaled, removed, slept: () => slept };
  }

  it("signals the recorded PID when it still runs our quick tunnel for the port", async () => {
    const r = run();
    assert.deepEqual(await r.killedPromise, [111]);
    assert.deepEqual(r.signaled, [111]);
    assert.equal(r.removed.length, 1);
    assert.ok(r.slept() > 0);
  });

  it("leaves a user-started cloudflared on the same port alone (no record)", async () => {
    // B7: the user ran the very same argv themselves; bootstrap never spawned
    // it, so there is no PID record and nothing is signalled.
    const r = run({
      readPidRecord: () => null,
      readCommand: () => {
        throw new Error("must not look up processes without a record");
      },
    });
    assert.deepEqual(await r.killedPromise, []);
    assert.deepEqual(r.signaled, []);
  });

  it("does not signal a reused PID that now runs something else", async () => {
    const r = run({ readCommand: () => "/usr/bin/some-other-app --serve" });
    assert.deepEqual(await r.killedPromise, []);
    assert.deepEqual(r.signaled, []);
    assert.equal(r.removed.length, 1, "the stale record is dropped");
  });

  it("does not signal a reused PID running identical argv that started after the record", async () => {
    // The OS reused our old PID for a cloudflared the user started later with
    // the very same argv: the command matches, the start time does not.
    const later = run({ readProcessStartMs: () => RECORDED_AT + 60_000 });
    assert.deepEqual(await later.killedPromise, []);
    assert.deepEqual(later.signaled, []);
    const unknown = run({ readProcessStartMs: () => NaN });
    assert.deepEqual(await unknown.killedPromise, [], "unknown start time kills nothing");
    const noStamp = run({ readPidRecord: () => ({ pid: 111, port: 8644, startedAtMs: NaN }) });
    assert.deepEqual(await noStamp.killedPromise, [], "a record without startedAt kills nothing");
  });

  it("processStartMatchesRecord allows only a start just before the record", () => {
    assert.equal(processStartMatchesRecord(RECORDED_AT - 1_000, RECORDED_AT), true);
    assert.equal(processStartMatchesRecord(RECORDED_AT + 1_500, RECORDED_AT), true, "lstart rounding");
    assert.equal(processStartMatchesRecord(RECORDED_AT + 5_000, RECORDED_AT), false);
    assert.equal(processStartMatchesRecord(RECORDED_AT - 60_000, RECORDED_AT), false);
  });

  it("ignores a record for another port, and tolerates an already-gone PID", async () => {
    const other = run({ readPidRecord: () => ({ pid: 111, port: 9999 }) });
    assert.deepEqual(await other.killedPromise, []);
    assert.deepEqual(other.signaled, []);
    const gone = run({
      killPid: () => {
        throw new Error("ESRCH");
      },
    });
    assert.deepEqual(await gone.killedPromise, []);
  });

  it("never enumerates the process table", () => {
    const src = readFileSync(
      new URL("../scripts/bootstrap-local-discovery.mjs", import.meta.url),
      "utf8",
    );
    const start = src.indexOf("async function killOwnStaleCloudflaredQuickTunnels(");
    const body = src.slice(start, src.indexOf("\n}\n", start));
    assert.doesNotMatch(body, /"-ax"|listOwn|parseProcessTable/);
  });
});

describe("readLoggedQuickTunnelUrl — log URL truth", () => {
  it("returns the newest URL, or empty when the log is missing or URL-less", () => {
    const dir = mkdtempSync(join(tmpdir(), "jobbored-tunnel-log-"));
    try {
      const logPath = join(dir, "discovery-tunnel.log");
      assert.equal(readLoggedQuickTunnelUrl(join(dir, "missing.log")), "");
      writeFileSync(logPath, "starting up, no url yet\n", "utf8");
      assert.equal(readLoggedQuickTunnelUrl(logPath), "");
      writeFileSync(
        logPath,
        [
          "2024-02-13T10:30:00Z INF |  https://old-dead.trycloudflare.com  |",
          "2024-02-14T10:30:01Z INF |  https://new-live.trycloudflare.com  |",
        ].join("\n"),
        "utf8",
      );
      assert.equal(readLoggedQuickTunnelUrl(logPath), "https://new-live.trycloudflare.com");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("ensureCloudflareQuickTunnel — reuse-or-kill", () => {
  it("reuses the logged URL when it still serves this worker (no spawn, no kill)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "jobbored-tunnel-reuse-"));
    try {
      const logPath = join(dir, "discovery-tunnel.log");
      writeFileSync(
        logPath,
        "2024-02-14T10:30:01Z INF |  https://live-abc.trycloudflare.com  |\n",
        "utf8",
      );
      const seen = [];
      const result = await ensureCloudflareQuickTunnel(8644, {
        logPath,
        verifyIdentity: async (url) => {
          seen.push(url);
          return { ok: true, healthUrl: `${url}/health` };
        },
        findPids: () => {
          throw new Error("reuse must not enumerate processes");
        },
        killPid: () => {
          throw new Error("reuse must not kill anything");
        },
      });
      assert.deepEqual(result, {
        publicUrl: "https://live-abc.trycloudflare.com",
        startedTunnel: false,
      });
      assert.deepEqual(seen, ["https://live-abc.trycloudflare.com"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
