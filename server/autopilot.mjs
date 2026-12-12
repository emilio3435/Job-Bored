import { randomUUID } from "node:crypto";
import {
  CANDIDATE_MAX_AGE_MS, MAX_IN_PROGRESS, RUN_ACTION_TYPES, nextStep, nightKey, roleKey, selectRoles, validNightKey,
} from "./autopilot-plan.mjs";
import { normalizeWorkflowScope } from "./workflow-state.mjs";
import { workflowError } from "./workflow-store.mjs";

/** A role as the workflow service shows it; earlier packets are not needed here. @typedef {Omit<import("./workflow-types.d.mts").StoredRole,"packetHistory">} StoredRole */
/** @typedef {import("./autopilot-plan.mjs").Candidate} Candidate */
/** @typedef {import("./autopilot-plan.mjs").Outcome} Outcome */
/** @typedef {import("./autopilot-store.mjs").AutopilotStore} AutopilotStore */
/** @typedef {import("./autopilot-store.mjs").RunRecord} RunRecord */
/**
 * The part of the workflow service the run may use. It has no way to write to a Sheet.
 * @typedef {{
 *   list: (sheetId: unknown) => (StoredRole | null)[],
 *   get: (sheetId: unknown, roleId: unknown) => StoredRole | null,
 *   act: (body: unknown) => Promise<{ duplicate: boolean, role: StoredRole | null }>,
 * }} RunService
 */
/** @typedef {{ status: 200 | 201, body: { run: ReturnType<typeof summarize> } | { skipped: string, reason: string } }} StartAnswer */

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
  const researched = count("researched");
  const needsYou = count("needs_you");
  const notReached = count("not_reached");
  const parts = [
    researched ? `${researched} researched` : "", needsYou ? `${needsYou} need${needsYou === 1 ? "s" : ""} you` : "",
    notReached ? `${notReached} not reached` : "",
  ].filter(Boolean);
  return {
    id: run.runId, trigger: run.trigger, state: run.state, sheetId: run.sheetId, slotKey: run.slotKey,
    startedAt: run.startedAt, finishedAt: run.finishedAt, limits: run.limits,
    considered: run.considered, found: run.selection.length, researched, drafted: 0, ready: 0, documentsReady: 0,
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
 *   intervalMs?: number, tickMs?: number, log?: (line: string) => void,
 * }} options `intervalMs` 0 means the caller drives `tick()`; `tickMs` is the working time one tick stands for.
 */
export function createAutopilot({ service, store, clock = () => new Date(), intervalMs = 5000, tickMs = 5000, log = (line) => console.log(line) }) {
  /** @type {string|null} */
  let activeId = null;
  /** Prepare ids the workflow already accepted in this process; after a restart a duplicate answer refills it. */
  const sent = new Set();
  /** @type {ReturnType<typeof setInterval>|null} */
  let timer = null;
  let ticking = false;
  let closed = false;

  /** @param {string|null} runId @param {string|null} roleId @param {string} code @param {string} message @param {"info"|"warn"} [level] */
  function note(runId, roleId, code, message, level = "info") {
    store.addEvent({ runId, at: clock().toISOString(), level, roleId, code, message });
    log(`[autopilot] ${message}`);
  }

  /** Every action the run sends passes here, so nothing but the allowed three can leave it. @param {Record<string, unknown> & {type:string}} body */
  async function send(body) {
    if (!RUN_ACTION_TYPES.includes(body.type)) {
      throw workflowError("autopilot_action_refused", `The unattended run may not send ${body.type}.`, 500);
    }
    return service.act(body);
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
      /* Working time is counted in ticks, so time the Mac spends asleep does not use it up. */
      const budget = Math.ceil((run.limits.activeMinutes * 60_000) / tickMs);
      store.transaction(() => store.useTick(run.runId));
      if (run.ticksUsed + 1 > budget) {
        finish(run, "finished");
        return;
      }
      const done = new Set(store.outcomes(run.runId).map((entry) => entry.roleId));
      let inProgress = 0;
      for (const row of run.selection) {
        if (closed) return;
        if (done.has(row.roleId)) continue;
        const key = roleKey(run.sheetId, row.roleId);
        let role = service.get(run.sheetId, row.roleId);
        let step = nextStep(role, { runId: run.runId, key, sent: sent.has(`${run.runId}:${key}`) });
        if ("act" in step) {
          if (inProgress >= MAX_IN_PROGRESS) continue;
          try {
            const answer = await send({
              sheetId: run.sheetId, roleId: row.roleId, actionId: step.act.actionId, type: step.act.type,
              role: { title: row.title, company: row.company, url: row.url, stage: row.stage, location: row.location, source: row.source },
              input: { runId: run.runId },
            });
            sent.add(`${run.runId}:${key}`);
            role = answer.role;
            if (answer.duplicate) role = service.get(run.sheetId, row.roleId);
            step = nextStep(role, { runId: run.runId, key, sent: true });
          } catch (error) {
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
      if (run.selection.every((row) => done.has(row.roleId))) finish(run, "finished");
    } finally {
      ticking = false;
    }
  }

  /** @param {Candidate} row @param {Outcome} outcome @param {string} detail @param {StoredRole|null} role */
  function describe(row, outcome, detail, role) {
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
   * Start a run, or answer with the run that already covers this request.
   * @param {unknown} body `{ trigger: "nightly", slotKey }` or `{ trigger: "manual", sheetId }`
   * @returns {StartAnswer}
   */
  function start(body) {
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
      sheetId = store.latestSheetId() ?? "";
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
    const selection = selectRoles({
      candidates: store.candidates(sheetId), roles, skipped, settings,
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
    note(runId, null, "chose", `Chose ${selection.chosen.length} of ${selection.counts.considered} new roles (fit ${settings.fitThreshold} or higher).`);
    if (selection.counts.jobBoard) {
      note(runId, null, "job_boards", selection.counts.jobBoard === 1 ? "Skipped 1 role that points at a job board." : `Skipped ${selection.counts.jobBoard} roles that point at job boards.`);
    }
    if (selection.counts.failedTwice) {
      note(runId, null, "failed_twice", `Left ${selection.counts.failedTwice} role${selection.counts.failedTwice === 1 ? "" : "s"} that failed twice before.`);
    }
    note(runId, null, "scope", "Works only on roles already in your Sheet. It does not search for new ones, change your Sheet, or send anything.");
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
    /** @param {number} limit */
    list(limit) {
      return store.runs(limit).map((run) => summarize(run, store.outcomes(run.runId)));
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
    close() {
      closed = true;
      unschedule();
    },
  };
}

/** @typedef {ReturnType<typeof createAutopilot>} Autopilot */
