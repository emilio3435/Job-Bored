import { timingSafeEqual } from "node:crypto";
import { createAutopilot } from "./autopilot.mjs";
import {
  AUTOPILOT_CONTRACT, DEFAULT_SETTINGS, INBOX_CONTRACT, SETTING_BOUNDS, normalizeCandidates, normalizeSettings, normalizeWrittenRows, validRoleId,
} from "./autopilot-plan.mjs";
import { createAutopilotStore } from "./autopilot-store.mjs";
import { buildInboxItems } from "./inbox-model.mjs";
import { probePdfBrowser } from "./materials-pdf.mjs";
import { PROBE_REUSE_MS } from "./probe-gate.mjs";
import { normalizeWorkflowScope } from "./workflow-state.mjs";
import { workflowError } from "./workflow-store.mjs";

/** @typedef {import("express").Request} Request */
/** @typedef {import("express").Response} Response */
/** @typedef {import("./workflow-types.d.mts").WorkflowError} WorkflowError */
/** A role as the workflow service shows it; earlier packets are not needed here. @typedef {Omit<import("./workflow-types.d.mts").StoredRole,"packetHistory">} StoredRole */
/**
 * @typedef {import("./autopilot.mjs").RunService & {
 *   verifyPacket: (sheetId: unknown, roleId: unknown) => Promise<boolean>,
 *   evidenceVersion: (sheetId: unknown, roleId: unknown) => Promise<string | null>,
 * }} InboxService
 */

/* Under /api/workflow so the fixture preview, which admits only that namespace, can run them too. */
export const INBOX_PATH = "/api/workflow/inbox";
export const AUTOPILOT_PATH = "/api/workflow/autopilot";
const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "localhost", "[::1]"]);
const DECISIONS = new Set(["skipped", "restored", "approved"]);
const TOKEN_HEADER = "x-jobbored-autopilot-token";
/* The reuse window lives with the shared launch gate; re-exported because callers and tests read it here. */
export { PROBE_REUSE_MS };

/**
 * These routes hold the owner's target list and can start work, so they answer only JobBored's own pages
 * on this Mac. The shared CORS policy may admit a configured remote origin or "*"; this narrower rule
 * still refuses them. A request with no Origin (the Mac app's timer, curl) is not a page.
 * @param {unknown} origin
 */
export function privateOriginAllowed(origin) {
  if (origin === undefined || origin === "") return true;
  if (typeof origin !== "string") return false;
  let url;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  return (url.protocol === "http:" || url.protocol === "https:") && LOOPBACK_HOSTNAMES.has(url.hostname) && url.origin === origin;
}

/** Answer 403 to a page that is not JobBored on this Mac, and say whether it did. @param {Request} req @param {Response} res @param {string} error */
export function refusedRemotePage(req, res, error) {
  if (privateOriginAllowed(req.get("origin"))) return false;
  res.removeHeader("Access-Control-Allow-Origin");
  res.status(403).json({ error, code: "origin_not_allowed" });
  return true;
}

