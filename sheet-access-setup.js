/* ============================================
   COMMAND CENTER v2 — Sheet Access / Setup
   Extracted from app.js (sheet-access-setup cut).

   Classic-global IIFE under window.JobBoredApp.setup — NOT an ES module.
   Loaded BEFORE app.js. Gate screen, starter sheet creation, setup steps.
   Auth bodies remain in app.js — read via lazy core.host accessors.
   ============================================ */
(() => {
  const root = window.JobBoredApp || (window.JobBoredApp = {});
  const setup = root.setup || (root.setup = {});

  function host() {
    return window.JobBoredApp.core.host;
  }

  function core() {
    return window.JobBoredApp.core;
  }

  /**
   * Synchronous chokepoint signal: the one-flow's beats ARE the onboarding
   * surface (ONE-FLOW-ONBOARDING-SPEC §3, and §7 deleted the first-run
   * wizard this guard used to name). While a beat is on screen, no reveal
   * entry point — this module, sign-in-success, restoreOAuthSession,
   * sheets-read-load — may paint over it or tear it down. B1 is the case
   * that matters: signing in with no sheet yet is the beat's own state.
   */
  function oneFlowOwnsSurface() {
    try {
      const flow = window.JobBoredOneFlow;
      return !!(flow && typeof flow.isOpen === "function" && flow.isOpen());
    } catch (_) {
      return false;
    }
  }

  /**
   * "No OAuth client id yet" is Beat 1's own state (ONE-FLOW-ONBOARDING-SPEC
   * §5 B1): the beat carries the paste field, the console deep link, and the
   * step-by-step guide. Returns true when the flow took the surface, so the
   * caller stops painting the gate.
   */
  function handOffNoOauthToBeatOne() {
    if (oneFlowOwnsSurface()) return true;
    const flow = window.JobBoredOneFlow;
    if (!flow || typeof flow.open !== "function") return false;
    startupLog("sheet-access:no-oauth-hand-off-to-beat-1", {});
    hideSheetAccessGate();
    void Promise.resolve(flow.open("google")).catch((e) => {
      startupLog("sheet-access:beat-1-open-failed", { error: String(e) }, "error");
    });
    return true;
  }

  const START_FRESH_BTN_ID = "sheetAccessGateStartFreshBtn";
  let startFreshBtn = null;

  const FIX_SIGN_IN_BTN_ID = "sheetAccessGateFixSignInBtn";
  let fixSignInBtn = null;
  // W3-S3: the app's own gate states (waiting on the browser, choosing the
  // Google client file) relabel the main button and add one quiet action.
  const DESKTOP_ACTION_BTN_ID = "sheetAccessGateDesktopActionBtn";
  let desktopActionBtn = null;
  let desktopActionHandler = null;
  let defaultSignInLabel = null;

  /** The visible words of the gate's Google button (its <span>). */
  function signInLabelEl(btn) {
    if (!btn) return null;
    return Array.from(btn.children || []).find((c) => c && c.tagName === "SPAN") || null;
  }

  function renderSignInLabel(btn, label) {
    const el = signInLabelEl(btn);
    if (!el) return;
    if (defaultSignInLabel == null) defaultSignInLabel = el.textContent;
    el.textContent = label ? String(label) : defaultSignInLabel;
  }

  /** One extra text button (e.g. Cancel while sign-in waits on the browser). */
  function renderDesktopAction(action) {
    let btn = desktopActionBtn || document.getElementById(DESKTOP_ACTION_BTN_ID);
    if (!action || !action.label || typeof action.onClick !== "function") {
      if (btn) btn.hidden = true;
      desktopActionHandler = null;
      return;
    }
    if (!btn) {
      btn = document.createElement("button");
      btn.type = "button";
      btn.id = DESKTOP_ACTION_BTN_ID;
      btn.className = "login-gate__text-btn jb-desktop-gate-action";
      btn.addEventListener("click", () => {
        if (typeof desktopActionHandler === "function") desktopActionHandler();
      });
      const row =
        document.getElementById("sheetAccessGateSecondaryRow") ||
        document.getElementById("sheetAccessGateScreen");
      if (row) row.appendChild(btn);
      desktopActionBtn = btn;
    }
    desktopActionHandler = action.onClick;
    btn.textContent = String(action.label);
    btn.hidden = false;
  }

  /**
   * Repair routing for a failed sign-in: the one-flow's Google beat IS the
   * guided sign-in surface (stages, sheet check, Client ID detour), so a
   * gate opened by a session failure offers it with returnTo:"close" — fix
   * this one thing, land back where you were. Returns true when the flow
   * took the surface. When the flow module never loaded, the caller falls
   * back to the current behavior (the GIS sign-in popup), never a dead end.
   */
  function openSignInRepair() {
    const flow = window.JobBoredOneFlow;
    if (!flow || typeof flow.open !== "function") return false;
    startupLog("sheet-access:fix-sign-in-open-beat-1", {});
    hideSheetAccessGate();
    void Promise.resolve(flow.open("google", { returnTo: "close" })).catch(
      (e) => {
        startupLog(
          "sheet-access:fix-sign-in-open-failed",
          { error: String(e) },
          "error",
        );
        host().signIn();
      },
    );
    return true;
  }

  /**
   * "Fix sign-in" — rendered only in the gate's signin mode when a caller
   * named the failure (the session-restore overrides auth-session.js
   * passes). The plain signed-out gate keeps its single primary; the
   * failure variant gains the guided repair. Created here, like the
   * start-fresh action, so it exists wherever the gate does.
   */
  function renderSignInRepairAction(show) {
    let btn = fixSignInBtn || document.getElementById(FIX_SIGN_IN_BTN_ID);
    if (!show) {
      if (btn) btn.hidden = true;
      return;
    }
    if (!btn) {
      btn = document.createElement("button");
      btn.type = "button";
      btn.id = FIX_SIGN_IN_BTN_ID;
      btn.className = "login-gate__btn-secondary";
      btn.textContent = "Fix sign-in";
      btn.addEventListener("click", () => {
        if (!openSignInRepair()) host().signIn();
      });
      const row =
        document.getElementById("sheetAccessGateSecondaryRow") ||
        document.getElementById("sheetAccessGateScreen");
      if (row) row.appendChild(btn);
      fixSignInBtn = btn;
    }
    btn.hidden = false;
  }

  /**
   * "Set up JobBored for this account" — rendered only in the gate's error
   * mode while a token is present. Created here rather than in index.html
   * so it exists wherever the gate does.
   */
  function renderStartFreshAction(show) {
    let btn = startFreshBtn || document.getElementById(START_FRESH_BTN_ID);
    if (!show) {
      if (btn) btn.hidden = true;
      return;
    }
    if (!btn) {
      btn = document.createElement("button");
      btn.type = "button";
      btn.id = START_FRESH_BTN_ID;
      btn.className = "login-gate__btn-secondary";
      btn.textContent = "Set up JobBored for this account";
      btn.addEventListener("click", () => {
        void startFreshForThisAccount();
      });
      const row =
        document.getElementById("sheetAccessGateSecondaryRow") ||
        document.getElementById("sheetAccessGateScreen");
      if (row) row.appendChild(btn);
      startFreshBtn = btn;
    }
    btn.hidden = false;
  }

  /**
   * Switch this install to the signed-in account: forget the configured
   * sheet, drop the legacy completion flags (otherwise the one-flow's
   * migration would mark setup complete and never render, spec §3.3), and
   * hand the surface to Beat 1 — which, seeing a signed-in session with no
   * sheet, creates this account's own Pipeline sheet.
   */
  async function startFreshForThisAccount() {
    startupLog("sheet-access:start-fresh-for-account", {});
    const h = host();
    h.mergeStoredConfigOverridePatch({ sheetId: "" });
    if (typeof h.setSHEET_ID === "function") h.setSHEET_ID("");
    if (typeof h.setInitialSheetAccessResolved === "function") {
      h.setInitialSheetAccessResolved(false);
    }
    const UC = window.CommandCenterUserContent;
    if (UC) {
      for (const fn of [
        "resetInfraSetupCompletion",
        "resetOnboardingCompletion",
        "clearOnboardingFlowState",
      ]) {
        if (typeof UC[fn] === "function") {
          try {
            await UC[fn]();
          } catch (_) {
            /* best-effort: a wedged store must not block the hand-off */
          }
        }
      }
    }
    hideSheetAccessGate();
    const flow = window.JobBoredOneFlow;
    if (flow && typeof flow.open === "function") await flow.open("google");
  }

  function startupLog(label, detail, level = "info") {
    const logger = window.JobBoredStartupLog;
    if (logger && typeof logger.mark === "function") {
      logger.mark(label, detail, level);
      return;
    }
    const method = level === "error" ? "error" : level === "warn" ? "warn" : "info";
    if (window.console && typeof console[method] === "function") {
      console[method]("[JobBored startup]", label, detail || "");
    }
  }

  function releaseAuthPrepaintGuard(reason) {
    const rootEl = document.documentElement;
    if (!rootEl.classList.contains("auth-prepaint-dashboard")) return;
    rootEl.classList.remove("auth-prepaint-dashboard");
    startupLog("sheet-access:auth-prepaint-released", { reason });
  }

  function accessStateForLog() {
    try {
      const currentHost = host();
      const rawSheetId =
        currentHost && typeof currentHost.getSheetId === "function"
          ? currentHost.getSheetId()
          : "";
      return {
        sheetIdState: rawSheetId ? "present" : "missing",
        hasAccessToken: !!(
          currentHost &&
          typeof currentHost.getAccessToken === "function" &&
          currentHost.getAccessToken()
        ),
        hasOAuthClientId: !!(
          currentHost &&
          typeof currentHost.getOAuthClientId === "function" &&
          currentHost.getOAuthClientId()
        ),
        canWriteSheet: !!(
          currentHost &&
          typeof currentHost.canWriteSheet === "function" &&
          currentHost.canWriteSheet()
        ),
      };
    } catch (err) {
      return {
        hostError: err && err.message ? err.message : String(err),
      };
    }
  }

  /** Last raw error string the sheet/auth pipeline saw — fed into SetupDoctor. */
  let lastSheetAccessError = "";

  // Remembers the create context (wizard vs. onboarding) across a sign-in
  // resume: the auth layer re-invokes handleSetupCreateStarterSheet() with no
  // args after sign-in, so a wizard-initiated create has no other way to know
  // it must stay in the wizard rather than hand off to the dashboard.
  let pendingStarterSheetCreateOptions = null;

  // G16: the one create in flight. The post-sign-in resume and a second
  // click both join it instead of POSTing a second spreadsheet.
  let starterSheetCreateInFlight = null;
  // A successful Google create followed by a failed header PUT must retry
  // that same spreadsheet, including after a tab reload. Otherwise one
  // transient header error leaves an orphan Sheet on every retry.
  const PENDING_STARTER_HEADER_KEY = "jb:starter-sheet:pending-header.v1";
  let pendingStarterHeader = null;

  function readPendingStarterHeader() {
    if (pendingStarterHeader) return pendingStarterHeader;
    try {
      const raw = sessionStorage.getItem(PENDING_STARTER_HEADER_KEY);
      const value = raw ? JSON.parse(raw) : null;
      if (value && /^[A-Za-z0-9_-]+$/.test(value.spreadsheetId)) {
        pendingStarterHeader = value;
      }
    } catch (_) {
      // Blocked storage still has the in-memory guard for this page.
    }
    return pendingStarterHeader;
  }

  function savePendingStarterHeader(value) {
    pendingStarterHeader = value;
    try {
      sessionStorage.setItem(PENDING_STARTER_HEADER_KEY, JSON.stringify(value));
    } catch (_) {}
  }

  function clearPendingStarterHeader() {
    pendingStarterHeader = null;
    try {
      sessionStorage.removeItem(PENDING_STARTER_HEADER_KEY);
    } catch (_) {}
  }

  const SCOPE_MISSING_MESSAGE =
    "Google signed you in but didn't grant Sheets access. Click the " +
    "create button again and check the box allowing JobBored to manage " +
    "your Google Sheets.";

  /** Rotating hero tips on the login gate (left panel). */
  const LOGIN_GATE_TIPS = [
    {
      label: "Did you know?",
      headline: "Your pipeline, one glance",
      body: "Scan cards for stage, notes, and follow-ups without digging through rows.",
    },
    {
      label: "Did you know?",
      headline: "Write-back stays in your sheet",
      body: "Updates sync to Google Sheets — your spreadsheet remains the source of truth.",
    },
    {
      label: "Did you know?",
      headline: "Built for speed",
      body: "Filter, sort, and expand details only when you need the full story.",
    },
  ];

  let loginGateTipTimer = null;

  function stopLoginGateTipRotation() {
    if (loginGateTipTimer != null) {
      clearInterval(loginGateTipTimer);
      loginGateTipTimer = null;
    }
  }

  function applyLoginGateTip(index) {
    const tip = LOGIN_GATE_TIPS[index % LOGIN_GATE_TIPS.length];
    const labelEl = document.getElementById("sheetAccessGateTipLabel");
    const headEl = document.getElementById("sheetAccessGateTipHeadline");
    const bodyEl = document.getElementById("sheetAccessGateTipBody");
    if (!tip || !labelEl || !headEl || !bodyEl) return;
    labelEl.textContent = tip.label;
    headEl.textContent = tip.headline;
    bodyEl.textContent = tip.body;
  }

  function startLoginGateTipRotation() {
    stopLoginGateTipRotation();
    let i = Math.floor(Math.random() * LOGIN_GATE_TIPS.length);
    applyLoginGateTip(i);
    loginGateTipTimer = setInterval(() => {
      i = (i + 1) % LOGIN_GATE_TIPS.length;
      applyLoginGateTip(i);
    }, 52000);
  }

  function setDashboardSheetLinks() {
    const currentSheetId = host().getSheetId() || core().getSHEET_ID();
    if (!currentSheetId) return;
    core().setSHEET_ID(currentSheetId);
    const sheetUrl = `https://docs.google.com/spreadsheets/d/${currentSheetId}/edit`;
    const sheetLink = document.getElementById("sheetLink");
    const footerSheetLink = document.getElementById("footerSheetLink");
    if (sheetLink) sheetLink.href = sheetUrl;
    if (footerSheetLink) footerSheetLink.href = sheetUrl;
  }

  /** UX01 C21 (SS-09): plain gate copy built from the last failed read. */
  function describeGateFailure() {
    const read = window.JobBoredApp && window.JobBoredApp.sheetsRead;
    if (!read || typeof read.describeLoadFailure !== "function") return null;
    const state = typeof read.getLoadState === "function" ? read.getLoadState() : null;
    const failure = (state && state.lastFailure) || null;
    if (!failure) return null;
    let email = "";
    try {
      const a = window.JobBoredApp.auth;
      email = (a && typeof a.getUserEmail === "function" && a.getUserEmail()) || "";
    } catch (_) {
      email = "";
    }
    return read.describeLoadFailure({ ...failure, email });
  }

  const OPEN_SHEET_LINK_ID = "sheetAccessGateOpenSheetLink";

  function renderOpenSheetAction(show) {
    let link = document.getElementById(OPEN_SHEET_LINK_ID);
    if (!show) {
      if (link) link.hidden = true;
      return;
    }
    const sid = host().getSheetId() || core().getSHEET_ID();
    if (!sid) return;
    if (!link) {
      link = document.createElement("a");
      link.id = OPEN_SHEET_LINK_ID;
      link.className = "login-gate__btn-secondary";
      link.target = "_blank";
      link.rel = "noopener";
      link.textContent = "Open the Sheet";
      const row =
        document.getElementById("sheetAccessGateSecondaryRow") ||
        document.getElementById("sheetAccessGateScreen");
      if (row) row.insertBefore(link, row.firstChild);
    }
    link.href = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(sid)}/edit`;
    link.hidden = false;
  }

  function showSheetAccessGate(mode) {
    // Optional second argument { title, detail, repair } (UX01 SS-25);
    // repair: false hides "Fix sign-in" when there is nothing to fix here.
    // In the app (W3-S3): signInLabel renames the main button, action
    // { label, onClick } adds one text button; both reset on the next call.
    const gateOpts =
      arguments[1] && typeof arguments[1] === "object" ? arguments[1] : {};
    releaseAuthPrepaintGuard("show-gate");
    const screen = document.getElementById("sheetAccessGateScreen");
    const dashboard = document.getElementById("dashboard");
    if (!screen || !dashboard) {
      startupLog(
        "sheet-access:missing-required-dom",
        { mode, hasGateScreen: !!screen, hasDashboard: !!dashboard },
        "error",
      );
      return;
    }

    startupLog("sheet-access:show-gate", {
      mode,
      access: accessStateForLog(),
    });

    // While a beat owns the surface, do NOT strand a gate overlay in front
    // of it. B1's own sign-in step handles the sign-in case. This prevents
    // transient showSheetAccessGate calls — from auth-session.js's
    // sign-in-success path, the loadAllData interval, or a restoreOAuthSession
    // race — from silently swallowing clicks on the beat's buttons
    // (VAL-WIZ-013, and spec §3.4: a token expiring mid-flow must not repaint
    // the gate over the beat). The requested mode is still recorded on
    // dataset.gateMode so the gate resumes with the right state once the flow
    // releases the surface.
    if (oneFlowOwnsSurface()) {
      startupLog("sheet-access:show-gate-deferred", {
        reason: "oneflow-beat-active",
        mode,
      });
      screen.dataset.gateMode = mode;
      return;
    }

    // The "signed in with no sheet yet" branch used to detour to a separate
    // starter-setup screen here. Beat 1 owns that state now
    // (ONE-FLOW-ONBOARDING-SPEC §5 B1, §7), and revealSetupScreenAfterAuth
    // is the entry point that hands it over — the gate no longer detours.

    screen.dataset.gateMode = mode;


    const title = document.getElementById("sheetAccessGateTitle");
    const detail = document.getElementById("sheetAccessGateDetail");
    const stepTitle = document.getElementById("sheetAccessGateStepTitle");
    const stepBody = document.getElementById("sheetAccessGateStepBody");
    const statusBlock = document.getElementById("sheetAccessGateStatusBlock");
    const signInBtn = document.getElementById("sheetAccessGateSignInBtn");
    const settingsBtn = document.getElementById("sheetAccessGateOpenSettingsBtn");
    const reloadBtn = document.getElementById("sheetAccessGateReloadBtn");
    const spinner = document.getElementById("sheetAccessGateSpinner");
    const foot = document.getElementById("sheetAccessGateFoot");

    let nextTitle = "Opening your workspace";
    let nextDetail = "";
    let nextStepTitle = "";
    let nextStepBody = "";
    let showSignIn = false;
    let showStartFresh = false;
    let footText = "Google sign-in";
    let showSpinner = mode === "loading";

    stopLoginGateTipRotation();

    if (mode === "loading") {
      nextTitle = "Opening your workspace";
      nextDetail = "";
      nextStepTitle = "";
      nextStepBody = "";
      const canOAuth = !!host().getOAuthClientId();
      const needGoogleBtn = canOAuth && !host().getAccessToken();
      showSignIn = needGoogleBtn;
      showSpinner = !needGoogleBtn;
      footText = needGoogleBtn
        ? "Log in with Google to continue."
        : "Connecting to your sheet…";
      startLoginGateTipRotation();
    } else if (mode === "signin") {
      if (!core().getSHEET_ID()) {
        nextTitle = "Get started";
        footText =
          "Sign in with Google to create a starter sheet or connect your sheet.";
      } else {
        nextTitle = "Welcome back";
        footText = "Use the Google account that can access this sheet.";
      }
      nextDetail = "";
      nextStepTitle = "";
      nextStepBody = "";
      showSignIn = true;
      startLoginGateTipRotation();
    } else if (mode === "no-oauth") {
      // The gate used to carry its own "paste or create a Client ID"
      // sub-wizard, guide and all. Beat 1 owns that step now
      // (ONE-FLOW-ONBOARDING-SPEC §5 B1, §7), so hand it over rather than
      // ship the same three screens twice. If the flow module never loaded,
      // fall through to honest copy plus Settings and Reload — never a
      // blank panel.
      if (handOffNoOauthToBeatOne()) return;
      nextTitle = "Connect Google";
      nextDetail =
        "JobBored needs a Google OAuth Client ID before it can open your " +
        "sheet. Add one in Settings, then reload.";
      nextStepTitle = "";
      nextStepBody = "";
      showSignIn = false;
      footText = "Add a Client ID in Settings, then reload.";
      startLoginGateTipRotation();
    } else if (mode === "error") {
      const plain = describeGateFailure();
      nextTitle = plain ? plain.title : "Couldn’t open your Sheet";
      nextDetail = plain
        ? plain.detail
        : "Check that the Sheet link in Settings is right and that this Google account can open it, then reload.";
      nextStepTitle = "";
      nextStepBody = "";
      showSignIn = !!host().getOAuthClientId() && !host().getAccessToken();
      // A signed-in identity that cannot read the configured sheet is most
      // often a DIFFERENT Google account on an already-set-up install. Offer
      // the way into setup for that account instead of a dead end.
      showStartFresh = !!host().getAccessToken();
      footText = showSignIn
        ? "Sign in with the account that can open this sheet."
        : showStartFresh
          ? "Signed in as a different account? Set JobBored up for it instead."
          : "Check Settings or your network and reload.";
      startLoginGateTipRotation();
    }

    // Callers can name why the gate opened (e.g. an expired session, SS-25).
    if (gateOpts.title) nextTitle = String(gateOpts.title);
    if (gateOpts.detail) nextDetail = String(gateOpts.detail);

    if (title) title.textContent = nextTitle;
    if (detail) detail.textContent = nextDetail;
    {
      const plain = mode === "error" ? describeGateFailure() : null;
      renderOpenSheetAction(!!plain && plain.kind === "forbidden");
    }
    if (stepTitle) stepTitle.textContent = nextStepTitle;
    if (stepBody) stepBody.textContent = nextStepBody;
    renderStartFreshAction(mode === "error" && showStartFresh);
    // A signin gate that names its failure (expired session, dead restore)
    // is a repair moment: offer the guided fix, not just the bare popup.
    renderSignInRepairAction(
      mode === "signin" &&
        !!(gateOpts.title || gateOpts.detail) &&
        gateOpts.repair !== false,
    );
    if (signInBtn) signInBtn.hidden = !showSignIn;
    renderSignInLabel(signInBtn, gateOpts.signInLabel);
    renderDesktopAction(gateOpts.action);
    if (settingsBtn) settingsBtn.hidden = false;
    if (reloadBtn) {
      reloadBtn.hidden = false;
      reloadBtn.textContent = mode === "error" ? "Try again" : "Reload";
    }
    if (spinner) spinner.hidden = !showSpinner;
    if (foot) foot.textContent = footText;

    if (statusBlock) {
      const hasCallout =
        String(nextStepTitle || "").trim() || String(nextStepBody || "").trim();
      statusBlock.hidden = !hasCallout;
    }

    dashboard.style.display = "none";
    screen.style.display = "flex";
    startupLog("sheet-access:gate-visible", {
      mode,
      gateDisplay: screen.style.display,
      dashboardDisplay: dashboard.style.display,
    });

    const doctorHost = document.getElementById("sheetAccessGateDoctorPanel");
    if (
      doctorHost &&
      typeof window !== "undefined" &&
      window.SetupDoctor &&
      typeof window.SetupDoctor.diagnose === "function"
    ) {
      if (mode === "error") {
        doctorHost.hidden = false;
        const ctx = { lastError: lastSheetAccessError || "" };
        window.SetupDoctor.diagnose(ctx)
          .then((report) => {
            report._ctx = ctx;
            if (report.issues.length === 0) return;
            window.SetupDoctor.renderInline(doctorHost, report);
          })
          .catch(() => {
            /* doctor is best-effort; ignore */
          });
      } else {
        doctorHost.hidden = true;
        while (doctorHost.firstChild) doctorHost.removeChild(doctorHost.firstChild);
      }
    }
  }

  function recordSheetAccessError(err) {
    if (!err) return;
    lastSheetAccessError = err && err.message ? String(err.message) : String(err);
  }

  function hideSheetAccessGate() {
    stopLoginGateTipRotation();
    const screen = document.getElementById("sheetAccessGateScreen");
    if (screen) screen.style.display = "none";
  }

  /**
   * No Sheet ID yet after Google sign-in. Beat 1 owns this state
   * (ONE-FLOW-ONBOARDING-SPEC §5 B1): it is the beat that creates or
   * connects the sheet, so signing in without one hands straight to it.
   *
   * The standalone starter-setup screen and its reveal path are deleted
   * (§7) — a third onboarding surface for a job one beat already does.
   * The gate's error mode is the fallback when the flow
   * module itself never loaded, so this can never strand a signed-in user.
   */
  function revealSetupScreenAfterAuth() {
    if (host().getSheetId()) return;
    if (oneFlowOwnsSurface()) return;
    const flow = window.JobBoredOneFlow;
    if (flow && typeof flow.open === "function") {
      startupLog("sheet-access:hand-off-to-beat-1", {
        access: accessStateForLog(),
      });
      releaseAuthPrepaintGuard("hand-off-to-beat-1");
      hideSheetAccessGate();
      void Promise.resolve(flow.open("google")).catch((e) => {
        startupLog("sheet-access:beat-1-open-failed", { error: String(e) }, "error");
        showSheetAccessGate("error");
      });
      return;
    }
    startupLog(
      "sheet-access:no-flow-module",
      { access: accessStateForLog() },
      "error",
    );
    showSheetAccessGate("error");
  }

  function revealDashboardShell() {
    // Authoritative gate: while a beat owns the surface, NO reveal entry
    // point (this fn, sign-in-success, restoreOAuthSession, sheets-read-load)
    // may surface the dashboard or tear the flow down. The flow's own payoff
    // exit reveals it once it relinquishes.
    if (oneFlowOwnsSurface()) {
      startupLog("sheet-access:reveal-dashboard-deferred", {
        reason: "oneflow-beat-active",
        access: accessStateForLog(),
      });
      return;
    }
    releaseAuthPrepaintGuard("reveal-dashboard");
    const screen = document.getElementById("sheetAccessGateScreen");
    const dashboard = document.getElementById("dashboard");
    startupLog(
      "sheet-access:reveal-dashboard",
      {
        hasGateScreen: !!screen,
        hasDashboard: !!dashboard,
        access: accessStateForLog(),
      },
      dashboard ? "info" : "warn",
    );
    if (screen) screen.style.display = "none";
    if (dashboard) dashboard.style.display = "block";
  }

  /**
   * POST a new Pipeline spreadsheet and write its header row.
   * Returns { ok:true, spreadsheetId, spreadsheetUrl } or
   * { ok:false, reason, message? } — reason is one of no_token,
   * scope_missing, session_expired, create_failed.
   */
  async function createBlankStarterSheet(isRetry) {
    const accessToken = host().getAccessToken();
    if (!accessToken) {
      showSheetAccessGate("signin");
      return { ok: false, reason: "no_token" };
    }

    const starterHeaders = host().getStarterPipelineHeaders();
    const headerRange = host().getStarterPipelineHeaderRange();
    const title = `JobBored Pipeline ${new Date().toISOString().slice(0, 10)}`;
    try {
      let pending = readPendingStarterHeader();
      if (!pending) {
        const createResp = await fetch(
          "https://sheets.googleapis.com/v4/spreadsheets",
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${accessToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              properties: { title },
              sheets: [
                {
                  properties: {
                    title: "Pipeline",
                    gridProperties: {
                      rowCount: 200,
                      columnCount: starterHeaders.length,
                      frozenRowCount: 1,
                    },
                  },
                },
              ],
            }),
          },
        );

        if (createResp.status === 401) {
          if (!isRetry) {
            const ok = await host().refreshAccessTokenSilently();
            if (ok) return createBlankStarterSheet(true);
          }
          host().clearSessionAuthState();
          const message = "Google session expired while creating the starter sheet.";
          console.error("[JobBored] Starter sheet:", message);
          host().showToast(message, "error", true);
          return { ok: false, reason: "session_expired", message };
        }

        if (!createResp.ok) {
          const err = await createResp.json().catch(() => ({}));
          const message = String(
            err.error?.message ||
              `Starter sheet creation failed (HTTP ${createResp.status}).`,
          );
          if (
            createResp.status === 403 &&
            /insufficient authentication scopes/i.test(message)
          ) {
            // The next click is a gesture that can open the consent popup.
            return {
              ok: false,
              reason: "scope_missing",
              message: SCOPE_MISSING_MESSAGE,
            };
          }
          throw new Error(message);
        }

        const spreadsheet = await createResp.json();
        const spreadsheetId =
          spreadsheet && spreadsheet.spreadsheetId
            ? String(spreadsheet.spreadsheetId).trim()
            : "";
        const spreadsheetUrl =
          spreadsheet && spreadsheet.spreadsheetUrl
            ? String(spreadsheet.spreadsheetUrl).trim()
            : "";
        if (!spreadsheetId) {
          throw new Error(
            "Google created a sheet but did not return a spreadsheetId.",
          );
        }
        pending = { spreadsheetId, spreadsheetUrl };
        savePendingStarterHeader(pending);
      }

      const headerResp = await fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(pending.spreadsheetId)}/values/${encodeURIComponent(headerRange)}?valueInputOption=RAW`,
        {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            range: headerRange,
            majorDimension: "ROWS",
            values: [starterHeaders],
          }),
        },
      );

      if (!headerResp.ok) {
        const err = await headerResp.json().catch(() => ({}));
        throw new Error(
          err.error?.message ||
            `Starter sheet header setup failed (HTTP ${headerResp.status}).`,
        );
      }

      return { ok: true, ...pending };
    } catch (err) {
      console.error("[JobBored] Starter sheet:", err);
      const message = String(
        (err && err.message) || err || "Could not create starter sheet",
      );
      host().showToast(message, "error", true);
      return { ok: false, reason: "create_failed", message };
    }
  }

  async function handleSetupCreateStarterSheet(options) {
    // The post-sign-in resume re-invokes this with no args; recover the
    // context captured before sign-in so a wizard-initiated create resumes in
    // the wizard. A non-wizard call always passes an explicit options object.
    const resumed = !(options && typeof options === "object");
    const opts = resumed ? pendingStarterSheetCreateOptions || {} : options;
    const skipDashboardHandoff =
      opts.context === "wizard" || opts.skipDashboardHandoff === true;
    const notify = (message, isError) => {
      if (typeof opts.onStatus !== "function") return;
      try {
        opts.onStatus(message, isError);
      } catch (_) {
        /* status line is cosmetic — never block the create */
      }
    };

    if (!host().getOAuthClientId()) {
      pendingStarterSheetCreateOptions = null;
      // Beat 1 owns "no Client ID yet": it carries the console link, the six
      // steps and the paste field. Punting the flow into the Settings modal
      // was GREENFIELD-SPEC §1 F4 — the dead end the beat exists to replace.
      // Outside the flow, Settings is still where an OAuth client is saved.
      if (opts.context === "wizard") {
        notify(
          "Paste your Google OAuth Client ID above, then create the sheet.",
          true,
        );
        return { ok: false, reason: "missing_client_id" };
      }
      host().showToast(
        "Save a Google OAuth client in Settings first, then come back and create the sheet.",
        "error",
        true,
      );
      void host().openCommandCenterSettingsModal();
      return { ok: false, reason: "missing_client_id" };
    }
    if (!core().getGisLoaded() || !core().getTokenClient()) {
      pendingStarterSheetCreateOptions = null;
      host().showToast(
        "Google sign-in is not ready yet. Save the OAuth client, reload, then try again.",
        "error",
        true,
      );
      return { ok: false, reason: "gis_not_ready" };
    }
    if (
      !host().getAccessToken() ||
      !host().hasGrantedOauthScope(host().getGoogleSheetsScope())
    ) {
      if (resumed) {
        // Post-sign-in resume and the token still lacks the Sheets scope: the
        // user left Google's granular-consent checkbox unchecked. Do NOT call
        // signIn() here — we're inside the GIS callback, not a user gesture,
        // so the consent popup gets popup-blocked and the flow dies silently.
        // Surface the fix and let the next click (a real gesture) open consent.
        pendingStarterSheetCreateOptions = null;
        notify(SCOPE_MISSING_MESSAGE, true);
        host().showToast(SCOPE_MISSING_MESSAGE, "error", true);
        return { ok: false, reason: "scope_missing" };
      }
      // Sheet step precedes the explicit sign-in step in the wizard: remember
      // the context so the resumed create stays in the wizard.
      pendingStarterSheetCreateOptions = opts;
      core().setPendingSetupStarterSheetCreate(true);
      notify(
        "Finish Google sign-in in the popup window — your starter sheet will " +
          "be created right after. If the popup closed, click again to retry.",
      );
      host().signIn({
        prompt: host().getAccessToken() ? "consent" : "",
      });
      return { ok: false, reason: "signin_started" };
    }

    // G16: one create at a time. Joining callers get the same answer; only
    // the caller that started the create runs the handoff below.
    if (starterSheetCreateInFlight) return starterSheetCreateInFlight;
    starterSheetCreateInFlight = createAndHandOffStarterSheet(
      opts,
      skipDashboardHandoff,
      notify,
    );
    try {
      return await starterSheetCreateInFlight;
    } finally {
      starterSheetCreateInFlight = null;
    }
  }

  async function createAndHandOffStarterSheet(opts, skipDashboardHandoff, notify) {
    // Committed to creating now: keep the context so a silent re-auth inside
    // createBlankStarterSheet also resumes with the right handoff behavior.
    pendingStarterSheetCreateOptions = opts;
    notify("Creating your starter sheet…");
    const created = await createBlankStarterSheet(false);
    if (!created.ok) {
      pendingStarterSheetCreateOptions = null;
      if (created.reason === "scope_missing") {
        notify(SCOPE_MISSING_MESSAGE, true);
        host().showToast(SCOPE_MISSING_MESSAGE, "error", true);
        return { ok: false, reason: "scope_missing" };
      }
      notify(
        "Could not create the starter sheet. Check the error message and try again.",
        true,
      );
      return { ok: false, reason: created.reason, message: created.message };
    }
    const result = {
      ok: true,
      spreadsheetId: created.spreadsheetId,
      spreadsheetUrl: created.spreadsheetUrl,
    };

    pendingStarterSheetCreateOptions = null;
    host().mergeStoredConfigOverridePatch({ sheetId: created.spreadsheetId });
    core().setSHEET_ID(created.spreadsheetId);
    clearPendingStarterHeader();
    host().setInitialSheetAccessResolved(true);
    setDashboardSheetLinks();

    if (skipDashboardHandoff) {
      // Wizard create: connect the Sheet, then advance via the caller's
      // onCreated, which carries spreadsheetUrl for the beat's own link (G16:
      // a window.open this many awaits after the click is popup-blocked). It
      // runs on the direct path and on the post-sign-in resume (GIS never
      // reloads the page).
      notify("Starter sheet created.");
      if (typeof opts.onCreated === "function") {
        try {
          opts.onCreated(result);
        } catch (err) {
          console.warn("[JobBored] wizard starter sheet onCreated:", err);
        }
      }
      return result;
    }

    revealDashboardShell();
    const hadDiscoveryDeepLink =
      new URLSearchParams(window.location.search).get("setup") === "discovery";
    await host().runPostAccessBootstrapOnce();
    void host().loadAllData();
    if (!hadDiscoveryDeepLink) {
      await host().requestDiscoverySetup({ entryPoint: "starter_sheet_created" });
    }
    host().showToast("Starter sheet created. Opening guided setup…", "success");
    return result;
  }

  function initSetupAndSheetAccessActions() {
    document
      .getElementById("sheetAccessGateSignInBtn")
      ?.addEventListener("click", () => {
        host().signIn();
      });
    document
      .getElementById("sheetAccessGateOpenSettingsBtn")
      ?.addEventListener("click", () => {
        const input = document.getElementById(
          "sheetAccessGateOAuthClientIdInput",
        );
        const raw = input && input.value ? String(input.value).trim() : "";
        if (
          raw &&
          /\.apps\.googleusercontent\.com$/i.test(raw) &&
          raw !== "YOUR_CLIENT_ID_HERE.apps.googleusercontent.com"
        ) {
          host().mergeStoredConfigOverridePatch({ oauthClientId: raw });
        }
        void host().openCommandCenterSettingsModal();
      });
    document
      .getElementById("sheetAccessGateReloadBtn")
      ?.addEventListener("click", () => {
        window.location.reload();
      });
  }

  /* HOLES A10: plain words for the failures Beat 1 cannot fix by asking
     the owner for access. */
  const SHEET_CHECK_MESSAGES = Object.freeze({
    session_expired:
      "Your Google sign-in ended during the check. Sign in again, then connect the sheet.",
    rate_limited:
      "Google is limiting requests right now. Wait a minute, then try again.",
    google_unavailable:
      "Google Sheets didn't answer. Try again in a moment.",
    read_only:
      "This account can open that sheet but can't edit it. Ask the owner for edit access, then try again.",
  });

  /** A failed read: 401/429/5xx get their own reason, anything else `fallback`. */
  function sheetCheckFailure(status, fallback) {
    const code = Number(status) || 0;
    let reason = fallback;
    if (code === 401) reason = "session_expired";
    else if (code === 429) reason = "rate_limited";
    else if (code >= 500) reason = "google_unavailable";
    const out = { ok: false, reason, status: status };
    if (SHEET_CHECK_MESSAGES[reason]) out.message = SHEET_CHECK_MESSAGES[reason];
    return out;
  }

  /* Row 1 is checked the way the discovery worker's checkPipelineHeader
     (integrations/browser-use-discovery/src/sheets/sheets-client.ts) does,
     so Beat 1 never connects a sheet discovery would refuse: A..Q must
     carry their labels; later columns may be blank (a legacy sheet the
     worker upgrades) but never another label; Search Match and Work Mode
     accept anything. */
  const REQUIRED_HEADER_COUNT = 17;
  const ANY_LABEL_HEADERS = ["Search Match", "Work Mode"];

  function checkHeaderRow(row, starter) {
    for (let i = 0; i < starter.length; i++) {
      const expected = String(starter[i]);
      const found = row[i] == null ? "" : String(row[i]).trim();
      if (found === expected || ANY_LABEL_HEADERS.indexOf(expected) !== -1) continue;
      if (i >= REQUIRED_HEADER_COUNT && found === "") continue;
      const column = String.fromCharCode(65 + i);
      return {
        ok: false,
        reason: "headers_mismatch",
        column,
        expected,
        found,
        message:
          `Row 1 of the Pipeline tab doesn't match JobBored's columns: column ${column} ` +
          `${found ? `says "${found}"` : "is empty"} but should say "${expected}". ` +
          "Fix that header, or start a new sheet.",
      };
    }
    return null;
  }

  function starterHeaderList(explicit) {
    if (Array.isArray(explicit)) return explicit;
    try {
      const list = host().getStarterPipelineHeaders();
      return Array.isArray(list) ? list : [];
    } catch (_) {
      return [];
    }
  }

  async function readJson(res) {
    if (!res || typeof res.json !== "function") return {};
    try {
      return (await res.json()) || {};
    } catch (_) {
      return {};
    }
  }

  /**
   * Can this session READ and WRITE the pasted sheet, and is it a JobBored
   * Pipeline? Three round trips: the spreadsheet metadata (does the token
   * reach it at all), the Pipeline header row (is it the sheet we can work
   * with), and a no-op write (re-setting the title to itself) that only an
   * editor may make. Moved here from the retired first-run wizard (spec §7)
   * because Beat 1's paste path is the one caller that survived it.
   *
   * Contract (FE-B1's B1-N4 copy keys off `reason`; keep these stable):
   *   headers_ok          ok:true — readable, JobBored header, writable
   *   access_denied       the spreadsheet metadata was refused (+ status)
   *   headers_unreadable  the sheet opened but Pipeline!A1:Z1 did not (+ status)
   *   no_token            no Google access token yet
   *   invalid_id          empty sheet id
   *   fetch_unavailable   no fetch in this runtime
   *   fetch_failed        the request threw (+ message)
   * HOLES A10 adds, each with `message` (one plain sentence):
   *   session_expired     401 even after one silent refresh (+ status)
   *   rate_limited        429 (+ status)
   *   google_unavailable  5xx (+ status)
   *   headers_mismatch    row 1 is not the JobBored header (+ column, expected, found)
   *   read_only           the account can view but not edit (+ status)
   */
  async function verifyExistingSheetAccess({
    sheetId,
    fetchImpl,
    accessToken,
    starterHeaders,
  } = {}) {
    const id = String(sheetId || "").trim();
    if (!id) return { ok: false, reason: "invalid_id" };
    const doFetch =
      typeof fetchImpl === "function"
        ? fetchImpl
        : typeof fetch === "function"
          ? fetch
          : null;
    let token = String(accessToken || "").trim();
    if (typeof doFetch !== "function") {
      return { ok: false, reason: "fetch_unavailable" };
    }
    if (!token) return { ok: false, reason: "no_token" };
    const base =
      "https://sheets.googleapis.com/v4/spreadsheets/" + encodeURIComponent(id);
    let refreshed = false;

    // A 401 gets one silent refresh (AUTH's shared refresh) and a retry.
    async function call(url, init) {
      const send = () =>
        doFetch(url, {
          ...(init || {}),
          headers: { ...((init && init.headers) || {}), Authorization: `Bearer ${token}` },
        });
      let res = await send();
      if (res && res.status === 401 && !refreshed) {
        refreshed = true;
        const h = host();
        const ok =
          h && typeof h.refreshAccessTokenSilently === "function"
            ? await h.refreshAccessTokenSilently()
            : false;
        const next = ok && typeof h.getAccessToken === "function" ? h.getAccessToken() : "";
        if (next) {
          token = String(next);
          res = await send();
        }
      }
      return res;
    }

    try {
      const metaRes = await call(
        `${base}?fields=spreadsheetId,properties.title,sheets.properties.title`,
      );
      if (!metaRes || !metaRes.ok) {
        return sheetCheckFailure(metaRes && metaRes.status, "access_denied");
      }
      const valuesRes = await call(`${base}/values/Pipeline!A1:Z1`);
      if (!valuesRes || !valuesRes.ok) {
        return sheetCheckFailure(valuesRes && valuesRes.status, "headers_unreadable");
      }
      const headerValues = (await readJson(valuesRes)).values;
      const mismatch = checkHeaderRow(
        (Array.isArray(headerValues) && headerValues[0]) || [],
        starterHeaderList(starterHeaders),
      );
      if (mismatch) return mismatch;

      // Without the current title there is no safe no-op to send.
      const meta = await readJson(metaRes);
      const title = meta && meta.properties && meta.properties.title;
      if (typeof title === "string" && title) {
        const probe = await call(`${base}:batchUpdate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            requests: [
              { updateSpreadsheetProperties: { properties: { title }, fields: "title" } },
            ],
          }),
        });
        if (!probe || !probe.ok) {
          const status = probe && probe.status;
          return Number(status) === 403
            ? { ok: false, reason: "read_only", status, message: SHEET_CHECK_MESSAGES.read_only }
            : sheetCheckFailure(status, "read_only");
        }
      }
      return { ok: true, reason: "headers_ok" };
    } catch (err) {
      return {
        ok: false,
        reason: "fetch_failed",
        message: err && err.message ? err.message : String(err || ""),
      };
    }
  }

  Object.assign(setup, {
    showSheetAccessGate,
    verifyExistingSheetAccess,
    recordSheetAccessError,
    hideSheetAccessGate,
    revealSetupScreenAfterAuth,
    revealDashboardShell,
    createBlankStarterSheet,
    handleSetupCreateStarterSheet,
    setDashboardSheetLinks,
    initSetupAndSheetAccessActions,
    getLastSheetAccessError() {
      return lastSheetAccessError;
    },
  });
})();
