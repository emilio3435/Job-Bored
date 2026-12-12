/* global window -- evaluated in the browser page */
/**
 * The browser fence in a real headless Chromium (Sol W4-B5, W4-B4), against
 * disposable listeners only: a "dashboard" that redirects to a "live" port,
 * a popup opened straight at the live port, and a /__proxy/ read that names
 * another worker port. The live listener must see no request at all, and
 * each attempt must land in livePortHits.
 *
 * Needs Playwright's Chromium (PLAYWRIGHT_BROWSERS_PATH on this Mac); skips
 * with a reason when no browser can be launched.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { installReleaseFence } from "./fence.mjs";
import { startAllowlistProxy } from "./egress-proxy.mjs";

/** @param {(req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => void} handler */
async function listen(handler) {
  const server = createServer(handler);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { server, port: /** @type {any} */ (server.address()).port };
}

test("browser fence: redirects, popups and proxy reads never reach a non-check loopback port", async (t) => {
  let chromium;
  try {
    ({ chromium } = await import("@playwright/test"));
  } catch {
    t.skip("@playwright/test is not installed");
    return;
  }
  const liveHits = [];
  const live = await listen((req, res) => {
    liveHits.push(req.url);
    res.end("live");
  });
  const dash = await listen((req, res) => {
    if (req.url === "/go") {
      res.writeHead(302, { location: `http://127.0.0.1:${live.port}/redirected` });
      return res.end();
    }
    res.setHeader("content-type", "text/html");
    res.end("<!doctype html><title>dash</title><p>dash</p>");
  });
  const ports = { dashboard: dash.port, api: dash.port + 1, worker: dash.port + 2 };
  // Same launch as playwright.config.mjs: Chromium's own stack goes through the allowlisting proxy.
  const escaped = [];
  const proxy = await startAllowlistProxy([ports.dashboard, ports.api, ports.worker], (e) => escaped.push(e));
  let browser;
  try {
    browser = await chromium.launch({ headless: true, args: [`--proxy-server=${proxy.url}`, "--proxy-bypass-list=<-loopback>"] });
  } catch (err) {
    await proxy.close();
    live.server.close();
    dash.server.close();
    t.skip(`no Chromium: ${String(err && err.message).split("\n")[0]}`);
    return;
  }
  try {
    const context = await browser.newContext({ serviceWorkers: "block" });
    const page = await context.newPage();
    const records = await installReleaseFence(page, ports);
    await page.goto(`http://127.0.0.1:${dash.port}/`);
    // 1. A navigation that redirects to the live port: the route sees only
    // /go, so the transport proxy must catch the followed redirect.
    await page.goto(`http://127.0.0.1:${dash.port}/go`).catch(() => {});
    await page.goto(`http://127.0.0.1:${dash.port}/`);
    // 2. A popup whose very first request is the live port.
    const [popup] = await Promise.all([
      page.waitForEvent("popup"),
      page.evaluate((p) => window.open(`http://127.0.0.1:${p}/popup`), live.port),
    ]);
    await popup.waitForLoadState().catch(() => {});
    // 3. A dashboard proxy read naming a worker port that is not the check's.
    const proxied = await page.evaluate(async (p) => (await fetch(`/__proxy/local-health?port=${p}`)).status, live.port);
    assert.equal(proxied, 503);
    assert.deepEqual(liveHits, [], "the disposable live listener received nothing");
    assert.ok(
      escaped.some((e) => e.target === `http://127.0.0.1:${live.port}/redirected`),
      `the followed redirect reached the refusing proxy: ${JSON.stringify(escaped)}`,
    );
    const hits = records.livePortHits.join("\n");
    assert.match(hits, new RegExp(`127\\.0\\.0\\.1:${live.port}/popup`));
    assert.match(hits, new RegExp(`/__proxy/local-health\\?port=${live.port}`));
    await context.close();
  } finally {
    await browser.close();
    await proxy.close();
    await new Promise((r) => live.server.close(r));
    await new Promise((r) => dash.server.close(r));
  }
});
