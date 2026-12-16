/* ============================================================
   pipeline-transition-adapter.js — F2-A board-move adapter
   ------------------------------------------------------------
   Board movement (Pipeline drop, leftover Lattice writes) goes
   through this helper, which is the single choke point between a
   board gesture and a Sheet write.

   A move ends in EXACTLY ONE of three outcomes, never in silence:

     1. the F1-A planner applied its atomic patch batch, or
     2. `jb:pipeline:move` was dispatched and flowing-writes owns
        the write (planner could not plan one here), or
     3. `jb:write:failed` was dispatched, nothing was written, and
        pipeline.js rolls the optimistic card move back.

   This used to call `applyTransition(payload)` with a single
   argument. The real F1-A signature is
   `applyTransition(input, patchApi)`, so every live board drop
   failed `missing_row` / `missing_patch_api`, nobody read the
   failure, and the `jb:pipeline:move` fallback never fired: the
   card slid into its new column and the Sheet was never written.
   tests/pipeline-transition-adapter.test.mjs pins every branch.

   `host` is injected by bridge-registry.js (the integrator owns
   that hunk) and supplies the two things the planner needs and a
   board cannot know:
     host.getRow(jobKey) -> { sheetRow, status, notes, appliedDate,
                              followUpDate, lastContact, dismissedAt }
     host.patchApi       -> { applyCells(patches) }
   With no host injected the adapter degrades to outcome 2, which
   is the behaviour the page had before F1-A existed.
   ============================================================ */

