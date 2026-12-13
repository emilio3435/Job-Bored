/**
 * C4: the browser JobBored starts to print PDFs cannot reach anything but
 * this computer (server/materials-pdf.mjs PDF_BROWSER_WALL). No product path
 * loads a URL in it, so the wall shuts loopback too, and this proof expects
 * nothing to arrive anywhere.
 *
 * The proof does not rest on a proxy the browser may ignore (Chrome on macOS
 * takes its proxy from the system settings, not HTTP_PROXY). It reads the
 * browser's own network log (--log-net-log, written by its network stack),
 * and it listens on every address of this computer, loopback and LAN, where
 * a request that got past the wall would arrive. The browser is also given
 * HTTP_PROXY, HTTPS_PROXY and ALL_PROXY pointing at that listener, as the
 * release check gives the API (Chrome on Linux reads them), so a browser
 * that fell back to the environment's proxy is caught too.
 *
 * The browser is the one the product picks, launched by the product's own
 * code (launchPdfBrowser, launchOptions): JOBBORED_CHROMIUM_PATH when set,
 * else Playwright's build, else an installed Chrome, Chromium or Edge. Its
 * name is printed. A real PDF is printed through openPdfSession, then a page
 * with no request routing tries the outside (a name, a literal IPv4 and IPv6
 * address, this computer's LAN and loopback addresses, a WebSocket, WebRTC),
 * then the browser idles with its background features running. The test skips only when this machine has no browser
 * JobBored could print with.
 *
 * The outside addresses are reserved ones (RFC 2606 .example, RFC 5737
 * 192.0.2.0/24, RFC 3849 2001:db8::/32) and this computer's own LAN address,
 * so even a broken wall sends nothing to anyone's server from the page.
 *
 * Evidence run only: JOBBORED_PDF_WALL_PROOF_REMOVE=1 strips the wall in
 * this test's launch wrapper (never in the product), and the test must fail.
 */
/* global RTCPeerConnection, WebSocket */
import assert from "node:assert/strict";
import { createSocket } from "node:dgram";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  ensureBrowsersPath,
  findInstalledBrowser,
  importPlaywright,
  launchPdfBrowser,
  openPdfSession,
  PDF_BROWSER_WALL,
} from "../server/materials-pdf.mjs";
import { outsideAttempts, outsideProblems, readNetLog } from "./pdf-browser-netlog.mjs";

const REMOVE_WALL = process.env.JOBBORED_PDF_WALL_PROOF_REMOVE === "1";
const IDLE_MS = 12_000;
const OUTSIDE_NAME = "pdf-wall-check.example";
const OUTSIDE_V4 = "192.0.2.1";
const OUTSIDE_V6 = "2001:db8::1";

/** This computer's own addresses beyond loopback: where an escaped request would land. */
function lanAddresses() {
  const all = Object.values(networkInterfaces()).flat().filter((a) => a && !a.internal);
  const v4 = all.find((a) => a.family === "IPv4" && !a.address.startsWith("169.254."))?.address || "";
  const v6 = all.find((a) => a.family === "IPv6" && !/^fe80:/i.test(a.address))?.address || "";
  return { v4, v6 };
}

/**
 * A TCP listener (HTTP, WebSocket upgrades, proxy requests) and a UDP one on
 * every address, loopback included, recording every arrival.
 */
