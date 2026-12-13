// W3-S2 (spec 3.5.3, acceptance 1): the window's navigation rule. Only the
// app origin stays in the window; web and mail links go to the browser;
// everything else is blocked, including look-alikes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyUrl, createRateLimit, schemeOf } from "../nav-policy.mjs";

const APP = "http://localhost:8080";

test("the app origin is app, paths and queries included", () => {
  for (const url of ["http://localhost:8080/", "http://localhost:8080/?beat=google", "http://localhost:8080/#role/abc", "http://localhost:8080/profile"]) {
    assert.equal(classifyUrl(url, APP), "app", url);
  }
});

test("another port, another loopback name, the web and mail are external", () => {
  for (const url of ["http://localhost:8081/", "http://127.0.0.1:8080/", "https://example.com", "https://localhost:8080/", "mailto:someone@example.com"]) {
    assert.equal(classifyUrl(url, APP), "external", url);
  }
});

test("other schemes, blanks and garbage are blocked", () => {
  for (const url of ["file:///etc/passwd", "javascript:alert(1)", "data:text/html,hi", "blob:http://localhost:8080/abc", "jobbored://open", "about:blank", "", "not a url", "chrome://settings", "http://"]) {
    assert.equal(classifyUrl(url, APP), "block", url);
  }
  assert.equal(classifyUrl(undefined, APP), "block");
  assert.equal(classifyUrl(42, APP), "block");
});

test("credentials and look-alike hosts are never the app", () => {
  assert.notEqual(classifyUrl("http://localhost:8080@evil.test/", APP), "app");
  assert.notEqual(classifyUrl("http://localhost.evil.test:8080/", APP), "app");
  assert.notEqual(classifyUrl("http://user:pw@localhost:8080/", APP), "app");
  assert.equal(classifyUrl("http://localhost.evil.test:8080/", APP), "external");
});

test("logs get the scheme only", () => {
  assert.equal(schemeOf("javascript:alert(document.cookie)"), "javascript:");
  assert.equal(schemeOf("FILE:///Users/x"), "file:");
  assert.equal(schemeOf("??"), "(unparsable)");
});

test("the external opener allows five per ten seconds", () => {
  let t = 0;
  const limit = createRateLimit({ max: 5, windowMs: 10_000, now: () => t });
  for (let i = 0; i < 5; i += 1) assert.equal(limit.tryTake(), true);
  assert.equal(limit.tryTake(), false);
  t = 9_999;
  assert.equal(limit.tryTake(), false);
  t = 10_000;
  assert.equal(limit.tryTake(), true);
});
