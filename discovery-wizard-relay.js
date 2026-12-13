(() => {
  const root =
    window.JobBoredDiscoveryWizard || (window.JobBoredDiscoveryWizard = {});
  const relay = root.relay || (root.relay = {});

  const DEFAULT_RELAY_ACTION_IDS = Object.freeze([
    "relay_prepare_target",
    "relay_validate_external_endpoint",
    "relay_apply_worker_url",
    "relay_deploy_worker",
    "relay_copy_deploy_command",
    "relay_copy_agent_prompt",
  ]);

  const ENDPOINT_KIND = Object.freeze({
    missing: "missing",
    invalid: "invalid_endpoint",
    localOnly: "local_only",
    workerForward: "worker_forward",
    workerOpen: "worker_open",
    appsScriptStub: "apps_script_stub",
    genericHttps: "generic_https",
  });

  const VERIFICATION_KIND = Object.freeze({
    connected: "connected_ok",
    acceptedAsync: "accepted_async",
    stubOnly: "stub_only",
    accessProtected: "access_protected",
    appsScriptPrivate: "apps_script_private",
    networkError: "network_error",
    invalidEndpoint: "invalid_endpoint",
  });

  const STEP_HINTS = Object.freeze({
    missing_downstream: "Set up a webhook URL first.",
    local_only:
      "Use the Worker URL for the dashboard. The local URL is only the relay target.",
    worker_forward: "Use the root workers.dev URL, not /forward.",
    apps_script_stub: "Stub only — good for testing, not real discovery.",
    generic_https: "Looks like a real HTTPS endpoint.",
    worker_open: "Looks like a Worker URL — ready to save.",
  });

  function getContract() {
    return (
      root.contract || {
        verificationResult: {
          ok: false,
          kind: VERIFICATION_KIND.invalidEndpoint,
          engineState: "none",
          httpStatus: 0,
          message: "",
          detail: "",
          layer: "browser",
        },
      }
    );
  }

  // Shared URL helpers delegate to the canonical implementation in discovery-shared-helpers.js
  const H = window.JobBoredDiscoveryHelpers || {};

  function asString(raw, fallback = "") {
    return typeof H.asString === "function" ? H.asString(raw, fallback) : (raw == null ? "" : String(raw).trim()) || fallback;
  }

  function asBoolean(raw) {
    return raw === true || raw === "true" || raw === 1;
  }

  function clone(obj) {
    return obj && typeof obj === "object" ? { ...obj } : {};
  }

  function unique(values) {
    const seen = new Set();
    const out = [];
    for (const value of values || []) {
      const s = asString(value);
      if (!s || seen.has(s)) continue;
      seen.add(s);
      out.push(s);
    }
    return out;
  }

  function normalizeUrl(raw) {
    return typeof H.normalizeUrl === "function" ? H.normalizeUrl(raw) : (raw == null ? "" : String(raw).trim()) || "";
  }

  function isLocalHost(hostname) {
    return typeof H.isLocalHost === "function" ? H.isLocalHost(hostname) : (() => {
      const host = asString(hostname)
        .replace(/^\[|\]$/g, "")
        .toLowerCase();
      if (!host) return false;
      if (host === "localhost" || host === "127.0.0.1" || host === "::1")
        return true;
      if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
      if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
      if (/^172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
      return false;
    })();
  }

  function isLikelyWorkerUrl(raw) {
    return typeof H.isLikelyWorkerUrl === "function" ? H.isLikelyWorkerUrl(raw) : (() => {
      const s = asString(raw);
      if (!s) return false;
      try {
        const url = new URL(s);
        return (
          url.protocol === "https:" &&
          (/\.workers\.dev$/i.test(url.hostname) ||
            /(^|\.)cloudflareworkers\.com$/i.test(url.hostname))
        );
      } catch (_) {
        return /workers\.dev/i.test(s);
      }
    })();
  }

  function isWorkerForwardUrl(raw) {
    return typeof H.isWorkerForwardUrl === "function" ? H.isWorkerForwardUrl(raw) : (() => {
      const url = normalizeUrl(raw);
      if (!url) return false;
      try {
        const parsed = new URL(url);
        return /\/forward\/?$/i.test(parsed.pathname.replace(/\/+$/, "/"));
      } catch (_) {
        return false;
      }
    })();
  }

  function isLikelyAppsScriptWebAppUrl(raw) {
    return typeof H.isLikelyAppsScriptWebAppUrl === "function" ? H.isLikelyAppsScriptWebAppUrl(raw) : (() => {
      const s = asString(raw);
      if (!s) return false;
      try {
        const url = new URL(s);
        return (
          url.protocol === "https:" &&
          /(^|\.)script\.google\.com$/i.test(url.hostname) &&
          /\/macros\/s\/[^/]+\/(?:exec|dev)\/?$/i.test(url.pathname)
        );
      } catch (_) {
        return /https:\/\/script\.google\.com\/macros\/s\/[^/]+\/(?:exec|dev)\/?/i.test(s);
      }
    })();
  }

  function isManagedAppsScriptStub(snapshot) {
    const state = snapshot && typeof snapshot === "object" ? snapshot : {};
    return (
      asString(state.appsScriptState) === "stub_only" ||
      asString(state.savedWebhookKind) === "apps_script_stub" ||
      asString(state.engineState) === "stub_only"
    );
  }

  function normalizeSnapshot(snapshot) {
    const fallback = clone(getContract().readinessSnapshot || {});
    const raw = snapshot && typeof snapshot === "object" ? snapshot : {};
    return {
      ...fallback,
      ...raw,
      sheetConfigured: asBoolean(raw.sheetConfigured),
      savedWebhookUrl: normalizeUrl(raw.savedWebhookUrl),
      savedWebhookKind: asString(
        raw.savedWebhookKind,
        fallback.savedWebhookKind || "none",
      ),
      localBootstrapAvailable: asBoolean(raw.localBootstrapAvailable),
      localWebhookUrl: normalizeUrl(raw.localWebhookUrl),
      localWebhookReady: asBoolean(raw.localWebhookReady),
      tunnelPublicUrl: normalizeUrl(raw.tunnelPublicUrl),
      tunnelReady: asBoolean(raw.tunnelReady),
      relayTargetUrl: normalizeUrl(raw.relayTargetUrl),
      relayReady: asBoolean(raw.relayReady),
      engineState: asString(raw.engineState, fallback.engineState || "none"),
      appsScriptState: asString(
        raw.appsScriptState,
        fallback.appsScriptState || "none",
      ),
      recommendedFlow: asString(
        raw.recommendedFlow,
        fallback.recommendedFlow || "local_agent",
      ),
      blockingIssue: asString(raw.blockingIssue),
    };
  }

  function normalizeWizardState(state) {
    const raw = state && typeof state === "object" ? state : {};
    return {
      ...(root.contract && root.contract.discoverySetupWizardState
        ? clone(root.contract.discoverySetupWizardState)
        : {}),
      ...raw,
      version: 1,
      flow: asString(raw.flow, "local_agent"),
      currentStep: asString(raw.currentStep, "path_select"),
      completedSteps: unique(
        Array.isArray(raw.completedSteps) ? raw.completedSteps : [],
      ),
      transportMode: asString(raw.transportMode),
      lastProbeAt: asString(raw.lastProbeAt),
      lastVerifiedAt: asString(raw.lastVerifiedAt),
      result: asString(raw.result, "none"),
      dismissedStubWarning: asBoolean(raw.dismissedStubWarning),
    };
  }

  function classifySavedWebhookKind(rawUrl) {
    return typeof H.classifySavedWebhookKind === "function" ? H.classifySavedWebhookKind(rawUrl) : (() => {
      const url = normalizeUrl(rawUrl);
      if (!url) return "none";
      try {
        const parsed = new URL(url);
        if (isLocalHost(parsed.hostname)) return "local_http";
        if (isLikelyWorkerUrl(url)) return "worker";
        if (isLikelyAppsScriptWebAppUrl(url)) return "apps_script_stub";
        if (parsed.protocol === "http:" || parsed.protocol === "https:") {
          return "generic_https";
        }
      } catch (_) {
        // fall through
      }
      return "none";
    })();
  }

  function classifyRelayEndpointUrl(rawUrl, snapshot) {
    const state = normalizeSnapshot(snapshot);
    const url = normalizeUrl(rawUrl);

    if (!url) {
      return {
        kind: ENDPOINT_KIND.missing,
        ok: false,
        realReady: false,
        url: "",
        title: "No endpoint selected",
        detail: "Enter a public HTTPS URL or use the wizard to set one up.",
        blockingIssue: "missing_endpoint",
        suggestedStep: STEP_HINTS.missing_downstream,
      };
    }

    try {
      const parsed = new URL(url);
      if (isLocalHost(parsed.hostname)) {
        return {
          kind: ENDPOINT_KIND.localOnly,
          ok: false,
          realReady: false,
          url,
          title: "Local-only URL",
          detail:
            "Localhost URLs won't work — use your Worker URL or another public HTTPS endpoint.",
          blockingIssue: "local_only",
          suggestedStep: STEP_HINTS.local_only,
        };
      }

      if (isLikelyWorkerUrl(url)) {
        if (isWorkerForwardUrl(url)) {
          return {
            kind: ENDPOINT_KIND.workerForward,
            ok: false,
            realReady: false,
            url,
            title: "Worker /forward URL",
            detail: "Use the root workers.dev URL, not /forward.",
            blockingIssue: "worker_forward",
            suggestedStep: STEP_HINTS.worker_forward,
          };
        }
        return {
          kind: ENDPOINT_KIND.workerOpen,
          ok: true,
          realReady: true,
          url,
          title: "Cloudflare Worker URL",
          detail: "This is a Worker URL — save it in Settings.",
          blockingIssue: "",
          suggestedStep: STEP_HINTS.worker_open,
        };
      }

      if (isLikelyAppsScriptWebAppUrl(url)) {
        const stubOnly = isManagedAppsScriptStub(state);
        return {
          kind: ENDPOINT_KIND.appsScriptStub,
          ok: true,
          realReady: !stubOnly,
          url,
          title: stubOnly ? "Apps Script stub only" : "Apps Script web app",
          detail: stubOnly
            ? "Good for testing, but stub-only — not real discovery."
            : "Apps Script web app. Test the webhook to confirm it works.",
          blockingIssue: stubOnly ? "stub_only" : "",
          suggestedStep: STEP_HINTS.appsScriptStub,
        };
      }

      if (parsed.protocol === "https:") {
        return {
          kind: ENDPOINT_KIND.genericHttps,
          ok: true,
          realReady: true,
          url,
          title: "External HTTPS endpoint",
          detail: "HTTPS webhook URL. Run a test to confirm it works.",
          blockingIssue: "",
          suggestedStep: STEP_HINTS.generic_https,
        };
      }
    } catch (_) {
      // fall through
    }

    return {
      kind: ENDPOINT_KIND.invalid,
      ok: false,
      realReady: false,
      url,
      title: "Invalid endpoint",
      detail: "Enter a valid HTTPS URL.",
      blockingIssue: "invalid_endpoint",
      suggestedStep: "Fix the URL format and try again.",
    };
  }

  function findSavedWorkerUrl(snapshot) {
    const state = normalizeSnapshot(snapshot);
    if (isLikelyWorkerUrl(state.savedWebhookUrl)) {
      return state.savedWebhookUrl;
    }
    return "";
  }

  function buildDownstreamTargetUrl(snapshot, overrides) {
    const state = normalizeSnapshot(snapshot);
    const opts = overrides && typeof overrides === "object" ? overrides : {};
    const candidate = normalizeUrl(opts.targetUrl);
    if (candidate) return candidate;

    const directSaved = normalizeUrl(state.savedWebhookUrl);
    const directKind = classifySavedWebhookKind(directSaved);

    // Prefer live tunnel + local path when both exist so ngrok rotations do not
    // keep serving a stale relayTargetUrl (generic_https) from before redeploy.
    if (state.localWebhookUrl && state.tunnelPublicUrl) {
      try {
        const local = new URL(state.localWebhookUrl);
        const tunnel = new URL(state.tunnelPublicUrl);
        tunnel.pathname = local.pathname || "/";
        tunnel.search = "";
        tunnel.hash = "";
        return tunnel.toString();
      } catch (_) {
        return "";
      }
    }

    const relayTarget = normalizeUrl(state.relayTargetUrl);
    if (relayTarget) {
      const relayKind = classifyRelayEndpointUrl(relayTarget, state).kind;
      if (
        relayKind === ENDPOINT_KIND.genericHttps ||
        relayKind === ENDPOINT_KIND.appsScriptStub
      ) {
        return relayTarget;
      }
    }

    if (
      directSaved &&
      (directKind === "generic_https" || directKind === "apps_script_stub")
    ) {
      return directSaved;
    }

    return "";
  }

  function inferWorkerSuffixFromTarget(targetUrl, sheetId) {
    const url = normalizeUrl(targetUrl);
    if (url) {
      try {
        const parsed = new URL(url);
        const pathTail = parsed.pathname.split("/").filter(Boolean).pop();
        if (pathTail) return pathTail.slice(-6).toLowerCase();
        const hostTail = parsed.hostname.replace(/[^a-z0-9]+/gi, "-");
        if (hostTail) return hostTail.slice(-10).toLowerCase();
      } catch (_) {
        // fall through
      }
    }
    const sheetTail = asString(sheetId)
      .replace(/[^a-z0-9]+/gi, "")
      .slice(-6)
      .toLowerCase();
    return sheetTail || "main";
  }

  function sanitizeWorkerName(raw) {
    return asString(raw)
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/-{2,}/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 63)
      .replace(/^-+|-+$/g, "");
  }

  function buildSuggestedWorkerName(targetUrl, sheetId, explicitWorkerName) {
    const explicit = sanitizeWorkerName(explicitWorkerName);
    if (explicit) return explicit;
    const suffix = inferWorkerSuffixFromTarget(targetUrl, sheetId);
    return (
      sanitizeWorkerName(`jobbored-discovery-relay-${suffix}`) ||
      "jobbored-discovery-relay"
    );
  }

  function inferWorkerNameFromUrl(rawUrl) {
    const url = normalizeUrl(rawUrl);
    if (!url) return "";
    try {
      const parsed = new URL(url);
      if (
        !/\.workers\.dev$/i.test(parsed.hostname) &&
        !/(^|\.)cloudflareworkers\.com$/i.test(parsed.hostname)
      ) {
        return "";
      }
      return sanitizeWorkerName(parsed.hostname.split(".")[0]);
    } catch (_) {
      return "";
    }
  }

  function resolveWorkerName(snapshot, options, targetUrl) {
    const state = normalizeSnapshot(snapshot);
    const opts = options && typeof options === "object" ? options : {};
    const savedWorkerUrl = findSavedWorkerUrl(state) || normalizeUrl(opts.workerUrl);
    const explicitWorkerName =
      sanitizeWorkerName(opts.workerName) || inferWorkerNameFromUrl(savedWorkerUrl);
    return buildSuggestedWorkerName(targetUrl, opts.sheetId, explicitWorkerName);
  }

  function quoteShellArg(raw) {
    return `'${asString(raw).replace(/'/g, `'\"'\"'`)}'`;
  }

  function buildCloudflareRelayDeployCommand(snapshot, options) {
    const state = normalizeSnapshot(snapshot);
    const opts = options && typeof options === "object" ? options : {};
    const targetUrl = buildDownstreamTargetUrl(state, opts);
    const workerName = resolveWorkerName(state, opts, targetUrl);
    const origin = asString(opts.corsOrigin || opts.origin || "", "");
    const sheetId = asString(opts.sheetId, "");

    const parts = ["npm run cloudflare-relay:deploy --"];
    if (targetUrl) parts.push(`--target-url ${quoteShellArg(targetUrl)}`);
    if (origin && origin !== "*")
      parts.push(`--cors-origin ${quoteShellArg(origin)}`);
    if (workerName) parts.push(`--worker-name ${quoteShellArg(workerName)}`);
    if (sheetId) parts.push(`--sheet-id ${quoteShellArg(sheetId)}`);
    return parts.join(" ");
  }

  function buildCloudflareRelayAgentPrompt(snapshot, options) {
    const state = normalizeSnapshot(snapshot);
    const opts = options && typeof options === "object" ? options : {};
    const targetUrl = buildDownstreamTargetUrl(state, opts);
    const workerName = resolveWorkerName(state, opts, targetUrl);
    const origin = asString(opts.corsOrigin || opts.origin || "", "*") || "*";
    const sheetId = asString(opts.sheetId, "");
    const deployCommand = buildCloudflareRelayDeployCommand(state, opts);
    const verifyLine = sheetId
      ? "5. If the command includes `--sheet-id`, let the helper run webhook verification after deploy."
      : "5. After deploy, paste the Worker URL into Discovery drawer -> Connection -> Discovery webhook URL and run Test webhook.";

    if (!targetUrl) {
      return [
        "We are in the Job-Bored repo.",
        "",
        "Stop: there is no downstream TARGET_URL yet, so there is nothing useful to deploy.",
        "",
        "Ask the user to finish the upstream endpoint first, or connect the local bootstrap so the target can be derived.",
      ].join("\n");
    }

    return [
      "We are in the Job-Bored repo. Set up the Cloudflare Worker relay for discovery.",
      "",
      `Current TARGET_URL: ${targetUrl}`,
      `Suggested worker name: ${workerName}`,
      `Suggested CORS origin: ${origin}`,
      "",
      "Do this:",
      `1. Run this command from the repo root:\n   ${deployCommand}`,
      "2. If Cloudflare auth is missing, let the helper open `wrangler login` or tell me whether I need `CLOUDFLARE_API_TOKEN` plus `CLOUDFLARE_ACCOUNT_ID`.",
      "3. Return the deployed open `workers.dev` URL only.",
      "4. Do not use `/forward` in the dashboard path, and keep Cloudflare Access disabled on the open `workers.dev` URL.",
      `5. ${verifyLine}`,
      "6. Do not point a GitHub Actions workflow at the relay: it answers 401 without the dashboard's bearer. Scheduled relay runs come from its own Cloudflare Cron (deploy with `--sheet-id`).",
      "",
      "If Wrangler stops at a one-time `workers.dev` subdomain prompt, tell me whether I need to answer it in the browser-login path or rerun with an API token.",
    ].join("\n");
  }

  function buildCloudflareAuthRemediation(details) {
    const o = details && typeof details === "object" ? details : {};
    const hasLogin = asBoolean(o.hasLogin);
    const hasApiToken = asBoolean(o.hasApiToken);
    const hasAccountId = asBoolean(o.hasAccountId);
    const needsBrowserLogin = asBoolean(o.needsBrowserLogin);
    const needsSubdomain = asBoolean(o.needsSubdomain);

    if (hasLogin || (hasApiToken && hasAccountId)) {
      return {
        kind: "ready",
        title: "Cloudflare auth is ready",
        detail: "The relay helper can deploy now.",
        steps: [],
        actions: [],
      };
    }

    const steps = [];
    if (!hasApiToken || !hasAccountId) {
      steps.push(
        "For browser login: run `npx wrangler login` in an interactive terminal.",
      );
      steps.push(
        "For non-interactive setup: set `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.",
      );
    }
    if (needsBrowserLogin) {
      steps.push("Finish the one-time browser login prompt in the terminal.");
    }
    if (needsSubdomain) {
      steps.push(
        "If Wrangler asks for a workers.dev subdomain, choose one once in the terminal or use an API token so the helper can create one automatically.",
      );
    }

    return {
      kind: "auth_missing",
      title: "Cloudflare auth still needs one step",
      detail:
        "The helper can deploy once Wrangler is logged in or the account token variables are present.",
      steps,
      actions: [
        {
          label: "Open Cloudflare login docs",
          href: "https://developers.cloudflare.com/workers/wrangler/commands/#login",
          primary: true,
        },
      ],
    };
  }

  function buildWorkersSubdomainRemediation(details) {
    const o = details && typeof details === "object" ? details : {};
    const hasSubdomain = asString(o.workersSubdomain);
    const hasApiToken = asBoolean(o.hasApiToken);

    if (hasSubdomain) {
      return {
        kind: "ready",
        title: "workers.dev subdomain is ready",
        detail: `Using ${hasSubdomain}.`,
        steps: [],
      };
    }

    return {
      kind: hasApiToken ? "needs_creation" : "needs_browser_prompt",
      title: "Choose a workers.dev subdomain",
      detail: hasApiToken
        ? "The helper can create or reuse one automatically when an API token is available."
        : "Wrangler may ask you to choose a subdomain once in the terminal.",
      steps: [
        hasApiToken
          ? "Let the helper create or reuse the account subdomain automatically."
          : "If asked, pick a subdomain once in the Wrangler prompt.",
      ],
    };
  }

  function buildWorkerUrlApplyResult(rawWorkerUrl, snapshot, options) {
    const state = normalizeSnapshot(snapshot);
    const opts = options && typeof options === "object" ? options : {};
    const url = normalizeUrl(rawWorkerUrl);
    if (!url) {
      return {
        ok: false,
        actionId: "relay_apply_worker_url",
        kind: VERIFICATION_KIND.invalidEndpoint,
        message: "Paste the open Worker URL first.",
        detail: "The relay wizard needs the browser-facing workers.dev URL.",
        url: "",
        endpoint: classifyRelayEndpointUrl("", state),
        patch: null,
      };
    }

    const endpoint = classifyRelayEndpointUrl(url, state);
    if (endpoint.kind === ENDPOINT_KIND.localOnly) {
      return {
        ok: false,
        actionId: "relay_apply_worker_url",
        kind: VERIFICATION_KIND.invalidEndpoint,
        message: "Use the open workers.dev URL instead of a local URL.",
        detail: endpoint.detail,
        url,
        endpoint,
        patch: null,
      };
    }

    if (endpoint.kind === ENDPOINT_KIND.workerForward) {
      return {
        ok: false,
        actionId: "relay_apply_worker_url",
        kind: VERIFICATION_KIND.invalidEndpoint,
        message: "Use the open Worker URL, not /forward.",
        detail: endpoint.detail,
        url,
        endpoint,
        patch: null,
      };
    }

    if (!isLikelyWorkerUrl(url) || endpoint.kind !== ENDPOINT_KIND.workerOpen) {
      return {
        ok: false,
        actionId: "relay_apply_worker_url",
        kind: VERIFICATION_KIND.invalidEndpoint,
        message: "Paste the open workers.dev URL returned by Wrangler.",
        detail:
          "The dashboard should save the browser-facing Worker URL, not a generic HTTPS endpoint.",
        url,
        endpoint,
        patch: null,
      };
    }

    return {
      ok: true,
      actionId: "relay_apply_worker_url",
      kind: VERIFICATION_KIND.connected,
      message: "Worker URL looks valid.",
      detail:
        "Save this URL in Settings as the browser-facing discovery webhook, then use Test webhook to verify delivery.",
      url,
      endpoint,
      patch: {
        discoveryWebhookUrl: url,
        discoveryWebhookKind: "worker",
        discoveryWebhookSource: opts.source || "cloudflare_worker",
      },
    };
  }

  function buildExternalEndpointValidationResult(rawUrl, snapshot, options) {
    const state = normalizeSnapshot(snapshot);
    const opts = options && typeof options === "object" ? options : {};
    const url = normalizeUrl(rawUrl);
    const endpoint = classifyRelayEndpointUrl(url, state);

    if (endpoint.kind === ENDPOINT_KIND.missing) {
      return {
        ...clone(getContract().verificationResult),
        ok: false,
        kind: VERIFICATION_KIND.invalidEndpoint,
        engineState: state.engineState || "none",
        httpStatus: 0,
        message: "Paste a webhook URL first.",
        detail: "There is nothing to validate yet.",
        layer: "browser",
        endpoint,
      };
    }

    if (
      endpoint.kind === ENDPOINT_KIND.localOnly ||
      endpoint.kind === ENDPOINT_KIND.workerForward ||
      endpoint.kind === ENDPOINT_KIND.invalid
    ) {
      return {
        ...clone(getContract().verificationResult),
        ok: false,
        kind: VERIFICATION_KIND.invalidEndpoint,
        engineState: state.engineState || "none",
        httpStatus: 0,
        message: endpoint.title,
        detail: endpoint.detail,
        layer: "browser",
        endpoint,
      };
    }

    if (endpoint.kind === ENDPOINT_KIND.appsScriptStub) {
      return {
        ...clone(getContract().verificationResult),
        ok: true,
        kind: VERIFICATION_KIND.stubOnly,
        engineState: "stub_only",
        httpStatus: 0,
        message: endpoint.title,
        detail: endpoint.detail,
        layer: "browser",
        endpoint,
      };
    }

    return {
      ...clone(getContract().verificationResult),
      ok: true,
      kind: VERIFICATION_KIND.connected,
      engineState:
        state.engineState === "stub_only" ? "stub_only" : "unverified",
      httpStatus: 0,
      message:
        endpoint.kind === ENDPOINT_KIND.workerOpen
          ? "Worker URL looks valid."
          : "Endpoint looks valid.",
      detail:
        endpoint.kind === ENDPOINT_KIND.workerOpen
          ? "Use Test webhook to confirm the open Worker accepts requests."
          : "Use Test webhook to confirm this HTTPS endpoint is reachable.",
      layer: "browser",
      endpoint,
      validation: opts.validation || "shape_only",
    };
  }

  function buildRelayWizardModel(snapshot, options) {
    const state = normalizeSnapshot(snapshot);
    const opts = options && typeof options === "object" ? options : {};
    const downstreamTargetUrl = buildDownstreamTargetUrl(state, opts);
    const savedEndpointClassification = classifyRelayEndpointUrl(
      state.savedWebhookUrl,
      state,
    );
    const downstreamClassification = classifyRelayEndpointUrl(
      downstreamTargetUrl,
      state,
    );
    const browserWorkerUrl =
      findSavedWorkerUrl(state) || normalizeUrl(opts.workerUrl);
    const browserWorkerClassification = classifyRelayEndpointUrl(
      browserWorkerUrl,
      state,
    );
    const workerName = resolveWorkerName(state, opts, downstreamTargetUrl);
    const origin = asString(opts.corsOrigin || opts.origin || "", "");

    const model = {
      snapshot: state,
      savedEndpointClassification,
      downstreamTargetUrl,
      downstreamClassification,
      browserWorkerUrl,
      browserWorkerClassification,
      workerName,
      origin,
      deployCommand: buildCloudflareRelayDeployCommand(state, opts),
      agentPrompt: buildCloudflareRelayAgentPrompt(state, opts),
      authRemediation: buildCloudflareAuthRemediation(opts.auth || {}),
      subdomainRemediation: buildWorkersSubdomainRemediation({
        workersSubdomain: opts.workersSubdomain || "",
        hasApiToken: asBoolean(opts.hasApiToken),
      }),
      actions: unique([
        downstreamTargetUrl ? "relay_deploy_worker" : "",
        browserWorkerUrl ? "relay_apply_worker_url" : "",
        state.savedWebhookUrl ? "relay_validate_external_endpoint" : "",
      ]),
      relayLock: describeRelayLock(browserWorkerUrl),
    };

    if (
      state.savedWebhookKind === "apps_script_stub" ||
      state.appsScriptState === "stub_only"
    ) {
      model.stubOnly = true;
    }

    return model;
  }

  function buildRelayActionResult(actionId, context) {
    const input = context && typeof context === "object" ? context : {};
    const snapshot = normalizeSnapshot(
      input.snapshot || input.readinessSnapshot,
    );
    const options =
      input.options && typeof input.options === "object"
        ? input.options
        : input;

    switch (actionId) {
      case "relay_prepare_target":
        return {
          ok: true,
          actionId,
          model: buildRelayWizardModel(snapshot, options),
        };
      case "relay_validate_external_endpoint":
        return {
          ok: true,
          actionId,
          validation: buildExternalEndpointValidationResult(
            input.url || snapshot.savedWebhookUrl,
            snapshot,
            options,
          ),
        };
      case "relay_apply_worker_url":
        return buildWorkerUrlApplyResult(
          input.workerUrl || snapshot.savedWebhookUrl,
          snapshot,
          options,
        );
      case "relay_deploy_worker":
        return {
          ok: true,
          actionId,
          deployment: {
            targetUrl: buildDownstreamTargetUrl(snapshot, options),
            workerName: buildSuggestedWorkerName(
              buildDownstreamTargetUrl(snapshot, options),
              options.sheetId,
              options.workerName,
            ),
            command: buildCloudflareRelayDeployCommand(snapshot, options),
            prompt: buildCloudflareRelayAgentPrompt(snapshot, options),
            authRemediation: buildCloudflareAuthRemediation(options.auth || {}),
            subdomainRemediation: buildWorkersSubdomainRemediation({
              workersSubdomain: options.workersSubdomain || "",
              hasApiToken: asBoolean(options.hasApiToken),
            }),
          },
        };
      case "relay_copy_deploy_command":
        return {
          ok: true,
          actionId,
          text: buildCloudflareRelayDeployCommand(snapshot, options),
        };
      case "relay_copy_agent_prompt":
        return {
          ok: true,
          actionId,
          text: buildCloudflareRelayAgentPrompt(snapshot, options),
        };
      default:
        return {
          ok: false,
          actionId,
          kind: "unsupported_action",
          message: `Unknown relay wizard action: ${actionId}`,
        };
    }
  }

  Object.assign(relay, {
    getDefaultRelayActionIds() {
      return [...DEFAULT_RELAY_ACTION_IDS];
    },
    normalizeRelaySnapshot: normalizeSnapshot,
    normalizeRelayWizardState: normalizeWizardState,
    classifySavedWebhookKind,
    classifyRelayEndpointUrl,
    buildDownstreamTargetUrl,
    buildCloudflareRelayDeployCommand,
    buildCloudflareRelayAgentPrompt,
    buildCloudflareAuthRemediation,
    buildWorkersSubdomainRemediation,
    buildWorkerUrlApplyResult,
    buildExternalEndpointValidationResult,
    buildRelayWizardModel,
    runRelayWizardAction(actionId, context) {
      return Promise.resolve(buildRelayActionResult(actionId, context));
    },
  });

  // ====== Relay auth (G24) ======
  // scripts/deploy-cloudflare-relay.mjs mints a per-dashboard bearer token and
  // keeps it only in the owner-only .jobbored-relay/credential.json. The
  // relay answers 401 without it. The dev server hands out only
  // { workerUrl, relayToken, relayLocked } through the loopback-guarded
  // RELAY_TOKEN_ROUTE. This store
  // keeps the block in this browser and hands the bearer only to requests
  // aimed at the relay origin.
  const RELAY_AUTH_STORAGE_KEY = "jobbored.discoveryRelayAuth";
  const RELAY_TOKEN_ROUTE = "/__proxy/discovery-relay-token";

  function safeOrigin(raw) {
    try {
      const u = new URL(String(raw || "").trim());
      return u.protocol === "https:" || u.protocol === "http:" ? u.origin : "";
    } catch (_) {
      return "";
    }
  }

  function relayStorage() {
    try {
      return window.localStorage || null;
    } catch (_) {
      return null;
    }
  }

  function readRelayAuth() {
    const s = relayStorage();
    if (!s) return null;
    try {
      const parsed = JSON.parse(s.getItem(RELAY_AUTH_STORAGE_KEY) || "null");
      if (
        parsed &&
        typeof parsed.token === "string" &&
        parsed.token &&
        safeOrigin(parsed.workerUrl)
      ) {
        return parsed;
      }
    } catch (_) {
      /* fall through */
    }
    return null;
  }

  function hydrateRelayAuthFromBootstrap(data) {
    const block = data && typeof data === "object" ? data.relay : null;
    if (!block || typeof block !== "object") return false;
    const token =
      typeof block.relayToken === "string" ? block.relayToken.trim() : "";
    const workerUrl =
      typeof block.workerUrl === "string" ? block.workerUrl.trim() : "";
    if (!token || !safeOrigin(workerUrl)) return false;
    const s = relayStorage();
    if (!s) return false;
    try {
      s.setItem(
        RELAY_AUTH_STORAGE_KEY,
        JSON.stringify({
          workerUrl,
          token,
          locked: block.relayLocked !== false,
        }),
      );
      return true;
    } catch (_) {
      return false;
    }
  }

  function isLocalRelayDashboardOrigin() {
    const h = String(
      (window.location && window.location.hostname) || "",
    ).toLowerCase();
    return h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h === "::1";
  }

  // The token route is a loopback call to the dev server, but a wedged server
  // must not hold a relay request past its own deadline, so hydration carries
  // its own timeout and aborts the route request when it fires.
  const RELAY_HYDRATION_TIMEOUT_MS = 2500;

  function hydrationTimeoutFrom(options) {
    const ms = Number(options && options.timeoutMs);
    return Number.isFinite(ms) && ms > 0 ? ms : RELAY_HYDRATION_TIMEOUT_MS;
  }

  async function hydrateRelayAuth(options) {
    if (!isLocalRelayDashboardOrigin()) return false;
    const controller =
      typeof AbortController === "function" ? new AbortController() : null;
    let timer = null;
    const deadline = new Promise((resolve) => {
      timer = setTimeout(() => {
        if (controller) {
          try {
            controller.abort();
          } catch (_) {
            /* ignore */
          }
        }
        resolve(null);
      }, hydrationTimeoutFrom(options));
    });
    try {
      const res = await Promise.race([
        Promise.resolve()
          .then(() =>
            window.fetch(RELAY_TOKEN_ROUTE, {
              cache: "no-store",
              ...(controller ? { signal: controller.signal } : {}),
            }),
          )
          .catch(() => null),
        deadline,
      ]);
      if (!res || !res.ok) return false;
      const data = await Promise.race([
        Promise.resolve()
          .then(() => res.json())
          .catch(() => null),
        deadline,
      ]);
      return hydrateRelayAuthFromBootstrap(data);
    } catch (_) {
      return false;
    } finally {
      if (timer !== null && typeof clearTimeout === "function") clearTimeout(timer);
    }
  }

  // G24: the setup status line. "Relay locked" only when this browser holds
  // the per-dashboard token for the relay it is about to use; the token itself
  // never enters the model.
  function describeRelayLock(workerUrl) {
    const auth = readRelayAuth();
    const target = safeOrigin(workerUrl);
    const matches =
      !!auth && (!target || target === safeOrigin(auth.workerUrl));
    if (matches && auth.locked !== false) {
      return {
        locked: true,
        label: "Relay locked",
        detail:
          "Only this dashboard holds the relay token. Requests without it get 401.",
      };
    }
    return {
      locked: false,
      label: "Relay not locked yet",
      detail:
        "Deploy the relay with the deploy script. It mints this dashboard's relay token, and the relay answers 401 to anyone without it.",
    };
  }

  function relayAuthHeadersFor(url) {
    const auth = readRelayAuth();
    if (!auth) return {};
    const target = safeOrigin(url);
    if (!target || target !== safeOrigin(auth.workerUrl)) return {};
    return { Authorization: `Bearer ${auth.token}` };
  }

  function isLocalTarget(url) {
    try {
      const h = new URL(String(url || "").trim()).hostname.toLowerCase();
      return h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h === "::1";
    } catch (_) {
      return true;
    }
  }

  let relayHydration = null;
  // One in-flight hydration at a time. It always settles within its timeout,
  // and a settled one (ok, failed or timed out) is dropped, so a later request
  // asks the route again instead of reusing a stalled promise.
  function startRelayHydration(options) {
    if (!relayHydration) {
      relayHydration = hydrateRelayAuth(options).then(
        (ok) => {
          relayHydration = null;
          return ok;
        },
        () => {
          relayHydration = null;
          return false;
        },
      );
    }
    return relayHydration;
  }

  function signalFrom(options) {
    const signal = options && options.signal;
    return signal && typeof signal.aborted === "boolean" ? signal : null;
  }

  function abortErrorFor(signal) {
    const reason = signal && signal.reason;
    if (reason && typeof reason === "object" && reason.name === "AbortError") {
      return reason;
    }
    if (typeof DOMException === "function") {
      return new DOMException("The operation was aborted.", "AbortError");
    }
    const err = new Error("The operation was aborted.");
    err.name = "AbortError";
    return err;
  }

  // Waits for `promise`, but rejects with an AbortError as soon as the
  // caller's signal fires, so hydration never outlasts the caller's deadline.
  function untilAborted(promise, signal) {
    if (!signal) return promise;
    if (signal.aborted) return Promise.reject(abortErrorFor(signal));
    return new Promise((resolve, reject) => {
      const onAbort = () => reject(abortErrorFor(signal));
      signal.addEventListener("abort", onAbort, { once: true });
      promise.then(
        (value) => {
          signal.removeEventListener("abort", onAbort);
          resolve(value);
        },
        (err) => {
          signal.removeEventListener("abort", onAbort);
          reject(err);
        },
      );
    });
  }

  // Loads the token only when a request is about to leave for a remote origin
  // with no token cached for it. Greenfield boot never calls the route.
  // options: { signal, timeoutMs }. Rejects with AbortError when the signal
  // fires first.
  async function prepareRelayAuth(url, options) {
    const signal = signalFrom(options);
    if (signal && signal.aborted) throw abortErrorFor(signal);
    if (!safeOrigin(url) || isLocalTarget(url)) return false;
    const auth = readRelayAuth();
    if (auth && safeOrigin(auth.workerUrl) === safeOrigin(url)) return true;
    await untilAborted(startRelayHydration(options), signal);
    const next = readRelayAuth();
    return !!(next && safeOrigin(next.workerUrl) === safeOrigin(url));
  }

  // Re-reads the token after the relay answered 401 (a redeploy with a new
  // token). True only when the cached token for this relay origin differs
  // from the one the failed request sent. options.sentToken names that
  // bearer ("" when none was sent); without it, the cache at the start of the
  // refresh stands in. Comparing with the sent bearer matters when requests
  // overlap: a concurrent request may already have refreshed the cache, and
  // this request must still retry with the new token.
  async function refreshRelayAuth(url, options) {
    const signal = signalFrom(options);
    if (signal && signal.aborted) throw abortErrorFor(signal);
    if (!safeOrigin(url) || isLocalTarget(url)) return false;
    const hasSent =
      options && typeof options === "object" && typeof options.sentToken === "string";
    const before = readRelayAuth();
    const sent = hasSent ? options.sentToken : before ? before.token : "";
    await untilAborted(startRelayHydration(options), signal);
    const after = readRelayAuth();
    return !!(
      after &&
      safeOrigin(after.workerUrl) === safeOrigin(url) &&
      after.token &&
      after.token !== sent
    );
  }

  function bearerTokenOf(headers) {
    const value = headers && headers.Authorization;
    const match = /^Bearer (.+)$/.exec(typeof value === "string" ? value : "");
    return match ? match[1] : "";
  }

  function isAbortError(err) {
    return !!(err && err.name === "AbortError");
  }

  function withRelayAuthHeaders(init, url) {
    const add = relayAuthHeadersFor(url);
    const base = init && typeof init === "object" ? init : {};
    if (!add.Authorization) return base;
    const headers = base.headers;
    if (typeof Headers !== "undefined" && headers instanceof Headers) {
      const copy = new Headers(headers);
      copy.set("Authorization", add.Authorization);
      return { ...base, headers: copy };
    }
    return {
      ...base,
      headers: {
        ...(headers && typeof headers === "object" ? headers : {}),
        Authorization: add.Authorization,
      },
    };
  }

  function canReplayBody(init) {
    const body = init && typeof init === "object" ? init.body : undefined;
    return body == null || typeof body === "string";
  }

  // A reload or navigation cancels this page's requests, the token read
  // included, and a cancelled read fails like a missing token. page-leaving.js
  // answers whether the page is staying, so a leaving page does not go on to
  // send the relay request (a run's webhook POST, a status read) without its
  // token, on its way out.
  function pageStillHere() {
    const leaving = window.JobBoredPageLeaving;
    return leaving && typeof leaving.stillHere === "function"
      ? leaving.stillHere()
      : Promise.resolve(true);
  }

  function pageLeavingError() {
    const err = new Error("The page is closing, so the relay request was not sent.");
    err.name = "AbortError";
    err.pageLeaving = true;
    return err;
  }

  // fetch() for relay call sites: attaches the bearer for the relay origin,
  // and on a 401 refreshes the token and retries once. Non-relay URLs pass
  // straight through.
  async function relayAuthFetch(input, init) {
    const url = typeof input === "string" ? input : String((input && input.url) || input || "");
    if (typeof input !== "string" || !safeOrigin(url) || isLocalTarget(url)) {
      return window.fetch(input, init);
    }
    // The caller's signal bounds token preparation and the 401 refresh as
    // well as the request itself; any other preparation failure just sends
    // the request without a token.
    const signal = signalFrom(init);
    const prepared = await prepareRelayAuth(url, { signal }).catch((err) => {
      if (isAbortError(err)) throw err;
      return false;
    });
    if (!prepared && !(await pageStillHere())) throw pageLeavingError();
    // The bearer this request carries, so the 401 refresh compares against
    // what was sent rather than a cache another request may have refreshed.
    const sentToken = bearerTokenOf(relayAuthHeadersFor(url));
    const res = await window.fetch(input, withRelayAuthHeaders(init, url));
    if (!res || res.status !== 401 || !canReplayBody(init)) return res;
    const refreshed = await refreshRelayAuth(url, { signal, sentToken }).catch((err) => {
      if (isAbortError(err)) throw err;
      return false;
    });
    if (!refreshed) return res;
    return window.fetch(input, withRelayAuthHeaders(init, url));
  }

  const relayAuth = Object.freeze({
    hydrate: hydrateRelayAuth,
    prepare: prepareRelayAuth,
    refresh: refreshRelayAuth,
    fetch: relayAuthFetch,
    HYDRATION_TIMEOUT_MS: RELAY_HYDRATION_TIMEOUT_MS,
    hydrateFromBootstrap: hydrateRelayAuthFromBootstrap,
    headersFor: relayAuthHeadersFor,
    isLocked() {
      const auth = readRelayAuth();
      return !!(auth && auth.locked !== false);
    },
  });
  relay.auth = relayAuth;
  window.JobBoredRelayAuth = relayAuth;
})();