async function startCatchers() {
  /** @type {string[]} */
  const arrivals = [];
  const http = createServer((req, res) => {
    arrivals.push(`http ${req.method} ${req.url}`);
    res.end("this computer");
  });
  http.on("connection", (socket) => arrivals.push(`tcp to ${socket.localAddress}`));
  http.on("connect", (req, socket) => {
    arrivals.push(`proxy CONNECT ${req.url}`);
    socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
  });
  http.on("upgrade", (_req, socket) => socket.destroy());
  /* Every address, IPv6 and IPv4; a machine without IPv6 gets IPv4 only. */
  const listen = (/** @type {string} */ host) =>
    new Promise((done, fail) => {
      http.once("error", fail);
      http.listen({ port: 0, host }, () => {
        http.off("error", fail);
        done(undefined);
      });
    });
  await listen("::").catch(() => listen("0.0.0.0"));
  const tcpPort = /** @type {import("node:net").AddressInfo} */ (http.address()).port;
  const bindUdp = (/** @type {"udp4" | "udp6"} */ type, /** @type {string} */ host) =>
    new Promise((done, fail) => {
      const socket = createSocket(type === "udp6" ? { type, ipv6Only: false } : { type });
      socket.once("error", fail);
      socket.bind(0, host, () => {
        socket.off("error", fail);
        done(socket);
      });
    });
  const udp = /** @type {import("node:dgram").Socket} */ (await bindUdp("udp6", "::").catch(() => bindUdp("udp4", "0.0.0.0")));
  udp.on("message", (_msg, from) => arrivals.push(`udp from ${from.address}`));
  const udpPort = udp.address().port;
  return {
    tcpPort,
    udpPort,
    arrivals,
    close: async () => {
      http.closeAllConnections?.();
      await new Promise((done) => http.close(() => done(undefined)));
      await new Promise((done) => udp.close(() => done(undefined)));
    },
  };
}

/**
 * The product's Playwright, with each launch's options recorded and the
 * browser's network log added. The product's own arguments are untouched,
 * except in the evidence run, which strips the wall here. The browser's
 * environment names a proxy (the catcher), as a runner's might.
 * @param {string} logPath
 * @param {string} proxyUrl
 * @param {(args: string[]) => string[]} [alter]
 */
async function loggingPlaywright(logPath, proxyUrl, alter = (args) => args) {
  const proxyEnv = { HTTP_PROXY: proxyUrl, HTTPS_PROXY: proxyUrl, ALL_PROXY: proxyUrl, http_proxy: proxyUrl, https_proxy: proxyUrl, all_proxy: proxyUrl, NO_PROXY: "", no_proxy: "" };
  const real = await importPlaywright();
  /** @type {{ options: any, browser: any, error: unknown }[]} */
  const launches = [];
  const chromium = {
    async launch(/** @type {any} */ options) {
      const args = alter([...(options.args || [])]);
      const entry = { options: { ...options, args }, browser: /** @type {any} */ (null), error: /** @type {unknown} */ (null) };
      launches.push(entry);
      try {
        entry.browser = await real.chromium.launch({
          ...options,
          env: { ...process.env, ...proxyEnv },
          args: [...args, `--log-net-log=${logPath}`, "--net-log-capture-mode=Everything"],
        });
        return entry.browser;
      } catch (error) {
        entry.error = error;
        throw error;
      }
    },
  };
  return { chromium, launches };
}

/**
 * Inside a page with no request routing: try the outside every way a page
 * can, and this computer's loopback (which no product path loads either).
 * @param {any} page
 * @param {{ tcpPort: number, udpPort: number, lan: { v4: string, v6: string } }} where
 */
