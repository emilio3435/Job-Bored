/* ============================================
   COMMAND CENTER v2 — Discovery Setup-Wizard UI
   Pure-presentation builders extracted from app.js (Phase 1a).

   Classic-global IIFE under window.JobBoredDiscoveryWizard.ui — NOT an ES
   module (matches every sibling discovery-wizard-*.js). Loaded BEFORE app.js,
   so the app.js helper bridge is read LAZILY inside each function via
   window.JobBoredDiscoveryWizard.ui.host, never captured at IIFE top.
   ============================================ */
(() => {
  const root =
    window.JobBoredDiscoveryWizard || (window.JobBoredDiscoveryWizard = {});
  const ui = root.ui || (root.ui = {});

  // Lazy bridge to app.js helpers. app.js publishes ui.host AFTER this file
  // runs, so host() resolves at call time — never captured at IIFE load.
  function host() {
    return window.JobBoredDiscoveryWizard.ui.host;
  }

  // Re-check the "Finish setup — X of 2" card against fresh completion
  // state. Best-effort: a missing banner module never blocks the caller.
  function refreshWhatsNextBannerBestEffort() {
    try {
      const banner =
        typeof window !== "undefined" &&
        window.JobBoredApp &&
        window.JobBoredApp.whatsNextBanner;
      if (banner && typeof banner.refreshBanner === "function") {
        void Promise.resolve(banner.refreshBanner()).catch(() => {});
      }
    } catch (_) {
      /* banner refresh is best-effort */
    }
  }

  // Onboarding funnel telemetry — best-effort, looked up lazily so a missing
  // module never breaks the chain. See onboarding-telemetry.js.
  function emitOnboardingEvent(step, detail) {
    try {
      const t = window.JobBoredOnboardingTelemetry;
      if (t && typeof t.emit === "function") t.emit(step, detail);
    } catch (_) {
      /* telemetry is non-critical */
    }
  }

  // ==== moved from app.js (Phase 1a) ====
function createWizardNode(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text != null) el.textContent = text;
  return el;
}

// Normalize a user-pasted discovery webhook URL. Auto-append `/webhook`
// when the URL has no path (e.g. the bare ts.net origin that
// `tailscale serve --bg 8644` prints) so the saved config always
// points at the worker's webhook route. The hosted helper
// `normalizeDiscoveryWebhookIdentity` is the source of truth for
// host-validation; this is a thin /webhook-appender that preserves
// any other path the user might have entered.
function ensureDiscoveryWebhookUrl(raw) {
  const s = typeof raw === "string" ? raw.trim().replace(/\/+$/, "") : "";
  if (!s) return "";
  try {
    const u = new URL(s);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    if (u.pathname === "" || u.pathname === "/") {
      u.pathname = "/webhook";
    }
    return u.toString().replace(/\/$/, "");
  } catch (_) {
    return s;
  }
}

function appendWizardParagraph(
  parent,
  text,
  className = "discovery-setup-wizard__copy",
) {
  if (!text) return null;
  const p = createWizardNode("p", className, text);
  parent.appendChild(p);
  return p;
}

function appendWizardList(parent, items) {
  const list = createWizardNode("ul", "discovery-setup-wizard__list");
  items.filter(Boolean).forEach((item) => {
    const li = document.createElement("li");
    li.textContent = item;
    list.appendChild(li);
  });
  parent.appendChild(list);
  return list;
}

function appendWizardCodeBlock(parent, text, copyLabel = "Copy") {
  if (!text) return null;
  const row = createWizardNode("div", "scraper-setup-copyrow");
  const code = createWizardNode("pre", "scraper-setup-code", text);
  const button = createWizardNode("button", "btn-copy-scraper", copyLabel);
  button.type = "button";
  button.addEventListener("click", () => {
    host().copyTextToClipboard(text);
  });
  row.append(code, button);
  parent.appendChild(row);
  return row;
}

// Where the local dev server runs from (GET /__proxy/local-runtime, loopback
// only). Known even when discovery-local-bootstrap.json is missing, which is
// exactly when the user needs a Terminal command that works from any folder.
let discoveryLocalRuntimeHints = null;
let discoveryLocalRuntimeHintsPromise = null;

function isLocalWizardOrigin() {
  try {
    const hostname = String(
      (window && window.location && window.location.hostname) || "",
    ).toLowerCase();
    return (
      hostname === "localhost" ||
      hostname === "127.0.0.1" ||
      hostname === "[::1]" ||
      hostname === "::1"
    );
  } catch (_) {
    return false;
  }
}

function normalizeDiscoveryRuntimeHints(data) {
  if (!data || typeof data !== "object") return null;
  const repoRoot = typeof data.repoRoot === "string" ? data.repoRoot.trim() : "";
  if (!repoRoot) return null;
  const node = data.nodeRuntime && typeof data.nodeRuntime === "object" ? data.nodeRuntime : {};
  return {
    repoRoot,
    desktopRuntime: data.desktopRuntime === true,
    bootstrapStatePath:
      typeof data.bootstrapStatePath === "string"
        ? data.bootstrapStatePath.trim()
        : "",
    nodeRuntime: {
      kind: node.kind === "electron" || node.kind === "missing" ? node.kind : "node",
      execPath: typeof node.execPath === "string" ? node.execPath.trim() : "",
    },
    wranglerAvailable: data.wranglerAvailable !== false,
    jobboredHome:
      typeof data.jobboredHome === "string" ? data.jobboredHome.trim() : "",
  };
}

function loadDiscoveryLocalRuntimeHints() {
  if (discoveryLocalRuntimeHints) {
    return Promise.resolve(discoveryLocalRuntimeHints);
  }
  if (discoveryLocalRuntimeHintsPromise) return discoveryLocalRuntimeHintsPromise;
  if (!isLocalWizardOrigin() || typeof fetch !== "function") {
    return Promise.resolve(null);
  }
  discoveryLocalRuntimeHintsPromise = Promise.resolve()
    .then(() => fetch("/__proxy/local-runtime", { cache: "no-store" }))
    .then((res) => (res && res.ok ? res.json() : null))
    .then((data) => {
      discoveryLocalRuntimeHints = normalizeDiscoveryRuntimeHints(data);
      if (!discoveryLocalRuntimeHints) discoveryLocalRuntimeHintsPromise = null;
      return discoveryLocalRuntimeHints;
    })
    .catch(() => {
      discoveryLocalRuntimeHintsPromise = null;
      return null;
    });
  return discoveryLocalRuntimeHintsPromise;
}

function getDiscoveryRuntimeHints(runtime) {
  const data =
    runtime &&
    runtime.localBootstrapState &&
    runtime.localBootstrapState.data;
  const fromState =
    (data && typeof data.repoRoot === "string" && data.repoRoot.trim()) || "";
  const server = discoveryLocalRuntimeHints;
  return {
    // The server's own folder wins: it is where the dashboard runs now.
    repoRoot: (server && server.repoRoot) || fromState,
    desktopRuntime: !!(server && server.desktopRuntime),
    bootstrapStatePath: (server && server.bootstrapStatePath) || "",
    nodeRuntime: (server && server.nodeRuntime) || { kind: "node", execPath: "" },
    wranglerAvailable: !server || server.wranglerAvailable !== false,
    jobboredHome: (server && server.jobboredHome) || "",
    serverKnown: !!server,
  };
}

function quoteWizardShellPath(raw) {
  // Double quotes; escape the characters the shell still expands inside them.
  return `"${String(raw).replace(/(["\\$`])/g, "\\$1")}"`;
}

function buildRunInRepoCommand(repoRoot, cmd) {
  const c = String(cmd || "").trim();
  if (!c) return "";
  const root = String(repoRoot || "").trim();
  if (!root) return c;
  return `cd ${quoteWizardShellPath(root)} && ${c}`;
}

// The desktop app's bundled copy has no npm scripts, and its dashboard reads
// state from ~/.jobbored, so `npm run <x>` becomes the script itself with
// JOBBORED_DESKTOP=1 (scripts/lib/paths.mjs bootstrapStatePath).
const DESKTOP_NPM_SCRIPT_FILES = {
  "discovery:bootstrap-local": "scripts/bootstrap-local-discovery.mjs",
  "cloudflare-relay:deploy": "scripts/deploy-cloudflare-relay.mjs",
};

// How to run Node for a desktop command: the app's own binary as Node when
// the server says so (always present, even without Node.js installed), else
// `node` from PATH.
function desktopNodeInvocation(hints) {
  const node = (hints && hints.nodeRuntime) || {};
  if (node.kind === "electron" && node.execPath) {
    return `ELECTRON_RUN_AS_NODE=1 ${quoteWizardShellPath(node.execPath)}`;
  }
  return "node";
}

function adaptDiscoveryCommandForRuntime(cmd, hints) {
  const c = String(cmd || "").trim();
  if (!c || !hints || !hints.desktopRuntime) return c;
  const match = c.match(/^npm run ([\w:-]+)(?:\s+--(?=\s|$))?(.*)$/);
  if (!match || !DESKTOP_NPM_SCRIPT_FILES[match[1]]) return c;
  const rest = match[2].trim();
  const parts = ["JOBBORED_DESKTOP=1"];
  if (hints.jobboredHome) {
    // The app's own data folder, when it was launched with a custom one.
    parts.push(`JOBBORED_HOME=${quoteWizardShellPath(hints.jobboredHome)}`);
  }
  parts.push(
    desktopNodeInvocation(hints),
    DESKTOP_NPM_SCRIPT_FILES[match[1]],
  );
  if (
    match[1] === "discovery:bootstrap-local" &&
    hints.bootstrapStatePath &&
    !/(^|\s)--state-file(\s|=|$)/.test(rest)
  ) {
    // Write exactly where this dashboard reads the state file.
    parts.push("--state-file", quoteWizardShellPath(hints.bootstrapStatePath));
  }
  if (rest) parts.push(rest);
  return parts.join(" ");
}

/** The one line a user pastes into Terminal, from any folder. */
function buildDiscoveryTerminalCommand(cmd, hints) {
  const h = hints || {};
  return buildRunInRepoCommand(h.repoRoot, adaptDiscoveryCommandForRuntime(cmd, h));
}

/**
 * Plain-language prerequisite for a command, or "" when nothing is missing:
 * Node.js for node/npm commands, and wrangler (via npx, Node.js) for the
 * relay deploy.
 */
function discoveryCommandPrerequisiteNote(rawCmd, hints) {
  const c = String(rawCmd || "").trim();
  const h = hints || {};
  const isRelayDeploy = /cloudflare-relay:deploy|deploy-cloudflare-relay\.mjs/.test(c);
  if (isRelayDeploy && h.wranglerAvailable === false) {
    return "This step uses Cloudflare's wrangler tool, which needs Node.js. Install Node.js from nodejs.org first, then run the command.";
  }
  const usesNode = /^(npm|node|npx)\b/.test(c);
  const node = h.nodeRuntime || {};
  if (usesNode && node.kind === "missing" && !(h.desktopRuntime && node.execPath)) {
    return "This command needs Node.js. Install it from nodejs.org first, then run the command.";
  }
  return "";
}

/** The .command file body: the same quoting as the clipboard command. */
function buildDiscoveryRunCommandFileBody(repoRoot, cmd) {
  const c = String(cmd || "").trim();
  if (!c) return "";
  const root = String(repoRoot || "").trim();
  const lines = [
    "#!/bin/bash",
    "# Generated by JobBored discovery setup wizard.",
    "# Double-click to run: opens Terminal here and executes the command.",
    "set -e",
  ];
  if (root) lines.push(`cd ${quoteWizardShellPath(root)}`);
  lines.push(c);
  // Keep terminal open after the command exits so the user can read output.
  lines.push("echo");
  lines.push('echo "[JobBored] Done. You can close this window."');
  return lines.join("\n") + "\n";
}

