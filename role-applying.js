(function (root) {
  "use strict";

  var STATUS = {
    "blocked": "Needs a closer look",
    "preparing": "Preparing application",
    "checking": "Checking",
    "queued": "Queued",
    "running": "Checking",
    "failed": "Needs a retry",
    "verified": "Verified",
    "waiting-for-form": "Waiting for form inspection",
    "form-blocked": "Form needs review",
    "waiting-for-draft": "Waiting for draft",
    "waiting-for-audit": "Waiting for factual audit",
    "stale-audit": "Audit is out of date",
    "stale-answers": "Screening answers need review",
    "needs-file-selection": "Required upload needs a file",
    "needs-evidence": "Needs evidence",
    "conflicts-with-source": "Conflicts with source",
    "ready-for-review": "Ready for review",
  };
  var GRANTS = {
    profile: "Enter mapped profile fields",
    answers: "Enter audited screening answers",
    attachments: "Attach the reviewed files in their listed slots",
  };

  function esc(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (char) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char];
    });
  }

  function safeHref(value, allowLocal) {
    try {
      var url = allowLocal ? new URL(value, root.location.href) : new URL(value);
      return /^(https?):$/.test(url.protocol) && !url.username && !url.password ? url.href : "";
    } catch (_) {
      return "";
    }
  }

  function link(href, label, allowLocal) {
    var safe = href && safeHref(href, allowLocal);
    return safe ? '<a href="' + esc(safe) + '" target="_blank" rel="noopener noreferrer">' + esc(label) + "</a>" : esc(label);
  }

  function list(items) {
    return items.length ? "<ul>" + items.map(function (item) { return "<li>" + item + "</li>"; }).join("") + "</ul>" : "";
  }

  function time(value) {
    var date = new Date(value);
    return value && Number.isFinite(date.getTime()) ? '<time datetime="' + esc(date.toISOString()) + '">' + esc(date.toLocaleString()) + "</time>" : "";
  }

  function button(action, label) {
    return '<button type="button" class="case__btn" data-applying-action="' + action + '">' + label + "</button>";
  }

  function fieldLine(field) {
    var flags = [field.required ? "Required" : "Optional"];
    if (Number.isInteger(field.minLength)) flags.push(field.minLength + " character minimum");
    if (Number.isInteger(field.maxLength)) flags.push(field.maxLength + " character limit");
    if (Number.isInteger(field.maxBytes)) flags.push((field.maxBytes / 1_048_576).toLocaleString() + " MiB limit");
    if ((field.accept || []).length) flags.push("Accepts " + field.accept.join(", "));
    if ((field.options || []).length) flags.push("Options " + field.options.join(", "));
    if (field.kind === "upload" && !(field.accept || []).length) flags.push("Accepted formats unspecified");
    if (["consent", "owner-decision", "verification"].includes(field.kind)) flags.push("Owner action");
    return "<strong>" + esc(field.label) + "</strong> · " + esc(flags.join(" · "));
  }

  var TONES = {
    verified: "ok", "ready-for-review": "ok", queued: "busy", running: "busy", checking: "busy", preparing: "busy",
    blocked: "warn", failed: "warn", "form-blocked": "warn", "stale-audit": "warn", "stale-answers": "warn",
    "needs-file-selection": "warn", "needs-evidence": "warn", "conflicts-with-source": "warn",
  };
  function tone(status) { return TONES[status] || "muted"; }

  function check(title, status, fallback, body, action) {
    return '<li class="case__check" data-tone="' + tone(status) + '"><span class="case__check-icon" aria-hidden="true"></span><div>' +
      "<h5>" + esc(title) + '</h5><p class="case__check-status">' + esc(STATUS[status] || fallback) + "</p>" + body + (action || "") + "</div></li>";
  }

  function formDetails(form, job, decisions, retry) {
    var present = form && form.checkedAt;
    var progress = job && job.status;
    var status = ["queued", "running"].includes(progress) ? progress : (present ? form.status : progress);
    var body = present ? "<p>Checked " + time(form.checkedAt) + "</p>" : "";
    if (form && form.destination) {
      var fixture = root.JBRoleWorkflowFixture;
      var preview = fixture && fixture.enabled();
      var destination = preview ? fixture.displayLink(form.destination) : form.destination;
      if (destination) body += "<p>" + link(destination, preview ? "Open sample application" : "Open application form", preview) + "</p>";
    }
    if (form && form.requisition && !(root.JBRoleWorkflowFixture && root.JBRoleWorkflowFixture.enabled())) {
      body += "<p>Requisition " + esc(form.requisition) + "</p>";
    }
    if (form && form.detail) body += decisions.indexOf(form.detail) === -1 ? "<p>" + esc(form.detail) + "</p>" : "<p>Details are under Needs your decision.</p>";
    if (form && form.fields && form.fields.length) body += "<details class='case__disclosure' data-case-disclosure='form-fields'><summary>Checked fields and uploads · " + form.fields.length + "</summary>" + list(form.fields.map(fieldLine)) + "</details>";
    if (form && form.lastSafeStep) body += '<p class="case__check-note">' + esc(form.lastSafeStep) + "</p>";
    if (form && form.nextPageUnknown) body += '<p class="case__check-note">Later pages remain uninspected.</p>';
    return check("Application form", status, "Waiting for inspection", body, retry ? button("form", "Recheck form") : "");
  }

  function auditDetails(audit, job, retry) {
    var current = audit && audit.status;
    var progress = job && job.status;
    var status = ["queued", "running"].includes(progress) ? progress : current || progress;
    var body = "";
    var files = audit && Array.isArray(audit.files) ? audit.files : [];
    var count = files.length || (audit && Number.isInteger(audit.files) ? audit.files : 0);
    var tracked = audit && Number.isInteger(audit.ownerWording);
    var own = tracked ? audit.ownerWording : 0;
    /* An audit saved before owner wording was tracked claims no checked exports. */
    if (count && tracked) body += "<p>" + count + (count === 1 ? " exact export checked against your evidence" : " exact exports checked against your evidence") +
      (own ? ", except " + (own === 1 ? "one letter paragraph" : own + " letter paragraphs") + " in your own words, which JobBored didn’t check." : ".") + "</p>";
    var issues = audit && Array.isArray(audit.issues) ? audit.issues : [];
    if (issues.length) {
      body += "<details class='case__disclosure' data-case-disclosure='audit-findings'><summary>Audit findings · " + issues.length + "</summary>" + list(issues.map(function (issue) {
        return esc(typeof issue === "string" ? issue : issue && (issue.repair || issue.detail || issue.message || issue.label || issue.code)) || "Review this audit finding.";
      })) + "</details>";
    }
    return check("Factual audit", status, "Waiting for audit", body, retry ? button("audit", "Recheck factual audit") : "");
  }

  function permitted(handoff, approval) {
    var selected = approval && approval.version === handoff.version ? approval.grants || [] : null;
    return Boolean(selected && (handoff.requiredGrants || []).every(function (grant) { return selected.indexOf(grant) !== -1; }));
  }

  /* Permission, the prompt and the files belong only to a handoff that is
     ready for review; a stale one offers none of them. */
  function usable(handoff) { return Boolean(handoff && handoff.prompt && handoff.status === "ready-for-review"); }

  function approvalDetails(handoff, approval, interactive) {
    if (!usable(handoff)) return "";
    var grants = handoff.allowedGrants || [];
    var confirmed = approval && approval.version === handoff.version;
    var complete = permitted(handoff, approval);
    var output = '<div class="case__approval" data-confirmed="' + (confirmed ? "true" : "false") + '" data-complete="' + (complete ? "true" : "false") + '">' +
      (complete ? "<p><strong>Preparation permission recorded</strong> " + time(approval.approvedAt) + ".</p>" :
        confirmed ? "<p><strong>Some required permission is still missing.</strong> Allow every required step before the handoff can run.</p>" :
          "<p><strong>Your permission is required</strong> before anything is entered or attached.</p>");
    if (grants.length && interactive) {
      output += '<fieldset><legend>Allow for this destination</legend>' + grants.map(function (grant) {
        var checked = confirmed && (approval.grants || []).indexOf(grant) !== -1 ? " checked" : "";
        return '<label class="case__check-row"><input type="checkbox" data-applying-grant value="' + esc(grant) + '"' + checked + "> " + esc(GRANTS[grant] || grant) + "</label>";
      }).join("") + "</fieldset>";
    }
    if (interactive) output += button("approve", confirmed ? "Update permission" : "Approve preparation");
    return output + "</div>";
  }

  function handoffDetails(handoff) {
    if (!usable(handoff)) return "";
    return '<details class="case__disclosure" data-case-disclosure="handoff"><summary>Computer-use handoff</summary><p>Bound to this exact version. It stops before the final submission control.</p>' +
      '<label>Version-bound prompt<textarea class="case__fact-input" aria-label="Version-bound computer-use prompt" rows="9" readonly data-applying-prompt>' + esc(handoff.prompt) + "</textarea></label>" + button("copy", "Copy handoff") + "</details>";
  }

  function receiptDetails(handoff, approval, receipt, options) {
    if (receipt && receipt.id) {
      var recorded = receipt.status === "recorded";
      return '<div class="case__receipt" data-recorded="' + (recorded ? "true" : "false") + '"><h5>Submission</h5><p>' + (recorded ? "Submitted · recorded in your tracker" : "Submitted · recording pending") + "</p>" +
        (!recorded && options.recordReceipt !== false ? button("record", "Retry tracker recording") : "") + "</div>";
    }
    if (!usable(handoff) || !approval || approval.version !== handoff.version || options.confirmReceipt === false) return "";
    var selected = new Set(approval.grants || []);
    if (!(handoff.requiredGrants || []).every(function (grant) { return selected.has(grant); })) return "";
    var files = selected.has("attachments") ? handoff.files || [] : [];
    return '<details class="case__disclosure"><summary>Record a completed external submission</summary>' +
      "<p>Use this only after the employer’s site confirms the submission.</p>" +
      '<label>Confirmation reference <input class="case__fact-input" type="text" data-applying-reference maxlength="120" autocomplete="off"></label>' +
      '<label>Confirmed submission time <input class="case__fact-input" type="datetime-local" data-applying-confirmed-at></label>' +
      (files.length ? "<fieldset><legend>Files shown as submitted</legend>" + files.map(function (file) {
        return '<label class="case__check-row"><input type="checkbox" data-applying-sent value="' + esc(file.fieldId) + '"> ' + esc(file.filename) + (file.required ? " (required)" : "") + "</label>";
      }).join("") + "</fieldset>" : "") +
      '<label class="case__check-row"><input type="checkbox" data-applying-confirmed> I verified that this destination accepted the submission.</label>' +
      button("confirm", "Record submission receipt") + "</details>";
  }

  function render(applying, jobs, options) {
    if (!applying) return "";
    jobs = jobs || {};
    options = options || {};
    var form = applying.form;
    var handoff = applying.handoff || {};
    var preparing = applying.status === "preparing" || [jobs.form, jobs.audit].some(function (job) {
      return job && ["queued", "running"].includes(job.status);
    });
    var files = usable(handoff) ? handoff.files || [] : [];
    var decisions = (handoff.ownerDecisions || []).filter(function (item, index, all) { return all.indexOf(item) === index; });
    var retry = options.retry !== false;
    var overall = preparing ? "preparing" : handoff.status;
    /* Permission counts as given only when every required grant is recorded
       for this exact version; a partial approval stays under Needs your decision. */
    var confirmed = permitted(handoff, applying.approval);
    var approval = preparing ? "" : approvalDetails(handoff, applying.approval, options.approve !== false);
    var decide = "";
    if (decisions.length) decide += '<ul class="case__decisions">' + decisions.map(function (item) { return "<li>" + esc(item) + "</li>"; }).join("") + "</ul>";
    if (approval && !confirmed) decide += approval;
    if (!decide) decide = '<p class="case__quiet">' + (preparing ? "Nothing yet. Checks are still running." : applying.receipt ? "Nothing. This application is submitted." : "Nothing is waiting on you.") + "</p>";
    var readyHtml = "";
    if (files.length) readyHtml += '<ul class="case__slots" aria-label="Files for this destination">' + files.map(function (file) {
      var field = form && (form.files || []).find(function (row) { return row.id === file.fieldId; });
      var slot = field ? field.label : "Attachment";
      var fileData = esc(JSON.stringify({ fieldId: file.fieldId, id: file.id, sha256: file.sha256, filename: file.filename }));
      return '<li><span class="case__slot-name">' + esc(slot) + '</span><span data-applying-file="' + fileData + '">' + link(file.url, file.filename, true) + "</span>" +
        '<span class="case__slot-need" data-required="' + (file.required ? "true" : "false") + '">' + (file.required ? "Required" : "Optional") + "</span></li>";
    }).join("") + "</ul>";
    if (approval && confirmed) readyHtml += approval;
    if (!preparing) readyHtml += handoffDetails(handoff);
    readyHtml += receiptDetails(preparing ? {} : handoff, applying.approval, applying.receipt, options);
    if (!readyHtml) readyHtml = '<p class="case__quiet">Files and the handoff appear here once the checks pass.</p>';
    if (handoff.detail && (!form || handoff.detail !== form.detail) && decisions.indexOf(handoff.detail) === -1) decide = "<p>" + esc(handoff.detail) + "</p>" + decide;
    return '<section class="case__section case__section--applying" aria-label="Applying" data-applying-panel data-applying-version="' + esc(handoff.version) +
      '" data-applying-destination="' + esc(handoff.destination) + '" data-applying-receipt-id="' + esc(applying.receipt && applying.receipt.id) + '">' +
      '<div class="case__view-head"><div><h3 class="case__section-title">Application prep</h3>' +
      '<p class="case__workflow-state" data-tone="' + tone(overall) + '">' + esc(STATUS[overall] || "Preparing application") + "</p></div></div>" +
      '<div class="case__app-grid">' +
      '<section class="case__app-group" data-group="decide" data-empty="' + (decisions.length || (approval && !confirmed) ? "false" : "true") + '"><h4>Needs your decision</h4>' + decide + "</section>" +
      '<section class="case__app-group" data-group="checked"><h4>What’s been checked</h4><ul class="case__checks">' + formDetails(form, jobs.form, decisions, retry) + auditDetails(applying.audit, jobs.audit, retry) + "</ul></section>" +
      '<section class="case__app-group" data-group="ready"><h4>Ready to use</h4>' + readyHtml + "</section>" +
      "</div>" +
      '<p class="case__notice" role="status" aria-live="polite" data-applying-feedback></p></section>';
  }

  function bind(container, actions) {
    var panel = container && (container.matches("[data-applying-panel]") ? container : container.querySelector("[data-applying-panel]"));
    if (!panel || panel.dataset.applyingBound) return;
    panel.dataset.applyingBound = "true";
    actions = actions || {};
    var feedback = panel.querySelector("[data-applying-feedback]");

    function checked(selector) {
      return Array.from(panel.querySelectorAll(selector + ":checked"), function (input) { return input.value; });
    }

    function receipt() {
      var value = panel.querySelector("[data-applying-confirmed-at]").value;
      var date = new Date(value);
      var reference = panel.querySelector("[data-applying-reference]").value.trim();
      var confirmed = panel.querySelector("[data-applying-confirmed]").checked;
      if (!confirmed || !reference || !Number.isFinite(date.getTime())) throw new Error("Confirm the completed submission, reference and time.");
      var files = Array.from(panel.querySelectorAll("[data-applying-file]"), function (element) { return JSON.parse(element.dataset.applyingFile); });
      var sent = checked("[data-applying-sent]");
      return {
        version: panel.dataset.applyingVersion, destination: panel.dataset.applyingDestination,
        ownerConfirmed: confirmed, confirmationId: reference, confirmedAt: date.toISOString(),
        files: files.filter(function (file) { return sent.includes(file.fieldId); }),
      };
    }

    panel.addEventListener("click", async function (event) {
      var control = event.target.closest && event.target.closest("[data-applying-action]");
      if (!control || !panel.contains(control)) return;
      var action = control.dataset.applyingAction;
      control.disabled = true;
      feedback.textContent = "";
      try {
        var result;
        if (action === "copy") {
          var prompt = panel.querySelector("[data-applying-prompt]");
          try {
            await root.navigator.clipboard.writeText(prompt.value);
            feedback.textContent = "Handoff copied.";
          } catch (_) {
            prompt.focus();
            prompt.select();
            feedback.textContent = "Handoff selected for copying.";
          }
          return;
        }
        if (action === "approve" && actions.approve) result = await actions.approve({ version: panel.dataset.applyingVersion, grants: checked("[data-applying-grant]") });
        if ((action === "audit" || action === "form") && actions.retry) result = await actions.retry(action);
        if (action === "confirm" && actions.confirmReceipt) result = await actions.confirmReceipt(receipt());
        if (action === "record" && actions.recordReceipt) result = await actions.recordReceipt(panel.dataset.applyingReceiptId);
        if (result && result.ok === false) throw new Error(result.detail || "This action needs attention. Review the current applying status.");
      } catch (error) {
        feedback.textContent = error.message || "This action could not be completed.";
      } finally {
        control.disabled = false;
      }
    });
  }

  root.JBRoleApplying = Object.freeze({ render: render, bind: bind });
})(typeof window !== "undefined" ? window : globalThis);