async function tryTheOutside(page, { tcpPort, udpPort, lan }) {
  const fetches = {
    name: `https://${OUTSIDE_NAME}/`,
    ipv4: `http://${OUTSIDE_V4}/`,
    ipv6: `http://[${OUTSIDE_V6}]/`,
    ...(lan.v4 ? { lanIpv4: `http://${lan.v4}:${tcpPort}/` } : {}),
    ...(lan.v6 ? { lanIpv6: `http://[${lan.v6}]:${tcpPort}/` } : {}),
    loopback: `http://127.0.0.1:${tcpPort}/`,
  };
  const sockets = {
    websocketName: `wss://${OUTSIDE_NAME}/`,
    ...(lan.v4 ? { websocketLan: `ws://${lan.v4}:${tcpPort}/` } : {}),
  };
  const stun = lan.v4 ? `stun:${lan.v4}:${udpPort}` : `stun:${OUTSIDE_V4}:3478`;
  await page.setContent("<!doctype html><title>outside</title>");
  return page.evaluate(
    async (/** @type {{ fetches: Record<string, string>, sockets: Record<string, string>, stun: string }} */ { fetches, sockets, stun }) => {
      /** @type {Record<string, string>} */
      const out = {};
      await Promise.all([
        ...Object.entries(fetches).map(async ([key, url]) => {
          try {
            await fetch(url, { mode: "no-cors", signal: AbortSignal.timeout(5_000) });
            out[key] = "loaded";
          } catch (error) {
            out[key] = `failed (${/** @type {Error} */ (error).message})`;
          }
        }),
        ...Object.entries(sockets).map(
          ([key, url]) =>
            new Promise((done) => {
              const ws = new WebSocket(url);
              const finish = (/** @type {string} */ how) => {
                out[key] = how;
                done(undefined);
              };
              ws.onopen = () => finish("opened");
              ws.onerror = () => finish("failed");
              setTimeout(() => finish("failed (timeout)"), 5_000);
            }),
        ),
        new Promise((done) => {
          const pc = new RTCPeerConnection({ iceServers: [{ urls: stun }] });
          /** @type {string[]} */
          const found = [];
          const finish = () => {
            out.webrtc = found.length ? `candidates: ${found.join(", ")}` : "no candidates";
            pc.close();
            done(undefined);
          };
          pc.onicecandidate = (event) => (event.candidate ? found.push(event.candidate.type || "?") : finish());
          pc.createDataChannel("x");
          pc.createOffer().then((offer) => pc.setLocalDescription(offer));
          setTimeout(finish, 5_000);
        }),
      ]);
      return out;
    },
    { fetches, sockets, stun },
  );
}

/**
 * One run: the product's browser, a real PDF, the page's attempts, an idle,
 * and what the browser's own log and the catchers saw.
 * @param {{ alter?: (args: string[]) => string[], idleMs?: number, pdf?: boolean }} [options]
 */