function downloadDiscoveryRunCommandFile(repoRoot, cmd, suggestedName) {
  const body = buildDiscoveryRunCommandFileBody(repoRoot, cmd);
  if (!body) return;
  const blob = new Blob([body], { type: "text/x-shellscript" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = suggestedName || "jobbored-run.command";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  host().showToast(
    "Downloaded. On macOS: right-click → Open the first time (Gatekeeper). After that, double-click to run.",
    "info",
    true,
  );
}

function appendWizardRunInTerminalBlock(parent, runtime, options) {
  const opts = options && typeof options === "object" ? options : {};
  const rawCmd = String(opts.command || "").trim();
  if (!rawCmd) return null;
  const wrap = createWizardNode(
    "div",
    "discovery-wizard-runblock",
  );
  fillWizardRunInTerminalBlock(wrap, runtime, opts, rawCmd);
  parent.appendChild(wrap);
  if (!getDiscoveryRuntimeHints(runtime).serverKnown && isLocalWizardOrigin()) {
    // First render may predate the server hints; redraw in place once they
    // arrive so the command always carries the folder.
    void loadDiscoveryLocalRuntimeHints().then((hints) => {
      if (!hints) return;
      while (wrap.firstChild) wrap.removeChild(wrap.firstChild);
      fillWizardRunInTerminalBlock(wrap, runtime, opts, rawCmd);
    });
  }
  return wrap;
}

function fillWizardRunInTerminalBlock(wrap, runtime, opts, rawCmd) {
  const hints = getDiscoveryRuntimeHints(runtime);
  const repoRoot = hints.repoRoot;
  const cmd = adaptDiscoveryCommandForRuntime(rawCmd, hints);
  const combined = buildRunInRepoCommand(repoRoot, cmd);
  // Plain-English instruction line. No more "where do I run this?"
  appendWizardParagraph(
    wrap,
    repoRoot
      ? "Open Terminal anywhere on your computer, paste this one line, press Enter. It changes into your JobBored folder and runs the command."
      : "Open Terminal in your JobBored repo folder, paste this, press Enter.",
    "discovery-setup-wizard__copy discovery-setup-wizard__copy--bold",
  );
  // Combined "cd repo && cmd" block.
  appendWizardCodeBlock(wrap, combined, "Copy command");
  const prerequisite = discoveryCommandPrerequisiteNote(rawCmd, hints);
  if (prerequisite) {
    appendWizardParagraph(
      wrap,
      prerequisite,
      "settings-field-hint settings-field-hint--compact",
    );
  }
  // Optional macOS .command shortcut. Hidden if we don't know the repo path
  // (the script would just be the bare command, which isn't worth a download).
  if (repoRoot) {
    const dlRow = createWizardNode(
      "div",
      "discovery-wizard-runblock__dlrow",
    );
    const dlHint = createWizardNode(
      "span",
      "settings-field-hint settings-field-hint--compact",
      "macOS shortcut:",
    );
    const dlBtn = createWizardNode(
      "button",
      "btn-modal-secondary discovery-wizard-runblock__dlbtn",
      "↓ Download run-in-terminal file",
    );
    dlBtn.type = "button";
    dlBtn.title =
      "Downloads a .command file. Double-click it to open Terminal in your repo and run the command (macOS only).";
    dlBtn.addEventListener("click", () => {
      downloadDiscoveryRunCommandFile(
        repoRoot,
        cmd,
        opts.fileName || "jobbored-run.command",
      );
    });
    dlRow.append(dlHint, dlBtn);
    wrap.appendChild(dlRow);
  }
}

function appendWizardCallout(parent, text) {
  if (!text) return null;
  const card = createWizardNode("div", "discovery-setup-wizard__callout");
  appendWizardParagraph(card, text, "discovery-setup-wizard__callout-text");
  parent.appendChild(card);
  return card;
}

function appendWizardInput(parent, options) {
  const o = options && typeof options === "object" ? options : {};
  const wrap = createWizardNode("div", "discovery-wizard-field");
  const label = createWizardNode("label", "field-label", o.label || "");
  label.htmlFor = o.id;
  const input =
    o.multiline === true
      ? createWizardNode("textarea", "modal-input modal-textarea")
      : createWizardNode("input", "modal-input");
  input.id = o.id;
  if (o.multiline !== true) {
    input.type = o.type || "text";
  } else if (Number.isFinite(o.rows)) {
    input.rows = o.rows;
  } else {
    input.rows = 3;
  }
  input.placeholder = o.placeholder || "";
  input.value = o.value || "";
  input.addEventListener("input", (event) => {
    if (typeof o.onInput === "function") {
      o.onInput(String(event.target.value || ""));
    }
  });
  wrap.append(label, input);
  if (o.hint) {
    appendWizardParagraph(
      wrap,
      o.hint,
      "settings-field-hint settings-field-hint--compact",
    );
  }
  parent.appendChild(wrap);
  return input;
}

function appendWizardResultCard(parent, result, titleOverride) {
  if (!result || typeof result !== "object") return null;
  const tone =
    result.ok === true
      ? result.kind === "stub_only"
        ? "warning"
        : "success"
      : "warning";
  const card = createWizardNode(
    "div",
    `discovery-setup-wizard__summary-card discovery-setup-wizard__summary-card--${tone}`,
  );
  appendWizardParagraph(
    card,
    titleOverride || result.message || "Latest result",
    "discovery-setup-wizard__card-title",
  );
  if (result.detail) {
    appendWizardParagraph(card, result.detail, "discovery-setup-wizard__copy");
  }
  if (result.remediation) {
    const lines = result.remediation.split("\n").filter((l) => l.trim());
    if (lines.length > 1) {
      const intro = lines[0];
      const steps = lines.slice(1);
      appendWizardParagraph(
        card,
        intro,
        "discovery-setup-wizard__copy discovery-setup-wizard__copy--bold",
      );
      const ol = createWizardNode(
        "ol",
        "discovery-setup-wizard__list discovery-setup-wizard__list--ordered",
      );
      steps.forEach((step) => {
        const li = document.createElement("li");
        li.textContent = step.replace(/^\d+\.\s*/, "");
        ol.appendChild(li);
      });
      card.appendChild(ol);
    } else {
      appendWizardParagraph(
        card,
        `Next step: ${result.remediation}`,
        "discovery-setup-wizard__copy",
      );
    }
  }
  if (result.suggestedUrl) {
    appendWizardSuggestedUrlBlock(card, result);
  }
  if (result.suggestedCommand) {
    appendWizardSuggestedCommandBlock(card, result);
  }
  parent.appendChild(card);
  return card;
}

function classifyDiscoverySuggestedUrl(result) {
  const kind = String(result && result.kind ? result.kind : "").toLowerCase();
  const url = String(result && result.suggestedUrl ? result.suggestedUrl : "");
  if (
    kind.includes("worker") ||
    /workers\.dev/i.test(url) ||
    /\bworker[-.]/i.test(url)
  ) {
    return {
      kind: "worker",
      label: "Use this Worker URL",
      caption:
        "This is the public Cloudflare Worker URL the dashboard should POST to.",
      applyHint:
        "Saved to Discovery drawer → Connection → Discovery webhook URL when you click Use it.",
      settingsField: "settingsDiscoveryWebhookUrl",
    };
  }
  if (kind.includes("tunnel") || /ngrok/i.test(url) || /\.ngrok-free/.test(url)) {
    return {
      kind: "tunnel",
      label: "Use this tunnel URL",
      caption:
        "This is the public ngrok URL forwarding to your local server.",
      applyHint:
        "Saved to your discovery transport config when you click Use it.",
      settingsField: null, // no direct settings field — kept in transport state
    };
  }
  if (kind.includes("webhook") || /\/webhook\b/i.test(url)) {
    return {
      kind: "webhook",
      label: "Use this webhook URL",
      caption: "This is your discovery webhook endpoint.",
      applyHint:
        "Saved to Discovery drawer → Connection → Discovery webhook URL when you click Use it.",
      settingsField: "settingsDiscoveryWebhookUrl",
    };
  }
  return {
    kind: "generic",
    label: "Copy URL",
    caption: "",
    applyHint: "",
    settingsField: null,
  };
}

function appendWizardSuggestedUrlBlock(card, result) {
  const url = String(result.suggestedUrl || "").trim();
  if (!url) return;
  const meta = classifyDiscoverySuggestedUrl(result);
  if (meta.caption) {
    appendWizardParagraph(
      card,
      meta.caption,
      "discovery-setup-wizard__copy discovery-setup-wizard__copy--bold",
    );
  }
  const row = createWizardNode("div", "scraper-setup-copyrow");
  const code = createWizardNode("pre", "scraper-setup-code", url);
  // Primary "Use this URL" action — applies it where it belongs (settings
  // field today; transport state callers handle their own apply-on-detect
  // path elsewhere). Falls back to clipboard so users always have an out.
  const primary = createWizardNode(
    "button",
    "btn-copy-scraper btn-copy-scraper--primary",
    meta.label,
  );
  primary.type = "button";
  primary.addEventListener("click", () => {
    let applied = false;
    if (meta.settingsField) {
      const el = document.getElementById(meta.settingsField);
      if (el) {
        el.value = url;
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
        applied = true;
      }
    }
    host().copyTextToClipboard(url);
    host().showToast(
      applied
        ? `Saved to ${meta.kind === "worker" ? "Discovery webhook URL" : "settings"} and copied to clipboard.`
        : "Copied to clipboard.",
      applied ? "success" : "info",
    );
  });
  // Secondary "just copy" so users who don't want auto-apply still have it.
  const copy = createWizardNode("button", "btn-copy-scraper", "Copy only");
  copy.type = "button";
  copy.addEventListener("click", () => {
    host().copyTextToClipboard(url);
    host().showToast("Copied to clipboard.", "info");
  });
  row.append(code, primary);
  if (meta.kind !== "generic") row.append(copy);
  card.appendChild(row);
  if (meta.applyHint) {
    appendWizardParagraph(
      card,
      meta.applyHint,
      "settings-field-hint settings-field-hint--compact",
    );
  }
}

function appendWizardSuggestedCommandBlock(card, result) {
  const cmd = String(result.suggestedCommand || "").trim();
  if (!cmd) return;
  // Use the run-in-terminal helper so users see the same combined cd+command
  // and macOS .command download as the per-step renderers. Repo-aware via
  // the active wizard runtime.
  const runtime = host().getDiscoveryWizardRuntime();
  appendWizardParagraph(
    card,
    "Run this command:",
    "discovery-setup-wizard__copy discovery-setup-wizard__copy--bold",
  );
  appendWizardRunInTerminalBlock(card, runtime, {
    command: cmd,
    fileName: "jobbored-suggested.command",
  });
}

function appendWizardFailureRecoveryCluster(parent, options) {
  const opts = options && typeof options === "object" ? options : {};
  const result = opts.result;
  if (!result || result.ok) return null;
  const wrap = createWizardNode("div", "discovery-wizard-recovery");
  appendWizardParagraph(
    wrap,
    "Stuck? Try one of these:",
    "discovery-setup-wizard__copy discovery-setup-wizard__copy--bold",
  );
  const row = createWizardNode("div", "discovery-wizard-recovery__row");

  // 1) Try again — re-runs the same step action.
  const retryBtn = createWizardNode(
    "button",
    "btn-modal-primary discovery-wizard-recovery__btn",
    "↻ Try again",
  );
  retryBtn.type = "button";
  retryBtn.addEventListener("click", () => {
    void handleDiscoveryWizardAction(opts.retryActionId);
  });
  row.appendChild(retryBtn);

  // 2) Copy AI prompt — copies the diagnose prompt to clipboard.
  if (opts.aiPrompt) {
    const aiBtn = createWizardNode(
      "button",
      "btn-modal-secondary discovery-wizard-recovery__btn",
      "📋 Copy AI assistant prompt",
    );
    aiBtn.type = "button";
    aiBtn.title =
      "Copies a diagnose-and-fix prompt to your clipboard. Paste it into your AI coding assistant (Claude, ChatGPT, Cursor, Factory) and it will walk you through the fix.";
    aiBtn.addEventListener("click", () => {
      host().copyTextToClipboard(opts.aiPrompt);
      host().showToast(
        "AI prompt copied. Paste it into your coding assistant for a guided fix.",
        "success",
      );
    });
    row.appendChild(aiBtn);
  }

  // 3) Skip for now — advances the wizard so advanced users with custom
  // routes aren't blocked by a probe that can't see their setup.
  if (opts.skipToStepId) {
    const skipBtn = createWizardNode(
      "button",
      "btn-modal-secondary discovery-wizard-recovery__btn discovery-wizard-recovery__btn--ghost",
      "Skip for now →",
    );
    skipBtn.type = "button";
    skipBtn.title =
      "Advances past this check. Use this if you have a custom setup the wizard can't auto-detect.";
    skipBtn.addEventListener("click", () => {
      const runtime = host().getDiscoveryWizardRuntime();
      const snapshot = host().getDiscoveryReadinessSnapshot();
      void moveDiscoveryWizardToStep(opts.skipToStepId, {
        snapshot,
        state: { ...(runtime.state || {}), [`${opts.skipKey || "skipped"}`]: true },
      });
      host().showToast(
        "Skipped. You can come back to this step from the rail any time.",
        "info",
      );
    });
    row.appendChild(skipBtn);
  }

  wrap.appendChild(row);
  parent.appendChild(wrap);
  return wrap;
}

function buildDiscoveryWizardMessageCard(runtime) {
  if (!runtime.lastWizardMessage) return null;
  return {
    type: "card",
    title: runtime.lastWizardMessage,
    body:
      runtime.lastWizardMessageTone === "warning"
        ? "Fix the issue above, then continue."
        : "Settings updated.",
  };
}

function normalizeDiscoveryWizardAssistMode(raw, fallback = "") {
  const value = raw == null ? "" : String(raw).trim().toLowerCase();
  if (value === "agent" || value === "manual") return value;
  return fallback;
}

function getDiscoveryWizardAssistMode(stepId, fallback = "manual") {
  const runtime = host().getDiscoveryWizardRuntime();
  const assistModes =
    runtime &&
    runtime.drafts &&
    runtime.drafts.assistModes &&
    typeof runtime.drafts.assistModes === "object"
      ? runtime.drafts.assistModes
      : {};
  return normalizeDiscoveryWizardAssistMode(assistModes[stepId], fallback);
}

function setDiscoveryWizardAssistMode(stepId, mode) {
  const runtime = host().getDiscoveryWizardRuntime();
  const currentAssistModes =
    runtime &&
    runtime.drafts &&
    runtime.drafts.assistModes &&
    typeof runtime.drafts.assistModes === "object"
      ? runtime.drafts.assistModes
      : {};
  host().updateDiscoveryWizardRuntime({
    drafts: {
      assistModes: {
        ...currentAssistModes,
        [stepId]: normalizeDiscoveryWizardAssistMode(mode, "manual"),
      },
    },
  });
}

function appendWizardAssistChooser(parent, options) {
  const o = options && typeof options === "object" ? options : {};
  const stepId = o.stepId || "";
  const choices = Array.isArray(o.choices) ? o.choices.filter(Boolean) : [];
  if (!stepId || !choices.length) return null;
  const activeMode = getDiscoveryWizardAssistMode(stepId, o.defaultMode || "");
  const activeChoice =
    choices.find((choice) => choice.id === activeMode) ||
    choices.find((choice) => choice.id === o.defaultMode) ||
    choices[0];
  const card = createWizardNode(
    "div",
    "discovery-setup-wizard__summary-card discovery-setup-wizard__assist-card",
  );
  appendWizardParagraph(
    card,
    o.title || "Choose how you want to do this.",
    "discovery-setup-wizard__card-title",
  );
  if (o.intro) {
    appendWizardParagraph(card, o.intro, "discovery-setup-wizard__copy");
  }
  const actions = createWizardNode(
    "div",
    "discovery-setup-wizard__assist-actions",
  );
  choices.forEach((choice) => {
    const isActive = choice.id === activeChoice.id;
    const button = createWizardNode(
      "button",
      `discovery-setup-wizard__btn discovery-setup-wizard__btn--${
        isActive ? "secondary" : "ghost"
      }`,
      choice.label || choice.id,
    );
    button.type = "button";
    button.setAttribute("aria-pressed", isActive ? "true" : "false");
    button.addEventListener("click", () => {
      setDiscoveryWizardAssistMode(stepId, choice.id);
      void renderDiscoverySetupWizard();
    });
    actions.appendChild(button);
  });
  card.appendChild(actions);
  if (activeChoice.summary) {
    appendWizardParagraph(
      card,
      activeChoice.summary,
      "discovery-setup-wizard__assist-note",
    );
  }
  if (typeof activeChoice.render === "function") {
    const content = createWizardNode(
      "div",
      "discovery-setup-wizard__assist-content",
    );
    activeChoice.render(content);
    card.appendChild(content);
  }
  parent.appendChild(card);
  return card;
}

function buildDiscoveryBootstrapAgentPrompt(snapshot) {
  const port = host().inferLocalWebhookPort(snapshot.localWebhookUrl || "");
  return [
    "We are in the Job-Bored repo. Prepare the local discovery bootstrap for the wizard.",
    "",
    `Expected local port: ${port}`,
    "",
    "Do this:",
    "1. Run `npm run discovery:bootstrap-local` from the repo root.",
    "2. Prefer the browser-use discovery worker as the local engine. Only use Hermes/OpenClaw if the user intentionally wants the advanced path.",
    "3. If bootstrap needs an ngrok token, local worker start command, or any login step, stop and tell me exactly what is missing.",
    "4. Return the local webhook URL, health URL, ngrok URL, and public target URL you found.",
    "5. Do not edit `app.js` or `index.html`.",
  ].join("\n");
}

function buildDiscoveryLocalHealthAgentPrompt(snapshot) {
  const engineKind = host().getDiscoveryLocalEngineKind(snapshot);
  return [
    "We are in the Job-Bored repo. Fix the local discovery receiver so the wizard health check can pass.",
    "",
    `Current local webhook: ${snapshot.localWebhookUrl || "not detected yet"}`,
    "",
    "Do this:",
    engineKind === "hermes"
      ? "1. The current local path points at Hermes/OpenClaw. If that is intentional, run `hermes gateway run --replace`. Otherwise switch to the browser-use worker with `npm run discovery:worker:start-local`."
      : "1. Start the recommended local browser-use worker with `npm run discovery:worker:start-local`.",
    "2. Confirm the local `/health` endpoint responds successfully.",
    "3. If the local server still does not become healthy, tell me exactly which service, credential, or dependency is missing.",
    "4. Do not edit `app.js` or `index.html`.",
  ].join("\n");
}

function buildDiscoveryTunnelAgentPrompt(snapshot) {
  const port = host().inferLocalWebhookPort(snapshot.localWebhookUrl || "");
  return [
    "We are in the Job-Bored repo. Get the ngrok tunnel ready for the local discovery path.",
    "",
    `Expected local port: ${port}`,
    `Current local webhook: ${snapshot.localWebhookUrl || "not detected yet"}`,
    "",
    "Do this:",
    `1. Detect whether ngrok is already exposing port ${port}.`,
    `2. If not, run \`ngrok http ${port}\`.`,
    "3. Return the public HTTPS ngrok URL only, plus any blocker if ngrok auth is missing.",
    "4. Do not save the ngrok URL as the final dashboard webhook. It is only the downstream target behind the Worker.",
  ].join("\n");
}

/**
 * GFX-S10: how to start JobBored on this machine, from the one substrate
 * sentence (local-server.js localServerHint) B2, B3 and B5 also speak.
 */
function localServerStartHint() {
  try {
    const api = window.JobBoredLocalServer;
    if (api && typeof api.localServerHint === "function") {
      return api.localServerHint();
    }
  } catch (_) {
    /* fall through to the neutral sentence */
  }
  return "start JobBored";
}

function needsServerMessage() {
  return (
    "Couldn't reach JobBored on this computer. To start it, " +
    localServerStartHint() +
    ", then press Check again."
  );
}

/** D6: one name per discovery path, shared with B5 and the shell. */
const DISCOVERY_PATH_NAMES = Object.freeze({
  local_agent: "Just this computer",
  external_endpoint: "Stable URL · Tailscale",
  own_endpoint: "A web address you own",
  no_webhook: "Skip for now",
});

/** D7: what skipping costs, in one line. */
const SKIP_FOR_NOW_CONSEQUENCE =
  "Jobs won't arrive on their own until you connect — you can still add them yourself, and connect any time from Settings.";

function getDiscoveryWizardActionableStep(flow, snapshot) {
  const normalizedFlow = host().mapDiscoveryWizardFlow(flow);
  const state =
    snapshot && typeof snapshot === "object"
      ? snapshot
      : host().getDiscoveryReadinessSnapshot();
  if (normalizedFlow === "external_endpoint") return "existing_endpoint";
  if (normalizedFlow === "no_webhook") return "no_webhook";
  if (state.relayReady && host().isLikelyCloudflareWorkerUrl(state.savedWebhookUrl)) {
    return "verify";
  }
  if (state.tunnelReady) return "relay_deploy";
  if (state.localWebhookReady) return "tunnel";
  if (state.localWebhookUrl) return "local_health";
  return "bootstrap";
}

function getDiscoveryWizardRecommendedFlow(snapshot) {
  const state =
    snapshot && typeof snapshot === "object"
      ? snapshot
      : host().getDiscoveryReadinessSnapshot();
  return host().mapDiscoveryWizardFlow(state.recommendedFlow);
}

function getDiscoveryWizardFlowLabel(flow) {
  if (flow === "external_endpoint") return DISCOVERY_PATH_NAMES.external_endpoint;
  if (flow === "no_webhook") return DISCOVERY_PATH_NAMES.no_webhook;
  return DISCOVERY_PATH_NAMES.local_agent;
}

function getDiscoveryWizardStepTitle(flow) {
  return getDiscoveryWizardFlowLabel(flow);
}

function getDiscoveryWizardSavedEndpointLabel(kind) {
  if (kind === "worker") return "Cloudflare Worker";
  if (kind === "generic_https") return "HTTPS webhook";
  if (kind === "apps_script_stub") return "Apps Script stub";
  if (kind === "local_http") return "localhost (needs relay)";
  return "none";
}


function getDiscoveryWizardRecommendationReason(snapshot) {
  const state =
    snapshot && typeof snapshot === "object"
      ? snapshot
      : host().getDiscoveryReadinessSnapshot();
  if (state.recommendedReason) return state.recommendedReason;
  if (state.savedWebhookKind === "worker") {
    return "A Cloudflare Worker URL is already saved.";
  }
  if (state.savedWebhookKind === "generic_https") {
    return "A webhook URL is already saved.";
  }
  if (state.savedWebhookKind === "apps_script_stub") {
    return "Only the Apps Script stub is saved — upgrade to a real endpoint.";
  }
  if (
    state.savedWebhookKind === "local_http" ||
    state.localWebhookUrl ||
    state.tunnelPublicUrl ||
    state.localBootstrapAvailable
  ) {
    return host().getDiscoveryLocalEngineKind(state) === "hermes"
      ? "A local Hermes route was detected. It can work, but the browser-use worker is the recommended local discovery engine."
      : "A local browser-use worker or local discovery path was detected on this machine.";
  }
  return "No webhook saved yet — pick a path to get started.";
}

function getDiscoveryWizardOptionDetails(flow) {
  const normalizedFlow = host().mapDiscoveryWizardFlow(flow);
  if (normalizedFlow === "external_endpoint") {
    return {
      title: DISCOVERY_PATH_NAMES.external_endpoint,
      bestWhen: "A permanent, private URL straight to your worker.",
      setupTime: "~3 min",
      effort: "Low",
      pros: [
        "Stable URL that never rotates — survives restarts and sleep",
        "Private: no public internet exposure, no relay to deploy or babysit",
        "Fewest moving parts of any option",
      ],
      cons: [
        "Install Tailscale (free) once per device",
        "(Or paste a web address you already own)",
      ],
    };
  }
  if (normalizedFlow === "no_webhook") {
    return {
      title: DISCOVERY_PATH_NAMES.no_webhook,
      bestWhen:
        "You'll add jobs yourself for now, or trigger discovery from cron, GitHub Actions, or n8n.",
      consequence: SKIP_FOR_NOW_CONSEQUENCE,
      setupTime: "Instant here",
      effort: "High (you build the runner)",
      pros: ["Nothing for JobBored to host or keep alive"],
      cons: [
        "No “Run discovery” button — every run is yours to trigger",
        "You build & maintain the trigger, auth, and scheduling outside JobBored",
        "Quick to pick here, but real engineering work to actually run discovery",
      ],
    };
  }
  return {
    title: DISCOVERY_PATH_NAMES.local_agent,
    bestWhen: "Run the worker on this machine and keep discovery fully local.",
    setupTime: "~10 min",
    effort: "Medium–High",
    pros: [
      "Real discovery, entirely on your own hardware",
      "No third-party service in the request path",
    ],
    cons: [
      "You run and keep the worker alive yourself",
      "Reaching it from other devices needs Tailscale (or a tunnel and relay you maintain)",
      "Stops when this computer sleeps — prefer the Tailscale option for a durable link",
    ],
  };
}

function buildDiscoveryWizardOptionCard(flow, snapshot) {
  const option = getDiscoveryWizardOptionDetails(flow);
  const recommended = getDiscoveryWizardRecommendedFlow(snapshot) === flow;
  const body = [];
  if (recommended) {
    body.push(getDiscoveryWizardRecommendationReason(snapshot));
  }
  if (option.consequence) body.push(option.consequence);
  body.push(`Best when: ${option.bestWhen}`);
  body.push(`Setup ${option.setupTime} · ${option.effort} effort`);
  body.push({
    type: "list",
    items: [
      ...(option.pros || []).map((p) => `✓ ${p}`),
      ...(option.cons || []).map((c) => `✗ ${c}`),
    ],
  });
  return {
    type: "card",
    kicker: recommended ? "Recommended" : "",
    recommended,
    title: option.title,
    body,
    flow,
  };
}

function buildDiscoveryPathSelectBody(runtime) {
  const snapshot = runtime.snapshot;
  return [
    {
      type: "option-grid",
      items: [
        buildDiscoveryWizardOptionCard("local_agent", snapshot),
        buildDiscoveryWizardOptionCard("external_endpoint", snapshot),
        buildDiscoveryWizardOptionCard("no_webhook", snapshot),
      ].filter(Boolean),
    },
  ].filter(Boolean);
}

function buildDiscoveryDetectBody(runtime) {
  const snapshot = runtime.snapshot;
  const recovery = snapshot.localRecoveryState || "ok";
  const recoveryCopy = host().getDiscoveryRecoveryCopy(snapshot);
  const foundItems = [];
  const missingItems = [];
  const localEngineLabel = host().getDiscoveryLocalEngineLabel(snapshot);
  // The step-1 check is flow-conditional: ngrok/relay rows are local-agent
  // machinery — on the Tailscale (external_endpoint) flow they read as
  // alarms about plumbing this path doesn't use.
  const isExternalFlow =
    host().mapDiscoveryWizardFlow(
      (runtime.state && runtime.state.flow) || snapshot.recommendedFlow,
    ) === "external_endpoint";

  if (snapshot.sheetConfigured) {
    foundItems.push("Pipeline sheet connected");
  } else {
    missingItems.push("Your sheet isn't connected yet — Connect Sheet sets it up in step 1");
  }

  if (snapshot.savedWebhookUrl) {
    foundItems.push(
      `Webhook URL saved (${getDiscoveryWizardSavedEndpointLabel(snapshot.savedWebhookKind)})`,
    );
  } else {
    missingItems.push("Discovery isn't connected yet");
  }

  if (snapshot.localBootstrapAvailable) {
    foundItems.push("Local config file found");
  }

  if (snapshot.localWebhookUrl) {
    foundItems.push(
      localEngineLabel
        ? `Local engine detected (${localEngineLabel})`
        : "Local server detected",
    );
    if (!snapshot.localWebhookReady) {
      missingItems.push("Local server not responding — needs restart");
    }
  }

  if (!isExternalFlow) {
    if (snapshot.tunnelReady) {
      foundItems.push("Public link to this computer is up");
    } else if (snapshot.localWebhookReady) {
      missingItems.push("The public link to this computer isn't running");
    }

    // D5: plain words; Fix setup (this step's primary) is the one action.
    if (recovery === "tunnel_rotated") {
      missingItems.push(
        "Your saved address still points at an old link — press Fix setup to reconnect it",
      );
    }

    if (snapshot.relayReady || snapshot.savedWebhookKind === "worker") {
      foundItems.push("Permanent address set up");
    } else if (
      snapshot.tunnelReady ||
      snapshot.savedWebhookKind === "local_http"
    ) {
      missingItems.push("The permanent address isn't set up yet");
    }
  } else if (!snapshot.savedWebhookUrl) {
    missingItems.push(
      "No stable URL yet — the next steps set one up over Tailscale automatically",
    );
  }

  if (snapshot.savedWebhookKind === "apps_script_stub") {
    missingItems.push("Saved URL is still the Apps Script stub");
  }

  if (!foundItems.length) {
    foundItems.push("Nothing detected yet — this is a fresh start");
  }

  if (!missingItems.length) {
    missingItems.push("Everything looks good");
  }

  const allItems = [
    ...foundItems.map((i) => `✓ ${i}`),
    ...missingItems.map((i) => `✗ ${i}`),
  ];
  const cards = [];
  if (recovery !== "ok") {
    cards.push({
      type: "card",
      title: recoveryCopy.title,
      body: [...recoveryCopy.detectBody, recoveryCopy.actionHint],
    });
  }
  cards.push({
    type: "card",
    title: "Status",
    body: [{ type: "list", items: allItems }],
  });
  cards.push(buildDiscoveryWizardMessageCard(runtime));
  return cards.filter(Boolean);
}

/**
 * Auto-setup status card for the endpoint step. Renders guidance keyed on
 * drafts.tailscaleAutoState; absent state renders nothing (first visit).
 */
function appendTailscaleAutoSetupStatus(container, runtime) {
  const state = runtime.drafts && runtime.drafts.tailscaleAutoState;
  if (!state) return;
  if (state === "running" || state === "verifying") {
    appendWizardCallout(
      container,
      runtime.drafts.tailscaleAutoDetail || "Working on it…",
    );
    return;
  }
  if (state === "needs_install") {
    const callout = appendWizardCallout(
      container,
      "Tailscale isn't installed yet. It's a free, private network app — install it, sign in, then press Check again. ",
    );
    if (callout && typeof callout.appendChild === "function") {
      const a = createWizardNode("a", "");
      a.href = "https://tailscale.com/download";
      a.target = "_blank";
      a.rel = "noopener";
      a.textContent = "Download Tailscale";
      callout.appendChild(a);
    }
    return;
  }
  if (state === "needs_login") {
    appendWizardCallout(
      container,
      "Tailscale is installed but not signed in. Open the Tailscale app, sign in (any account works), then press Check again.",
    );
    return;
  }
  if (state === "needs_server") {
    // The stop message names the launcher and the Check again below; render
    // it here too, or the card goes silent on exactly the state whose fix
    // is a button press.
    appendWizardCallout(
      container,
      runtime.drafts.tailscaleAutoDetail || needsServerMessage(),
    );
    return;
  }
  if (state === "failed") {
    appendWizardCallout(
      container,
      runtime.drafts.tailscaleAutoDetail ||
        "Automatic setup hit a snag — try again, or paste a URL below.",
    );
  }
}

function buildDiscoveryExistingEndpointBody(runtime) {
  const container = createWizardNode("div", "discovery-wizard-step-body");
  // Say it once: the step description + primary button already promise the
  // one-click path; the body leads with the live status card, and the manual
  // route folds away until asked for.
  appendTailscaleAutoSetupStatus(container, runtime);
  const autoState = runtime.drafts && runtime.drafts.tailscaleAutoState;
  if (
    autoState === "needs_install" ||
    autoState === "needs_login" ||
    autoState === "needs_server"
  ) {
    const recheck = createWizardNode(
      "button",
      "btn-modal-secondary discovery-wizard-recheck",
      "Check again",
    );
    recheck.type = "button";
    recheck.addEventListener("click", () => {
      void handleDiscoveryWizardAction("wizard_tailscale_recheck");
    });
    container.appendChild(recheck);
  }
  const manual = createWizardNode("details", "discovery-wizard-manual");
  const manualSummary = createWizardNode(
    "summary",
    "discovery-wizard-manual__summary",
    DISCOVERY_PATH_NAMES.own_endpoint,
  );
  manual.appendChild(manualSummary);
  appendWizardCodeBlock(manual, "tailscale serve --bg 8644", "Copy command");
  const link = createWizardNode(
    "p",
    "settings-field-hint settings-field-hint--compact",
  );
  link.appendChild(
    document.createTextNode(
      "Paste the full URL including the /webhook path (e.g. https://<machine>.<tailnet>.ts.net/webhook) plus the matching secret below. Walkthrough: ",
    ),
  );
  const selfHostingAnchor = createWizardNode("a", "");
  selfHostingAnchor.href = "docs/SELF-HOSTING.md";
  selfHostingAnchor.target = "_blank";
  selfHostingAnchor.rel = "noopener";
  selfHostingAnchor.textContent = "docs/SELF-HOSTING.md";
  link.appendChild(selfHostingAnchor);
  manual.appendChild(link);
  container.appendChild(manual);
  appendWizardInput(container, {
    id: "discoveryWizardExistingEndpointInput",
    label: "Worker URL (Tailscale, or your own HTTPS endpoint)",
    type: "url",
    value: runtime.drafts.endpointUrl || "",
    placeholder: "https://your-machine.tailXXXX.ts.net/webhook",
    hint: "A stable HTTPS URL. A bare localhost address won't reach other devices.",
    onInput(value) {
      host().updateDiscoveryWizardRuntime({ drafts: { endpointUrl: value } });
    },
  });
  appendWizardInput(container, {
    id: "discoveryWizardExistingEndpointSecretInput",
    label: "Discovery webhook shared secret",
    type: "password",
    value: runtime.drafts.endpointSecret || "",
    placeholder: "Filled automatically by “Set it up for me”",
    hint:
      "“Set it up for me” fills this for you. Pasting manually? Use the worker's BROWSER_USE_DISCOVERY_WEBHOOK_SECRET; leave blank to keep a previously saved one.",
    onInput(value) {
      host().updateDiscoveryWizardRuntime({
        drafts: { endpointSecret: value },
      });
    },
  });
  if (runtime.lastVerificationResult) {
    appendWizardResultCard(container, runtime.lastVerificationResult);
  }
  return container;
}

function buildDiscoveryBootstrapBody(runtime) {
  const snapshot = runtime.snapshot;
  const result = runtime.lastLocalResult;
  const container = createWizardNode("div", "discovery-wizard-step-body");
  if (host().isLocalDashboardOrigin()) {
    appendWizardParagraph(
      container,
      "JobBored can generate the local discovery config from this running dev server, then auto-fill ports, URLs, and tunnel info.",
    );
    appendWizardParagraph(
      container,
      "Use the manual command only if automatic setup reports a missing ngrok token, port conflict, or login step.",
      "settings-field-hint settings-field-hint--compact",
    );
  } else {
    appendWizardParagraph(
      container,
      "This reads your local config file to auto-fill ports, URLs, and tunnel info.",
    );
  }
  appendWizardList(container, [
    `Config file: ${snapshot.localBootstrapAvailable ? "found" : "missing"}`,
    `Local server: ${snapshot.localWebhookUrl || "not detected"}`,
    `Tunnel: ${snapshot.tunnelPublicUrl || "not detected"}`,
  ]);
  appendWizardAssistChooser(container, {
    stepId: "bootstrap",
    title: host().isLocalDashboardOrigin()
      ? "Manual fallback:"
      : "Generate the config file:",
    intro: "",
    defaultMode: host().isLocalDashboardOrigin() ? "manual" : "agent",
    choices: [
      {
        id: "agent",
        label: "AI assistant",
        summary: "Paste this into your AI coding assistant.",
        render(content) {
          appendWizardCodeBlock(
            content,
            buildDiscoveryBootstrapAgentPrompt(snapshot),
            "Copy prompt",
          );
          appendWizardParagraph(
            content,
            host().isLocalDashboardOrigin()
              ? "Use this only if automatic setup cannot complete."
              : "Then press Load config above.",
            "settings-field-hint settings-field-hint--compact",
          );
        },
      },
      {
        id: "manual",
        label: "Terminal",
        summary: "Paste one line into Terminal — no need to find your repo.",
        render(content) {
          appendWizardRunInTerminalBlock(content, runtime, {
            command: "npm run discovery:bootstrap-local",
            fileName: "jobbored-bootstrap.command",
          });
          appendWizardParagraph(
            content,
            host().isLocalDashboardOrigin()
              ? "Use this only if automatic setup cannot complete."
              : "When the command finishes, press Load config above.",
            "settings-field-hint settings-field-hint--compact",
          );
        },
      },
    ],
  });
  appendWizardResultCard(container, result, "Result");
  return container;
}

function buildDiscoveryLocalHealthBody(runtime) {
  const snapshot = runtime.snapshot;
  const localEngineLabel =
    host().getDiscoveryLocalEngineLabel(snapshot) || "local discovery server";
  const container = createWizardNode("div", "discovery-wizard-step-body");
  appendWizardParagraph(
    container,
    `Checking that ${localEngineLabel} is running on this computer.`,
  );
  appendWizardList(container, [
    `Server: ${snapshot.localWebhookUrl || "not found"}`,
    `Status: ${snapshot.localWebhookReady ? "healthy" : "not responding"}`,
  ]);
  if (!snapshot.localWebhookReady) {
    appendWizardAssistChooser(container, {
      stepId: "local_health",
      title: "Start or restart the server:",
      intro: "",
      defaultMode: "agent",
      choices: [
        {
          id: "agent",
          label: "AI assistant",
          summary:
            "Paste this into your AI coding assistant to diagnose and fix.",
          render(content) {
            appendWizardCodeBlock(
              content,
              buildDiscoveryLocalHealthAgentPrompt(snapshot),
              "Copy prompt",
            );
            appendWizardParagraph(
              content,
              "Then press Check health above.",
              "settings-field-hint settings-field-hint--compact",
            );
          },
        },
        {
          id: "manual",
          label: "Terminal",
          summary:
            host().getDiscoveryLocalEngineKind(snapshot) === "hermes"
              ? "Paste one line — no need to find your repo first."
              : "Paste one line — no need to find your repo first.",
          render(content) {
            const cmd =
              host().getDiscoveryLocalEngineKind(snapshot) === "hermes"
                ? "hermes gateway run --replace"
                : "npm run discovery:worker:start-local";
            appendWizardRunInTerminalBlock(content, runtime, {
              command: cmd,
              fileName: "jobbored-start-worker.command",
            });
            if (host().getDiscoveryLocalEngineKind(snapshot) !== "hermes") {
              appendWizardParagraph(
                content,
                "Advanced only: if you intentionally use Hermes/OpenClaw instead, run `hermes gateway run --replace`.",
                "settings-field-hint settings-field-hint--compact",
              );
            }
            appendWizardParagraph(
              content,
              "Leave this terminal running, then press Check health above.",
              "settings-field-hint settings-field-hint--compact",
            );
          },
        },
      ],
    });
  }
  appendWizardResultCard(container, runtime.lastLocalResult, "Result");
  // Failure recovery: surface Try again + Copy AI prompt + Skip when the
  // last health probe failed. Lets users unstick themselves without hunting
  // through the rail or scrolling.
  appendWizardFailureRecoveryCluster(container, {
    result: runtime.lastLocalResult,
    retryActionId: "local_health_check",
    aiPrompt: buildDiscoveryLocalHealthAgentPrompt(snapshot),
    skipToStepId: "tunnel",
    skipKey: "skippedLocalHealth",
  });
  return container;
}

function buildDiscoveryTunnelBody(runtime) {
  const snapshot = runtime.snapshot;
  const localPort = host().inferLocalWebhookPort(snapshot.localWebhookUrl || "");
  const container = createWizardNode("div", "discovery-wizard-step-body");

  const stalePlaceholder = createWizardNode(
    "div",
    "tunnel-stale-banner-wizard-slot",
  );
  stalePlaceholder.id = "wizardTunnelStalePlaceholder";
  container.appendChild(stalePlaceholder);
  void probeAndShowWizardTunnelBanner(
    stalePlaceholder,
    snapshot.tunnelPublicUrl || "",
    localPort,
  );

  appendWizardParagraph(
    container,
    "ngrok creates a public URL that forwards to your local server.",
  );
  appendWizardList(container, [
    `Local server: ${snapshot.localWebhookUrl || "not found"}`,
    `Tunnel: ${snapshot.tunnelPublicUrl || "not detected"}`,
  ]);
  appendWizardAssistChooser(container, {
    stepId: "tunnel",
    title: "Start or detect the tunnel:",
    intro: "",
    defaultMode: "agent",
    choices: [
      {
        id: "agent",
        label: "AI assistant",
        summary: "Paste this into your AI coding assistant.",
        render(content) {
          appendWizardCodeBlock(
            content,
            buildDiscoveryTunnelAgentPrompt(snapshot),
            "Copy prompt",
          );
          appendWizardParagraph(
            content,
            "Then press Detect tunnel above.",
            "settings-field-hint settings-field-hint--compact",
          );
        },
      },
      {
        id: "manual",
        label: "Terminal",
        summary: "Run ngrok in a separate Terminal window — keep it open.",
        render(content) {
          // ngrok doesn't need to be in the repo, but we still offer the
          // .command shortcut so Mac users get one-click. The combined cd
          // is harmless even when not strictly needed.
          appendWizardRunInTerminalBlock(content, runtime, {
            command: `ngrok http ${localPort}`,
            fileName: "jobbored-ngrok.command",
          });
          appendWizardParagraph(
            content,
            "Leave the ngrok terminal open. Then press Detect tunnel above.",
            "settings-field-hint settings-field-hint--compact",
          );
        },
      },
    ],
  });
  appendWizardResultCard(container, runtime.lastLocalResult, "Result");
  // Same recovery cluster as local_health. Skip target is the relay step.
  appendWizardFailureRecoveryCluster(container, {
    result: runtime.lastLocalResult,
    retryActionId: "local_tunnel_detect",
    aiPrompt: buildDiscoveryTunnelAgentPrompt(snapshot),
    skipToStepId: "relay_deploy",
    skipKey: "skippedTunnel",
  });
  return container;
}

async function probeAndShowWizardTunnelBanner(slot, storedTunnelUrl, port) {
  if (!slot || !host().isLocalDashboardOrigin()) return;
  const storedNorm = (storedTunnelUrl || "").replace(/\/+$/, "");
  const liveUrl = await host().probeNgrokFromLocalApi();

  if (!liveUrl && !storedNorm) return;

  const banner = createWizardNode("div", "tunnel-stale-banner");

  const icon = createWizardNode("span", "tunnel-stale-banner__icon");
  icon.setAttribute("aria-hidden", "true");
  icon.innerHTML =
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>';
  banner.appendChild(icon);

  const body = createWizardNode("div", "tunnel-stale-banner__body");
  const title = createWizardNode("p", "tunnel-stale-banner__title");
  const detail = createWizardNode("p", "tunnel-stale-banner__detail");
  body.appendChild(title);
  body.appendChild(detail);
  banner.appendChild(body);

  if (!liveUrl) {
    banner.classList.add("tunnel-stale-banner--down");
    title.textContent = "No ngrok tunnel detected.";
    detail.textContent = `Run ngrok http ${port || "8644"} to bring the public tunnel back up, then click Detect tunnel.`;
  } else if (storedNorm && liveUrl !== storedNorm) {
    title.textContent = "Public tunnel changed.";
    detail.textContent = [
      "ngrok gave your local setup a new public URL.",
      `Previous tunnel: ${storedNorm}`,
      `Current tunnel: ${liveUrl}`,
      "Keep the same Worker URL saved in JobBored. Click Fix setup to redeploy the relay behind it.",
    ].join("\n");
    const action = createWizardNode(
      "button",
      "btn-modal-primary tunnel-stale-banner__action",
      "Fix setup",
    );
    action.type = "button";
    action.addEventListener("click", () => {
      void handleDiscoveryWizardAction("wizard_fix_setup");
    });
    banner.appendChild(action);
  } else {
    return;
  }

  slot.appendChild(banner);
}

function buildDiscoveryRelayBody(runtime) {
  const snapshot = runtime.snapshot;
  const relayApi = host().getDiscoveryWizardRelayApi();
  const model =
    relayApi && typeof relayApi.buildRelayWizardModel === "function"
      ? relayApi.buildRelayWizardModel(snapshot, {
          origin:
            (window.location && typeof window.location.origin === "string"
              ? window.location.origin
              : "") || "*",
          sheetId: host().getSettingsSheetIdValue() || "",
          workerUrl: runtime.drafts.workerUrl || "",
        })
      : null;
  host().updateDiscoveryWizardRuntime({ lastRelayModel: model });
  const container = createWizardNode("div", "discovery-wizard-step-body");
  appendWizardParagraph(
    container,
    "The Cloudflare relay gives you a permanent public URL. It forwards requests to your ngrok tunnel.",
  );
  appendWizardAssistChooser(container, {
    stepId: "relay_deploy",
    title: "Deploy the relay:",
    intro: "",
    defaultMode: "agent",
    choices: [
      {
        id: "agent",
        label: "AI assistant",
        summary:
          "Paste this into your AI coding assistant to deploy automatically.",
        render(content) {
          if (model && model.agentPrompt) {
            appendWizardCodeBlock(content, model.agentPrompt, "Copy prompt");
          } else {
            appendWizardCallout(
              content,
              "Complete the tunnel step first — the relay needs a target URL.",
            );
          }
          appendWizardParagraph(
            content,
            "Then paste the Worker URL below.",
            "settings-field-hint settings-field-hint--compact",
          );
        },
      },
      {
        id: "manual",
        label: "Terminal",
        summary: "Copy the command, paste it into Terminal, then press Enter.",
        render(content) {
          if (model && model.downstreamTargetUrl) {
            appendWizardCodeBlock(
              content,
              model.downstreamTargetUrl,
              "Copy target URL",
            );
          }
          if (model && model.deployCommand) {
            // Same run-in-terminal block as the other steps: the command
            // carries `cd "<JobBored folder>" &&`, so pasting it into a
            // Terminal opened anywhere works.
            appendWizardRunInTerminalBlock(content, runtime, {
              command: model.deployCommand,
              fileName: "jobbored-relay-deploy.command",
            });
          } else {
            appendWizardCallout(
              content,
              "Complete the tunnel step first — the relay needs a target URL.",
            );
          }
          appendWizardParagraph(
            content,
            "When it finishes, paste the Worker URL below.",
            "settings-field-hint settings-field-hint--compact",
          );
        },
      },
    ],
  });
  appendWizardInput(container, {
    id: "discoveryWizardWorkerUrlInput",
    label: "Worker URL",
    type: "url",
    value: runtime.drafts.workerUrl || "",
    placeholder: "https://your-worker.your-subdomain.workers.dev/",
    hint: "The workers.dev URL from the deploy output — not the /forward path.",
    onInput(value) {
      host().updateDiscoveryWizardRuntime({ drafts: { workerUrl: value } });
    },
  });
  appendWizardResultCard(container, runtime.lastRelayResult, "Result");
  return container;
}

function buildDiagnosisChainItem(label, url, statusIcon, statusText) {
  const row = createWizardNode("div", "diag-chain-row");
  const icon = createWizardNode(
    "span",
    `diag-chain-icon diag-chain-icon--${statusIcon}`,
  );
  icon.textContent =
    statusIcon === "ok" ? "✓" : statusIcon === "warn" ? "!" : "✗";
  icon.setAttribute("aria-hidden", "true");
  const copy = createWizardNode("div", "diag-chain-copy");
  const lbl = createWizardNode("span", "diag-chain-label", label);
  copy.appendChild(lbl);
  if (url) {
    const urlEl = createWizardNode("code", "diag-chain-url", url);
    copy.appendChild(urlEl);
  }
  const status = createWizardNode(
    "span",
    `diag-chain-status diag-chain-status--${statusIcon}`,
    statusText,
  );
  copy.appendChild(status);
  row.append(icon, copy);
  return row;
}

function buildDiscoveryVerifyBody(runtime) {
  const snapshot = runtime.snapshot;
  const container = createWizardNode("div", "discovery-wizard-step-body");
  const result = runtime.lastVerificationResult;
  const diagnosis = runtime.lastDownstreamDiagnosis;
  const recovery = snapshot.localRecoveryState || "ok";
  const isDownstreamFailure =
    result && !result.ok && !!diagnosis && diagnosis.ran;

  const endpointUrl =
    snapshot.savedWebhookUrl ||
    runtime.drafts.workerUrl ||
    runtime.drafts.endpointUrl ||
    "missing";

  if (recovery !== "ok") {
    const recoveryCopy = host().getDiscoveryRecoveryCopy(snapshot);
    const recoveryCard = createWizardNode(
      "div",
      "discovery-setup-wizard__summary-card discovery-setup-wizard__summary-card--recovery",
    );
    appendWizardParagraph(
      recoveryCard,
      recoveryCopy.title,
      "discovery-setup-wizard__card-title",
    );
    for (const line of recoveryCopy.detectBody) {
      appendWizardParagraph(recoveryCard, line, "discovery-setup-wizard__copy");
    }
    appendWizardParagraph(
      recoveryCard,
      recoveryCopy.actionHint,
      "discovery-setup-wizard__copy",
    );
    container.appendChild(recoveryCard);
    return container;
  }

  appendWizardParagraph(container, `Testing: ${endpointUrl}`);

  if (isDownstreamFailure && diagnosis && diagnosis.ran) {
    const diagCard = createWizardNode(
      "div",
      "discovery-setup-wizard__summary-card discovery-setup-wizard__summary-card--warning diag-card",
    );

    appendWizardParagraph(
      diagCard,
      "What went wrong",
      "discovery-setup-wizard__card-title",
    );
    appendWizardParagraph(
      diagCard,
      diagnosis.summary,
      "discovery-setup-wizard__copy diag-summary",
    );

    // Detect localhost so we can advertise the one-click auto-heal.
    const isLocalhostHost =
      typeof window !== "undefined" &&
      window.location &&
      (window.location.hostname === "localhost" ||
        window.location.hostname === "127.0.0.1" ||
        window.location.hostname === "[::1]" ||
        window.location.hostname === "::1");

    if (diagnosis.redeployCommand) {
      appendWizardParagraph(
        diagCard,
        "How to redeploy",
        "discovery-setup-wizard__card-title diag-redeploy-title",
      );
      appendWizardParagraph(
        diagCard,
        isLocalhostHost
          ? "One-click fix: click \u201cAuto-fix\u201d below to redeploy the relay against the live ngrok URL \u2014 no terminal needed. (Backup: copy the command if Cloudflare auth is missing.)"
          : "Copy this command, paste it into a terminal opened in the Job-Bored repo, press Enter, then come back here and click Test again. It keeps the same Worker name and updates TARGET_URL to the live ngrok URL.",
        "discovery-setup-wizard__copy diag-redeploy-copy",
      );
      if (isLocalhostHost) {
        // Same renderer as every other step: cd into the folder, desktop-aware.
        appendWizardRunInTerminalBlock(diagCard, runtime, {
          command: diagnosis.redeployCommand,
          fileName: "jobbored-relay-redeploy.command",
        });
      } else {
        appendWizardCodeBlock(
          diagCard,
          diagnosis.redeployCommand,
          "Copy terminal command",
        );
      }
    } else if (
      diagnosis.primaryFix &&
      diagnosis.primaryFix.id === "diag_fix_update_tunnel_and_relay"
    ) {
      appendWizardParagraph(
        diagCard,
        "How to redeploy",
        "discovery-setup-wizard__card-title diag-redeploy-title",
      );
      appendWizardParagraph(
        diagCard,
        "We could not build the deploy command (local webhook path or live tunnel URL missing). Open the Relay deploy step after saving the Live ngrok URL, or from the repo root run: npm run cloudflare-relay:deploy -- --target-url 'https://YOUR-NGROK-HOST/your-webhook-path' --worker-name 'your-existing-worker-name'",
        "discovery-setup-wizard__copy diag-redeploy-copy",
      );
    }

    const chain = createWizardNode("div", "diag-chain");
    chain.appendChild(
      buildDiagnosisChainItem("Relay", endpointUrl, "ok", "OK"),
    );
    const tunnelStatus = diagnosis.tunnel.status;
    chain.appendChild(
      buildDiagnosisChainItem(
        "Tunnel",
        diagnosis.tunnel.url || snapshot.tunnelPublicUrl || "",
        tunnelStatus === "active"
          ? "ok"
          : tunnelStatus === "stale_url"
            ? "warn"
            : "fail",
        tunnelStatus === "active"
          ? "OK"
          : tunnelStatus === "stale_url"
            ? "URL changed — redeploy"
            : "Down",
      ),
    );
    const localStatus = diagnosis.localServer.status;
    chain.appendChild(
      buildDiagnosisChainItem(
        "Server",
        diagnosis.localServer.url || snapshot.localWebhookUrl || "",
        localStatus === "running"
          ? "ok"
          : localStatus === "not_configured"
            ? "warn"
            : "fail",
        localStatus === "running"
          ? "OK"
          : localStatus === "not_configured"
            ? "Not configured"
            : "Down",
      ),
    );
    if (diagnosis.relay.targetMismatch) {
      chain.appendChild(
        buildDiagnosisChainItem(
          "Relay target",
          snapshot.relayTargetUrl || "",
          "warn",
          "Stale — redeploy with current ngrok URL",
        ),
      );
    }
    diagCard.appendChild(chain);

    const fixActions = createWizardNode("div", "diag-fix-actions");

    if (diagnosis.primaryFix) {
      const primaryBtn = createWizardNode(
        "button",
        "btn-modal-primary diag-fix-btn diag-fix-btn--primary",
        diagnosis.primaryFix.label,
      );
      primaryBtn.type = "button";
      primaryBtn.dataset.wizardAction = "action";
      primaryBtn.dataset.actionId = diagnosis.primaryFix.id;
      primaryBtn.dataset.stepId = "verify";
      primaryBtn.dataset.actionKind = "diagnosis_fix";
      if (diagnosis.primaryFix.detail) {
        primaryBtn.title = diagnosis.primaryFix.detail;
      }
      fixActions.appendChild(primaryBtn);
    }

    const secondaryFixes = [];
    if (
      !diagnosis.primaryFix ||
      diagnosis.primaryFix.id !== "diag_fix_local_server"
    ) {
      secondaryFixes.push({
        id: "diag_fix_local_server",
        label: "Check server",
      });
    }
    if (
      !diagnosis.primaryFix ||
      diagnosis.primaryFix.id !== "diag_fix_tunnel"
    ) {
      secondaryFixes.push({
        id: "diag_fix_tunnel",
        label: "Fix tunnel",
      });
    }
    if (
      !diagnosis.primaryFix ||
      (diagnosis.primaryFix.id !== "diag_fix_relay" &&
        diagnosis.primaryFix.id !== "diag_fix_update_tunnel_and_relay")
    ) {
      secondaryFixes.push({
        id: "diag_fix_relay",
        label: "Fix relay",
      });
    }
    secondaryFixes.push({
      id: "diag_rerun_diagnosis",
      label: "Check again",
    });

    secondaryFixes.forEach((fix) => {
      const btn = createWizardNode(
        "button",
        "btn-modal-secondary diag-fix-btn",
        fix.label,
      );
      btn.type = "button";
      btn.dataset.wizardAction = "action";
      btn.dataset.actionId = fix.id;
      btn.dataset.stepId = "verify";
      btn.dataset.actionKind = "diagnosis_fix";
      fixActions.appendChild(btn);
    });

    diagCard.appendChild(fixActions);
    container.appendChild(diagCard);
  } else if (isDownstreamFailure && !diagnosis) {
    const loadingCard = createWizardNode(
      "div",
      "discovery-setup-wizard__summary-card discovery-setup-wizard__summary-card--warning",
    );
    appendWizardParagraph(
      loadingCard,
      "Diagnosing...",
      "discovery-setup-wizard__card-title",
    );
    appendWizardParagraph(
      loadingCard,
      "Checking your server, tunnel, and relay to find what's broken.",
      "discovery-setup-wizard__copy",
    );
    container.appendChild(loadingCard);
  }

  appendWizardResultCard(container, result);
  return container;
}

function buildDiscoveryNoWebhookBody(runtime) {
  return [
    {
      type: "card",
      title: "You can connect later.",
      body: [
        "Add jobs to your sheet yourself, or from GitHub Actions, cron, n8n, or Apps Script triggers.",
      ],
    },
    buildDiscoveryWizardMessageCard(runtime),
  ].filter(Boolean);
}

function buildDiscoveryReadyBody(runtime) {
  const snapshot = runtime.snapshot;
  const cards = [];
  cards.push({
    type: "card",
    title: "Connection summary",
    body: [
      `Engine: ${
        snapshot.localWebhookUrl
          ? host().getDiscoveryLocalEngineSummary(snapshot)
          : snapshot.savedWebhookKind === "generic_https" ||
              snapshot.savedWebhookKind === "worker"
            ? snapshot.savedWebhookUrl
            : snapshot.engineState === "stub_only"
              ? "stub only"
              : "not confirmed"
      }`,
      `Tunnel: ${snapshot.tunnelPublicUrl || "not needed"}`,
      `Webhook URL: ${snapshot.savedWebhookUrl || runtime.drafts.workerUrl || "not saved"}`,
    ],
  });
  if (runtime.lastVerificationResult) {
    cards.push({
      type: "card",
      title: runtime.lastVerificationResult.message || "Test result",
      body: [runtime.lastVerificationResult.detail || "Verification complete."],
    });
  }
  return cards;
}

function buildDiscoveryWizardSteps(runtime) {
  const flow = host().mapDiscoveryWizardFlow(runtime.state.flow);
  const steps = [];
  const detectRecovery =
    runtime.snapshot &&
    runtime.snapshot.localRecoveryState &&
    runtime.snapshot.localRecoveryState !== "ok";
  const missingSheet = !!(runtime.snapshot && runtime.snapshot.sheetConfigured === false);
  steps.push({
    id: "detect",
    label: "Your setup",
    title: detectRecovery
      ? "Local setup needs recovery"
      : "Current setup status",
    description: detectRecovery
      ? "Part of discovery on this computer has stopped. Fix setup restarts it."
      : "What's already connected and what still needs work.",
    body: () => buildDiscoveryDetectBody(host().getDiscoveryWizardRuntime()),
    // One action per blocked state (D1): a stopped stack is Fix setup, a
    // missing sheet is Connect Sheet (D4), and only then Continue.
    actions: detectRecovery
      ? [
          {
            id: "wizard_fix_setup",
            label: "Fix setup",
            variant: "primary",
          },
        ]
      : missingSheet
        ? [
            {
              id: "wizard_connect_sheet",
              label: "Connect Sheet",
              variant: "primary",
            },
          ]
        : [
            {
              id: "wizard_review_options",
              label: "Continue",
              variant: "primary",
            },
          ],
    secondaryActions: [
      ...(detectRecovery
        ? [
            {
              id: "wizard_review_options",
              label: "Choose a different path",
              variant: "secondary",
            },
          ]
        : []),
      {
        id: "wizard_refresh_detect",
        label: "Check again",
        variant: "secondary",
      },
      ...(detectRecovery
        ? [
            {
              id: "wizard_show_manual_steps",
              label: "Show manual steps",
              variant: "secondary",
            },
          ]
        : []),
    ],
  });
  steps.push({
    id: "path_select",
    label: "Choose how",
    title: "How do you want to connect discovery?",
    description: "Click a card to choose your setup path.",
    body: () => buildDiscoveryPathSelectBody(host().getDiscoveryWizardRuntime()),
    actions: [],
    secondaryActions: [],
  });

  if (flow === "external_endpoint") {
    steps.push({
      id: "existing_endpoint",
      label: "Connect",
      title: "Connect a stable URL (Tailscale).",
      description:
        "One click sets everything up over Tailscale — or paste a web address you already own.",
      body: () =>
        buildDiscoveryExistingEndpointBody(host().getDiscoveryWizardRuntime()),
      actions: [
        {
          id: "wizard_tailscale_autosetup",
          label: "Set it up for me",
          variant: "primary",
        },
        {
          id: "wizard_verify_existing_endpoint",
          label: "Save and verify a pasted URL",
          variant: "secondary",
        },
      ],
    });
  } else if (flow === "no_webhook") {
    steps.push({
      id: "no_webhook",
      label: "Connect",
      title: "Skip connecting for now.",
      description: SKIP_FOR_NOW_CONSEQUENCE,
      body: () => buildDiscoveryNoWebhookBody(host().getDiscoveryWizardRuntime()),
      actions: [
        {
          id: "wizard_complete_no_webhook",
          label: DISCOVERY_PATH_NAMES.no_webhook,
          variant: "primary",
        },
      ],
    });
  } else {
    steps.push({
      id: "bootstrap",
      label: "Connect",
      title: detectRecovery ? "Fix local setup" : "Load local config.",
      description: detectRecovery
        ? "Fix setup restarts what stopped and reconnects your address if it changed."
        : host().isLocalDashboardOrigin()
          ? "Generates or loads your local discovery config for you."
          : "Reads your saved local setup so the wizard knows your ports, URLs, and tunnel info.",
      body: () => buildDiscoveryBootstrapBody(host().getDiscoveryWizardRuntime()),
      actions: [
        {
          id: detectRecovery ? "wizard_fix_setup" : "local_bootstrap_refresh",
          label: detectRecovery
            ? "Fix setup"
            : host().isLocalDashboardOrigin()
              ? "Set up locally"
              : "Load config",
          variant: "primary",
        },
      ],
      secondaryActions:
        detectRecovery || host().isLocalDashboardOrigin()
          ? [
              {
                id: "local_bootstrap_refresh",
                label: host().isLocalDashboardOrigin()
                  ? "Load existing config"
                  : "Load config manually",
                variant: "secondary",
              },
            ]
          : [],
    });
    steps.push({
      id: "local_health",
      label: "Start search",
      title: "Check local server.",
      description:
        "Makes sure your local discovery server is running and accepting requests.",
      body: () => buildDiscoveryLocalHealthBody(host().getDiscoveryWizardRuntime()),
      actions: [
        {
          id: "local_health_check",
          label: "Check health",
          variant: "primary",
        },
      ],
    });
    steps.push({
      id: "tunnel",
      label: "Reach it",
      title: "Connect ngrok tunnel.",
      description: "ngrok makes your local server reachable, but its free URL rotates on restart — the Tailscale (stable URL) option avoids that.",
      body: () => buildDiscoveryTunnelBody(host().getDiscoveryWizardRuntime()),
      actions: [
        {
          id: "local_tunnel_detect",
          label: "Detect tunnel",
          variant: "primary",
        },
      ],
    });
    steps.push({
      id: "relay_deploy",
      label: "Link it",
      title: "Deploy the Cloudflare relay.",
      description:
        "The relay gives you a permanent URL that forwards to your ngrok tunnel.",
      body: () => buildDiscoveryRelayBody(host().getDiscoveryWizardRuntime()),
      actions: [
        {
          id: "relay_apply_worker_url",
          label: "Save Worker URL",
          variant: "primary",
        },
      ],
    });
  }

  const verifyDesc =
    flow === "external_endpoint"
      ? "Sends a test request to your webhook URL to confirm it responds correctly."
      : flow === "no_webhook"
        ? "Quick sanity check that your manual pipeline configuration is valid."
        : "Sends a test request through the relay → tunnel → server chain to confirm the full loop works.";
  steps.push({
    id: "verify",
    label: "Check",
    title: detectRecovery
      ? "Local setup needs recovery"
      : "Test the connection.",
    description: detectRecovery
      ? "The local worker or tunnel is down. Fix the setup first, then test."
      : verifyDesc,
    body: () => buildDiscoveryVerifyBody(host().getDiscoveryWizardRuntime()),
    actions: detectRecovery
      ? [
          {
            id: "wizard_fix_setup",
            label: "Fix setup",
            variant: "primary",
          },
        ]
      : [
          {
            id: "wizard_verify_current_endpoint",
            label: "Run test",
            variant: "primary",
          },
        ],
    secondaryActions: detectRecovery
      ? [
          {
            id: "wizard_verify_current_endpoint",
            label: "Run test anyway",
            variant: "secondary",
          },
        ]
      : [],
  });
  const readyDesc =
    flow === "external_endpoint"
      ? "Your webhook URL is verified. Run discovery on demand or close this wizard."
      : flow === "no_webhook"
        ? "Manual mode is active. Add jobs via Pipeline, cron, or automation."
        : "Local discovery worker path is connected. Run discovery on demand or close this wizard.";
  steps.push({
    id: "ready",
    label: "Done",
    title: "You're all set.",
    description: readyDesc,
    body: () => buildDiscoveryReadyBody(host().getDiscoveryWizardRuntime()),
    // Continuous setup: the Done step flows straight into the final
    // (optional) multi-device step via an explicit Continue — not a sticky
    // toast. "Later" is a one-click optional skip.
    actions: [
      {
        id: "wizard_continue_devices",
        label: "Continue: set up other devices →",
        variant: "primary",
      },
      {
        id: "wizard_run_discovery_now",
        label: "Run discovery now",
        variant: "secondary",
        disabled: !host().getDiscoverySettingsView(runtime.snapshot)
          .runDiscoveryEnabled,
      },
    ],
    secondaryActions: [
      {
        id: "wizard_finish_later",
        label: "Finish — set up devices later",
        variant: "ghost",
      },
    ],
  });
  return steps.filter((step) =>
    host().getDiscoveryWizardStepIds(flow).includes(step.id),
  );
}

  // ==== orchestration moved from app.js (Phase 1b) ====
async function renderDiscoverySetupWizard(options = {}) {
  // A one-flow beat driving this module owns the screen (see
  // runTailscaleAutoSetup): the legacy wizard must not render over it.
  if (isDiscoveryWizardRenderSuppressed()) return null;
  const shell = host().getDiscoveryWizardShellApi();
  if (!shell || typeof shell.renderWizardShell !== "function") {
    await host().openCommandCenterSettingsModal();
    return null;
  }
  const runtime = host().getDiscoveryWizardRuntime();
  return shell.renderWizardShell({
    title: "Discovery setup wizard",
    lede: "Connect your job discovery pipeline in a few steps.",
    // Continuity chrome: the setup journey strip + mascot tie this wizard to
    // the profile wizard's visual language (one flow, not a different app).
    journeyStage: "discovery",
    mascotSrc:
      "assets/brand/bean-curious.svg",
    snapshot: runtime.snapshot,
    state: runtime.state,
    steps: buildDiscoveryWizardSteps(runtime),
    activeStepId: runtime.activeStepId,
    onAction: (actionId) => {
      void handleDiscoveryWizardAction(actionId).catch((err) => {
        console.error("[JobBored] discovery wizard action:", actionId, err);
        host().showToast(
          "That action failed. Check the browser console for details.",
          "error",
        );
      });
    },
    onNavigate: (stepId, detail) => {
      const current = host().getDiscoveryWizardRuntime();
      host().updateDiscoveryWizardRuntime({
        activeStepId: stepId,
        state: {
          ...(current.state || {}),
          ...(detail && detail.state ? detail.state : {}),
          currentStep: stepId,
        },
      });
      void host().persistDiscoveryWizardState({
        ...(detail && detail.state ? detail.state : {}),
        currentStep: stepId,
      });
    },
    onStateChange: (state) => {
      host().updateDiscoveryWizardRuntime({ state });
      void host().persistDiscoveryWizardState(state);
    },
    onClose: (reason, ctx) => {
      // Cross-rec: a genuinely finished discovery setup — reason "finish"
      // AND the persisted result is "connected" — chains into the go-live
      // (devices) wizard via recommendGoLiveAfterDiscoveryFinish, which
      // no-ops when devices is already complete.
      const persistedResult =
        ctx && ctx.state && typeof ctx.state.result === "string"
          ? ctx.state.result
          : null;
      const finishedConnected =
        reason === "finish" && persistedResult === "connected";
      // "Finish — set up devices later": devices is optional, so the skip
      // suppresses the go-live auto-open. Completion itself was already
      // persisted at the connected verification; the banner refresh below
      // is unconditional.
      const suppressGoLiveAutoOpen = !!(
        runtime && runtime.suppressGoLiveAutoOpen
      );

      host().clearDiscoveryWizardRuntime();
      void host().refreshDiscoveryReadinessSnapshot({ force: true });

      if (finishedConnected && !suppressGoLiveAutoOpen) {
        void recommendGoLiveAfterDiscoveryFinish();
      }

      // The setup card re-checks completion whenever this surface closes —
      // it must never keep showing a stale "0 of 2" (completion may have
      // persisted mid-wizard via a connected verification).
      refreshWhatsNextBannerBestEffort();

      if (typeof options.onClose === "function") {
        try {
          options.onClose(reason, ctx);
        } catch (e) {
          console.warn("[JobBored] discovery gate onClose callback:", e);
        }
      }
    },
  });
}

/**
 * Persist `discoverySetupComplete` and — when go-live is still open —
 * nudge the dashboard banner so it promotes go-live as the recommended
 * next step. The UC + banner reads are both best-effort: a missing
 * module never blocks the close handoff.
 */
async function recommendGoLiveAfterDiscoveryFinish() {
  let UC = null;
  try {
    UC =
      typeof host().getUserContent === "function"
        ? host().getUserContent()
        : null;
  } catch (_) {
    UC = null;
  }
  if (UC && typeof UC.openDb === "function") {
    try {
      await UC.openDb();
    } catch (_) {
      /* missing/locked store → skip both flag + banner */
      return;
    }
  }
  if (UC && typeof UC.completeDiscoverySetup === "function") {
    try {
      await UC.completeDiscoverySetup();
    } catch (e) {
      console.warn("[JobBored] completeDiscoverySetup:", e);
    }
  }
  let goLiveDone = false;
  if (UC && typeof UC.isGoLiveSetupComplete === "function") {
    try {
      goLiveDone = !!(await UC.isGoLiveSetupComplete());
    } catch (_) {
      goLiveDone = false;
    }
  }
  // Funnel telemetry: discovery finished (always), plus both_done when this
  // finish completes the second track.
  emitOnboardingEvent("discovery_finished");
  if (goLiveDone) emitOnboardingEvent("both_done");
  if (!goLiveDone) {
    // Mandatory two-track onboarding: auto-open the go-live wizard (upgrade
    // from the old banner-only nudge) so finishing discovery chains straight
    // into "use on other devices". Falls back to the banner when the bridge
    // is unavailable.
    let opened = false;
    try {
      const h = host();
      if (h && typeof h.requestGoLiveSetup === "function") {
        void h.requestGoLiveSetup({
          entryPoint: "onboarding_chain",
          allowWhileOnboarding: true,
        });
        opened = true;
      }
    } catch (e) {
      console.warn("[JobBored] auto-open go-live:", e);
    }
    // Always refresh the bar so it updates to "1 of 2" (and as the fallback
    // surface when the bridge is unavailable).
    try {
      const banner =
        typeof window !== "undefined" &&
        window.JobBoredApp &&
        window.JobBoredApp.whatsNextBanner;
      if (banner && typeof banner.refreshBanner === "function") {
        void Promise.resolve(banner.refreshBanner()).catch(() => {});
      }
    } catch (_) {
      /* banner refresh is best-effort */
    }
    void opened;
  }
}

/**
 * Decide the wizard's entry flow + step (pure — helpers injected).
 *
 * The ONBOARDING entry (the guided setup chain) always starts FRESH on step 1
 * with the Tailscale-first external_endpoint flow: no resuming a stale
 * mid-flow step, never the local-agent recovery route, and the snapshot is
 * clamped so the step-1 check + path badge read Tailscale-first instead of
 * raising ngrok-flavored recovery alarms (the one-click auto-setup boots the
 * worker itself, so "fix local setup" is noise on this path).
 *
 * Every other entry keeps today's semantics: recovery forces local_agent at
 * its bootstrap step, otherwise resume the persisted step when it is valid
 * for the resolved flow.
 */
function resolveDiscoveryWizardEntry({
  entryPoint,
  flowOption,
  startStepOption,
  savedState,
  snapshot,
  mapFlow,
  getStepIds,
}) {
  if (entryPoint === "onboarding") {
    const flow = mapFlow(flowOption || "external_endpoint");
    return {
      flow,
      // Land straight on the Endpoint step: the path is already chosen for
      // onboarding, so Status/Path render as completed rail steps (context
      // without ceremony) instead of two clicks before the one-click setup.
      step: startStepOption || "existing_endpoint",
      freshState: true,
      snapshot: {
        ...snapshot,
        recommendedFlow: flow,
        localRecoveryState: "ok",
      },
    };
  }
  const needsRecovery = !!(
    snapshot.localRecoveryState && snapshot.localRecoveryState !== "ok"
  );
  // UX01 C8 (FD-05): a saved flow wins only once the user has moved past
  // choosing it. Before that, the Recommended card is the preselected one —
  // a stale default must not preselect a path the wizard calls second-best.
  const savedFlowChosen = !!(
    savedState &&
    savedState.flow &&
    savedState.currentStep &&
    savedState.currentStep !== "detect" &&
    savedState.currentStep !== "path_select"
  );
  const flow = mapFlow(
    needsRecovery
      ? "local_agent"
      : flowOption ||
          (savedFlowChosen ? savedState.flow : "") ||
          snapshot.recommendedFlow ||
          (savedState && savedState.flow),
  );
  const step = needsRecovery
    ? "bootstrap"
    : startStepOption ||
      (savedState &&
      savedState.currentStep !== "path_select" &&
      getStepIds(flow).includes(savedState.currentStep)
        ? savedState.currentStep
        : "detect");
  return { flow, step, freshState: false, snapshot };
}

/** The local discovery worker's port — what `tailscale serve` exposes. */
const DISCOVERY_TAILSCALE_WORKER_PORT = 8644;

/**
 * The auto-setup's four phases, in order. The labels are the strings this
 * sequence has always written into the wizard message — they now reach the
 * screen as a live ✓/◌/· list instead of flashing past (ONE-FLOW spec §10
 * Phase 0: "busy states for `Set it up for me`"). A host that renders its
 * own copy (B5 ships the spec's normative lines) passes `onStage` and maps
 * these ids itself.
 */
const TAILSCALE_AUTO_STAGES = Object.freeze([
  { id: "machine", label: "Checking Tailscale…" },
  { id: "worker", label: "Starting the discovery worker…" },
  { id: "publish", label: "Publishing the worker on your tailnet…" },
  { id: "verify", label: "Verifying the connection…" },
]);

/**
 * While a one-flow beat drives this module the FLOW owns the screen, so the
 * legacy wizard must not paint itself over it. A depth counter (not a bool)
 * because the sequence's shared verification re-enters render() several
 * times; every entry has to stay suppressed until the outermost caller ends.
 */
let discoveryWizardRenderDepth = 0;

function isDiscoveryWizardRenderSuppressed() {
  return discoveryWizardRenderDepth > 0;
}

/**
 * Build the stage reporter the auto-setup drives. `onStage` receives
 * `{ id, label, state, stages }` on every transition, where `stages` is the
 * whole list with its current states — enough for a host to re-render the
 * live list without tracking anything itself.
 */
function createTailscaleStageReporter(onStage) {
  const states = new Map(TAILSCALE_AUTO_STAGES.map((s) => [s.id, "todo"]));
  return function reportStage(id, state) {
    states.set(id, state);
    const stages = TAILSCALE_AUTO_STAGES.map((stage) => ({
      id: stage.id,
      label: stage.label,
      state: states.get(stage.id),
    }));
    if (typeof onStage === "function") {
      const stage = TAILSCALE_AUTO_STAGES.find((s) => s.id === id);
      onStage({ id, label: stage ? stage.label : "", state, stages });
    }
    return stages;
  };
}

/**
 * The wizard's own stage renderer: the shared shell's busy region (spec
 * §3.5.3), so the trigger disables itself and the four strings above are
 * on screen for the whole 20–120 s the sequence takes. A failure clears the
 * list — a stalled ◌ row would outlive the failure it belongs to, and the
 * honest message card is what should carry a blocked machine.
 */
function renderTailscaleStagesInWizard({ state, stages }) {
  // Decoration, never a dependency: a host bridge without a shell (or a
  // shell without the L0 busy region) must not break the setup sequence.
  try {
    const bridge = host();
    const shell =
      bridge && typeof bridge.getDiscoveryWizardShellApi === "function"
        ? bridge.getDiscoveryWizardShellApi()
        : null;
    if (!shell) return;
    if (state === "failed") {
      if (typeof shell.clearBusy === "function") shell.clearBusy();
      return;
    }
    if (typeof shell.setBusy !== "function") return;
    shell.setBusy("wizard_tailscale_autosetup", stages);
  } catch (e) {
    console.warn("[JobBored] tailscale stage render:", e);
  }
}

/**
 * One-click Tailscale setup — the plug-and-play path: probe Tailscale →
 * boot the discovery worker if it's down (worker-only, the tunnel/relay
 * phases are ngrok machinery this path doesn't need) → `tailscale serve`
 * the worker port → derive the stable ts.net /webhook URL → hand off to the
 * SAME verification the manual flow uses (which persists the URL and
 * advances to Done). Human input only where physically unavoidable
 * (Tailscale install / sign-in), surfaced via drafts.tailscaleAutoState so
 * the endpoint card renders the right guidance + a Check again button.
 *
 * deps are injectable for tests; production uses the module defaults.
 */

/**
 * UX01 C8 (FD-19): ask before a click changes this computer. Delegates to
 * JobBoredDiscoveryHelpers.confirmHostChange, which names what changes and
 * logs the answer.
 */
/**
 * The relay opt-in needs a person who saw a question naming the relay. With
 * no window.confirm, askHostChange approves by default (sandboxes, workers),
 * so the relay deploy stays off there: Fix setup reports relayUpdateNeeded.
 */
function canAskPersonForRelay() {
  return typeof window !== "undefined" && typeof window.confirm === "function";
}

function askHostChange(opts) {
  const helpers = typeof window !== "undefined" ? window.JobBoredDiscoveryHelpers : null;
  if (helpers && typeof helpers.confirmHostChange === "function") {
    return helpers.confirmHostChange(opts);
  }
  if (typeof window !== "undefined" && typeof window.confirm === "function") {
    return !!window.confirm(
      "JobBored will " +
        [
          [
            opts && opts.writesEnv ? "update integrations/browser-use-discovery/.env" : "",
            opts && opts.restartsWorker ? "restart your local discovery worker" : "",
          ]
            .filter(Boolean)
            .join(", and ") + " on this computer",
          opts && opts.redeploysRelay ? "redeploy your discovery relay on Cloudflare" : "",
        ]
          .filter(Boolean)
          .join(", and ") +
        ". Continue?",
    );
  }
  return true;
}

/**
 * Ephemeral tunnel hosts — quick tunnels and ngrok free URLs. These names
 * die with the tunnel process that minted them (a restart mints a new
 * random subdomain), so a SAVED endpoint on one is dead everywhere except
 * the session that created it. Mirrors the worker's
 * DEFAULT_TUNNEL_HOST_PATTERNS
 * (integrations/browser-use-discovery/src/config.ts), minus *.ts.net —
 * Tailscale names are stable and must never trip this check.
 */
const DISCOVERY_EPHEMERAL_TUNNEL_SUFFIXES = Object.freeze([
  ".ngrok.io",
  ".ngrok.app",
  ".ngrok-free.app",
  ".ngrok-free.dev",
  ".trycloudflare.com",
]);

function discoveryEndpointHostname(raw) {
  try {
    const u = new URL(String(raw || "").trim());
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    return u.hostname.toLowerCase();
  } catch (_) {
    return "";
  }
}

function isDeadTunnelEndpoint(raw) {
  const hostname = discoveryEndpointHostname(raw);
  if (!hostname) return false;
  return DISCOVERY_EPHEMERAL_TUNNEL_SUFFIXES.some(
    (suffix) => hostname === suffix.slice(1) || hostname.endsWith(suffix),
  );
}

/**
 * The second sentence for a run that failed to replace a dead saved link,
 * in the user's words, with the re-run as the fix (voice rule §8.4 —
 * every error names its next action). `rerunLabel` is the button on
 * screen: "Check again" for the blocked machine states, "pressing Set it up
 * for me again" once the sequence itself is what failed. "" when the
 * saved endpoint is not a dead tunnel link.
 */
function deadTunnelSavedEndpointNote(savedUrl, rerunLabel) {
  if (!isDeadTunnelEndpoint(savedUrl)) return "";
  return (
    " Your saved address was a temporary tunnel link — those stop working " +
    `when the tunnel restarts, so ${rerunLabel} mints you a stable address ` +
    "that doesn't expire."
  );
}

/**
 * The worker env key the allowed-origins heal writes through
 * POST /__proxy/discovery-env-key (allowlisted in dev-server.mjs).
 */
const DISCOVERY_ALLOWED_ORIGINS_ENV_KEY =
  "BROWSER_USE_DISCOVERY_ALLOWED_ORIGINS";

/**
 * The worker's loopback defaults, mirrored from
 * scripts/bootstrap-local-discovery.mjs (defaultLocalAllowedOrigins) and
 * the worker's own config. Setting the allowed-origins key REPLACES the
 * worker defaults, so the heal always writes defaults-plus-the-blocked-
 * origin, never the lone origin. The server appends the hosted Pages
 * origin (./CNAME) on top server-side when one resolves.
 */
const DISCOVERY_WORKER_LOOPBACK_ORIGINS = Object.freeze([
  "http://localhost:8080",
  "http://127.0.0.1:8080",
  "http://localhost:8081",
  "http://127.0.0.1:8081",
]);

function buildHealedAllowedOriginsValue(blockedOrigin) {
  const out = [...DISCOVERY_WORKER_LOOPBACK_ORIGINS];
  const origin = String(blockedOrigin || "").trim();
  if (origin) out.push(origin);
  // localhost ⇄ 127.0.0.1 alias for a loopback origin, mirroring
  // bootstrap's localOriginAliases.
  try {
    const parsed = new URL(origin);
    const hostname = String(parsed.hostname || "").toLowerCase();
    if (hostname === "localhost" || hostname === "127.0.0.1") {
      const alias = new URL(origin);
      alias.hostname = hostname === "localhost" ? "127.0.0.1" : "localhost";
      out.push(alias.origin);
    }
  } catch (_) {
    // buildHealedAllowedOriginsValue callers validate first; ignore here.
  }
  return [...new Set(out)].join(",");
}

/* A reload or navigation cancels this page's requests, and a cancelled
   worker probe reads as "the worker is down", which boots it below.
   page-leaving.js answers whether the page is staying: a leaving page does
   not boot the worker on its way out. */
function pageStillHere() {
  const leaving = window.JobBoredPageLeaving;
  return leaving && typeof leaving.stillHere === "function"
    ? leaving.stillHere()
    : Promise.resolve(true);
}

async function runDiscoveryTailscaleAutoSetup(deps = {}) {
  const fetchImpl = deps.fetchImpl || ((...args) => fetch(...args));
  // UX01 C8 (FD-19): this path may write the worker's secret into the
  // discovery .env and force-restart the worker. Ask first (tests inject
  // deps.confirmHostChange; the browser gets a named confirm).
  const consent =
    typeof deps.confirmHostChange === "function" ? deps.confirmHostChange : askHostChange;
  if (
    !consent({
      action: "Set it up for me",
      writesEnv: true,
      envKeys: [
        "BROWSER_USE_DISCOVERY_WEBHOOK_SECRET",
        DISCOVERY_ALLOWED_ORIGINS_ENV_KEY,
      ],
      restartsWorker: true,
    })
  ) {
    setDiscoveryWizardMessage(
      "Setup left unchanged — nothing on this computer was touched.",
      "info",
    );
    return { ok: false, reason: "declined" };
  }
  // The endpoint on file BEFORE this run mints its replacement. A saved
  // quick-tunnel/ngrok address is dead by nature (those hosts die with the
  // tunnel process), so every stop below names it with the re-run as the
  // fix instead of leaving the user with a dead link and no next step.
  const runtimeBefore = host().getDiscoveryWizardRuntime() || {};
  const savedEndpointBefore =
    (runtimeBefore.drafts && runtimeBefore.drafts.endpointUrl) ||
    (runtimeBefore.snapshot && runtimeBefore.snapshot.savedWebhookUrl) ||
    "";
  const blockedTunnelNote = deadTunnelSavedEndpointNote(
    savedEndpointBefore,
    "Check again",
  );
  const failedTunnelNote = deadTunnelSavedEndpointNote(
    savedEndpointBefore,
    "pressing Set it up for me again",
  );
  const verify = deps.verify || handleDiscoveryWizardVerification;
  const render = deps.render || renderDiscoverySetupWizard;
  // No onStage → the standalone wizard renders the stages itself.
  const reportStage = createTailscaleStageReporter(
    typeof deps.onStage === "function" ? deps.onStage : renderTailscaleStagesInWizard,
  );
  const setAuto = (state, detail) => {
    host().updateDiscoveryWizardRuntime({
      drafts: {
        tailscaleAutoState: state,
        tailscaleAutoDetail: detail || "",
      },
    });
  };
  const stop = (state, message, tone, stageId) => {
    if (stageId) reportStage(stageId, "failed");
    setAuto(state, message);
    setDiscoveryWizardMessage(message, tone);
    return render();
  };

  reportStage("machine", "active");
  setAuto("running", "Checking Tailscale…");
  setDiscoveryWizardMessage("Checking Tailscale…", "info");
  let ts = null;
  let probeFailed = false;
  try {
    const r = await fetchImpl("/__proxy/tailscale-state", { cache: "no-store" });
    if (r && r.ok) ts = await r.json();
    else probeFailed = true;
  } catch (e) {
    console.warn("[JobBored] tailscale-state probe:", e);
    probeFailed = true;
  }
  if (
    ts &&
    typeof ts.installed === "boolean" &&
    typeof host().getDiscoveryReadinessSnapshot === "function"
  ) {
    // R9 / D4: the same answer steers the recommended card.
    try {
      host().getDiscoveryReadinessSnapshot({ tailscaleInstalled: ts.installed });
    } catch (e) {
      console.warn("[JobBored] tailscaleInstalled → readiness:", e);
    }
  }
  if (probeFailed || !ts) {
    // A probe that never reached the dev server is a SERVER problem, not a
    // Tailscale one (2026-09-02: the stack had died and the founder was told
    // Tailscale was not installed while it was running).
    return stop(
      "needs_server",
      needsServerMessage() + blockedTunnelNote,
      "warning",
      "machine",
    );
  }
  if (!ts.installed) {
    return stop(
      "needs_install",
      "Tailscale isn't installed yet — grab it below, then press Check again." +
        blockedTunnelNote,
      "warning",
      "machine",
    );
  }
  if (!ts.loggedIn) {
    return stop(
      "needs_login",
      "Tailscale is installed but not signed in — open the Tailscale app, sign in, then press Check again." +
        blockedTunnelNote,
      "warning",
      "machine",
    );
  }
  reportStage("machine", "done");

  // Resolve the worker's shared secret server-side (the same resolve-or-
  // generate helper the local bootstrap uses) so the verification can
  // authenticate without the user pasting anything. Best-effort: a missing
  // endpoint/secret just means verification runs with whatever is saved.
  let secretInfo = null;
  try {
    const r = await fetchImpl("/__proxy/discovery-webhook-secret", {
      cache: "no-store",
    });
    const body = r && r.ok ? await r.json() : null;
    if (body && body.ok && body.secret) secretInfo = body;
  } catch (e) {
    console.warn("[JobBored] discovery secret resolve (auto-setup):", e);
    secretInfo = null;
  }

  // Worker: boot it (worker-only) when it isn't already up — or when the
  // secret was JUST generated (a worker started before the secret existed
  // is running without it and would 401 every webhook).
  let workerUp = false;
  let workerBlockedOrigin = "";
  try {
    const r = await fetchImpl(
      `/__proxy/discovery-state?port=${DISCOVERY_TAILSCALE_WORKER_PORT}`,
      { cache: "no-store" },
    );
    const body = r && r.ok ? await r.json() : null;
    workerUp = !!(body && body.worker && body.worker.up);
    // discovery-state probes the worker's CORS for THIS dashboard and
    // reports the verdict (worker.originAllowed plus the dashboard origin
    // it was computed against). A healthy worker that rejects this
    // dashboard's origin would fail verification with a bare CORS error —
    // capture the blocked origin so the heal below can allow it.
    if (body && body.worker && body.worker.originAllowed === false) {
      const echoed = String(body.worker.dashboardOrigin || "").trim();
      try {
        const parsed = new URL(echoed);
        if (parsed.protocol === "http:" || parsed.protocol === "https:") {
          workerBlockedOrigin = parsed.origin;
        }
      } catch (_) {
        workerBlockedOrigin = "";
      }
    }
  } catch (_) {
    workerUp = false;
    workerBlockedOrigin = "";
    if (!(await pageStillHere())) return { ok: false, reason: "page_leaving" };
  }
  reportStage("worker", "active");
  // CORS self-heal: a worker that is UP but rejects this dashboard's
  // origin gets the origin merged into its allowed list (defaults kept —
  // setting the key replaces them) via the same env-key + restart path
  // the fuel panel uses, and the boot below is forced so it reloads.
  // Best-effort: an older dev server answers key_not_allowed, and setup
  // must still work against it — verification reports the real outcome.
  let originsWrote = false;
  if (workerUp && workerBlockedOrigin) {
    try {
      const r = await fetchImpl("/__proxy/discovery-env-key", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          key: DISCOVERY_ALLOWED_ORIGINS_ENV_KEY,
          value: buildHealedAllowedOriginsValue(workerBlockedOrigin),
        }),
      });
      const healed = await r.json().catch(() => ({}));
      originsWrote = !!(r.ok && healed && healed.ok);
      if (!originsWrote) {
        console.warn(
          "[JobBored] allowed-origins heal skipped:",
          (healed && healed.reason) || (r && r.status) || "request failed",
        );
      }
    } catch (e) {
      console.warn("[JobBored] allowed-origins heal:", e);
      originsWrote = false;
    }
  }
  const workerBooted = !workerUp || !!(secretInfo && secretInfo.wrote) || originsWrote;
  if (workerBooted) {
    setAuto("running", "Starting the discovery worker…");
    setDiscoveryWizardMessage("Starting the discovery worker…", "info");
    try {
      // A freshly generated secret needs a FORCED reboot — full-boot spares
      // a healthy worker, which would keep running with the old (empty)
      // secret and 401 every webhook. Same for healed origins: the allow
      // list only loads on a real reboot.
      const forceParam =
        (secretInfo && secretInfo.wrote) || originsWrote
          ? "&force_restart=1"
          : "";
      const r = await fetchImpl(
        `/__proxy/full-boot?port=${DISCOVERY_TAILSCALE_WORKER_PORT}&skip_tunnel=1${forceParam}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        },
      );
      const body = await r.json().catch(() => ({}));
      if (!r.ok || !body.ok) {
        return stop(
          "failed",
          ((body && body.message) ||
            "Couldn't start the discovery worker automatically — paste a URL below, or try again.") +
            failedTunnelNote,
          "warning",
          "worker",
        );
      }
    } catch (e) {
      console.warn("[JobBored] worker boot (tailscale auto-setup):", e);
      return stop(
        "failed",
        "Couldn't start the discovery worker automatically — paste a URL below, or try again." +
          failedTunnelNote,
        "warning",
        "worker",
      );
    }
  }
  reportStage("worker", "done");

  // Publish the worker on the tailnet and derive the stable webhook URL.
  reportStage("publish", "active");
  setAuto("running", "Publishing the worker on your tailnet…");
  setDiscoveryWizardMessage("Publishing the worker on your tailnet…", "info");
  let serveUrl = "";
  try {
    const r = await fetchImpl("/__proxy/tailscale-serve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ port: DISCOVERY_TAILSCALE_WORKER_PORT }),
    });
    const body = await r.json().catch(() => ({}));
    if (r.ok && body.ok && body.url) {
      serveUrl = String(body.url);
    }
    if (!serveUrl) {
      return stop(
        "failed",
        ((body && body.error) ||
          "Tailscale couldn't publish the worker — paste a URL below, or try again.") +
          failedTunnelNote,
        "warning",
        "publish",
      );
    }
  } catch (e) {
    console.warn("[JobBored] tailscale-serve (auto-setup):", e);
    return stop(
      "failed",
      "Tailscale couldn't publish the worker — paste a URL below, or try again." +
        failedTunnelNote,
      "warning",
      "publish",
    );
  }
  reportStage("publish", "done");

  const endpointUrl = ensureDiscoveryWebhookUrl(serveUrl);
  const runtimeNow = host().getDiscoveryWizardRuntime() || {};
  const typedSecret =
    runtimeNow.drafts && runtimeNow.drafts.endpointSecret
      ? String(runtimeNow.drafts.endpointSecret)
      : "";
  host().updateDiscoveryWizardRuntime({
    drafts: {
      endpointUrl,
      workerUrl: serveUrl,
      // Autofill the resolved secret, but never clobber one the user typed.
      ...(secretInfo && !typedSecret
        ? { endpointSecret: secretInfo.secret }
        : {}),
      tailscaleAutoState: "verifying",
      tailscaleAutoDetail: "",
    },
  });
  reportStage("verify", "active");
  setDiscoveryWizardMessage("Verifying the connection…", "info");
  // Shared verification: persists URL (+ the secret draft) and advances to
  // Done on success — identical to the manual "Save and verify" path.
  let result = await verify(endpointUrl, "test_webhook");
  const initialVerification = (host().getDiscoveryWizardRuntime() || {}).lastVerificationResult;
  // A previous secret refresh may have persisted the secret AFTER the
  // worker started. wrote:false and a healthy process do not prove that
  // the running worker loaded it. Under the setup's restart consent, heal
  // this specific auth failure once; never restart for transport failures
  // or replace a secret the user supplied.
  if (
    !workerBooted && secretInfo &&
    (!typedSecret || typedSecret === secretInfo.secret) &&
    initialVerification && !initialVerification.ok &&
    initialVerification.kind === "auth_required"
  ) {
    reportStage("worker", "active");
    setAuto("running", "Reloading the discovery connection…");
    setDiscoveryWizardMessage("Reloading the discovery connection…", "info");
    try {
      const response = await fetchImpl(
        `/__proxy/full-boot?port=${DISCOVERY_TAILSCALE_WORKER_PORT}&skip_tunnel=1&force_restart=1`,
        { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" },
      );
      const body = await response.json().catch(() => ({}));
      if (!response.ok || !body.ok) {
        return stop("failed", (body.message || "Couldn't reload the discovery worker. Try again.") + failedTunnelNote, "warning", "worker");
      }
    } catch (_) {
      return stop("failed", "Couldn't reload the discovery worker. Try again." + failedTunnelNote, "warning", "worker");
    }
    reportStage("worker", "done");
    reportStage("verify", "active");
    setDiscoveryWizardMessage("Verifying the connection…", "info");
    result = await verify(endpointUrl, "test_webhook");
  }
  // Reconcile the status card with the verification outcome — a failed
  // verify must surface honestly, never hang on "Working on it…".
  const after = host().getDiscoveryWizardRuntime() || {};
  const v = after.lastVerificationResult;
  if (v && v.ok) {
    reportStage("verify", "done");
    setAuto("", "");
  } else {
    reportStage("verify", "failed");
    setAuto(
      "failed",
      ((v && v.message) ||
        "Verification didn't pass — check the result below, or try again.") +
        failedTunnelNote,
    );
    render();
  }
  return result;
}

/**
 * The auto-setup sequence, callable by a host that owns the screen (B5 —
 * ONE-FLOW spec §5 B5). Same chain, same persistence, three differences:
 * the caller's `onStage` renders the stages, the legacy wizard never paints
 * itself over the caller, and the result comes back NORMALIZED so the host
 * never has to read wizard internals to know what happened.
 */
async function runTailscaleAutoSetup(options = {}) {
  discoveryWizardRenderDepth += 1;
  try {
    await runDiscoveryTailscaleAutoSetup(options);
  } finally {
    discoveryWizardRenderDepth -= 1;
  }
  const runtime = host().getDiscoveryWizardRuntime() || {};
  const drafts =
    runtime.drafts && typeof runtime.drafts === "object" ? runtime.drafts : {};
  const verification = runtime.lastVerificationResult;
  // drafts.tailscaleAutoState is cleared on success and holds the blocked
  // reason otherwise — the same value the wizard's status card reads.
  const blocked = String(drafts.tailscaleAutoState || "");
  const ok = !blocked && !!(verification && verification.ok);
  return {
    ok,
    state: ok ? "connected" : blocked || "failed",
    message: ok
      ? (verification && verification.message) || ""
      : drafts.tailscaleAutoDetail ||
        (verification && verification.message) ||
        "Automatic setup didn't finish — try again, or paste a URL.",
    endpointUrl: String(drafts.endpointUrl || ""),
    result: verification || null,
  };
}

/**
 * B5's advanced escape hatch: verify a URL+secret the user pasted, through
 * the SAME verification (and the same persistence) the standalone wizard
 * uses — one code path, one truth about what "connected" means. Like
 * runTailscaleAutoSetup, it keeps the legacy wizard off the screen and
 * hands back a normalized outcome.
 */
async function verifyDiscoveryEndpointForFlow(options = {}) {
  const url = String(options.url || "").trim();
  if (!url) {
    return {
      ok: false,
      state: "invalid",
      message: "Paste the worker's HTTPS URL (including /webhook) first.",
      endpointUrl: "",
      result: null,
    };
  }
  const secret = String(options.secret || "").trim();
  const endpointUrl = ensureDiscoveryWebhookUrl(url) || url;
  host().updateDiscoveryWizardRuntime({
    drafts: {
      endpointUrl,
      // Never clear a secret already on file with an empty box.
      ...(secret ? { endpointSecret: secret } : {}),
    },
  });
  discoveryWizardRenderDepth += 1;
  try {
    await handleDiscoveryWizardVerification(endpointUrl, "test_webhook");
  } finally {
    discoveryWizardRenderDepth -= 1;
  }
  const runtime = host().getDiscoveryWizardRuntime() || {};
  const verification = runtime.lastVerificationResult;
  const ok = !!(verification && verification.ok);
  return {
    ok,
    state: ok ? "connected" : "failed",
    message:
      (verification && verification.message) ||
      "That endpoint didn't answer — check the URL and the secret, then try again.",
    endpointUrl,
    result: verification || null,
  };
}

/**
 * Is Tailscale installed on this computer? true / false from the dev
 * server's /__proxy/tailscale-state, or null when nothing answered — a
 * hosted page, a stopped server, no fetch. Keyless and read-only.
 */
async function probeTailscaleInstalled(fetchImpl) {
  const doFetch =
    typeof fetchImpl === "function"
      ? fetchImpl
      : typeof fetch === "function"
        ? (...args) => fetch(...args)
        : null;
  if (!doFetch || !host().isLocalDashboardOrigin()) return null;
  try {
    const r = await doFetch("/__proxy/tailscale-state", { cache: "no-store" });
    const body = r && r.ok ? await r.json() : null;
    return body && typeof body.installed === "boolean" ? body.installed : null;
  } catch (_) {
    return null;
  }
}

async function openDiscoverySetupWizard(options = {}) {
  // Funnel telemetry: the discovery setup surface was entered (fires once
  // per open, before the machine probe below).
  emitOnboardingEvent("discovery_opened", {
    entryPoint: options.entryPoint || "manual",
  });
  // ====== [discovery-autodetect lane: silent recover] ======
  // Probe the local discovery stack BEFORE rendering the wizard. When the
  // only problem is fixable (worker down, ngrok rotated, etc.) the
  // autodetect module runs /__proxy/full-boot and re-probes, so the wizard
  // opens against a repaired stack instead of an alarm. The wizard always
  // renders either way — the probe saves work, never a step.
  //
  // Module owns no UI. Endpoint contract locked in dev-server.mjs
  // handleDiscoveryState header. Pass options.skipAutodetect to bypass.
  //
  // ONE-FLOW spec §5 B5: the probe runs for EVERY entry point, onboarding
  // included, and its verdict renders as a visible first beat of the wizard.
  // It used to be skipped during onboarding, and to report itself through a
  // toast that the wizard then covered — a check the user never saw either
  // way. The wizard still always renders; only the silence is gone.
  let autodetectNote = "";
  if (
    !options.skipAutodetect &&
    typeof window !== "undefined" &&
    window.JobBoredDiscoveryAutodetect &&
    typeof window.JobBoredDiscoveryAutodetect.recoverIfPossible === "function"
  ) {
    try {
      // UX01 C8 (FD-19): opening setup only LOOKS. Repairs (a worker
      // restart, a .env rewrite) wait for a click that asks first.
      const verdict =
        await window.JobBoredDiscoveryAutodetect.recoverIfPossible({
          allowRecover: false,
        });
      // Recovery may bring the stack up, but opening setup must still
      // render review state and never silently install keep-alive.
      autodetectNote =
        verdict && verdict.ready
          ? "Checked your machine ✓ — discovery is already set up here."
          : "Checked your machine ✓ — a few things still need connecting.";
    } catch (err) {
      // Autodetect failure is never fatal — fall through to the wizard.
      console.warn("[JobBored] discovery autodetect skipped:", err);
      autodetectNote = "Checked your machine — the probe didn't finish, so the steps below are the source of truth.";
    }
  }
  // ====== [/discovery-autodetect lane] ======

  // Nothing to hide-and-restore around this wizard any more: spec §7
  // deleted the legacy onboarding wizard, and the one-flow defers this
  // surface rather than being covered by it (requestDiscoverySetup).
  if (host().isSettingsModalOpen()) {
    host().closeCommandCenterSettingsModal();
  }
  // R9 / D4: readiness recommends Tailscale only when it is installed, so
  // the wizard's Tailscale probe rides along. No answer stays unknown.
  const tailscaleInstalled = await probeTailscaleInstalled(options.fetchImpl);
  const snapshot = await host().refreshDiscoveryReadinessSnapshot({
    force: true,
    rerender: false,
    ...(typeof tailscaleInstalled === "boolean" ? { tailscaleInstalled } : {}),
  });
  const probes = host().getDiscoveryWizardProbesApi();
  let savedState = null;
  if (probes && typeof probes.getDiscoverySetupWizardState === "function") {
    try {
      savedState = await probes.getDiscoverySetupWizardState();
    } catch (err) {
      console.warn("[JobBored] load discovery wizard state:", err);
    }
  }
  const entry = resolveDiscoveryWizardEntry({
    entryPoint: options.entryPoint || "manual",
    flowOption: options.flow,
    startStepOption: options.startStep,
    savedState,
    snapshot,
    mapFlow: (f) => host().mapDiscoveryWizardFlow(f),
    getStepIds: (f) => host().getDiscoveryWizardStepIds(f),
  });
  const initialFlow = entry.flow;
  const initialStep = entry.step;
  const entrySnapshot = entry.snapshot;
  const savedCompleted =
    !entry.freshState && savedState && Array.isArray(savedState.completedSteps)
      ? savedState.completedSteps
      : [];
  const implicitlyCompleted = host().getDiscoveryWizardStepsBefore(
    initialFlow,
    initialStep,
  );
  const mergedCompleted = [
    ...new Set([...savedCompleted, ...implicitlyCompleted]),
  ];
  host().setDiscoveryWizardRuntime(host().createDiscoveryWizardRuntime({
    entryPoint: options.entryPoint || "manual",
    snapshot: entrySnapshot,
    state: {
      ...(!entry.freshState && savedState && typeof savedState === "object"
        ? savedState
        : {}),
      flow: initialFlow,
      currentStep: initialStep,
      completedSteps: mergedCompleted,
      // Track that we hid onboarding so we can reshow it on close
    },
    activeStepId: initialStep,
    // The autodetect verdict rides in as the wizard's opening message, so
    // "we checked your machine" is something the user reads, not a toast
    // that flashed behind the modal.
    lastWizardMessage: autodetectNote,
    lastWizardMessageTone: "info",
    drafts: {
      ...getDiscoveryWizardDefaultDrafts(entrySnapshot),
      ...(options.drafts && typeof options.drafts === "object"
        ? options.drafts
        : {}),
    },
  }));
  await host().persistDiscoveryWizardState({
    ...getDiscoveryWizardRuntime().state,
    flow: initialFlow,
    currentStep: initialStep,
    completedSteps: mergedCompleted,
  });
  return renderDiscoverySetupWizard({ onClose: options.onClose });
}

function getDiscoveryWizardCurrentStepContext() {
  const shell = host().getDiscoveryWizardShellApi();
  return shell &&
    shell.lastRender &&
    shell.lastRender.context &&
    typeof shell.lastRender.context === "object"
    ? shell.lastRender.context
    : null;
}

async function moveDiscoveryWizardToStep(stepId, patch = {}) {
  const runtime = host().updateDiscoveryWizardRuntime({
    activeStepId: stepId,
    state: {
      ...(host().getDiscoveryWizardRuntime().state || {}),
      ...(patch.state && typeof patch.state === "object" ? patch.state : {}),
      currentStep: stepId,
    },
    ...patch,
  });
  await host().persistDiscoveryWizardState({
    ...(runtime.state || {}),
    currentStep: stepId,
  });
  return renderDiscoverySetupWizard();
}

/**
 * The message for a failed Fix setup: the server's safe, templated message
 * (it maps every failure to a stable code), never a raw phase label such as
 * "Bootstrap script failed.".
 */
function describeFixSetupFailure(result) {
  const message =
    result && typeof result.message === "string" ? result.message.trim() : "";
  if (message) return message;
  return "Fix setup could not finish. Open the Terminal tab of this step to run setup by hand and see why.";
}

function setDiscoveryWizardMessage(message, tone = "info") {
  host().updateDiscoveryWizardRuntime({
    lastWizardMessage: message || "",
    lastWizardMessageTone: tone,
  });
}

async function handleDiscoveryWizardFlowSelection(flow) {
  const snapshot = await host().refreshDiscoveryReadinessSnapshot({
    force: true,
    rerender: false,
  });
  const mappedFlow = host().mapDiscoveryWizardFlow(flow);
  const runtime = host().getDiscoveryWizardRuntime();
  const currentState = runtime.state || {};

  const flowCache = { ...(runtime.flowProgressCache || {}) };
  if (currentState.flow) {
    flowCache[currentState.flow] = {
      completedSteps: [...(currentState.completedSteps || [])],
      currentStep: runtime.activeStepId || currentState.currentStep || "",
      drafts: { ...(runtime.drafts || {}) },
    };
  }

  const cached = flowCache[mappedFlow];
  const nextStep =
    cached && cached.currentStep
      ? cached.currentStep
      : getDiscoveryWizardActionableStep(mappedFlow, snapshot);
  const restoredSteps =
    cached && cached.completedSteps
      ? cached.completedSteps
      : host().getDiscoveryWizardStepsBefore(mappedFlow, nextStep);
  const restoredDrafts = cached && cached.drafts ? cached.drafts : undefined;

  setDiscoveryWizardMessage("");
  return moveDiscoveryWizardToStep(nextStep, {
    snapshot,
    flowProgressCache: flowCache,
    drafts: restoredDrafts,
    state: {
      flow: mappedFlow,
      completedSteps: [...restoredSteps],
    },
  });
}

async function handleDiscoveryWizardVerification(url, context) {
  // VAL-SIGN-003 / VAL-SIGN-004: probe the NORMALIZED `/webhook` URL and
  // thread the user-pasted secret into the verifier so the verification
  // call itself can succeed against an exposed worker that fail-closes
  // on an empty `x-discovery-secret` (and against a bare ts.net origin
  // that the worker's webhook route isn't mounted under). These are the
  // same values the post-success persistence branch uses — we read them
  // once here so verify, engine-state recording, and persistence all
  // agree on the canonical values (was: verify used the raw pasted URL
  // and no secret, which caused verify to 401 on the exact path the
  // persistence branch was about to save).
  const earlyRuntime = host().getDiscoveryWizardRuntime() || {};
  const earlyDrafts =
    earlyRuntime.drafts && typeof earlyRuntime.drafts === "object"
      ? earlyRuntime.drafts
      : {};
  const normalizedVerifyUrl = ensureDiscoveryWebhookUrl(url);
  const verifyUrl = normalizedVerifyUrl || String(url || "").trim();
  const verifySecret =
    typeof earlyDrafts.endpointSecret === "string"
      ? earlyDrafts.endpointSecret.trim()
      : "";

  const payload = await host().buildDiscoveryWebhookPayload(
    context === "run_discovery"
      ? host().getActiveSheetId()
      : host().getSettingsSheetIdValue() || host().getActiveSheetId(),
  );
  const result = await host().verifyDiscoveryWebhookWithSharedModel(
    verifyUrl,
    payload,
    {
      context,
      sheetId: host().getSettingsSheetIdValue() || host().getActiveSheetId() || "",
      ...(verifySecret ? { secret: verifySecret } : {}),
      // Setup verification is a HANDSHAKE, not a dispatch: the worker's
      // x-discovery-auth-probe short-circuits BEFORE intent validation (an
      // empty greenfield profile must not fail setup) and never launches a
      // run as a side effect. Real runs (context run_discovery) keep the
      // full dispatch; Apps Script stubs are exempt because GAS preflight
      // chokes on custom headers.
      ...(context !== "run_discovery" &&
      !/script\.google(usercontent)?\.com/i.test(verifyUrl)
        ? { headers: { "x-discovery-auth-probe": "1" } }
        : {}),
    },
  );
  host().updateDiscoveryWizardRuntime({
    lastVerificationResult: result,
    lastDownstreamDiagnosis: null,
  });
  if (result.ok) {
    const engineState = host().getDiscoveryEngineStateFromVerificationResult(result);
    if (engineState) {
      await host().recordDiscoveryEngineState(
        verifyUrl,
        engineState,
        context === "run_discovery"
          ? "wizard_run_discovery"
          : "wizard_verify_endpoint",
      );
    }
    // "Complete = setup connected" (spec): persist the completion flag the
    // moment verification lands CONNECTED — not only on the Finish-button
    // close. Verifying then closing with the X used to leave the setup card
    // at "0 of 2" for a demonstrably working discovery. Stub/unverified
    // results never count.
    if (engineState === "connected") {
      try {
        const UC =
          typeof host().getUserContent === "function"
            ? host().getUserContent()
            : null;
        if (UC && typeof UC.completeDiscoverySetup === "function") {
          if (typeof UC.openDb === "function") await UC.openDb();
          await UC.completeDiscoverySetup();
        }
      } catch (e) {
        console.warn("[JobBored] persist discovery complete (verify):", e);
      }
      refreshWhatsNextBannerBestEffort();
    }
    if (verifyUrl) {
      // VAL-SIGN-004: persist the URL AND any secret draft the user
      // pasted in the guided Tailscale / stable-URL flow. The worker
      // fail-closes on an empty secret when exposed, so silently saving
      // only the URL half-configures the worker. We auto-append
      // `/webhook` when the pasted ts.net URL omits the path (the
      // Tailscale CLI prints the bare origin, not the worker path).
      // We re-read the draft here in case it was set after the verify
      // call (e.g. autofill from a successful secret-refresh retry), but
      // we still use the SAME normalized URL we just verified.
      const runtime = host().getDiscoveryWizardRuntime() || {};
      const drafts = (runtime.drafts && typeof runtime.drafts === "object")
        ? runtime.drafts
        : {};
      const secretDraft = typeof drafts.endpointSecret === "string"
        ? drafts.endpointSecret.trim()
        : verifySecret;
      if (secretDraft) {
        host().mergeStoredConfigOverridePatch({
          discoveryWebhookUrl: verifyUrl,
          discoveryWebhookSecret: secretDraft,
        });
      } else {
        host().mergeStoredConfigOverridePatch({
          discoveryWebhookUrl: verifyUrl,
        });
      }
    }
    await host().refreshDiscoveryReadinessSnapshot({ force: true, rerender: false });
    const snapshot = host().getDiscoveryReadinessSnapshot();
    // R9: a stub URL is an ENGINE state (result below), never a flow.
    const flow = host().getDiscoveryWizardRuntime().state.flow;
    setDiscoveryWizardMessage(
      result.message,
      result.kind === "stub_only" ? "warning" : "info",
    );
    await host().persistDiscoveryWizardState({
      flow,
      currentStep: "ready",
      completedSteps: [
        ...((host().getDiscoveryWizardRuntime().state || {}).completedSteps || []),
        "verify",
      ],
      lastVerifiedAt: new Date().toISOString(),
      result:
        result.kind === "stub_only"
          ? "stub_only"
          : result.engineState || "connected",
    });
    host().updateDiscoveryWizardRuntime({
      snapshot,
      state: {
        ...(host().getDiscoveryWizardRuntime().state || {}),
        flow: host().mapDiscoveryWizardFlow(flow),
      },
    });
    host().showDiscoveryVerificationToast(result, { context });
    return moveDiscoveryWizardToStep(
      "ready",
      {
        snapshot,
        state: {
          flow: host().mapDiscoveryWizardFlow(flow),
        },
      },
    );
  }
  if (
    (result.kind === "network_error" || result.kind === "invalid_endpoint") &&
    (await host().handleAppsScriptBrowserCorsFailure(url))
  ) {
    // Apps Script stub that is publicly accessible — CORS blocked the browser from
    // reading the response, but the endpoint did receive and accept the request.
    // Classify as stub_only so the wizard shows warning semantics, not a generic
    // network error, and the Run discovery path does not report full-connected success.
    // Also handles the case where the Apps Script stub URL returns 404 because it is
    // not yet deployed — the 404 is classified as invalid_endpoint by the verifier,
    // but for a known managed Apps Script stub URL we treat it as stub_only.
    result.kind = "stub_only";
    result.engineState = "stub_only";
    result.message =
      "Apps Script stub received the request. Wiring works, but the stub does not find real jobs.";
    result.detail =
      "Switch to a real discovery engine or set up a Cloudflare relay to enable real discovery.";
    setDiscoveryWizardMessage(result.message, "warning");
    return renderDiscoverySetupWizard();
  }
  const freshSnapshot = await host().refreshDiscoveryReadinessSnapshot({
    force: true,
    rerender: false,
  });

  const freshRecovery = freshSnapshot.localRecoveryState || "ok";
  if (freshRecovery !== "ok") {
    host().updateDiscoveryWizardRuntime({
      snapshot: freshSnapshot,
      lastDownstreamDiagnosis: null,
    });
    setDiscoveryWizardMessage(
      "The local chain is down. Click Fix setup to restore it.",
      "warning",
    );
    host().showDiscoveryVerificationToast(result, { context, endpointUrl: url });
    return renderDiscoverySetupWizard();
  }

  const hasLocalTunnel =
    host().isLocalDashboardOrigin() && !!freshSnapshot.tunnelPublicUrl;
  const isDiagnosableDownstreamFailure =
    result.layer === "downstream" &&
    [502, 503, 504].includes(Number(result.httpStatus) || 0);
  const isLikelyTunnelFailure =
    !isDiagnosableDownstreamFailure &&
    hasLocalTunnel &&
    (result.kind === "network_error" ||
      /ngrok|tunnel|offline|err_ngrok_/i.test(
        `${result.message || ""}\n${result.detail || ""}`,
      ));
  if (isDiagnosableDownstreamFailure || isLikelyTunnelFailure) {
    const diagnosis = await host().diagnoseDownstreamChain(freshSnapshot);
    host().updateDiscoveryWizardRuntime({
      snapshot: freshSnapshot,
      lastDownstreamDiagnosis: diagnosis,
    });
  } else {
    host().updateDiscoveryWizardRuntime({
      snapshot: freshSnapshot,
      lastDownstreamDiagnosis: null,
    });
  }
  host().showDiscoveryVerificationToast(result, { context, endpointUrl: url });
  setDiscoveryWizardMessage(result.message, "warning");
  return renderDiscoverySetupWizard();
}

async function handleDiscoveryWizardAction(actionId) {
  let runtime = host().getDiscoveryWizardRuntime();
  const shellContext = getDiscoveryWizardCurrentStepContext();
  const shell = host().getDiscoveryWizardShellApi();
  const snapshot = await host().refreshDiscoveryReadinessSnapshot({
    force: true,
    rerender: false,
  });
  host().updateDiscoveryWizardRuntime({ snapshot });
  runtime = host().getDiscoveryWizardRuntime();

  if (actionId === "wizard_back") {
    const previousStep =
      shellContext && shellContext.previousStep
        ? shellContext.previousStep.id
        : "";
    if (previousStep) {
      return moveDiscoveryWizardToStep(previousStep);
    }
    return null;
  }

  if (actionId === "wizard_next" || actionId === "wizard_finish_setup") {
    const nextStep =
      shellContext && shellContext.nextStep ? shellContext.nextStep.id : "";
    if (actionId === "wizard_finish_setup" || !nextStep) {
      if (shell && typeof shell.closeWizardShell === "function") {
        shell.closeWizardShell("finish");
      }
      return null;
    }
    return moveDiscoveryWizardToStep(nextStep);
  }

  if (actionId === "wizard_continue_devices") {
    // Continuous setup: suppress the onClose auto-chain, close with finish
    // semantics, and run recommendGoLiveAfterDiscoveryFinish — the SAME
    // single opener (no-ops when devices is already complete), so go-live
    // can never double-open.
    host().updateDiscoveryWizardRuntime({ suppressGoLiveAutoOpen: true });
    if (shell && typeof shell.closeWizardShell === "function") {
      shell.closeWizardShell("finish");
    }
    // No celebration here any more: spec §7 collapses four bursts to the
    // single B6 payoff, so this finish hands straight to the go-live
    // cross-rec instead of gating it behind a "Discovery is live!" beat.
    void recommendGoLiveAfterDiscoveryFinish();
    return null;
  }

  if (actionId === "wizard_finish_later") {
    // Devices is optional: one-click skip. Same finish close (completion
    // already persisted at the connected verification), but the flag tells
    // onClose to suppress the go-live auto-open.
    host().updateDiscoveryWizardRuntime({ suppressGoLiveAutoOpen: true });
    if (shell && typeof shell.closeWizardShell === "function") {
      shell.closeWizardShell("finish");
    }
    return null;
  }

  if (actionId === "wizard_run_discovery_now") {
    const shellApi = host().getDiscoveryWizardShellApi();
    if (shellApi && typeof shellApi.closeWizardShell === "function") {
      shellApi.closeWizardShell("run-discovery");
    }
    return host().triggerDiscoveryRun();
  }

  if (actionId === "wizard_choose_flow_local") {
    return handleDiscoveryWizardFlowSelection("local_agent");
  }
  if (actionId === "wizard_choose_flow_existing") {
    return handleDiscoveryWizardFlowSelection("external_endpoint");
  }
  if (actionId === "wizard_choose_flow_no_webhook") {
    return handleDiscoveryWizardFlowSelection("no_webhook");
  }

  if (actionId === "wizard_connect_sheet") {
    const shellApi = host().getDiscoveryWizardShellApi();
    if (shellApi && typeof shellApi.closeWizardShell === "function") {
      shellApi.closeWizardShell("dismiss");
    }
    const oneFlow = window.JobBoredOneFlow;
    if (oneFlow && typeof oneFlow.open === "function") {
      return oneFlow.open("google");
    }
    return null;
  }

  if (actionId === "wizard_refresh_detect") {
    setDiscoveryWizardMessage(
      "Refreshed discovery signals from the current repo and browser state.",
    );
    return moveDiscoveryWizardToStep("detect", {
      snapshot,
      state: {
        completedSteps: [
          ...((runtime.state || {}).completedSteps || []),
          "detect",
        ],
        lastProbeAt: new Date().toISOString(),
      },
    });
  }
  if (actionId === "wizard_fix_setup") {
    const probes = host().getDiscoveryWizardProbesApi();
    if (!probes || typeof probes.requestFixSetup !== "function") {
      setDiscoveryWizardMessage(
        "Fix setup is not available outside the local dev server.",
      );
      return renderDiscoverySetupWizard();
    }
    setDiscoveryWizardMessage(
      "Running Fix setup — checking worker, tunnel, and relay...",
    );
    await renderDiscoverySetupWizard();
    // Spec §10 Phase 0: the trigger disables itself and the phase is on
    // screen for the whole run — Fix setup used to look inert for a minute.
    if (shell && typeof shell.setBusy === "function") {
      shell.setBusy("wizard_fix_setup", [
        {
          label: "Running Fix setup — checking worker, tunnel, and relay…",
          state: "active",
        },
      ]);
    }
    let result;
    try {
      result = await probes.requestFixSetup();
    } finally {
      if (shell && typeof shell.clearBusy === "function") shell.clearBusy();
    }
    if (result && result.ok) {
      if (result.needsAuth) {
        const authMsg = (result.phases || []).find(
          (p) => p.phase === "needs_cloudflare_auth",
        );
        setDiscoveryWizardMessage(
          (authMsg && authMsg.message) ||
            "Cloudflare auth needed. Run `npx wrangler login` in a terminal, then try again.",
        );
        return renderDiscoverySetupWizard();
      }
      const freshSnapshot = await host().refreshDiscoveryReadinessSnapshot({
        force: true,
        rerender: false,
      });
      host().updateDiscoveryWizardRuntime({ snapshot: freshSnapshot });
      const verifiedMsg = (result.phases || []).find(
        (p) => p.phase === "verified",
      );
      setDiscoveryWizardMessage(
        (verifiedMsg && verifiedMsg.message) || "Setup restored successfully.",
      );
      return moveDiscoveryWizardToStep("verify", {
        snapshot: freshSnapshot,
      });
    }
    setDiscoveryWizardMessage(describeFixSetupFailure(result), "warning");
    return renderDiscoverySetupWizard();
  }
  if (actionId === "wizard_show_manual_steps") {
    setDiscoveryWizardMessage(
      "Showing manual steps. Follow bootstrap → server → tunnel → relay → verify.",
    );
    return moveDiscoveryWizardToStep("bootstrap", {
      snapshot,
      state: {
        flow: "local_agent",
        completedSteps: [
          ...((runtime.state || {}).completedSteps || []),
          "detect",
          "path_select",
        ],
      },
    });
  }
  if (actionId === "wizard_review_options") {
    setDiscoveryWizardMessage("");
    return moveDiscoveryWizardToStep("path_select", {
      snapshot,
      state: {
        completedSteps: [
          ...((runtime.state || {}).completedSteps || []),
          "detect",
        ],
      },
    });
  }
  if (actionId === "wizard_use_recommended_flow") {
    const recommendedFlow = getDiscoveryWizardRecommendedFlow(snapshot);
    const targetStep = getDiscoveryWizardActionableStep(
      recommendedFlow,
      snapshot,
    );
    const priorSteps = host().getDiscoveryWizardStepsBefore(
      recommendedFlow,
      targetStep,
    );
    setDiscoveryWizardMessage(
      `Continuing with the recommended path: ${getDiscoveryWizardStepTitle(recommendedFlow)}.`,
    );
    return moveDiscoveryWizardToStep(targetStep, {
      snapshot,
      state: {
        flow: recommendedFlow,
        completedSteps: [
          ...((runtime.state || {}).completedSteps || []),
          ...priorSteps,
        ],
      },
    });
  }
  if (actionId === "wizard_complete_no_webhook") {
    setDiscoveryWizardMessage(
      "Saved the no-webhook path. Run discovery will stay disabled on purpose.",
    );
    return moveDiscoveryWizardToStep("ready", {
      state: {
        flow: "no_webhook",
        completedSteps: [
          ...((runtime.state || {}).completedSteps || []),
          "detect",
          "no_webhook",
        ],
        result: "none",
      },
    });
  }
  if (
    actionId === "wizard_tailscale_autosetup" ||
    actionId === "wizard_tailscale_recheck"
  ) {
    return runDiscoveryTailscaleAutoSetup();
  }

  if (actionId === "wizard_verify_existing_endpoint") {
    const relayApi = host().getDiscoveryWizardRelayApi();
    const endpointUrl = host().normalizeDiscoveryWebhookIdentity(
      runtime.drafts.endpointUrl || runtime.snapshot.savedWebhookUrl || "",
    );
    if (
      relayApi &&
      typeof relayApi.buildExternalEndpointValidationResult === "function"
    ) {
      const validation = relayApi.buildExternalEndpointValidationResult(
        endpointUrl,
        runtime.snapshot,
      );
      host().updateDiscoveryWizardRuntime({ lastVerificationResult: validation });
      if (!validation.ok && validation.kind === "invalid_endpoint") {
        host().showDiscoveryVerificationToast(validation, { context: "test_webhook" });
        setDiscoveryWizardMessage(validation.message, "warning");
        return renderDiscoverySetupWizard();
      }
    }
    return handleDiscoveryWizardVerification(endpointUrl, "test_webhook");
  }

  if (
    actionId === "local_bootstrap_refresh" ||
    actionId === "local_health_check" ||
    actionId === "local_tunnel_detect" ||
    actionId === "local_relay_apply" ||
    actionId === "local_verify_end_to_end"
  ) {
    const localApi = host().getDiscoveryWizardLocalApi();
    if (!localApi || typeof localApi.runLocalWizardAction !== "function") {
      console.warn(
        "[JobBored] discovery wizard local API missing; check discovery-wizard-local.js loaded",
      );
      host().showToast(
        "Discovery local helpers failed to load. Try a hard refresh (cache clear).",
        "error",
      );
      return null;
    }
    const result = await localApi.runLocalWizardAction(actionId, {
      snapshot: runtime.snapshot,
      state: runtime.state,
      wizardState: runtime.state,
      bootstrapState: runtime.localBootstrapState,
    });
    if (
      actionId === "local_tunnel_detect" &&
      result.ok &&
      result.suggestedUrl
    ) {
      host().writeDiscoveryTransportSetupState({
        tunnelPublicUrl: result.suggestedUrl,
      });
    }
    host().updateDiscoveryWizardRuntime({
      lastLocalResult: result,
      localBootstrapState: result.bootstrap
        ? { available: true, data: result.bootstrap }
        : runtime.localBootstrapState,
    });
    setDiscoveryWizardMessage(
      result.message || "Updated the local discovery path.",
      result.ok ? "info" : "warning",
    );
    let nextStep = result.nextStepId || runtime.activeStepId;
    let statePatch = result.wizardStatePatch || {};
    // Per UX consultation: auto-advance on success for the gate steps
    // (local_health_check + local_tunnel_detect). The previous design held
    // the user on the step which felt like "stuck" — most users missed the
    // step rail and didn't realize they could continue.
    const detailOneLine =
      result.detail && typeof result.detail === "string"
        ? result.detail.replace(/\s+/g, " ").trim().slice(0, 220)
        : "";
    const toastText = [result.message || "", detailOneLine]
      .filter(Boolean)
      .join(" ")
      .trim();
    host().showToast(
      toastText || (result.ok ? "Done." : "Something went wrong."),
      result.ok ? "success" : "warning",
    );
    if (result.ok && result.wizardStatePatch) {
      await host().persistDiscoveryWizardState(statePatch);
    }
    await host().refreshDiscoveryReadinessSnapshot({ force: true, rerender: false });
    const nextSnapshot = host().getDiscoveryReadinessSnapshot();
    return moveDiscoveryWizardToStep(nextStep, {
      snapshot: nextSnapshot,
      state: statePatch,
    });
  }

  if (
    actionId === "relay_copy_deploy_command" ||
    actionId === "relay_copy_agent_prompt" ||
    actionId === "relay_apply_worker_url"
  ) {
    const relayApi = host().getDiscoveryWizardRelayApi();
    if (!relayApi || typeof relayApi.runRelayWizardAction !== "function") {
      return null;
    }
    const relayResult = await relayApi.runRelayWizardAction(actionId, {
      snapshot: runtime.snapshot,
      workerUrl: runtime.drafts.workerUrl || runtime.snapshot.savedWebhookUrl,
      sheetId: host().getSettingsSheetIdValue() || "",
      origin:
        (window.location && typeof window.location.origin === "string"
          ? window.location.origin
          : "") || "*",
    });
    host().updateDiscoveryWizardRuntime({ lastRelayResult: relayResult });
    if (relayResult && relayResult.text) {
      host().copyTextToClipboard(relayResult.text);
      host().showToast("Copied to clipboard", "success");
      setDiscoveryWizardMessage("Copied relay setup text to the clipboard.");
      return renderDiscoverySetupWizard();
    }
    if (actionId === "relay_apply_worker_url") {
      if (!relayResult.ok) {
        const result = {
          ok: false,
          kind: relayResult.kind || "invalid_endpoint",
          message: relayResult.message || "Worker URL validation failed.",
          detail: relayResult.detail || "",
        };
        host().updateDiscoveryWizardRuntime({ lastVerificationResult: result });
        host().showDiscoveryVerificationToast(result, { context: "test_webhook" });
        setDiscoveryWizardMessage(result.message, "warning");
        return renderDiscoverySetupWizard();
      }
      host().mergeStoredConfigOverridePatch({ discoveryWebhookUrl: relayResult.url });
      await host().recordDiscoveryEngineState(
        relayResult.url,
        host().DISCOVERY_ENGINE_STATE_UNVERIFIED,
        "wizard_relay_apply",
      );
      await host().refreshDiscoveryReadinessSnapshot({ force: true, rerender: false });
      setDiscoveryWizardMessage("Worker URL saved — ready to test.");
      return moveDiscoveryWizardToStep("verify", {
        snapshot: host().getDiscoveryReadinessSnapshot(),
        state: {
          completedSteps: [
            ...((runtime.state || {}).completedSteps || []),
            "relay_deploy",
          ],
        },
      });
    }
    return null;
  }

  if (actionId === "wizard_verify_current_endpoint") {
    host().updateDiscoveryWizardRuntime({ lastDownstreamDiagnosis: null });
    const endpointUrl = host().normalizeDiscoveryWebhookIdentity(
      host().getDiscoveryWebhookUrl() ||
        runtime.drafts.workerUrl ||
        runtime.drafts.endpointUrl ||
        runtime.snapshot.savedWebhookUrl ||
        "",
    );
    return handleDiscoveryWizardVerification(endpointUrl, "test_webhook");
  }

  if (actionId === "diag_rerun_diagnosis") {
    const freshSnapshot = await host().refreshDiscoveryReadinessSnapshot({
      force: true,
      rerender: false,
    });
    const diagnosis = await host().diagnoseDownstreamChain(freshSnapshot);
    host().updateDiscoveryWizardRuntime({
      snapshot: freshSnapshot,
      lastDownstreamDiagnosis: diagnosis,
    });
    setDiscoveryWizardMessage(
      diagnosis.summary || "Diagnosis complete.",
      diagnosis.primaryFix ? "warning" : "info",
    );
    return renderDiscoverySetupWizard();
  }

  if (actionId === "diag_fix_local_server") {
    const freshSnapshot = await host().refreshDiscoveryReadinessSnapshot({
      force: true,
      rerender: false,
    });
    const diagnosis = await host().diagnoseDownstreamChain(freshSnapshot);
    host().updateDiscoveryWizardRuntime({
      snapshot: freshSnapshot,
      lastDownstreamDiagnosis: diagnosis,
    });
    if (diagnosis.localServer.healthy) {
      host().showToast("Server is running.", "success");
      setDiscoveryWizardMessage(
        "Server is healthy — try the test again.",
        "info",
      );
    } else {
      host().showToast("Server still down — go to the Server step for help.", "error");
      setDiscoveryWizardMessage(
        "Server not responding. Use the Server step to start it.",
        "warning",
      );
      return moveDiscoveryWizardToStep("local_health");
    }
    return renderDiscoverySetupWizard();
  }

  if (actionId === "diag_fix_tunnel") {
    return moveDiscoveryWizardToStep("tunnel");
  }

  if (actionId === "diag_fix_relay") {
    return moveDiscoveryWizardToStep("relay_deploy");
  }

  if (actionId === "diag_fix_update_tunnel_and_relay") {
    const diagnosis = runtime.lastDownstreamDiagnosis;
    const liveUrl = diagnosis && diagnosis.liveNgrokUrl;
    if (liveUrl && liveUrl !== "unknown") {
      host().writeDiscoveryTransportSetupState({ tunnelPublicUrl: liveUrl });
    }

    // Auto-heal path: when running on localhost, the dev-server exposes
    // /__proxy/fix-setup which redeploys the relay against the live ngrok
    // URL in place. No copy-paste, no second terminal.
    const isLocal =
      typeof window !== "undefined" &&
      window.location &&
      (window.location.hostname === "localhost" ||
        window.location.hostname === "127.0.0.1" ||
        window.location.hostname === "[::1]" ||
        window.location.hostname === "::1");

    if (
      isLocal &&
      askHostChange({
        action: "Fix tunnel & relay",
        writesEnv: true,
        restartsWorker: true,
        redeploysRelay: true,
      })
    ) {
      setDiscoveryWizardMessage(
        "Auto-healing tunnel & relay… (no terminal needed)",
        "info",
      );
      try {
        // The confirmation above names the relay redeploy: opt in to it.
        const resp = await fetch("/__proxy/fix-setup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ allowRelayDeploy: canAskPersonForRelay() }),
        });
        const body = await resp.json().catch(() => ({}));
        if (resp.ok && body && body.ok) {
          host().showToast(
            body.relayRedeployed
              ? "Relay redeployed against live ngrok URL — re-testing…"
              : "Local setup restored — re-testing…",
            "success",
          );
          // Re-snapshot, clear stale diagnosis, then re-run verification.
          await host().refreshDiscoveryReadinessSnapshot({
            force: true,
            rerender: false,
          });
          host().updateDiscoveryWizardRuntime({ lastDownstreamDiagnosis: null });
          const endpointUrl = host().normalizeDiscoveryWebhookIdentity(
            host().getDiscoveryWebhookUrl() ||
              runtime.drafts.workerUrl ||
              runtime.drafts.endpointUrl ||
              runtime.snapshot.savedWebhookUrl ||
              "",
          );
          return handleDiscoveryWizardVerification(
            endpointUrl,
            "test_webhook",
          );
        }
        if (body && body.needsAuth) {
          host().showToast(
            "Cloudflare auth needed. Run `npx wrangler login` in a terminal, then press Check again.",
            "warning",
            true,
          );
          return renderDiscoverySetupWizard();
        }
        // fall through to copy-command UX
      } catch (e) {
        console.warn("[JobBored] fix-setup proxy unavailable:", e);
      }
    }

    // Fallback: hosted dashboard or proxy unavailable — show the copy command
    // (preserves the original UX so we never regress non-local users).
    const runtimeHints = getDiscoveryRuntimeHints(runtime);
    const deployCommand = buildDiscoveryTerminalCommand(
      diagnosis && diagnosis.redeployCommand ? diagnosis.redeployCommand : "",
      runtimeHints,
    );
    if (liveUrl && liveUrl !== "unknown") {
      host().showToast(
        runtimeHints.repoRoot
          ? "Live ngrok URL saved. Copy the command, paste it into Terminal (any folder), press Enter, then Test again."
          : "Live ngrok URL saved. Copy the command, paste it into a terminal in the Job-Bored repo, press Enter, then Test again.",
        "warning",
        true,
        host().createDiscoveryRelayCopyCommandToastAction(deployCommand),
      );
    }
    return moveDiscoveryWizardToStep("relay_deploy");
  }

  if (actionId === "diag_fix_reverify") {
    host().updateDiscoveryWizardRuntime({ lastDownstreamDiagnosis: null });
    const endpointUrl = host().normalizeDiscoveryWebhookIdentity(
      host().getDiscoveryWebhookUrl() ||
        runtime.drafts.workerUrl ||
        runtime.drafts.endpointUrl ||
        runtime.snapshot.savedWebhookUrl ||
        "",
    );
    return handleDiscoveryWizardVerification(endpointUrl, "test_webhook");
  }

  return null;
}

  // ==== exposed for app.js delegating wrappers ====
  ui.getDiscoveryWizardRecommendedFlow = getDiscoveryWizardRecommendedFlow;
  ui.renderDiscoverySetupWizard = renderDiscoverySetupWizard;
  ui.openSetupWizard = openDiscoverySetupWizard;
  ui.handleAction = handleDiscoveryWizardAction;
  ui.setDiscoveryWizardMessage = setDiscoveryWizardMessage;
  // ONE-FLOW spec §5 B5: B5's connect panel drives the same one-click
  // Tailscale sequence this wizard runs, rendering its own stage copy.
  ui.runTailscaleAutoSetup = runTailscaleAutoSetup;
  ui.verifyDiscoveryEndpointForFlow = verifyDiscoveryEndpointForFlow;
  // Test seam (read in tests; never relied on from app code). Mirrors
  // go-live's root._internal — exposes the module-private discovery->go-live
  // finish handler so its persist + goLiveDone gate can be driven behaviorally.
  ui._internal = {
    adaptDiscoveryCommandForRuntime,
    normalizeDiscoveryRuntimeHints,
    buildDiscoveryTerminalCommand,
    buildRunInRepoCommand,
    buildDiscoveryRunCommandFileBody,
    describeFixSetupFailure,
    discoveryCommandPrerequisiteNote,
    getDiscoveryRuntimeHints,
    loadDiscoveryLocalRuntimeHints,
    recommendGoLiveAfterDiscoveryFinish,
    resolveDiscoveryWizardEntry,
    runDiscoveryTailscaleAutoSetup,
  };
})();