/** @param {string} provided @param {string} expected */
function sameToken(provided, expected) {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** @param {unknown} value @param {number} max */
const text = (value, max) => typeof value === "string" ? value.trim().slice(0, max) : "";

/**
 * Mount the inbox and the unattended run. Called by registerWorkflowApi once the workflow service exists,
 * so every route inherits its rule: loopback host and an explicit state folder.
 * @param {Pick<import("express").Application,"get"|"post"|"put">} app
 * @param {{ env: NodeJS.ProcessEnv, service: InboxService, directory: string, clock?: () => Date, intervalMs?: number, tickMs?: number, log?: (line: string) => void, probePdf?: import("./autopilot.mjs").PdfProbe }} options
 */
export function registerAutopilotApi(app, {
  env, service, directory, clock = () => new Date(), intervalMs, tickMs, log,
  probePdf = () => probePdfBrowser({ timeoutMs: 15_000 }),
}) {
  const store = createAutopilotStore(directory);
  const autopilot = createAutopilot({ service, store, clock, intervalMs, tickMs, log, probePdf });
  const timerToken = text(env.JOBBORED_AUTOPILOT_TOKEN, 400);
  /** The Mac app's own token, when it shares one with this API. @param {Request} req */
  const hasTimerToken = (req) => !!timerToken && sameToken(String(req.get(TOKEN_HEADER) || ""), timerToken);

  /** @param {(req:Request,res:Response)=>unknown} handler @returns {import("express").RequestHandler} */
  const route = (handler) => async (req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    if (refusedRemotePage(req, res, "Only JobBored on this Mac can open your approvals.")) return;
    try {
      await handler(req, res);
    } catch (error) {
      const known = /** @type {WorkflowError | null} */ (error);
      if (!known?.workflowError) return next(error);
      res.status(known.status).json({ error: known.message, code: known.code });
    }
  };

  /** @param {unknown} sheetId */
  async function inbox(sheetId) {
    const scope = normalizeWorkflowScope(sheetId);
    const roles = /** @type {StoredRole[]} */ (service.list(scope.sheetId).filter(Boolean));
    /** @type {Map<string, {intact:boolean, evidenceVersion:string|null}>} */
    const checks = new Map();
    for (const role of roles) {
      if (!role.packet) continue;
      const [intact, evidenceVersion] = await Promise.all([
        service.verifyPacket(scope.sheetId, role.roleId),
        service.evidenceVersion(scope.sheetId, role.roleId).catch(() => null),
      ]);
      checks.set(role.roleId, { intact, evidenceVersion });
    }
    /* Only this Sheet's runs: another Sheet must never receive its summary (W1 B5). */
    const last = autopilot.list(1, scope.sheetId)[0] ?? null;
    const active = autopilot.active();
    return {
      contract: INBOX_CONTRACT, generatedAt: clock().toISOString(), sheetId: scope.sheetId,
      items: buildInboxItems({ roles, decisions: store.decisions(scope.sheetId), checks }),
      run: { active: active && active.sheetId === scope.sheetId ? active : null, last },
    };
  }

  app.get(INBOX_PATH, route(async (req, res) => res.json(await inbox(req.query.sheetId))));

  app.post(`${INBOX_PATH}/decisions`, route((req, res) => {
    /** @type {Record<string, any>} */
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const { sheetId } = normalizeWorkflowScope(body.sheetId);
    const itemId = typeof body.itemId === "string" ? body.itemId : "";
    if (!itemId.startsWith("application:") || !validRoleId(itemId.slice("application:".length))) {
      throw workflowError("inbox_bad_item", "Choose an application in the inbox.", 400);
    }
    const decision = typeof body.decision === "string" ? body.decision : "";
    if (!DECISIONS.has(decision)) throw workflowError("inbox_bad_decision", "Choose skip, restore or use these documents.", 400);
    const basis = text(body.basis, 180);
    if (decision === "approved" && !basis) throw workflowError("inbox_bad_decision", "Name the documents you are using.", 400);
    if (decision === "restored") {
      store.deleteDecision(sheetId, itemId);
      res.json({ decision: null });
      return;
    }
    const saved = { sheetId, itemId, decision, basis, decidedAt: clock().toISOString() };
    store.putDecision(saved);
    res.json({ decision: saved });
  }));

  app.put(`${AUTOPILOT_PATH}/candidates`, route((req, res) => {
    /** @type {Record<string, any>} */
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const { sheetId } = normalizeWorkflowScope(body.sheetId);
    const rows = normalizeCandidates(body.rows);
    const receivedAt = clock().toISOString();
    store.replaceCandidates(sheetId, rows, receivedAt);
    res.json({ stored: rows.length, receivedAt });
  }));

  /* The nightly search hands over the rows it just wrote, so the same night's prepare run can choose them
     (W1 B7): only the Mac app's timer, never a page, and only with its token. */
  app.post(`${AUTOPILOT_PATH}/candidates/append`, route((req, res) => {
    if (req.get("origin") || !hasTimerToken(req)) {
      throw workflowError("autopilot_append_refused", "Only the JobBored app adds the rows its nightly search wrote.", 403);
    }
    /** @type {Record<string, any>} */
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const { sheetId } = normalizeWorkflowScope(body.sheetId);
    const rows = normalizeWrittenRows(body.rows);
    res.json(store.appendCandidates(sheetId, rows, clock().toISOString()));
  }));

  app.post(`${AUTOPILOT_PATH}/runs`, route(async (req, res) => {
    /** @type {Record<string, any>} */
    const body = req.body && typeof req.body === "object" ? req.body : {};
    /* Only the Mac app's timer claims a night. A page always sends an Origin, so it can start a manual run
       and nothing else; when the app shares a token with this API, the timer must also show it. */
    if (body.trigger === "nightly") {
      if (req.get("origin")) throw workflowError("autopilot_nightly_refused", "Only the JobBored app starts the nightly run.", 403);
      if (timerToken && !hasTimerToken(req)) {
        throw workflowError("autopilot_nightly_refused", "Only the JobBored app starts the nightly run.", 403);
      }
    }
    const answer = await autopilot.start(body);
    res.status(answer.status).json(answer.body);
  }));

  /**
   * The Sheet a run read is for (W1 B5). A page (it always sends an Origin) must name one and sees only that
   * Sheet's runs and logs, so a signed-in page for one Sheet never reads another's. The Mac app's timer
   * sends no Origin and reads the night it claimed by id. @param {Request} req @returns {string|null}
   */
  const runScope = (req) => {
    if (typeof req.query.sheetId === "string" && req.query.sheetId) return normalizeWorkflowScope(req.query.sheetId).sheetId;
    if (req.get("origin")) throw workflowError("autopilot_sheet_required", "Name the Sheet whose runs to show.", 400);
    return null;
  };

  app.get(`${AUTOPILOT_PATH}/runs`, route((req, res) => {
    const limit = Number(req.query.limit ?? 7);
    const bounded = Number.isInteger(limit) && limit >= 1 && limit <= 50 ? limit : 7;
    res.json({ runs: autopilot.list(bounded, runScope(req)) });
  }));

  app.get(`${AUTOPILOT_PATH}/runs/:id`, route((req, res) => {
    const sheetId = runScope(req);
    const detail = autopilot.detail(String(req.params.id));
    if (sheetId !== null && detail.run.sheetId !== sheetId) throw workflowError("autopilot_run_missing", "That run does not exist.", 404);
    res.json(detail);
  }));

  app.post(`${AUTOPILOT_PATH}/runs/:id/stop`, route((req, res) => res.json({ run: autopilot.stop(String(req.params.id)) })));

  /* `sheetId` is the Sheet the page last sent rows for: the Mac app's nightly search reads it here, never from
     the page, so the search and the prepare run work on the same Sheet. */
  app.get(`${AUTOPILOT_PATH}/settings`, route((_req, res) => res.json({
    settings: store.settings(), defaults: DEFAULT_SETTINGS, bounds: SETTING_BOUNDS, sheetId: store.latestSheetId() ?? null,
  })));

  app.put(`${AUTOPILOT_PATH}/settings`, route((req, res) => {
    const settings = normalizeSettings(req.body, store.settings());
    store.saveSettings(settings);
    res.json({ settings });
  }));

  /**
   * The health answer. Launching the PDF browser happens only through `POST .../health/probe`: a
   * cross-site page can fire a no-cors GET with no Origin from an <img> or <script> tag, but its form
   * POST carries an Origin and the route refuses it. No header on a GET opens the launch path, so a
   * GET can never start a browser, whoever sends it (W1 B1, Sol round 2).
   * @param {{ probe?: boolean }} [options]
   */
  async function health({ probe = false } = {}) {
    const sheetId = store.latestSheetId();
    const evidence = await service.evidenceVersion(sheetId ?? "autopilot-health", "autopilot:health").catch(() => null);
    const pdf = await autopilot.pdfEngine(probe ? { probe: true, reuseMs: PROBE_REUSE_MS } : {});
    return {
      ok: true, contract: AUTOPILOT_CONTRACT, nightly: store.settings().nightly,
      evidence: evidence ? "ok" : "missing",
      pdfEngine: pdf.state, pdfBrowser: pdf.browser, pdfCheckedAt: pdf.at,
      ...(pdf.state === "unavailable" ? { pdfDetail: pdf.detail } : {}),
      drafting: true,
      candidatesAt: sheetId ? store.candidatesAt(sheetId) : null,
    };
  }

  /* Every GET, token or not, `?probe=1` or not, reports the last check and launches nothing. */
  app.get(`${AUTOPILOT_PATH}/health`, route(async (_req, res) => {
    res.json(await health());
  }));

  /* Launch and close the PDF browser now (a second or two). One check at a time; an answer less than
     30 seconds old is returned instead of launching again. */
  app.post(`${AUTOPILOT_PATH}/health/probe`, route(async (_req, res) => {
    res.json(await health({ probe: true }));
  }));

  return {
    autopilot,
    store,
    close() {
      autopilot.close();
      store.close();
    },
  };
}
