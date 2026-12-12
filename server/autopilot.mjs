import { randomUUID } from "node:crypto";
import {
  CANDIDATE_MAX_AGE_MS, MAX_IN_PROGRESS, NO_EVIDENCE, NO_PDF, RUN_DRAFT_INPUT, assertRunAction,
  nextStep, nightKey, roleKey, runActionId, selectRoles, validNightKey,
} from "./autopilot-plan.mjs";
import { normalizeWorkflowScope } from "./workflow-state.mjs";
import { workflowError } from "./workflow-store.mjs";
import { PDF_BROWSER_MISSING } from "./materials-pdf.mjs";

/** A role as the workflow service shows it; earlier packets are not needed here. @typedef {Omit<import("./workflow-types.d.mts").StoredRole,"packetHistory">} StoredRole */
/** @typedef {import("./autopilot-plan.mjs").Candidate} Candidate */
/** @typedef {import("./autopilot-plan.mjs").Outcome} Outcome */
/** @typedef {import("./autopilot-store.mjs").AutopilotStore} AutopilotStore */
/** @typedef {import("./autopilot-store.mjs").RunRecord} RunRecord */
/** @typedef {import("./autopilot-plan.mjs").Drafting} Drafting */
/**
 * The PDF browser check (server/materials-pdf.mjs probePdfBrowser): launch, close, say which browser.
 * @typedef {() => Promise<{ ok: boolean, detail?: string, missing?: boolean, browser?: { name: string, source: string } }>} PdfProbe
 */
/**
 * The part of the workflow service the run may use. It has no way to write to a Sheet.
 * @typedef {{
 *   list: (sheetId: unknown) => (StoredRole | null)[],
 *   get: (sheetId: unknown, roleId: unknown) => StoredRole | null,
 *   act: (body: unknown) => Promise<{ duplicate: boolean, role: StoredRole | null }>,
 *   evidenceVersion?: (sheetId: unknown, roleId: unknown) => Promise<string | null>,
 * }} RunService
 */
/** @typedef {{ status: 200 | 201, body: { run: ReturnType<typeof summarize> } | { skipped: string, reason: string } }} StartAnswer */
/** @typedef {{ state: "ok" | "unavailable" | "unchecked", browser: { name: string, source: string } | null, detail: string, at: string | null }} PdfEngine */

/** Until a probe is wired in, the run writes no documents: drafting needs a PDF browser it has seen start. */
/** @type {PdfProbe} */
const NO_PROBE = async () => ({ ok: false, detail: "No PDF browser check is configured." });

const MANUAL_RESUME_MS = 24 * 60 * 60 * 1000;

/** @param {Candidate} row */
const label = (row) => [row.company, row.title].filter(Boolean).join(", ") || "A role";

/**
 * What a run looks like from outside: counts per outcome and one plain sentence.
 * @param {RunRecord} run @param {{outcome:string}[]} outcomes
 */
export function summarize(run, outcomes) {
  /** @param {string} name */
  const count = (name) => outcomes.filter((entry) => entry.outcome === name).length;
  const ready = count("ready");
  const documentsReady = count("documents_ready");
  const researched = count("researched");
  const needsYou = count("needs_you");
  const notReached = count("not_reached");
  const parts = [
    ready ? `${ready} ready for your approval` : "", documentsReady ? `${documentsReady} with documents ready` : "",
    researched ? `${researched} researched` : "", needsYou ? `${needsYou} need${needsYou === 1 ? "s" : ""} you` : "",
    notReached ? `${notReached} not reached` : "",
  ].filter(Boolean);
  return {
    id: run.runId, trigger: run.trigger, state: run.state, sheetId: run.sheetId, slotKey: run.slotKey,
    startedAt: run.startedAt, finishedAt: run.finishedAt, limits: run.limits,
    /* drafted: roles this run took to checked documents, whether or not the form could be read. */
    considered: run.considered, found: run.selection.length, researched, drafted: ready + documentsReady, ready, documentsReady,
    needsYou, leftAlone: count("left_alone"), notReached, failed: count("failed"),
    message: run.state === "running" ? `Working on ${run.selection.length} role${run.selection.length === 1 ? "" : "s"}.`
      : parts.length ? `${parts.join(", ")}.` : "Nothing was prepared.",
  };
}