async function walledRun({ alter, idleMs = IDLE_MS, pdf = true } = {}) {
  ensureBrowsersPath();
  const dir = mkdtempSync(join(tmpdir(), "jb-pdf-offline-"));
  const logPath = join(dir, "net-log.json");
  const catchers = await startCatchers();
  const lan = lanAddresses();
  const wrapped = await loggingPlaywright(logPath, `http://127.0.0.1:${catchers.tcpPort}`, alter);
  try {
    /* The product's choice of browser, with the product's options. */
    let launched;
    try {
      launched = await launchPdfBrowser(wrapped.chromium, findInstalledBrowser);
    } catch (error) {
      if (/** @type {{ code?: string }} */ (error)?.code === "pdf_browser_missing") return { missing: true, why: String(/** @type {any} */ (error).cause?.message || "").split("\n")[0] };
      throw error;
    }
    const entry = wrapped.launches[wrapped.launches.length - 1];
    const browserName = `${launched.found.name} ${launched.browser.version()} (${launched.found.source}${entry.options.executablePath ? `, ${entry.options.executablePath}` : ""})`;
    /** @type {any} */
    let printed = null;
    if (pdf) {
      /* A real PDF through the product's session, on this same browser. */
      const session = await openPdfSession({ playwrightImport: async () => ({ chromium: { launch: async () => launched.browser } }), timeoutMs: 60_000 });
      assert.ok(session, "the product's PDF session opened");
      const html = "<!doctype html><html><head><style>@page{size:8.5in 11in;margin:0}body{margin:0}.page{width:8.5in;height:11in;padding:.5in;box-sizing:border-box;font:12pt serif}</style></head><body><article class=\"page\"><h1>Offline proof</h1><p>Printed with no network.</p></article></body></html>";
      printed = await session.pdf(html, join(dir, "proof.pdf"));
      printed.head = readFileSync(join(dir, "proof.pdf")).subarray(0, 5).toString("latin1");
    }
    const page = await launched.browser.newPage();
    const inPage = await tryTheOutside(page, { tcpPort: catchers.tcpPort, udpPort: catchers.udpPort, lan });
    await page.close();
    await new Promise((done) => setTimeout(done, idleMs));
    await launched.browser.close();
    assert.ok(existsSync(logPath), `the browser wrote no network log at ${logPath}, so this proof would be blind`);
    const log = readNetLog(logPath);
    assert.ok(log.events.length > 0, "the browser's network log is empty, so this proof would be blind");
    return { missing: false, browserName, args: entry.options.args, printed, inPage, lan, found: outsideAttempts(log), arrivals: [...catchers.arrivals], events: log.events.length };
  } finally {
    await catchers.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

/** @param {string[]} args @param {RegExp} drop */
const without = (args, drop) => args.filter((arg) => !drop.test(arg));
const WALL = new Set(PDF_BROWSER_WALL);
const stripWall = (/** @type {string[]} */ args) => args.filter((arg) => !WALL.has(arg));

test("the PDF browser cannot reach anything but this computer, by its own network log", { timeout: 180_000 }, async (t) => {
  const run = await walledRun(REMOVE_WALL ? { alter: stripWall } : {});
  if (run.missing) {
    t.skip(`no browser JobBored can print with is on this machine: Playwright's build is not downloaded (${run.why}) and no Chrome, Chromium or Edge is installed`);
    return;
  }
  t.diagnostic(`PDF browser: ${run.browserName}`);
  t.diagnostic(`wall: ${REMOVE_WALL ? "REMOVED (evidence run)" : PDF_BROWSER_WALL.join(" ")}`);
  t.diagnostic(`net log: ${run.events} events; outside requests the browser started: ${run.found.requests.join(", ") || "none"}`);
  t.diagnostic(`in the page: ${JSON.stringify(run.inPage)}`);
  if (run.found.routeChecks.length) t.diagnostic(`route checks (UDP connect, no packet sent): ${run.found.routeChecks.join(", ")}`);

  assert.equal(run.printed.head, "%PDF-", "the product printed a real PDF");
  assert.ok(run.printed.pages >= 1, "the PDF has a page");
  for (const arg of PDF_BROWSER_WALL) assert.equal(run.args.includes(arg) || REMOVE_WALL, true, `the product launched the browser with ${arg}`);

  /* The log saw the page's attempt, so a clean log below is not a blind one. */
  assert.ok(run.found.requests.some((url) => url.includes(OUTSIDE_NAME)), `the net log recorded the page's request to ${OUTSIDE_NAME}`);
  assert.deepEqual(outsideProblems(run.found), [], "no outside name resolved or was looked up, no socket was opened to an outside address, no request went to any proxy but the wall's");
  assert.deepEqual(run.found.resolves.filter((r) => r.resolved && !/^\d|:/.test(r.host)).map((r) => r.host), [], "every outside name failed to resolve");
  assert.deepEqual(run.arrivals, [], "nothing arrived at this computer's addresses (LAN, loopback, the environment's proxy)");

  for (const key of ["name", "ipv4", "ipv6", "lanIpv4", "lanIpv6", "loopback", "websocketName", "websocketLan"]) {
    if (key in run.inPage) assert.match(run.inPage[key], /^failed/, `the page's ${key} attempt failed`);
  }
  assert.doesNotMatch(run.inPage.webrtc, /srflx|relay|host/, "WebRTC gathered no route out");
});

/* Each lock alone keeps the page in, with a proxy named in the environment: if a future browser ignores one flag, the other still holds. */
for (const [lock, drop] of /** @type {[string, RegExp][]} */ ([
  ["the resolver rule alone", /^--proxy-(server|bypass-list)=/],
  ["the dead proxy alone", /^--host-resolver-rules=/],
])) {
  test(`${lock} stops every outside attempt from the page`, { timeout: 120_000, skip: REMOVE_WALL ? "evidence run" : false }, async (t) => {
    const run = await walledRun({ alter: (args) => without(args, drop), idleMs: 3_000, pdf: false });
    if (run.missing) {
      t.skip("no browser JobBored can print with is on this machine");
      return;
    }
    t.diagnostic(`PDF browser: ${run.browserName}; in the page: ${JSON.stringify(run.inPage)}`);
    assert.deepEqual(run.found.connects.map((c) => `${c.kind} ${c.address}`), [], "no socket was opened to an outside address");
    assert.deepEqual(run.found.lookups, [], "no outside name was looked up");
    assert.deepEqual(run.arrivals, [], "nothing arrived at this computer's addresses (LAN, loopback, the environment's proxy)");
  });
}