(function (root) {
  "use strict";

  var MOVE_EVENT = "jb:pipeline:move";
  var FAILED_EVENT = "jb:write:failed";
  var MOVE_KIND = "pipeline:move";

  /* Planner refusals that another writer can still honour. `missing_row` and
     `missing_patch_api` mean this adapter lacks the substrate, not that the
     move is wrong; `confirmation_required` means an Applied move needs the
     submission gate, which lives downstream of flowing-writes. All three hand
     the move to the event channel rather than dropping it. */
  var FALLBACK_CODES = {
    confirmation_required: true,
    missing_row: true,
    missing_patch_api: true,
  };

  function self() {
    return root.JobBoredPipelineTransitionAdapter || null;
  }

  function hostOf() {
    var api = self();
    return (api && api.host) || null;
  }

  function dispatch(name, detail) {
    var doc = root.document || (typeof document !== "undefined" ? document : null);
    var CE = root.CustomEvent || (typeof CustomEvent !== "undefined" ? CustomEvent : null);
    if (!doc || typeof doc.dispatchEvent !== "function" || typeof CE !== "function") {
      return false;
    }
    try {
      doc.dispatchEvent(new CE(name, { detail: detail }));
      return true;
    } catch (err) {
      try { console.warn("[JobBoredPipelineTransitionAdapter] dispatch failed", err); } catch (_) {}
      return false;
    }
  }

  /* WAVE6 "Operation ids": a move a drawn card started carries an id made
     at the click; every answer to it, success or failure, echoes that id so
     the page frees the card that asked, never the one now at its index. */
  function withOpId(detail, payload) {
    if (payload && payload.opId != null && payload.opId !== "") detail.opId = payload.opId;
    return detail;
  }

  /** Outcome 2: flowing-writes owns this move. */
  function handOff(payload, code) {
    dispatch(MOVE_EVENT, payload);
    return { ok: true, mocked: true, handled: true, fellBack: true, code: code, payload: payload };
  }

  /** Outcome 3: nothing written, roll the optimistic card move back.
   *  C17 / SS-07: unless the caller owns its own copy (announce:false), the
   *  person sees which role did not move, the stage it stayed in, and Retry.
   *  `announced` on the event tells the board not to stack a second toast. */
  function reportFailure(payload, code, message) {
    var announced = payload.announce !== false && code !== "cancelled";
    /* Where the role sits now, as on success: rows can reorder while the
       write is out, and the key it was sent with may name another role by
       then (Sol round 2, B4). */
    var now = payload.jobRef ? currentKey(payload.jobRef, payload.jobKey) : payload.jobKey;
    dispatch(FAILED_EVENT, withOpId({
      jobKey: now == null ? payload.jobKey : now,
      kind: MOVE_KIND,
      reason: code,
      error: message || code,
      announced: announced,
      originalJobKey: payload.originalJobKey,
      roleId: roleIdFor(payload.jobRef),
    }, payload));
    /* The toast names the role that did not move, where it sits now. */
    if (announced) announceFailure(now == null ? payload : { ...payload, jobKey: now }, code, message);
    return { ok: false, handled: true, code: code, message: message || "", payload: payload };
  }

  /* sheets-writeback.js (lane F) paints its own "Update failed: <raw server
     text>" toast for every refused batch. For a move this adapter names, that
     toast says less than ours and sits on top of it, so it is retired here.
     Matching on its copy is deliberate: when lane F drops that toast for
     planner writes this becomes a no-op. */
  function supersedeGenericFailureToast() {
    var doc = root.document;
    if (!doc || typeof doc.querySelectorAll !== "function") return;
    try {
      var nodes = doc.querySelectorAll("#toastContainer .toast-error .toast-message");
      for (var i = 0; i < nodes.length; i++) {
        var textValue = String(nodes[i].textContent || "");
        if (/^Update failed/.test(textValue)) {
          var toastEl = nodes[i].closest ? nodes[i].closest(".toast") : null;
          if (toastEl && toastEl.parentNode) toastEl.parentNode.removeChild(toastEl);
        }
      }
    } catch (_) {
      /* cosmetic only */
    }
  }

  function announceFailure(payload, code, message) {
    supersedeGenericFailureToast();
    if (code === "write_uncertain") {
      toast(message, "warning");
      return;
    }
    var who = describeJob(payload.jobKey) || "The role";
    var stayed = payload.fromStage ? stageLabelFor(payload.fromStage) : "";
    var target = payload.toStage ? " to " + stageLabelFor(payload.toStage) : "";
    var retryPayload = {};
    for (var k in payload) {
      if (Object.prototype.hasOwnProperty.call(payload, k)) retryPayload[k] = payload[k];
    }
    /* A Retry is a new move; the page that started this one has already
       heard its answer. */
    delete retryPayload.opId;
    var content = message && (workflow() || code === "stale_role")
      ? message
      :
      "Couldn't move " + who + target + ". The Sheet didn't accept it" +
        (stayed ? ", so it is still in " + stayed + "." : ".");
    toast(
      content,
      "error",
      { label: "Retry", onClick: function () { return move(retryPayload); } },
    );
  }

  /** Resolve the planner input: an explicit row on the payload wins, then the
   *  injected host. A host that throws is treated as "no row", never as a
   *  reason to skip the move entirely. */
  function resolveRow(payload, host) {
    if (payload.row) return payload.row;
    if (!host || typeof host.getRow !== "function") return null;
    try {
      return host.getRow(payload.jobKey) || null;
    } catch (_) {
      return null;
    }
  }

  function resolvePatchApi(payload, host) {
    if (payload.patchApi) return payload.patchApi;
    return (host && host.patchApi) || null;
  }

  function plannerInput(payload, row) {
    var input = {};
    for (var k in payload) {
      if (Object.prototype.hasOwnProperty.call(payload, k)) input[k] = payload[k];
    }
    if (row) input.row = row;
    return input;
  }

  /* ---------------------------------------------------------------------
     UX01 C17: one planner for every move. A planned write that lands now
     (TR-01) syncs the local row, emits jb:write:succeeded so the board, Today
     and Dawn re-render, and (TR-10) offers Undo through the planner's own
     rollback snapshot. An Applied move (AX-03) opens the submission dialog
     here and resolves cancelled when the person cancels.
     --------------------------------------------------------------------- */

  var SUCCEEDED_EVENT = "jb:write:succeeded";

  function stageLabelFor(key) {
    var writer = root.JobBoredPipelineTransitions;
    var label = writer && typeof writer.statusFor === "function" ? writer.statusFor(key) : null;
    if (String(key).toLowerCase() === "new") return "Discovered";
    if (String(key).toLowerCase() === "applying") return "Applying";
    return label || String(key || "");
  }

  function describeJob(jobKey) {
    var api = root.JobBored;
    try {
      var jobs = api && typeof api.getPipelineJobs === "function" ? api.getPipelineJobs() : null;
      var job = jobs && jobs[Number(jobKey)];
      if (!job) return "";
      var title = job.title ? String(job.title) : "";
      var company = job.company ? String(job.company) : "";
      if (title && company) return title + " at " + company;
      return title || company;
    } catch (_) {
      return "";
    }
  }

  /* HOLES A15: the job a move is for, by stable key, read before any await,
     so a load that reorders rows mid-move or before Undo never redirects
     the write or the local sync onto another job. */
  function sheetsWrite() {
    var app = root.JobBoredApp;
    return (app && app.sheetsWrite) || null;
  }

  function workflow() {
    var wf = root.JBRoleWorkflow;
    return wf && wf.enabled() && wf;
  }

  /* A move or Undo whose Google session ended while it ran (the writer marks
     its answer `ended`, or the job ref's session is gone): the next session
     hears nothing of it. No toast, no event, no local change. */
  function endedAnswer(res, ref) {
    var sw = sheetsWrite();
    return !!((res && res.ended) ||
      (ref && sw && typeof sw.isSessionEnded === "function" && sw.isSessionEnded(ref)));
  }

  function silentlyEnded(payload) {
    return { ok: false, handled: true, code: "signed_out", ended: true, payload: payload };
  }

  function roleIdFor(ref) {
    var wf = workflow();
    return wf && ref ? wf.roleIdFor(ref.job) : "";
  }

  function jobRefOf(jobKey) {
    var sw = sheetsWrite();
    if (!sw || typeof sw.jobRefAt !== "function") return null;
    try { return sw.jobRefAt(Number(jobKey)) || null; } catch (_) { return null; }
  }

  /* STEP A: the move contract. Every confirmed move's event detail also
     carries sheetId, roleKey (sheets-writeback.js historyKeyOf), canonical
     fromStageKey / toStageKey, moveId and, on an Undo, undoOf
     (jb-history.js moveFields). Pinned before any await. */
  function pinFor(ref, jobKey) {
    var pin = { sheetId: "", roleKey: "" };
    try {
      if (ref && ref.sid) pin.sheetId = String(ref.sid);
      else if (root.JobBored && typeof root.JobBored.getSheetId === "function") pin.sheetId = String(root.JobBored.getSheetId() || "");
    } catch (_) { /* no Sheet id: not recorded */ }
    try {
      var sw = sheetsWrite();
      var job = ref && ref.job;
      if (!job) {
        var jobs = root.JobBored && typeof root.JobBored.getPipelineJobs === "function" ? root.JobBored.getPipelineJobs() : null;
        job = jobs && jobs[Number(jobKey)];
      }
      if (job && sw && typeof sw.historyKeyOf === "function") pin.roleKey = String(sw.historyKeyOf(job) || "");
      else if (ref && ref.key) pin.roleKey = String(ref.key);
      else if (job && sw && typeof sw.jobKeyOf === "function") pin.roleKey = String(sw.jobKeyOf(job) || "");
    } catch (_) { /* no role key: not recorded */ }
    return pin;
  }

  function contractFields(pin, from, to, undoOf) {
    var h = root.JobBoredHistory;
    if (!h || typeof h.moveFields !== "function") return {};
    try {
      return h.moveFields({ sheetId: pin && pin.sheetId, roleKey: pin && pin.roleKey, rekeyFrom: pin && pin.rekeyFrom, fromStage: from, toStage: to, undoOf: undoOf }) || {};
    } catch (_) { return {}; }
  }

  /* STEP F: a successful write can give a link-less role its Workflow ID
     ("manual:…"). The move is then recorded under that live identity, still
     on the Sheet pinned before the write, and the history re-keys the role's
     earlier entries from the old key. */
  function promotedPin(pin, roleId) {
    try {
      var id = typeof roleId === "string" ? roleId : "";
      if (!pin || !/^manual:/.test(id) || pin.roleKey === id) return pin;
      var next = { sheetId: pin.sheetId, roleKey: id };
      if (pin.roleKey) next.rekeyFrom = pin.roleKey;
      return next;
    } catch (_) { return pin; }
  }

  /** Where the job sits now: null when it is gone; the caller's key without a ref. */
  function currentKey(ref, jobKey) {
    var sw = sheetsWrite();
    if (!ref || !sw || typeof sw.indexOfJobRef !== "function") return jobKey;
    var idx = sw.indexOfJobRef(ref);
    return idx === -1 ? null : idx;
  }

  /** Apply written cells to pipelineData so every surface reads the truth. */
  function syncLocal(jobKey, patches) {
    var host = hostOf();
    try {
      if (host && typeof host.applyLocal === "function") {
        host.applyLocal(jobKey, patches);
        return;
      }
      var app = root.JobBoredApp;
      var ctrl = app && app.pipelineController;
      if (ctrl && typeof ctrl.applyPipelineCellPatches === "function") {
        ctrl.applyPipelineCellPatches(jobKey, patches);
      }
    } catch (err) {
      try { console.warn("[JobBoredPipelineTransitionAdapter] local sync failed", err); } catch (_) {}
    }
  }

  /** B12: through window.JobBoredFlowing.toast (flowing-writes.js), the
   *  board's one entry point, so the Undo and Retry actions always show. */
  function toast(message, type, action) {
    var opts = action ? { action: action } : {};
    var flowing = root.JobBoredFlowing;
    if (flowing && typeof flowing.toast === "function") return flowing.toast(message, type || "success", opts);
    // flowing-writes.js absent (unit harnesses): the shared primitive directly.
    var a11y = root.JobBoredA11y;
    if (a11y && typeof a11y.toast === "function") return a11y.toast(message, type || "success", opts);
    return null;
  }

  /* The cells that decide a role's stage: Status (M) and Dismissed (W).
     Notes and dates are left out on purpose: the local copy of Notes is
     cleaned of automation lines, so comparing it would refuse good Undos. */
  var STAGE_FIELDS = { M: "status", W: "dismissedAt" };

  function sameCell(column, current, written) {
    var a = String(current == null ? "" : current).trim();
    var b = String(written == null ? "" : written).trim();
    if (column !== "M") return a === b;
    return a.toLowerCase() === b.toLowerCase();
  }

  /** True when the role no longer holds what `planned` wrote, read from the
   *  live row (the host's getRow) for the job the move was made on. */
  function movedSince(payload, planned) {
    if (!planned || !Array.isArray(planned.patches)) return false;
    var key = currentKey(planned.jobRef, payload.jobKey);
    if (key == null) return false;
    var host = hostOf();
    var row = null;
    try { row = host && typeof host.getRow === "function" ? host.getRow(key) : null; } catch (_) { row = null; }
    if (!row) return false;
    /* Applying is kept beside a Researching row, so the cells alone can't tell
       the two apart: compare the stage the board shows. */
    var wf = workflow();
    var wrote = wf ? wf.stageOf(planned.toStage) : "";
    if (wrote === "Applying" && planned.jobRef &&
        wf.stageOf(wf.projectStage(Number(key), row.status)) !== wrote) return true;
    for (var i = 0; i < planned.patches.length; i++) {
      var p = planned.patches[i];
      var field = p && STAGE_FIELDS[p.column];
      if (!field || !Object.prototype.hasOwnProperty.call(row, field)) continue;
      if (!sameCell(p.column, row[field], p.value)) return true;
    }
    return false;
  }

  function undo(payload, planned) {
    var writer = root.JobBoredPipelineTransitions;
    var patchApi = resolvePatchApi(payload, hostOf());
    var ref = planned && planned.jobRef;
    if (ref && patchApi && typeof patchApi.applyCells === "function") {
      var basePatchApi = patchApi;
      patchApi = { applyCells: function (patches) { return basePatchApi.applyCells(patches, { jobRef: ref }); } };
    }
    if (!writer || typeof writer.applyUndo !== "function" || !planned || !planned.rollback) {
      return Promise.resolve({ ok: false, code: "no_rollback" });
    }
    /* An Undo is only for the move it came from. If the role has moved since
       (its stage cells no longer hold what this move wrote), rolling back
       would overwrite the newer move with an old snapshot: refuse, write
       nothing, emit nothing. */
    if (movedSince(payload, planned)) {
      toast("This role has moved since. Nothing was undone.", "info");
      return Promise.resolve({ ok: false, code: "stale_undo" });
    }
    var sw = sheetsWrite();
    var wf = workflow();
    var restored = { ...payload, fromStage: planned.toStage || payload.toStage, toStage: planned.fromStage || payload.fromStage };
    return Promise.resolve()
      .then(function () {
        return wf && sw && typeof sw.applyWorkflowTransition === "function"
          ? sw.applyWorkflowTransition(restored, ref, planned.rollback)
          : writer.applyUndo(planned.rollback, patchApi);
      })
      .then(function (res) {
        if (endedAnswer(res, ref)) return silentlyEnded(payload);
        if (res && res.ok) {
          var key = currentKey(ref, payload.jobKey);
          if (key != null) syncLocal(key, planned.rollback.patches);
          dispatch(SUCCEEDED_EVENT, Object.assign({
            jobKey: key == null ? payload.jobKey : key,
            kind: MOVE_KIND,
            fromStage: restored.fromStage,
            toStage: restored.toStage,
            undo: true,
            roleId: res.roleId || roleIdFor(ref),
          }, contractFields(planned.pin || pinFor(ref, payload.jobKey), restored.fromStage, restored.toStage, planned.moveId)));
          if (payload.announce !== false || payload.announceUndo) {
            toast("Undone. " + (describeJob(key == null ? payload.jobKey : key) || "The role") + " is back in " + stageLabelFor(restored.toStage) + ".", "info");
          }
          return res;
        }
        toast("Couldn't undo. The Sheet did not accept the change.", "error");
        return res || { ok: false, code: "undo_failed" };
      })
      .catch(function (err) {
        if (endedAnswer(err, ref)) return silentlyEnded(payload);
        toast("Couldn't undo. The Sheet did not accept the change.", "error");
        return { ok: false, code: "undo_failed", message: (err && err.message) || String(err) };
      });
  }

  function settleSuccess(payload, planned, ref, pin) {
    planned.jobRef = ref || null;
    planned.pin = pin || pinFor(ref, payload.jobKey);
    var key = currentKey(planned.jobRef, payload.jobKey);
    var from = planned.fromStage || payload.fromStage;
    var to = planned.toStage || payload.toStage;
    if (key != null && planned.patches && planned.patches.length) syncLocal(key, planned.patches);
    if (key != null && Object.prototype.hasOwnProperty.call(planned, "currentStatus")) {
      syncLocal(key, [{ column: "M", value: planned.currentStatus }]);
    }
    var live = promotedPin(planned.pin, planned.roleId);
    var contract = contractFields(live, from, to);
    if (live && live !== planned.pin) planned.pin = { sheetId: live.sheetId, roleKey: live.roleKey };
    if (contract.moveId) planned.moveId = contract.moveId;
    dispatch(SUCCEEDED_EVENT, withOpId(Object.assign({
      jobKey: key == null ? payload.jobKey : key,
      originalJobKey: payload.originalJobKey,
      kind: MOVE_KIND,
      fromStage: from,
      toStage: to,
      status: stageLabelFor(to),
      source: payload.source || "",
      roleId: planned.roleId || roleIdFor(ref),
      local: !!planned.local,
    }, contract), payload));
    if (planned.rollback && planned.rollback.patches.length) planned.undo = function () { return undo(payload, planned); };
    if (payload.announce !== false && from && from !== to) {
      var who = describeJob(key == null ? payload.jobKey : key);
      toast(
        "Moved " + (who || "the role") + " to " + stageLabelFor(to) + ".",
        "success",
        planned.undo ? { label: "Undo", onClick: planned.undo } : null,
      );
    }
    return planned;
  }

  /** AX-03 / C15: an Applied move needs the person to confirm what they sent. */
  function confirmAppliedMove(payload) {
    var sub = root.JobBoredSubmission;
    return Promise.resolve()
      .then(function () {
        return sub.confirmApplied({
          dataIndex: payload.jobKey,
          fromStage: payload.fromStage,
          jobRef: payload.jobRef,
        });
      })
      .then(function (res) {
        if (res && res.confirmed) {
          var inner = res.result && typeof res.result === "object" ? res.result : {};
          inner.ok = true;
          inner.handled = true;
          inner.applied = true;
          return inner;
        }
        if (res && res.cancelled) {
          return { ok: false, handled: true, cancelled: true, code: "cancelled", payload: payload };
        }
        return { ok: false, handled: true, code: (res && res.code) || "applied_not_saved", payload: payload };
      }, function (err) {
        return reportFailure(payload, "write_failed", (err && err.message) || String(err));
      });
  }

  function move(payload) {
    payload = payload || {};
    var wf = workflow();
    var sw = sheetsWrite();
    var ref = payload.jobRef || jobRefOf(payload.jobKey);
    if (ref) {
      var key = currentKey(ref, payload.jobKey);
      if (key == null) return Promise.resolve(reportFailure(payload, "stale_role", "This role is no longer in the active Sheet."));
      payload = { ...payload, jobKey: key, jobRef: ref, originalJobKey: payload.originalJobKey ?? payload.jobKey };
    }
    var pin = pinFor(ref, payload.jobKey);
    if (wf && (wf.stageOf(payload.toStage) === "Applying" ||
        (wf.stageOf(payload.fromStage) === "Applying" && wf.stageOf(payload.toStage) === "Researching"))) {
      return moveApplying(payload, wf, sw, ref, pin);
    }
    var writer = root.JobBoredPipelineTransitions;
    if (!writer || typeof writer.applyTransition !== "function") {
      // No planner in the page: the event channel is the only writer there is.
      if (payload.handOff === false) {
        return Promise.resolve({ ok: false, handled: false, code: "no_writer", payload: payload });
      }
      return Promise.resolve(handOff(payload, "no_writer"));
    }

    var host = hostOf();
    var row = resolveRow(payload, host);
    var patchApi = resolvePatchApi(payload, host);
    return Promise.resolve()
      .then(function () {
        if (wf && sw && typeof sw.applyWorkflowTransition === "function") {
          return sw.applyWorkflowTransition(payload, ref);
        }
        if (ref && patchApi && typeof patchApi.applyCells === "function") {
          return writer.applyTransition(plannerInput(payload, row), {
            applyCells: function (patches) { return patchApi.applyCells(patches, { jobRef: ref }); },
          });
        }
        return writer.applyTransition(plannerInput(payload, row), patchApi);
      })
      .then(function (result) {
        // A writer that reports nothing at all is the pre-F1-A mock shape.
        if (!result || typeof result !== "object") {
          return { ok: true, mocked: false, handled: true, payload: payload };
        }
        if (endedAnswer(result, ref)) return silentlyEnded(payload);
        if (result.ok) {
          result.handled = true;
          return settleSuccess(payload, result, ref, pin);
        }
        var code = result.code || "transition_failed";
        if (
          code === "confirmation_required" &&
          !payload.confirmation &&
          root.JobBoredSubmission &&
          typeof root.JobBoredSubmission.confirmApplied === "function"
        ) {
          return confirmAppliedMove(payload);
        }
        if (FALLBACK_CODES[code]) {
          // A caller that is itself the fallback writer (flowing-writes, the
          // submission dialog) must not be handed its own move back.
          if (payload.handOff === false) {
            return { ok: false, handled: false, code: code, payload: payload };
          }
          return handOff(payload, code);
        }
        // unknown_stage and anything else the planner refuses: writing it
        // through another channel would just write the same bad value.
        return reportFailure(payload, code, result.message);
      })
      .catch(function (err) {
        if (endedAnswer(err, ref)) return silentlyEnded(payload);
        return reportFailure(payload, "write_failed", (err && err.message) || String(err));
      });
  }

  async function moveApplying(payload, wf, sw, ref, pin) {
    var entering = wf.stageOf(payload.toStage) === "Applying";
    var type = entering ? "applying" : "cancelApplying";
    try {
      if (!ref || !ref.job || !sw) {
        return reportFailure(payload, "not_researching", "Move the role to Researching before moving it to Applying.");
      }
      /* Applying is kept beside a Researching row, so a Discovered role moves
         to Researching in the Sheet, and that one saved action also starts
         Applying: a lost reply or a reload can't drop half of the move. */
      if (entering && typeof sw.applyWorkflowTransition === "function" &&
          wf.stageOf(payload.fromStage == null ? ref.job.status : payload.fromStage) === "New") {
        var written;
        try {
          written = await sw.applyWorkflowTransition({ ...payload, toStage: "researching", applying: true }, ref);
        } catch (err) {
          if (endedAnswer(err, ref)) return silentlyEnded(payload);
          return reportFailure(payload, "write_failed", (err && err.message) || String(err));
        }
        if (endedAnswer(written, ref)) return silentlyEnded(payload);
        if (!written || !written.ok) {
          return reportFailure(payload, (written && written.code) || "write_failed", written && written.message);
        }
        if (written.applying) {
          written.handled = true;
          written.toStage = "applying";
          return settleSuccess(payload, written, ref, pin);
        }
        // The row was already in Researching: only Applying is left to save.
        if (Object.prototype.hasOwnProperty.call(written, "currentStatus")) {
          var stale = currentKey(ref, payload.jobKey);
          if (stale != null) syncLocal(stale, [{ column: "M", value: written.currentStatus }]);
        }
        payload = { ...payload, fromStage: "researching" };
      }
      // The board may have reloaded since: ask for the role where it sits now.
      var live = currentKey(ref, payload.jobKey);
      if (live == null) return reportFailure(payload, "stale_role", "This role is no longer in the active Sheet.");
      var result = await wf.request(live, type);
      // Signed out while the second half ran: the next session hears nothing of it.
      if (endedAnswer(result, ref)) return silentlyEnded(payload);
      if (!result.ok) {
        return reportFailure(payload, result.code, "Could not save the local Applying change. Refresh the role or retry.");
      }
      return settleSuccess(payload, { ok: true, handled: true, local: true, queued: result.queued }, ref, pin);
    } catch (error) {
      if (endedAnswer(error, ref)) return silentlyEnded(payload);
      return reportFailure(payload, "not_researching", "Could not verify this role’s Researching stage in the Sheet.");
    }
  }

  root.JobBoredPipelineTransitionAdapter = {
    move: move,
    /* Injected by bridge-registry.js; see the header. */
    host: null,
  };
})(typeof window !== "undefined" ? window : globalThis);