/**
 * The unattended run: a reconciler over roles already in the Sheet. It reads the latest row list the page
 * sent, queues the next missing step per role with a fixed action id, and never writes to the Sheet or calls
 * a paid model. Only `prepare`, `draft` and `applying` can leave it.
 * @param {{
 *   service: RunService, store: AutopilotStore, clock?: () => Date,
 *   intervalMs?: number, tickMs?: number, log?: (line: string) => void, probePdf?: PdfProbe,
 * }} options `intervalMs` 0 means the caller drives `tick()`; `tickMs` is the working time one tick stands for;
 *   `probePdf` checks the PDF browser once per run before the first draft (none: the run writes no documents).
 */
export function createAutopilot({ service, store, clock = () => new Date(), intervalMs = 5000, tickMs = 5000, log = (line) => console.log(line), probePdf = NO_PROBE }) {
  /** @type {string|null} */
  let activeId = null;
  /** Prepare ids the workflow already accepted in this process; after a restart a duplicate answer refills it. */
  const sent = new Set();
  /** @type {ReturnType<typeof setInterval>|null} */
  let timer = null;
  let ticking = false;
  let closed = false;
  /** Whether each run may write documents, decided once per run (and again after a restart). @type {Map<string, Drafting>} */
  const draftingByRun = new Map();
  /** @type {PdfEngine} */
  let pdfEngine = { state: "unchecked", browser: null, detail: "", at: null };

  /** @param {string|null} runId @param {string|null} roleId @param {string} code @param {string} message @param {"info"|"warn"} [level] */
  function note(runId, roleId, code, message, level = "info") {
    store.addEvent({ runId, at: clock().toISOString(), level, roleId, code, message });
    log(`[autopilot] ${message}`);
  }

  /** Every action the run sends passes here, so nothing but the allowed three can leave it. @param {Record<string, unknown> & {type:string}} body */
  async function send(body) {
    assertRunAction(body.type);
    return service.act(body);
  }

  /** @type {Promise<Awaited<ReturnType<PdfProbe>>> | null} */
  let pdfCheck = null;

  /**
   * Launch and close the PDF browser once, and remember what was found for the health answer. A check
   * already in flight is shared, so at most one browser is ever being launched for it.
   */
  function checkPdf() {
    if (pdfCheck) return pdfCheck;
    pdfCheck = (async () => {
      /** @type {Awaited<ReturnType<PdfProbe>>} */
      const result = await probePdf().catch(() => ({ ok: false, detail: "the browser did not launch" }));
      pdfEngine = {
        state: result.ok ? "ok" : "unavailable", browser: result.ok && result.browser ? result.browser : null,
        detail: result.ok ? "" : result.missing ? PDF_BROWSER_MISSING : result.detail || "the browser did not launch",
        at: clock().toISOString(),
      };
      return result;
    })().finally(() => { pdfCheck = null; });
    return pdfCheck;
  }

  /**
   * "Drafting allowed" (W1 3.3): the documents cap is above 0, approved evidence exists, and the PDF browser
   * started. When any is missing the run still researches, writes no documents, and says why.
   * @param {string} sheetId @param {{ maxDrafts: number }} limits @returns {Promise<Drafting>}
   */
  async function decideDrafting(sheetId, limits) {
    if (limits.maxDrafts <= 0) return { allowed: false, left: 0, reason: "Writing documents is set to 0 a night, so none were written." };
    const evidence = await service.evidenceVersion?.(sheetId, "autopilot:evidence").catch(() => null);
    if (!evidence) return { allowed: false, left: 0, reason: NO_EVIDENCE };
    const probe = await checkPdf();
    if (!probe.ok) return { allowed: false, left: 0, reason: probe.missing ? PDF_BROWSER_MISSING : NO_PDF };
    return { allowed: true, left: limits.maxDrafts, reason: "" };
  }

  /** @param {RunRecord} run @param {Drafting} drafting */
  function noteDrafting(run, drafting) {
    if (drafting.allowed) {
      note(run.runId, null, "drafting", `Will write documents for up to ${run.limits.maxDrafts} role${run.limits.maxDrafts === 1 ? "" : "s"}${pdfEngine.browser ? ` (PDF files with ${pdfEngine.browser.name})` : ""}.`);
      return;
    }
    note(run.runId, null, "drafting_off", `${drafting.reason} Research still runs.`, "warn");
    if (drafting.reason === NO_PDF && pdfEngine.detail) note(run.runId, null, "pdf_engine", `The PDF browser did not start (${pdfEngine.detail}).`, "warn");
  }

  function schedule() {
    if (timer || !intervalMs || closed) return;
    timer = setInterval(() => { void tick(); }, intervalMs);
    timer.unref?.();
    setImmediate(() => { void tick(); });
  }

  function unschedule() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  /** @param {RunRecord} run @param {RunRecord["state"]} state @param {string} [reason] */
  function finish(run, state, reason = "") {
    const now = clock().toISOString();
    const done = new Set(store.outcomes(run.runId).map((entry) => entry.roleId));
    const left = run.selection.filter((row) => !done.has(row.roleId));
    for (const row of left) {
      store.setOutcome({ runId: run.runId, roleId: row.roleId, sheetId: run.sheetId, outcome: "not_reached", detail: reason || "Not reached.", url: row.url, retryable: false, finishedAt: now });
    }
    if (state === "finished" && left.length) {
      note(run.runId, null, "time_cap", `Stopped after ${run.limits.activeMinutes} minutes of work; ${left.length} role${left.length === 1 ? "" : "s"} not reached.`);
    } else if (reason && left.length) {
      note(run.runId, null, state, `${reason} ${left.length} role${left.length === 1 ? "" : "s"} not reached.`);
    }
    const summary = summarize({ ...run, state, finishedAt: now }, store.outcomes(run.runId));
    store.finishRun(run.runId, state, now, summary);
    note(run.runId, null, "finished", `Finished: ${summary.message}`);
    if (activeId === run.runId) {
      activeId = null;
      unschedule();
    }
  }

  /** One pass over the active run. Safe to call at any time; overlapping calls do nothing. */
  async function tick() {
    if (ticking || closed || !activeId) return;
    ticking = true;
    try {
      const run = store.run(activeId);
      if (!run || run.state !== "running") {
        activeId = null;
        unschedule();
        return;
      }
      /* A stop (or a close) can land during any await below; after it is confirmed nothing more may be queued. */
      const live = () => !closed && activeId === run.runId && store.run(run.runId)?.state === "running";
      /* Working time is counted in ticks, so time the Mac spends asleep does not use it up. */
      const budget = Math.ceil((run.limits.activeMinutes * 60_000) / tickMs);
      store.transaction(() => store.useTick(run.runId));
      if (run.ticksUsed + 1 > budget) {
        finish(run, "finished");
        return;
      }
      let drafting = draftingByRun.get(run.runId);
      if (!drafting) {
        drafting = await decideDrafting(run.sheetId, run.limits);
        if (!live()) return;
        draftingByRun.set(run.runId, drafting);
      }
      const done = new Set(store.outcomes(run.runId).map((entry) => entry.roleId));
      /* The documents cap counts drafts this run started, read from the workflow, so a restart cannot reset it. */
      const ownDraft = (/** @type {StoredRole|null} */ role) => Boolean(role?.jobs.draft?.actionId.startsWith(`ap.${run.runId}.`));
      let draftsUsed = run.selection.filter((row) => ownDraft(service.get(run.sheetId, row.roleId))).length;
      let inProgress = 0;
      for (const row of run.selection) {
        if (!live()) return;
        if (done.has(row.roleId)) continue;
        const key = roleKey(run.sheetId, row.roleId);
        const snapshot = { title: row.title, company: row.company, url: row.url, stage: row.stage, location: row.location, source: row.source };
        let role = service.get(run.sheetId, row.roleId);
        /** @param {StoredRole|null} current @param {boolean} sentPrepare */
        const plan = (current, sentPrepare) => nextStep(current, {
          runId: run.runId, key, sent: sentPrepare,
          drafting: { ...drafting, left: drafting.allowed ? run.limits.maxDrafts - draftsUsed + (ownDraft(current) ? 1 : 0) : 0 },
        });
        let step = plan(role, sent.has(`${run.runId}:${key}`));
        if ("act" in step) {
          if (inProgress >= MAX_IN_PROGRESS) continue;
          const act = step.act;
          try {
            let answer;
            try {
              answer = await send({ sheetId: run.sheetId, roleId: row.roleId, actionId: act.actionId, type: act.type, role: snapshot, input: act.input });
            } catch (error) {
              /* The dossier changed between reading it and drafting: read it again and try once more. */
              if (/** @type {{code?:string}} */ (error)?.code !== "workflow_dossier_changed" || act.step !== "draft") throw error;
              if (!live()) return;
              const fresh = service.get(run.sheetId, row.roleId);
              if (fresh?.dossier?.status !== "ready") throw error;
              answer = await send({
                sheetId: run.sheetId, roleId: row.roleId, actionId: runActionId(run.runId, key, "draft2"), type: "draft", role: snapshot,
                input: { ...RUN_DRAFT_INPUT, dossierVersion: String(fresh.dossier.version ?? "") },
              });
            }
            if (act.type === "prepare") sent.add(`${run.runId}:${key}`);
            if (!live()) return;
            if (act.type === "draft" && !ownDraft(role)) draftsUsed += 1;
            role = answer.duplicate ? service.get(run.sheetId, row.roleId) : answer.role;
            step = plan(role, sent.has(`${run.runId}:${key}`));
          } catch (error) {
            if (!live()) return;
            const known = /** @type {{code?:string,message?:string,workflowError?:boolean}} */ (error);
            if (known?.code === "workflow_stage_changed") {
              step = { outcome: "left_alone", detail: "It left New and Researching, so it was left alone." };
            } else {
              step = { outcome: "failed", detail: known?.workflowError && known.message ? known.message : `Unexpected error (${known?.code || "unknown"}).` };
            }
          }
        }
        if ("wait" in step || "act" in step) {
          inProgress += 1;
          continue;
        }
        const finishedAt = clock().toISOString();
        store.setOutcome({ runId: run.runId, roleId: row.roleId, sheetId: run.sheetId, outcome: step.outcome, detail: step.detail, url: row.url, retryable: Boolean(step.retryable), finishedAt });
        done.add(row.roleId);
        note(run.runId, row.roleId, step.outcome, describe(row, step.outcome, step.detail, role), step.outcome === "failed" ? "warn" : "info");
      }
      if (live() && run.selection.every((row) => done.has(row.roleId))) finish(run, "finished");
    } finally {
      ticking = false;
    }
  }

  /** @param {Candidate} row @param {Outcome} outcome @param {string} detail @param {StoredRole|null} role */
  function describe(row, outcome, detail, role) {
    if (outcome === "ready") return `${label(row)}: documents and application ready for your approval.`;
    if (outcome === "documents_ready") return `${label(row)}: documents ready. ${detail}`;
    if (outcome === "researched") {
      const dossier = role?.dossier;
      const total = dossier?.requirements?.filter((entry) => entry.kind !== "preferred").length ?? 0;
      const backed = dossier?.matches?.length ?? 0;
      return total ? `${label(row)}: researched (${backed} of ${total} requirements backed by your résumé facts).` : `${label(row)}: researched.`;
    }
    return `${label(row)}: ${detail}`;
  }

  /** @param {string} reason @param {string} message @param {string} [runId] */
  function skip(reason, message, runId) {
    note(runId ?? null, null, `skipped_${reason}`, message);
    return /** @type {StartAnswer} */ ({ status: 200, body: { skipped: reason, reason: message } });
  }

  /**
   * Start a run, or answer with the run that already covers this request. Whether the run may write
   * documents is decided first (it reads the evidence and launches the PDF browser once), then every
   * check is made again with no wait before the run is claimed, so two requests cannot both claim it.
   * @param {unknown} body `{ trigger: "nightly", slotKey, search?, sheetId? }` or `{ trigger: "manual", sheetId }`; `search` is
   *   the timer's one plain sentence about the night's search, written first in the run's log
   * @returns {Promise<StartAnswer>}
   */
  async function start(body) {
    const first = claim(body, null);
    if (!("pending" in first)) return first;
    const drafting = await decideDrafting(first.pending.sheetId, store.settings());
    const answer = claim(body, drafting);
    if ("pending" in answer) throw workflowError("autopilot_start_failed", "The run could not start. Try again.", 500);
    return answer;
  }

  /**
   * Everything start() decides without waiting. Without a drafting decision it stops before claiming and
   * says which Sheet it would work on.
   * @param {unknown} body @param {Drafting|null} drafting
   * @returns {StartAnswer | { pending: { sheetId: string } }}
   */
  function claim(body, drafting) {
    const request = /** @type {Record<string, unknown>} */ (body && typeof body === "object" ? body : {});
    const trigger = request.trigger;
    if (trigger !== "nightly" && trigger !== "manual") throw workflowError("autopilot_bad_trigger", "Start a nightly or a manual run.", 400);
    const settings = store.settings();
    /** @type {string|null} */
    let slotKey = null;
    let sheetId = "";
    if (trigger === "nightly") {
      if (!validNightKey(request.slotKey)) throw workflowError("autopilot_bad_night", "Name the night as night-YYYY-MM-DD.", 400);
      slotKey = request.slotKey;
      const existing = store.runBySlot(slotKey);
      if (existing) return { status: 200, body: { run: summarize(existing, store.outcomes(existing.runId)) } };
      if (!settings.nightly) return skip("off", "Nightly work is off.");
      const latest = store.latestSlotKey();
      if (latest && slotKey < latest) return skip("older_night", `A later night (${latest}) already ran.`);
      /* The timer names the Sheet it searched and appended to, so a page that sends another Sheet's rows in
         between does not move the night onto that Sheet (W1 B7). */
      sheetId = typeof request.sheetId === "string" && request.sheetId.trim()
        ? normalizeWorkflowScope(request.sheetId.trim()).sheetId : store.latestSheetId() ?? "";
      if (!sheetId) return skip("no_rows", "The page has not sent its rows yet. Open JobBored once so it can.");
    } else {
      sheetId = normalizeWorkflowScope(request.sheetId).sheetId;
    }
    const active = activeId ? store.run(activeId) : null;
    if (active && active.state === "running") {
      if (trigger === "manual") return { status: 200, body: { run: summarize(active, store.outcomes(active.runId)) } };
      return skip("already_running", "Another run is still working.");
    }
    const receivedAt = store.candidatesAt(sheetId);
    if (!receivedAt) return skip("no_rows", "The page has not sent its rows yet. Open JobBored once so it can.");
    const now = clock();
    if (now.getTime() - Date.parse(receivedAt) > CANDIDATE_MAX_AGE_MS) {
      return skip("stale_rows", "The row list is more than 3 days old, so nothing was prepared. Open JobBored to refresh it.");
    }
    const roles = new Map(service.list(sheetId).flatMap((role) => role ? [[role.roleId, role]] : []));
    const skipped = new Set(store.decisions(sheetId).filter((entry) => entry.decision === "skipped").map((entry) => entry.itemId.replace(/^application:/, "")));
    if (!drafting) return { pending: { sheetId } };
    const selection = selectRoles({
      candidates: store.candidates(sheetId), roles, skipped, settings, drafting: drafting.allowed,
      failures: (roleId, url) => store.failures(sheetId, roleId, url),
    });
    if (!selection.chosen.length) {
      return skip("nothing_to_do", `None of ${selection.counts.considered} new roles needs preparing (fit ${settings.fitThreshold} or higher).`);
    }
    const runId = slotKey ?? `manual-${randomUUID()}`;
    store.insertRun({
      runId, slotKey, trigger, sheetId, limits: settings, selection: selection.chosen,
      considered: selection.counts.considered, startedAt: now.toISOString(),
    });
    /* The Mac app's timer says in one sentence what the night's search did, so the owner reads it in this log. */
    const searchLine = trigger === "nightly" && typeof request.search === "string" ? request.search.replace(/\s+/g, " ").trim().slice(0, 400) : "";
    if (searchLine) note(runId, null, "search", searchLine);
    note(runId, null, "chose", `Chose ${selection.chosen.length} of ${selection.counts.considered} new roles (fit ${settings.fitThreshold} or higher).`);
    if (selection.counts.jobBoard) {
      note(runId, null, "job_boards", selection.counts.jobBoard === 1 ? "Skipped 1 role that points at a job board." : `Skipped ${selection.counts.jobBoard} roles that point at job boards.`);
    }
    if (selection.counts.failedTwice) {
      note(runId, null, "failed_twice", `Left ${selection.counts.failedTwice} role${selection.counts.failedTwice === 1 ? "" : "s"} that failed twice before.`);
    }
    note(runId, null, "scope", "Prepares only roles in the row list your page last sent. It does not change your Sheet or send anything.");
    draftingByRun.set(runId, drafting);
    noteDrafting(/** @type {RunRecord} */ (store.run(runId)), drafting);
    activeId = runId;
    schedule();
    const run = /** @type {RunRecord} */ (store.run(runId));
    return { status: 201, body: { run: summarize(run, []) } };
  }

  /** @param {string} runId */
  function stop(runId) {
    const run = store.run(runId);
    if (!run) throw workflowError("autopilot_run_missing", "That run does not exist.", 404);
    if (run.state === "running") finish(run, "stopped", "Stopped by you.");
    const current = /** @type {RunRecord} */ (store.run(runId));
    return summarize(current, store.outcomes(runId));
  }

  /** A run left running by a closed app continues if it is still its night; an older one is closed. */
  function resume() {
    const now = clock();
    const tonight = nightKey(now, store.settings().hour);
    for (const run of store.runningRuns()) {
      const current = run.trigger === "nightly"
        ? run.slotKey === tonight
        : now.getTime() - Date.parse(run.startedAt) < MANUAL_RESUME_MS;
      if (current && !activeId) {
        activeId = run.runId;
        note(run.runId, null, "resumed", "JobBored restarted and picked this run up again.");
      } else {
        finish(run, "timed_out", "The app closed before this finished.");
      }
    }
    if (activeId) schedule();
  }

  resume();

  return {
    start,
    stop,
    tick,
    /** @returns {ReturnType<typeof summarize>|null} */
    active() {
      const run = activeId ? store.run(activeId) : null;
      return run ? summarize(run, store.outcomes(run.runId)) : null;
    },
    /** @param {number} limit @param {string|null} [sheetId] only that Sheet's runs */
    list(limit, sheetId = null) {
      return store.runs(limit, sheetId).map((run) => summarize(run, store.outcomes(run.runId)));
    },
    /** @param {string} runId */
    detail(runId) {
      const run = store.run(runId);
      if (!run) throw workflowError("autopilot_run_missing", "That run does not exist.", 404);
      const outcomes = new Map(store.outcomes(runId).map((entry) => [entry.roleId, entry]));
      return {
        run: summarize(run, [...outcomes.values()]),
        roles: run.selection.map((row) => {
          const outcome = outcomes.get(row.roleId);
          return {
            roleId: row.roleId, title: row.title, company: row.company, url: row.url, fitScore: row.fitScore,
            outcome: outcome?.outcome ?? "in_progress", detail: outcome?.detail ?? "", finishedAt: outcome?.finishedAt ?? null,
          };
        }),
        events: store.events(runId),
      };
    },
    /**
     * What the last PDF browser check found. `probe` runs one now unless a check finished less than
     * `reuseMs` ago (then that answer is returned) or one is already running (then it is awaited).
     * @param {{ probe?: boolean, reuseMs?: number }} [options]
     */
    async pdfEngine({ probe = false, reuseMs = 0 } = {}) {
      if (!probe) return pdfEngine;
      const at = pdfEngine.at ? Date.parse(pdfEngine.at) : Number.NaN;
      const fresh = !pdfCheck && Number.isFinite(at) && clock().getTime() - at < reuseMs;
      if (!fresh) await checkPdf();
      return pdfEngine;
    },
    close() {
      closed = true;
      unschedule();
    },
  };
}

/** @typedef {ReturnType<typeof createAutopilot>} Autopilot */
