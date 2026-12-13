/* ============================================
   COMMAND CENTER v2 — Discovery Drawer
   Extracted from app.js (discovery-drawer cut).

   Classic-global IIFE under window.JobBoredDiscovery.drawer — NOT an ES module.
   Loaded BEFORE app.js (after apps-script-deploy.js).
   Drawer state, fit-profile prefill, source readiness, company chips,
   AI suggestions, subtabs, event binding, and run button wiring.
   ============================================ */
(() => {
  const output = window.JobBoredLlmOutputBudget || {
    outputBudget: () => undefined,
    shortOutputBudget: () => undefined,
    geminiThinkingConfig: () => undefined,
    outputLimitField: () => ({}),
  };
  const root = window.JobBoredDiscovery || (window.JobBoredDiscovery = {});
  const drawer = root.drawer || (root.drawer = {});

  function host() {
    return drawer.host || {};
  }

  function h(name, ...args) {
    const fn = host()[name];
    return typeof fn === "function" ? fn(...args) : undefined;
  }

  function scrapeSourceHost(url) {
    try {
      return new URL(String(url || "")).hostname.replace(/^www\./i, "");
    } catch (_error) {
      return "";
    }
  }

  function sentence(value) {
    const text = String(value || "").trim();
    if (!text) return "";
    return /[.!?]$/.test(text) ? text : `${text}.`;
  }

  /** Turn the scraper's structured failure into one plain-English status line. */
  function formatScrapeFailure(payload, httpStatus, sourceUrl) {
    const data = payload && typeof payload === "object" ? payload : {};
    const legacyMessage = String(data.error || data.message || "").trim();
    const legacyStatus = legacyMessage.match(/\bHTTP\s+(\d{3})\b/i);
    const upstreamStatus = Number(data.upstreamStatus || (legacyStatus && legacyStatus[1])) || 0;
    const sourceHost = String(data.sourceHost || scrapeSourceHost(sourceUrl)).trim();

    let summary = legacyMessage;
    let detail = String(data.detail || "").trim();
    let nextStep = String(data.nextStep || "").trim();
    // W2SQ-E: the server now answers lower_snake_case codes; the retired
    // UPSTREAM_ERROR still matches older servers and cached payloads.
    if (
      (!data.code ||
        data.code === "upstream_error" ||
        data.code === "UPSTREAM_ERROR") &&
      (upstreamStatus === 401 || upstreamStatus === 403)
    ) {
      summary = "The job site blocked automated access.";
      detail = `${sourceHost || "The job site"} returned HTTP ${upstreamStatus} before JobBored could read the posting.`;
      nextStep =
        "Open one specific job and paste its direct posting URL. You can also continue without scraped context.";
    }
    if (!summary) {
      summary = httpStatus
        ? `JobBored could not scrape this posting (HTTP ${httpStatus}).`
        : "JobBored could not scrape this posting.";
    }
    if (!detail && legacyMessage && legacyMessage !== summary) detail = legacyMessage;
    if (!nextStep) {
      nextStep = "Confirm this is a direct job-posting URL, then try again.";
    }

    const parts = [sentence(summary)];
    if (detail) parts.push(`Why: ${sentence(detail)}`);
    parts.push(`Next: ${sentence(nextStep)}`);

    const technical = [];
    if (sourceHost) technical.push(sourceHost);
    if (upstreamStatus) technical.push(`HTTP ${upstreamStatus}`);
    if (technical.length) parts.push(`Details: ${technical.join(" · ")}.`);
    if (data.fallback && data.fallback.reason) {
      parts.push(`Fallback: ${sentence(data.fallback.reason)}`);
    }
    return parts.join(" ");
  }

  function formatScrapeRequestError(error, sourceUrl, scraperBaseUrl) {
    if (error && error.scrapeFailureMessage) return error.scrapeFailureMessage;
    if (error && error.name === "AbortError") {
      return "The scraper took too long. Why: It did not finish within 45 seconds. Next: Try again, or continue without scraped context.";
    }
    if (error instanceof TypeError) {
      const endpoint = scrapeSourceHost(scraperBaseUrl) || "the local scraper";
      return `JobBored could not reach the local scraper. Why: No response arrived from ${endpoint}. Next: Make sure JobBored is running, then try again.`;
    }
    return formatScrapeFailure(
      { error: String((error && error.message) || error || "") },
      0,
      sourceUrl,
    );
  }

function normalizeSourcePreset(raw) {
  const SOURCE_PRESET_VALUES = Object.freeze([
    "browser_only",
    "ats_only",
    "browser_plus_ats",
  ]);
  const v = raw == null ? "" : String(raw).trim();
  if (SOURCE_PRESET_VALUES.includes(v)) return v;
  return "";
}

/**
 * Sync the source preset radio-group UI in the discovery prefs modal to
 * reflect the given normalized preset value. Highlights the active option.
 * @param {"" | "browser_only" | "ats_only" | "browser_plus_ats"} preset
 */
function syncSourcePresetUi(preset) {
  const VALID_PRESETS = ["browser_only", "ats_only", "browser_plus_ats"];
  const resolved = VALID_PRESETS.includes(preset) ? preset : "browser_plus_ats";
  document.querySelectorAll('input[name="dpSourcePreset"]').forEach((el) => {
    const isActive = el.value === resolved;
    el.checked = isActive;
    const option = el.closest(".dp-source-preset-option");
    if (option) {
      option.classList.toggle("dp-source-preset-option--active", isActive);
    }
  });
}
const discoveryDrawerState = {
  allow: [],
  block: [],
  /** Cached AI strata results so re-applying doesn't re-call the LLM. */
  strata: null,
};

// ────────────────────────────────────────────────────────────────────────────
// Per-run profile-driven preferences. Cleared when the discovery drawer closes.
// Never persisted — edits here do NOT write back to the master Fit Profile.
// The master profile lives at ~/.jobbored/profile.json and is served by
// GET /profile. The drawer treats it as a read-only source for defaults.
// ────────────────────────────────────────────────────────────────────────────
let discoveryRunProfileState = {
  baseProfile: null,      // UserProfile from GET /profile, or null when none
  perRunOverrides: {},    // Only fields the user explicitly edited this session
  fetchedAt: null,
};

/* E4: the JobBored API transport. Attaches the hosted token when
   hosted-api-auth.js is loaded; plain fetch otherwise. */
function apiFetch(url, init) {
  const scope = typeof window !== "undefined" ? window : null;
  const auth = scope && scope.JobBoredHostedApiAuth;
  if (auth && typeof auth.apiFetch === "function") return auth.apiFetch(url, init);
  return fetch(url, init);
}

function profileApiPath(path) {
  const api =
    (typeof window !== "undefined" &&
      (window.JobBoredProfileApi || window.FitProfileForm)) ||
    {};
  if (typeof api.profileUrl === "function") return api.profileUrl(path);
  if (typeof api.getProfileApiBase === "function") {
    return (api.getProfileApiBase() || "") + path;
  }
  const cfg =
    (typeof window !== "undefined" && window.COMMAND_CENTER_CONFIG) || {};
  const raw = String(cfg.jobBoredApiUrl || cfg.jobPostingScrapeUrl || "").trim();
  if (raw) return raw.replace(/\/+$/, "") + path;
  if (
    typeof window !== "undefined" &&
    window.location &&
    window.location.protocol === "file:"
  ) {
    return "http://127.0.0.1:3847" + path;
  }
  return path;
}

/**
 * Load the master Fit Profile from GET /profile. Returns the profile or null.
 * Resilient to the endpoint being unavailable (treats as "no profile" state).
 * Origin is resolved through the canonical API-base helper so a :8080
 * dashboard does not fetch /profile against itself.
 */
async function loadMasterFitProfile() {
  try {
    const resp = await apiFetch(profileApiPath("/profile"), { method: "GET" });
    if (resp && resp.ok) {
      const data = await resp.json().catch(() => null);
      if (data && data.ok && data.profile) {
        discoveryRunProfileState = {
          baseProfile: data.profile,
          perRunOverrides: {},
          fetchedAt: new Date().toISOString(),
        };
        return data.profile;
      }
    }
  } catch (e) {
    console.warn("loadMasterFitProfile failed:", e);
  }
  discoveryRunProfileState = {
    baseProfile: null,
    perRunOverrides: {},
    fetchedAt: new Date().toISOString(),
  };
  return null;
}

/**
 * Returns the effective Fit Profile fields for THIS run only — base values
 * shadowed by any per-run overrides the user made in the drawer. Returns null
 * when no master profile is loaded (legacy free-form mode).
 */
function getEffectiveFitProfileFields() {
  const base = discoveryRunProfileState.baseProfile;
  const ov = discoveryRunProfileState.perRunOverrides;
  if (!base) return null;
  const identity = base.identity || {};
  const hc = base.hardConstraints || {};
  return {
    targetRoles: ov.targetRoles ?? (identity.targetRoles || []),
    targetSeniority: ov.targetSeniority ?? identity.targetSeniority,
    workMode: ov.workMode ?? hc.workMode,
    acceptableLocations:
      ov.acceptableLocations ?? (hc.acceptableLocations || []),
    wants: ov.wants ?? (base.wants || []),
    avoids: ov.avoids ?? (base.avoids || []),
  };
}

/**
 * Record (or clear) a per-run override for a single Fit Profile field.
 * If `value` is the same as the original base value, the override is removed
 * so getEffectiveFitProfileFields() falls through to the base profile.
 */
function setRunOverride(field, value, originalValue) {
  const same =
    Array.isArray(value) && Array.isArray(originalValue)
      ? value.length === originalValue.length &&
        value.every((v, i) => v === originalValue[i])
      : value === originalValue;
  if (same || value === undefined) {
    delete discoveryRunProfileState.perRunOverrides[field];
  } else {
    discoveryRunProfileState.perRunOverrides[field] = value;
  }
  const badge = document.querySelector(
    `[data-run-override-badge="${field}"]`,
  );
  if (badge) {
    badge.classList.toggle(
      "is-modified",
      field in discoveryRunProfileState.perRunOverrides,
    );
  }
}

// Map UserProfile.hardConstraints.workMode → legacy remotePolicy string
function workModeToRemotePolicy(workMode) {
  switch (workMode) {
    case "remote_only":
      return "remote";
    case "hybrid_ok":
      return "hybrid";
    case "onsite_ok":
      return "onsite";
    case "any":
    default:
      return "";
  }
}

// Map legacy remotePolicy string → UserProfile workMode (reverse direction)
function remotePolicyToWorkMode(remotePolicy) {
  const v = String(remotePolicy || "").trim().toLowerCase();
  if (!v) return "any";
  if (/remote/.test(v)) return "remote_only";
  if (/hybrid/.test(v)) return "hybrid_ok";
  if (/on[-\s]?site/.test(v)) return "onsite_ok";
  return "any";
}

// Map TargetSeniority enum → human-readable string for legacy payload field
function targetSeniorityToHuman(seniority) {
  switch (seniority) {
    case "intern":
      return "Intern";
    case "entry":
      return "Entry";
    case "ic_mid":
      return "Mid";
    case "ic_senior":
      return "Senior";
    case "ic_staff":
      return "Staff";
    case "ic_principal":
      return "Principal";
    case "manager":
      return "Manager";
    case "director":
      return "Director";
    case "head":
      return "Head";
    case "vp":
      return "VP";
    case "c_level":
      return "C-level";
    case "any":
    default:
      return "";
  }
}

// UX01 FD-26: the drawer's work-mode and seniority selects. Values are the
// strings the discovery payload already carries ("remote", "Senior", …).
const REMOTE_CHOICES = [
  { value: "", label: "Any" },
  { value: "remote", label: "Remote only" },
  { value: "hybrid", label: "Hybrid" },
  { value: "onsite", label: "On-site" },
];
const SENIORITY_CHOICES = [
  { value: "", label: "Any", enum: "any" },
  { value: "Intern", label: "Intern", enum: "intern" },
  { value: "Entry", label: "Entry", enum: "entry" },
  { value: "Mid", label: "Mid", enum: "ic_mid" },
  { value: "Senior", label: "Senior", enum: "ic_senior" },
  { value: "Staff", label: "Staff", enum: "ic_staff" },
  { value: "Principal", label: "Principal", enum: "ic_principal" },
  { value: "Manager", label: "Manager", enum: "manager" },
  { value: "Director", label: "Director", enum: "director" },
  { value: "Head", label: "Head", enum: "head" },
  { value: "VP", label: "VP", enum: "vp" },
  { value: "C-level", label: "C-level", enum: "c_level" },
];

/** Free-text or enum work mode → a REMOTE_CHOICES value ("" when unknown). */
function normalizeRemoteChoice(raw) {
  const v = String(raw || "").trim().toLowerCase();
  if (!v) return "";
  if (v === "remote_only" || /remote/.test(v)) return "remote";
  if (v === "hybrid_ok" || /hybrid/.test(v)) return "hybrid";
  if (v === "onsite_ok" || /on[-\s_]?site|in[-\s]?office/.test(v)) return "onsite";
  return "";
}

/** Free-text label or profile enum → a SENIORITY_CHOICES value. */
function normalizeSeniorityChoice(raw) {
  const v = String(raw || "").trim().toLowerCase();
  if (!v) return "";
  const hit = SENIORITY_CHOICES.find(
    (c) => c.value.toLowerCase() === v || c.enum === v || c.label.toLowerCase() === v,
  );
  return hit ? hit.value : "";
}

/** A seniority select value → the UserProfile.targetSeniority enum. */
function humanToTargetSeniority(label) {
  const v = String(label || "").trim().toLowerCase();
  if (!v) return undefined;
  const hit = SENIORITY_CHOICES.find(
    (c) => c.value.toLowerCase() === v || c.enum === v,
  );
  return hit && hit.enum !== "any" ? hit.enum : undefined;
}

/**
 * Put `raw` into a <select>. A value that is neither empty nor one of the
 * choices (a legacy "senior, staff" list, say) keeps its own option so the
 * drawer never silently drops what the user saved.
 */
function setChoiceValue(id, raw, normalize) {
  const el = document.getElementById(id);
  if (!el) return;
  const text = String(raw || "").trim();
  const value = normalize(text);
  if (el.tagName !== "SELECT" || value || !text) {
    el.value = value || (el.tagName === "SELECT" ? "" : text);
    return;
  }
  const isAny = /^any$/i.test(text);
  if (isAny) {
    el.value = "";
    return;
  }
  let custom = el.querySelector("option[data-dp-custom]");
  if (!custom) {
    custom = document.createElement("option");
    custom.setAttribute("data-dp-custom", "");
    el.appendChild(custom);
  }
  custom.value = text;
  custom.textContent = text;
  el.value = text;
}

/** Merge comma lists case-insensitively, keeping the first spelling. */
function mergeKeywordList(existing, extra) {
  const out = [];
  const seen = new Set();
  const add = (value) => {
    const t = String(value || "").trim();
    if (!t) return;
    const key = t.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(t);
  };
  String(existing || "").split(",").forEach(add);
  (Array.isArray(extra) ? extra : String(extra || "").split(",")).forEach(add);
  return out.join(", ");
}

/**
 * One plain line naming what the search will use:
 * "Senior Product Designer, Design Engineer · Remote only · Senior · Austin".
 * Empty when there are no roles (the fields show instead).
 */
function buildSearchProfileSummary(fields) {
  const f = fields || {};
  const roles = String(f.targetRoles || "").trim();
  if (!roles) return "";
  const parts = [roles];
  const remote = REMOTE_CHOICES.find(
    (c) => c.value && c.value === normalizeRemoteChoice(f.remotePolicy),
  );
  if (remote) parts.push(remote.label);
  const seniority =
    normalizeSeniorityChoice(f.seniority) ||
    (/^any$/i.test(String(f.seniority || "").trim())
      ? ""
      : String(f.seniority || "").trim());
  if (seniority) parts.push(seniority);
  const locations = String(f.locations || "").trim();
  if (locations) parts.push(locations);
  return parts.join(" · ");
}

function hasProfileRoles(profile) {
  if (!profile || typeof profile !== "object") return false;
  const identity = profile.identity || {};
  if (Array.isArray(identity.targetRoles) && identity.targetRoles.some((r) => String(r || "").trim())) {
    return true;
  }
  const roles = profile.targetRoles;
  if (Array.isArray(roles)) return roles.some((r) => String(r || "").trim());
  return !!String(roles || "").trim();
}

/**
 * UX01 FD-08: the banner is for someone with no search profile anywhere.
 * `masterProfile` is GET /profile (null when the :3847 API is silent);
 * `localProfile` is what onboarding saved through getDiscoveryProfile().
 */
function shouldShowFitProfileBanner(masterProfile, localProfile) {
  if (masterProfile) return false;
  return !hasProfileRoles(localProfile);
}

/** The banner's call to action: the one-flow fit step, not a second wizard. */
function openFitProfileSetup() {
  const flow = window.JobBoredOneFlow;
  if (flow && typeof flow.open === "function") {
    closeDiscoveryDrawer();
    Promise.resolve(flow.open("fit")).catch((err) => {
      console.warn("[JobBored] open fit step:", err);
    });
    return;
  }
  h("showToast", "Finish setup to add your roles, then search again.", "info");
}

/**
 * Render the empty-state banner, shown only when neither GET /profile nor
 * the onboarding-saved discovery profile has roles (FD-08). It never hides
 * the search fields: a user with no profile types their roles right here.
 */
function renderFitProfileEmptyState(masterProfile, localProfile) {
  const drawer = discoveryDrawerEl();
  if (!drawer) return;
  const body = drawer.querySelector(".discovery-drawer__body");
  if (!body) return;
  let banner = body.querySelector(".fit-profile-empty-banner");
  body
    .querySelectorAll("[data-fit-profile-input]")
    .forEach((el) => (el.hidden = false));
  if (!masterProfile) {
    // Reset-to-profile rows from an earlier open have no profile to reset to.
    body.querySelectorAll("[data-run-override-row]").forEach((el) => el.remove());
  }
  if (!shouldShowFitProfileBanner(masterProfile, localProfile)) {
    if (banner) banner.remove();
    return;
  }
  if (!banner) {
    banner = document.createElement("div");
    banner.className = "fit-profile-empty-banner";
    banner.setAttribute("role", "status");
    const text = document.createElement("span");
    text.className = "fit-profile-empty-banner__text";
    text.textContent =
      "Add the roles you want so JobBored can search and score for you.";
    const cta = document.createElement("button");
    cta.type = "button";
    cta.className = "fit-profile-empty-banner__cta btn-modal-secondary";
    cta.textContent = "Add your roles";
    cta.addEventListener("click", openFitProfileSetup);
    banner.appendChild(text);
    banner.appendChild(cta);
    body.insertBefore(banner, body.firstChild);
  }
}

function readProfileFieldValues() {
  const val = (id) => {
    const el = document.getElementById(id);
    return el ? el.value : "";
  };
  return {
    targetRoles: val("dpTargetRoles"),
    locations: val("dpLocations"),
    remotePolicy: val("dpRemotePolicy"),
    seniority: val("dpSeniority"),
  };
}

/**
 * UX01 FD-26: show what onboarding captured as one line with "Edit for this
 * run", instead of re-asking every field. `expand` opens the fields.
 */
function syncProfileSummary(opts) {
  const o = opts || {};
  const summary = document.getElementById("dpProfileSummary");
  const fields = document.getElementById("dpProfileFields");
  const text = document.getElementById("dpProfileSummaryText");
  const edit = document.getElementById("dpProfileEditBtn");
  if (!summary || !fields) return false;
  const line = buildSearchProfileSummary(readProfileFieldValues());
  const collapsed = !!line && !o.expand;
  if (text) text.textContent = line;
  summary.hidden = !collapsed;
  fields.hidden = collapsed;
  if (edit) edit.setAttribute("aria-expanded", collapsed ? "false" : "true");
  return collapsed;
}

function expandProfileFields() {
  syncProfileSummary({ expand: true });
  const first = document.getElementById("dpTargetRoles");
  if (first && typeof first.focus === "function") first.focus();
}

/**
 * Pre-fill the existing drawer inputs from the master Fit Profile. Also
 * attaches "Reset to profile" affordances + modified-badge holders so the
 * user can see which fields they edited this run.
 */
function prefillDrawerFromFitProfile(profile) {
  if (!profile) return;
  const identity = profile.identity || {};
  const hc = profile.hardConstraints || {};

  const setText = (id, value) => {
    const el = document.getElementById(id);
    if (el) el.value = value || "";
  };

  setText("dpTargetRoles", (identity.targetRoles || []).join(", "));
  setText("dpLocations", (hc.acceptableLocations || []).join(", "));
  setChoiceValue("dpRemotePolicy", workModeToRemotePolicy(hc.workMode), normalizeRemoteChoice);
  setChoiceValue(
    "dpSeniority",
    targetSeniorityToHuman(identity.targetSeniority),
    normalizeSeniorityChoice,
  );
  // FD-26: what the user said to avoid lands in "Keywords to exclude".
  const exclude = document.getElementById("dpKeywordsExclude");
  if (exclude) {
    exclude.value = mergeKeywordList(
      exclude.value,
      (Array.isArray(profile.avoids) ? profile.avoids : []).concat(
        Array.isArray(hc.skipTitles) ? hc.skipTitles : [],
      ),
    );
  }

  attachRunOverrideAffordance("dpTargetRoles", "targetRoles", () =>
    (identity.targetRoles || []).join(", "),
  );
  attachRunOverrideAffordance("dpLocations", "acceptableLocations", () =>
    (hc.acceptableLocations || []).join(", "),
  );
  attachRunOverrideAffordance("dpRemotePolicy", "workMode", () =>
    workModeToRemotePolicy(hc.workMode),
  );
  attachRunOverrideAffordance("dpSeniority", "targetSeniority", () =>
    targetSeniorityToHuman(identity.targetSeniority),
  );

  // Wire change handlers that translate UI strings → UserProfile shapes.
  bindOverrideChange("dpTargetRoles", (val) => {
    const arr = String(val || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    setRunOverride("targetRoles", arr, identity.targetRoles || []);
  });
  bindOverrideChange("dpLocations", (val) => {
    const arr = String(val || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    setRunOverride(
      "acceptableLocations",
      arr,
      hc.acceptableLocations || [],
    );
  });
  bindOverrideChange("dpRemotePolicy", (val) => {
    const mode = remotePolicyToWorkMode(val);
    setRunOverride("workMode", mode, hc.workMode);
  });
  bindOverrideChange("dpSeniority", (val) => {
    // FD-26: a select, so every choice maps onto the profile enum.
    const next = humanToTargetSeniority(val) || "any";
    setRunOverride("targetSeniority", next, identity.targetSeniority || "any");
  });
}

/**
 * Inserts a tiny "↻ Reset to profile" link + modified badge after the input
 * with id `inputId`. Idempotent — replaces any prior affordance.
 */
function attachRunOverrideAffordance(inputId, field, getBaseValue) {
  const input = document.getElementById(inputId);
  if (!input) return;
  input.setAttribute("data-fit-profile-input", field);

  // Remove any prior affordance row so re-opening the drawer doesn't stack.
  const prior = input.parentElement
    ? input.parentElement.querySelector(
        `[data-run-override-row="${field}"]`,
      )
    : null;
  if (prior) prior.remove();

  const row = document.createElement("div");
  row.className = "fit-profile-run-override-row";
  row.setAttribute("data-run-override-row", field);

  const badge = document.createElement("span");
  badge.className = "fit-profile-run-override-badge";
  badge.setAttribute("data-run-override-badge", field);
  badge.textContent = "modified for this run";
  row.appendChild(badge);

  const reset = document.createElement("button");
  reset.type = "button";
  reset.className = "fit-profile-run-override-reset";
  reset.textContent = "↻ Reset to profile";
  reset.addEventListener("click", () => {
    const baseValue = getBaseValue();
    input.value = baseValue;
    setRunOverride(field, undefined, baseValue);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  row.appendChild(reset);

  input.insertAdjacentElement("afterend", row);
}

/**
 * Bind an input/change handler that pipes the input's current value into
 * `handler`. Removes any prior handler we installed (tracked via dataset).
 */
function bindOverrideChange(inputId, handler) {
  const input = document.getElementById(inputId);
  if (!input) return;
  if (input.__fpOverrideHandler) {
    input.removeEventListener("input", input.__fpOverrideHandler);
  }
  const fn = () => handler(input.value);
  if (input.__fpOverrideHandler) {
    input.removeEventListener("change", input.__fpOverrideHandler);
  }
  input.__fpOverrideHandler = fn;
  input.addEventListener("input", fn);
  input.addEventListener("change", fn);
}

/**
 * Render the collapsible "Tuning from your Fit Profile" section that exposes
 * wants/avoids editing for this run only. Idempotent.
 */
function renderTuningFromProfile(profile) {
  const drawer = discoveryDrawerEl();
  if (!drawer) return;
  const body = drawer.querySelector(".discovery-drawer__body");
  if (!body) return;

  let section = body.querySelector(".fit-profile-tuning-section");
  if (!profile) {
    if (section) section.remove();
    return;
  }
  if (!section) {
    section = document.createElement("details");
    section.className = "fit-profile-tuning-section";
    section.setAttribute("data-fit-profile-input", "tuning");
    section.innerHTML = `
      <summary>Tuning from your Fit Profile</summary>
      <p class="fit-profile-tuning-section__lede">
        Edits here apply to this run only. Your master Fit Profile is unchanged.
      </p>
      <label class="field-label" for="dpRunWants">Wants (one per line)</label>
      <textarea id="dpRunWants" class="modal-input modal-textarea" rows="4"></textarea>
      <div class="fit-profile-run-override-row" data-run-override-row="wants">
        <span class="fit-profile-run-override-badge" data-run-override-badge="wants">modified for this run</span>
        <button type="button" class="fit-profile-run-override-reset" data-reset="wants">↻ Reset to profile</button>
      </div>
      <label class="field-label" for="dpRunAvoids">Avoids (one per line)</label>
      <textarea id="dpRunAvoids" class="modal-input modal-textarea" rows="4"></textarea>
      <div class="fit-profile-run-override-row" data-run-override-row="avoids">
        <span class="fit-profile-run-override-badge" data-run-override-badge="avoids">modified for this run</span>
        <button type="button" class="fit-profile-run-override-reset" data-reset="avoids">↻ Reset to profile</button>
      </div>
    `;
    body.appendChild(section);
  }

  const baseWants = Array.isArray(profile.wants) ? profile.wants : [];
  const baseAvoids = Array.isArray(profile.avoids) ? profile.avoids : [];

  const wantsEl = section.querySelector("#dpRunWants");
  const avoidsEl = section.querySelector("#dpRunAvoids");
  if (wantsEl) wantsEl.value = baseWants.join("\n");
  if (avoidsEl) avoidsEl.value = baseAvoids.join("\n");

  const linesOf = (v) =>
    String(v || "")
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);

  if (wantsEl) {
    bindOverrideChange("dpRunWants", (val) =>
      setRunOverride("wants", linesOf(val), baseWants),
    );
  }
  if (avoidsEl) {
    bindOverrideChange("dpRunAvoids", (val) =>
      setRunOverride("avoids", linesOf(val), baseAvoids),
    );
  }

  section
    .querySelectorAll(".fit-profile-run-override-reset")
    .forEach((btn) => {
      const field = btn.getAttribute("data-reset");
      btn.onclick = () => {
        if (field === "wants" && wantsEl) {
          wantsEl.value = baseWants.join("\n");
          setRunOverride("wants", undefined, baseWants);
        } else if (field === "avoids" && avoidsEl) {
          avoidsEl.value = baseAvoids.join("\n");
          setRunOverride("avoids", undefined, baseAvoids);
        }
      };
    });
}

function discoveryDrawerEl() {
  return document.getElementById("discoveryDrawer");
}

function isDiscoveryDrawerOpen() {
  const d = discoveryDrawerEl();
  return !!d && d.style.display === "flex";
}

function sanitizeCompanyEntries(arr) {
  if (!Array.isArray(arr)) return [];
  const seen = new Set();
  const out = [];
  for (const v of arr) {
    if (typeof v !== "string") continue;
    const t = v.trim();
    if (!t) continue;
    const key = t.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t);
    if (out.length >= 50) break;
  }
  return out;
}

function renderCompanyChips(listKind) {
  const containerId =
    listKind === "block" ? "dpCompanyBlocklistChips" : "dpCompanyAllowlistChips";
  const emptyId =
    listKind === "block" ? "dpCompanyBlocklistEmpty" : "dpCompanyAllowlistEmpty";
  const container = document.getElementById(containerId);
  const empty = document.getElementById(emptyId);
  if (!container) return;
  const items = discoveryDrawerState[listKind] || [];
  // Remove all chips except the empty placeholder
  Array.from(container.querySelectorAll(".dp-chip")).forEach((el) =>
    el.remove(),
  );
  if (items.length === 0) {
    if (empty) empty.hidden = false;
    return;
  }
  if (empty) empty.hidden = true;
  for (const name of items) {
    const chip = document.createElement("span");
    chip.className = "dp-chip";
    chip.dataset.list = listKind;
    const label = document.createElement("span");
    label.className = "dp-chip__label";
    label.textContent = name;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "dp-chip__remove";
    remove.setAttribute("aria-label", `Remove ${name}`);
    remove.dataset.action = "remove-chip";
    remove.dataset.list = listKind;
    remove.dataset.value = name;
    remove.textContent = "×";
    chip.appendChild(label);
    chip.appendChild(remove);
    container.appendChild(chip);
  }
}

function addCompanyChip(listKind, value) {
  const t = String(value || "").trim();
  if (!t) return;
  const list = discoveryDrawerState[listKind];
  if (!Array.isArray(list)) return;
  const key = t.toLowerCase();
  if (list.some((x) => x.toLowerCase() === key)) return;
  list.push(t);
  if (list.length > 50) list.length = 50;
  renderCompanyChips(listKind);
}

function removeCompanyChip(listKind, value) {
  const t = String(value || "").trim().toLowerCase();
  const list = discoveryDrawerState[listKind];
  if (!Array.isArray(list)) return;
  const idx = list.findIndex((x) => x.toLowerCase() === t);
  if (idx >= 0) list.splice(idx, 1);
  renderCompanyChips(listKind);
}

function setDiscoveryReadinessChip(state, label) {
  const chip = document.getElementById("discoveryDrawerReadiness");
  if (!chip) return;
  chip.dataset.state = state || "unknown";
  chip.textContent = label || "";
}

/**
 * UX01 C8 (FD-04): with no search set up, the drawer used to let a
 * stranger fill every field and press a green Run discovery — and only
 * then show an 8-step wizard. The footer now says what the click costs
 * ("Set up (~3 min)") and offers adding a job from a link instead.
 */
const DRAWER_SETUP_REASONS = new Set([
  "not_configured",
  "setup_incomplete",
  "webhook_cleared",
]);
const DRAWER_RUN_LABEL = "Run discovery";
const DRAWER_SETUP_LABEL = "Set up (~3 min)";

function drawerNeedsSetup(classified) {
  return !!(classified && DRAWER_SETUP_REASONS.has(classified.reason));
}

function syncDiscoveryDrawerFooter(classified) {
  const needsSetup = drawerNeedsSetup(classified);
  const btn = document.getElementById("discoveryPrefsRun");
  if (btn) {
    btn.dataset.mode = needsSetup ? "setup" : "run";
    btn.textContent = needsSetup ? DRAWER_SETUP_LABEL : DRAWER_RUN_LABEL;
  }
  const hint = document.getElementById("discoveryDrawerSetupHint");
  if (hint) hint.hidden = !needsSetup;
}

function openSetupFromDrawer() {
  const viaHost = host().openDiscoverySetupWizard;
  const wizard = window.JobBoredDiscoveryWizard;
  const viaUi = wizard && wizard.ui && wizard.ui.openSetupWizard;
  const open = typeof viaHost === "function" ? viaHost : viaUi;
  if (typeof open === "function") open({ entryPoint: "discovery_drawer" });
}

function openAddJobInstead() {
  closeDiscoveryDrawer();
  const ingest = window.JobBoredIngest;
  if (ingest && typeof ingest.openManual === "function") {
    ingest.openManual({ source: "discovery_drawer" });
    return;
  }
  const legacy = window.JobBored;
  if (legacy && typeof legacy.openIngestManualFallback === "function") {
    legacy.openIngestManualFallback("", {});
  }
}

function refreshDiscoveryDrawerStatusChip() {
  try {
    const snap = h("getDiscoveryReadinessSnapshot", ) || {};
    const currentWebhook = String(h("getDiscoveryWebhookUrl", ) || "").trim();
    const engineApi = window.JobBoredDiscovery.engineState;
    const truthApi = window.JobBoredDiscoveryReadinessTruth;
    const savedEngineState = engineApi.getSavedDiscoveryEngineStateForUrl(
      currentWebhook || snap.savedWebhookUrl,
    );
    const effectiveEngineState = engineApi.getEffectiveDiscoveryEngineStatus(
      currentWebhook,
    );
    const classified = truthApi.classifyDiscoveryReadiness(
      {
        ...snap,
        savedWebhookUrl: currentWebhook,
        previousSavedWebhookUrl:
          !currentWebhook && snap.savedWebhookUrl ? snap.savedWebhookUrl : "",
      },
      { ...savedEngineState, state: effectiveEngineState.state },
      savedEngineState && savedEngineState.lastCheckedAt,
    );
    setDiscoveryReadinessChip(classified.level, classified.label);
    syncDiscoveryDrawerFooter(classified);
  } catch (_) {
    setDiscoveryReadinessChip("unknown", "Checking setup…");
  }
}

function getLocalDiscoveryWorkerHealthUrlForSources() {
  if (!h("isLocalDashboardOrigin", )) return "";
  const snap = h("getDiscoveryReadinessSnapshot", );
  const transport = h("getDiscoveryTransportSetupState", );
  const savedWebhookUrl = h("getDiscoveryWebhookUrl", );
  const localWebhookUrl =
    transport.localWebhookUrl ||
    (snap && snap.localWebhookUrl) ||
    (h("isLocalWebhookCandidateUrl", savedWebhookUrl) ? savedWebhookUrl : "");
  return h("getDiscoveryLocalWebhookHealthUrl", localWebhookUrl);
}

/** page-leaving.js: resolves false when this page is going away. */
function pageStillHere() {
  const leaving = window.JobBoredPageLeaving;
  return leaving && typeof leaving.stillHere === "function"
    ? leaving.stillHere()
    : Promise.resolve(true);
}

async function fetchLocalDiscoveryWorkerSourceReadiness() {
  // Source readiness reflects THIS machine's local worker. When the configured
  // run target is a remote endpoint (e.g. a Tailscale *.ts.net worker), the
  // local worker's grounded-web / SerpApi readiness is irrelevant to the run —
  // probing it produces a false "missing Gemini API key" warning even though
  // the remote worker that runs the job has the key. Skip it for remote targets.
  const runTarget = h("getDiscoveryWebhookUrl") || "";
  if (runTarget) {
    let remoteHost = false;
    try {
      const host = new URL(runTarget).hostname;
      remoteHost = !(
        host === "127.0.0.1" ||
        host === "localhost" ||
        host === "[::1]" ||
        host === "::1"
      );
    } catch (_) {}
    if (remoteHost) return null;
  }
  if (h("isLocalDashboardOrigin", )) {
    await h("hydrateDiscoveryTransportSetupFromLocalBootstrap", );
    // A reload cancels the bootstrap read and hydrate swallows it; a leaving
    // page does not go on to probe the worker (page-leaving.js).
    if (!(await pageStillHere())) return null;
  }
  const healthUrl = getLocalDiscoveryWorkerHealthUrlForSources();
  if (!healthUrl) return null;
  try {
    const response = await fetch(healthUrl, {
      method: "GET",
      mode: "cors",
      cache: "no-store",
    });
    if (!response.ok) return null;
    const payload = await response.json().catch(() => null);
    return payload && payload.readiness && typeof payload.readiness === "object"
      ? payload.readiness
      : null;
  } catch (_) {
    return null;
  }
}

function getDiscoverySourceReadinessIssues(readiness) {
  if (!readiness || typeof readiness !== "object") {
    return { required: [], optional: [] };
  }
  const required = [];
  const optional = [];
  // groundedWeb is the OPTIONAL Gemini Google Search upgrade — never required
  // config. Bundling it with required gaps would wrongly signal that OpenRouter
  // users are "missing" Gemini, so it goes in `optional`, surfaced separately.
  const groundedWeb = readiness.groundedWeb;
  if (
    groundedWeb &&
    groundedWeb.enabled &&
    groundedWeb.ready === false
  ) {
    optional.push("Gemini Google Search");
  }
  // SerpApi is a genuine required-config gap for the Google Jobs source.
  const serpApi = readiness.serpApiGoogleJobs;
  if (
    serpApi &&
    serpApi.enabled &&
    (serpApi.configured === false || serpApi.ready === false)
  ) {
    required.push("SerpApi key");
  }
  return { required, optional };
}

function renderDiscoveryDrawerSourceReadiness(issues) {
  const notice = document.getElementById("discoveryDrawerLastRun");
  if (!notice) return;
  const required = (issues && issues.required) || [];
  const optional = (issues && issues.optional) || [];
  if (!required.length && !optional.length) {
    notice.hidden = true;
    notice.textContent = "";
    return;
  }
  const parts = [];
  if (required.length) {
    parts.push(`Missing source config: ${required.join(", ")}.`);
  }
  if (optional.length) {
    parts.push(
      `Optional: add a Gemini key to enable ${optional.join(", ")} grounding.`,
    );
  }
  parts.push("Discovery can still run with fewer sources.");
  // Only a genuine required gap flags the chip as "Source config missing"; an
  // optional Gemini upgrade alone must not look like a required-setup problem.
  if (required.length) {
    setDiscoveryReadinessChip("partial", "Source config missing");
  }
  notice.hidden = false;
  notice.textContent = parts.join(" ");
}

async function refreshDiscoveryDrawerSourceReadiness() {
  const readiness = await fetchLocalDiscoveryWorkerSourceReadiness();
  if (!readiness) return { required: [], optional: [] };
  const issues = getDiscoverySourceReadinessIssues(readiness);
  renderDiscoveryDrawerSourceReadiness(issues);
  return issues;
}

async function warnDiscoverySourceReadinessBeforeRun() {
  const readiness = await fetchLocalDiscoveryWorkerSourceReadiness();
  if (!readiness) return { required: [], optional: [] };
  const issues = getDiscoverySourceReadinessIssues(readiness);
  // Only warn about genuine required gaps (e.g. SerpApi). The optional Gemini
  // Google Search upgrade is covered by the drawer hint and must not nag here.
  if (issues.required.length) {
    h("showToast",
      `Discovery is missing ${issues.required.join(", ")}. This run will continue with fewer sources.`,
      "warning",
      true,
    );
  }
  return issues;
}

function openDiscoveryDrawer() {
  const drawer = discoveryDrawerEl();
  if (!drawer) return;
  // UX01 C10: the capture button's href is per-install; set it on open.
  const capture = window.JobBoredCapture;
  if (capture && typeof capture.installBookmarkletLinks === "function") {
    try {
      capture.installBookmarkletLinks();
    } catch (err) {
      console.warn("[JobBored] capture bookmarklet link:", err);
    }
  }
  const opener = document.activeElement;
  const UC = window.CommandCenterUserContent;
  const fieldMap = {
    targetRoles: "dpTargetRoles",
    locations: "dpLocations",
    remotePolicy: "dpRemotePolicy",
    seniority: "dpSeniority",
    keywordsInclude: "dpKeywordsInclude",
    keywordsExclude: "dpKeywordsExclude",
    maxLeadsPerRun: "dpMaxLeads",
  };
  const prefilled =
    UC && typeof UC.getDiscoveryProfile === "function"
      ? Promise.resolve(UC.getDiscoveryProfile()).catch((err) => {
          console.warn("[JobBored] discovery profile preload:", err);
          return {};
        })
      : Promise.resolve({});
  prefilled.then(async (p) => {
    Object.entries(fieldMap).forEach(([key, id]) => {
      if (key === "remotePolicy") {
        setChoiceValue(id, p && p[key], normalizeRemoteChoice);
        return;
      }
      if (key === "seniority") {
        setChoiceValue(id, p && p[key], normalizeSeniorityChoice);
        return;
      }
      const el = document.getElementById(id);
      if (el) el.value = (p && p[key]) || "";
    });
    const gwEl = document.getElementById("dpGroundedWeb");
    if (gwEl) gwEl.checked = !p || p.groundedWebEnabled !== false;
    const preset = normalizeSourcePreset(
      p && p.sourcePreset ? p.sourcePreset : "",
    );
    syncSourcePresetUi(preset || "browser_plus_ats");
    discoveryDrawerState.allow = sanitizeCompanyEntries(
      p && Array.isArray(p.companyAllowlist) ? p.companyAllowlist : [],
    );
    discoveryDrawerState.block = sanitizeCompanyEntries(
      p && Array.isArray(p.companyBlocklist) ? p.companyBlocklist : [],
    );
    renderCompanyChips("allow");
    renderCompanyChips("block");
    refreshDiscoveryDrawerStatusChip();
    void refreshDiscoveryDrawerSourceReadiness();
    drawer.hidden = false;
    drawer.style.display = "flex";
    document.body.classList.add("detail-open");
    syncDiscoveryDrawerLiveRun();

    // Load the master Fit Profile and overlay it on the drawer. When present,
    // its fields become the source of truth and the legacy IndexedDB values
    // above are visually overwritten. When absent, an empty-state banner is
    // shown so the user can complete onboarding.
    try {
      const masterProfile = await loadMasterFitProfile();
      renderFitProfileEmptyState(masterProfile, p);
      if (masterProfile) {
        prefillDrawerFromFitProfile(masterProfile);
        renderTuningFromProfile(masterProfile);
      } else {
        renderTuningFromProfile(null);
      }
    } catch (e) {
      console.warn("[JobBored] Fit Profile overlay failed:", e);
    }
    // Surface AI provider availability when opening the drawer.
    checkDiscoveryAiAvailability();
    const collapsed = syncProfileSummary();
    const first = document.getElementById(
      collapsed ? "dpProfileEditBtn" : "dpTargetRoles",
    );
    const a11y = window.JobBoredA11y;
    if (a11y && a11y.drawer && typeof a11y.drawer.open === "function") {
      drawer._jobBoredA11yHandle = a11y.drawer.open(drawer, {
        opener,
        initialFocus: first,
        label: "Discovery search",
      });
    } else if (first) {
      first.focus();
    }
    // First-run coach: auto-fires once per browser, gated by localStorage.
    try {
      const coach = window.JobBoredDiscoveryCoach;
      if (coach && typeof coach.start === "function") {
        coach.start({ force: false });
      }
    } catch (err) {
      console.warn("[JobBored] discovery coach start:", err);
    }
  });
}

/**
 * D7 (and D5/D6): what the live run card offers. A run the worker is still
 * running can be cancelled; a run the browser can no longer watch can be
 * dismissed.
 */
let drawerCancellingRunId = "";

const LIVE_RUN_ACTION_HTML = {
  cancel:
    '<button type="button" class="btn-modal-secondary" data-discovery-run-action="cancel">Cancel run</button>',
  cancelling:
    '<button type="button" class="btn-modal-secondary" disabled aria-busy="true">Cancelling…</button>',
  dismiss:
    '<button type="button" class="btn-modal-secondary" data-discovery-run-action="dismiss">Dismiss</button>',
};

function liveRunActionKey(rt) {
  const tracker = rt && rt.discoveryRunTracker;
  if (!tracker || typeof tracker.getState !== "function") return "";
  if (typeof tracker.isSettled === "function" && tracker.isSettled()) return "dismiss";
  const state = tracker.getState() || {};
  const running =
    !!state.runId &&
    !!state.statusPath &&
    ["pending", "running", "polling_error"].includes(state.status);
  if (!running) return "";
  return drawerCancellingRunId === state.runId ? "cancelling" : "cancel";
}

function handleLiveRunActionClick(target) {
  const button =
    typeof target.closest === "function" ? target.closest("[data-discovery-run-action]") : null;
  if (!button) return false;
  void runLiveRunAction(button.getAttribute("data-discovery-run-action"));
  return true;
}

async function runLiveRunAction(action) {
  const discovery = window.JobBoredDiscovery || {};
  const statusApi = discovery.status;
  const tracker = discovery.runTracker && discovery.runTracker.discoveryRunTracker;
  if (!statusApi || !tracker) return;
  if (action === "dismiss") {
    statusApi.dismissDiscoveryRun();
  } else if (action === "cancel") {
    const runId = String(tracker.getState().runId || "");
    if (!runId || drawerCancellingRunId) return;
    drawerCancellingRunId = runId;
    syncDiscoveryDrawerLiveRun();
    try {
      await statusApi.cancelDiscoveryRun(runId);
    } finally {
      drawerCancellingRunId = "";
    }
  }
  syncDiscoveryDrawerLiveRun();
}

/**
 * UXD-FE: reopening the drawer mid-run shows that run above the form, so the
 * button that started it never leads to a page that forgets it. Renders the
 * tracker's shared view (discovery-run-tracker.js); ticks once a second only
 * while the drawer is open and a run is live.
 */
let discoveryDrawerLiveTick = null;

function syncDiscoveryDrawerLiveRun() {
  const drawerEl = discoveryDrawerEl();
  // Never let a progress repaint break opening or closing the drawer.
  if (!drawerEl || typeof drawerEl.querySelector !== "function") return;
  const rt = window.JobBoredDiscovery && window.JobBoredDiscovery.runTracker;
  const canRender =
    rt &&
    typeof rt.deriveLiveRunView === "function" &&
    rt.discoveryRunTracker &&
    typeof rt.discoveryRunTracker.getState === "function";
  const runState = canRender ? rt.discoveryRunTracker.getState() || {} : null;
  // Run privacy: only the run's owner, on its Sheet, sees its live card.
  const view =
    canRender && typeof rt.canPresentRun === "function" && rt.canPresentRun(runState)
      ? rt.deriveLiveRunView(runState, Date.now())
      : null;
  const live = !!view && view.mode !== "hidden";
  let mount = drawerEl.querySelector("[data-discovery-live-run]");
  if (!live) {
    if (mount) {
      mount.hidden = true;
      mount.innerHTML = "";
    }
  } else {
    if (!mount) {
      const head = drawerEl.querySelector(".discovery-drawer__head");
      if (!head) return;
      mount = document.createElement("section");
      mount.className = "dp-live-run";
      mount.setAttribute("data-discovery-live-run", "");
      mount.setAttribute("aria-label", "Discovery run in progress");
      head.insertAdjacentElement("afterend", mount);
    }
    mount.hidden = false;
    // Markup comes from renderLiveRunProgressHtml, which escapes every
    // worker-supplied string. D7: the Cancel/Dismiss button sits beside it;
    // the one-second repaint swaps only the progress, so the button (and
    // its focus) survives until the action itself changes.
    const progressHtml = rt.renderLiveRunProgressHtml(view, { variant: "card" });
    const actionKey = liveRunActionKey(rt);
    const body =
      typeof mount.querySelector === "function"
        ? mount.querySelector("[data-live-run-body]")
        : null;
    if (body && mount.getAttribute("data-live-run-actions") === actionKey) {
      body.innerHTML = progressHtml;
    } else {
      mount.setAttribute("data-live-run-actions", actionKey);
      mount.innerHTML =
        "<div data-live-run-body>" +
        progressHtml +
        "</div>" +
        (actionKey
          ? '<div class="dp-live-run__actions">' + LIVE_RUN_ACTION_HTML[actionKey] + "</div>"
          : "");
    }
  }
  const wantTick = live && isDiscoveryDrawerOpen();
  if (wantTick && !discoveryDrawerLiveTick) {
    discoveryDrawerLiveTick = setInterval(syncDiscoveryDrawerLiveRun, 1000);
  } else if (!wantTick && discoveryDrawerLiveTick) {
    clearInterval(discoveryDrawerLiveTick);
    discoveryDrawerLiveTick = null;
  }
}

function closeDiscoveryDrawer() {
  const drawer = discoveryDrawerEl();
  if (!drawer) return;
  const a11yHandle = drawer._jobBoredA11yHandle;
  delete drawer._jobBoredA11yHandle;
  drawer.style.display = "none";
  drawer.hidden = true;
  syncDiscoveryDrawerLiveRun();
  if (a11yHandle && typeof a11yHandle.close === "function") {
    a11yHandle.close("programmatic");
  } else {
    document.body.classList.remove("detail-open");
  }
  // Per-run profile state dies with the drawer. This is the no-write-back
  // rule — anything the user edited this run does NOT persist.
  discoveryRunProfileState = {
    baseProfile: null,
    perRunOverrides: {},
    fetchedAt: null,
  };
}

function checkDiscoveryAiAvailability() {
  const hint = document.getElementById("dpAiHint");
  const suggestBtn = document.getElementById("dpSuggestBtn");
  const Insights = window.CommandCenterJobPostingInsights;
  const canUse =
    Insights && Insights.canEnrichWithLLM && Insights.canEnrichWithLLM();
  if (hint) hint.hidden = !!canUse;
  if (suggestBtn) suggestBtn.disabled = !canUse;
}

/**
 * Generate Safe / Adjacent / Stretch search variants from the candidate profile.
 * Returns { safe, adjacent, stretch } where each entry is a search-intent
 * shape: { targetRoles, locations, remotePolicy, seniority, keywordsInclude,
 *   keywordsExclude, sourcePreset, companyAllowlist, rationale }.
 *
 * scrapedJob is optional context only — it does not gate generation.
 */
async function generateDiscoverySuggestions(scrapedJob) {
  const RG = window.CommandCenterResumeGenerate;
  if (!RG || typeof RG.getResumeGenerationConfig !== "function") {
    throw new Error("Resume generation module not loaded.");
  }
  // callConfiguredAi reads the configured provider itself; we no longer pin
  // the suggestion path to a single BYO transport or throw opaque errors for
  // openrouter/local — the router returns actionable messages for webhook /
  // missing-key cases and routes openrouter/local natively.

  const UC = h("getUserContent", );
  if (!UC) throw new Error("User content store not available.");
  await UC.openDb();

  const profileExcerpt = await h("buildCandidateProfileExcerpt", UC, 12000);
  const discoveryProfile = UC.getDiscoveryProfile
    ? await UC.getDiscoveryProfile()
    : {};

  const jobContext = scrapedJob
    ? [
        "JOB LISTING (scraped):",
        `Title: ${scrapedJob.title || ""}`,
        `Company: ${scrapedJob.company || ""}`,
        `Location: ${scrapedJob.location || ""}`,
        `Description: ${String(scrapedJob.description || "").slice(0, 4000)}`,
        scrapedJob.requirements && scrapedJob.requirements.length
          ? `Requirements: ${scrapedJob.requirements.slice(0, 20).join("; ")}`
          : "",
        scrapedJob.skills && scrapedJob.skills.length
          ? `Skills: ${scrapedJob.skills.join(", ")}`
          : "",
      ]
        .filter(Boolean)
        .join("\n")
    : "";

  const existingFilters = [
    discoveryProfile.targetRoles
      ? `Current target roles: ${discoveryProfile.targetRoles}`
      : "",
    discoveryProfile.locations
      ? `Current locations: ${discoveryProfile.locations}`
      : "",
    discoveryProfile.remotePolicy
      ? `Current remote policy: ${discoveryProfile.remotePolicy}`
      : "",
    discoveryProfile.seniority
      ? `Current seniority: ${discoveryProfile.seniority}`
      : "",
  ]
    .filter(Boolean)
    .join("\n");

  const systemPrompt =
    "You are an expert career advisor. Generate THREE distinct discovery search variants " +
    "(safe, adjacent, stretch) from the candidate's profile and optional job context. " +
    "Return ONLY valid JSON of shape: " +
    "{ \"safe\": Variant, \"adjacent\": Variant, \"stretch\": Variant } where Variant is " +
    "{ targetRoles: string (comma-separated role titles), " +
    "locations: string (comma-separated cities/regions), " +
    "remotePolicy: string, seniority: string, " +
    "keywordsInclude: string (comma-separated), keywordsExclude: string (comma-separated), " +
    "sourcePreset: one of 'browser_only' | 'ats_only' | 'browser_plus_ats', " +
    "companyAllowlist: string[] (5-15 real, currently-hiring companies that match this stratum; never invent), " +
    "rationale: string (1-2 sentences) }. " +
    "Definitions: safe = closest to the candidate's current target. adjacent = nearby role families " +
    "and industries. stretch = ambitious or non-obvious paths the candidate could realistically reach. " +
    "Always populate companyAllowlist with at least 5 plausible companies per stratum.";

  const userParts = [
    "CANDIDATE PROFILE:",
    profileExcerpt || "(No resume or profile data available)",
    "",
  ];
  if (existingFilters) {
    userParts.push("EXISTING DISCOVERY FILTERS:", existingFilters, "");
  }
  if (jobContext) {
    userParts.push(jobContext, "");
  }
  userParts.push(
    "Generate three distinct search variants (safe, adjacent, stretch) for this candidate.",
    "Return JSON only.",
  );

  const userPrompt = userParts.join("\n");

  // Route through the provider-agnostic router so openrouter / local work
  // without a Gemini key. The router surfaces "Add your <provider> key in
  // Settings" for missing keys and "doesn't support inline suggestions" for
  // webhook — both actionable, neither an opaque throw.
  const text = await h("callConfiguredAi", systemPrompt, userPrompt, {
    json: true,
  });

  const parsed = h("parseJsonSafeForSuggestions", text);
  return {
    safe: normalizeStratum(parsed && parsed.safe),
    adjacent: normalizeStratum(parsed && parsed.adjacent),
    stretch: normalizeStratum(parsed && parsed.stretch),
  };
}

/**
 * Coerce a raw stratum payload from the LLM into a safe shape that the
 * drawer can consume without throwing on missing/wrong-typed fields.
 */
function normalizeStratum(raw) {
  const o = raw && typeof raw === "object" ? raw : {};
  const str = (k) => (typeof o[k] === "string" ? o[k].trim() : "");
  const allowedPresets = new Set([
    "browser_only",
    "ats_only",
    "browser_plus_ats",
  ]);
  const presetRaw = typeof o.sourcePreset === "string" ? o.sourcePreset.trim() : "";
  const sourcePreset = allowedPresets.has(presetRaw) ? presetRaw : "";
  return {
    targetRoles: str("targetRoles"),
    locations: str("locations"),
    remotePolicy: str("remotePolicy"),
    seniority: str("seniority"),
    keywordsInclude: str("keywordsInclude"),
    keywordsExclude: str("keywordsExclude"),
    sourcePreset,
    companyAllowlist: sanitizeCompanyEntries(
      Array.isArray(o.companyAllowlist) ? o.companyAllowlist : [],
    ),
    rationale: str("rationale"),
  };
}

function parseJsonSafeForSuggestions(raw) {
  const s = String(raw || "").trim();
  const fenceMatch = s.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenceMatch ? fenceMatch[1].trim() : s;
  try {
    return JSON.parse(body);
  } catch (_) {
    const braceStart = body.indexOf("{");
    const braceEnd = body.lastIndexOf("}");
    if (braceStart !== -1 && braceEnd > braceStart) {
      try {
        return JSON.parse(body.slice(braceStart, braceEnd + 1));
      } catch (__) {}
    }
    return {};
  }
}

/**
 * Single source of truth for which Gemini model the app uses.
 *
 * Resolution order (high → low):
 *   1. Explicit caller arg (when a feature wants to pin a model — rare)
 *   2. localStorage override (Settings → Resume → Gemini model field)
 *   3. config.js → window.COMMAND_CENTER_CONFIG.resumeGeminiModel
 *   4. Hardcoded fallback (only hit if both config files are missing)
 *
 * If a Gemini model gets retired, this is the ONLY place to update the
 * default. Every Gemini call site must route through here — do not embed
 * model name strings or "gemini-…" fallbacks elsewhere in app.js.
 */
function normalizeDiscoveryGeminiModel(model) {
  const normalize = typeof window !== "undefined" && window.JobBoredNormalizeGeminiFlashPreference;
  if (typeof normalize === "function") return normalize(model);
  const id = String(model || "").trim();
  const bare = id.replace(/^models\//i, "").toLowerCase();
  return !id || bare === "gemini-flash" ||
    bare === "gemini-flash-latest" || bare === "gemini-3.7-flash"
    ? "gemini-flash"
    : id;
}

function resolveGeminiModel(explicit) {
  if (explicit && typeof explicit === "string" && explicit.trim()) {
    return normalizeDiscoveryGeminiModel(explicit);
  }
  try {
    const overrides =
      typeof readStoredConfigOverrides === "function"
        ? readStoredConfigOverrides()
        : {};
    if (overrides && typeof overrides.resumeGeminiModel === "string" && overrides.resumeGeminiModel.trim()) {
      return normalizeDiscoveryGeminiModel(overrides.resumeGeminiModel);
    }
  } catch (_) {
    /* localStorage may be unavailable in private/embedded contexts. */
  }
  const cfg = (typeof window !== "undefined" && window.COMMAND_CENTER_CONFIG) || {};
  if (typeof cfg.resumeGeminiModel === "string" && cfg.resumeGeminiModel.trim()) {
    return normalizeDiscoveryGeminiModel(cfg.resumeGeminiModel);
  }
  return "gemini-flash";
}

async function callDiscoveryAiGemini(system, user, apiKey, model, opts, retriedTruncation = false) {
  const resolvedModel = resolveGeminiModel(model);
  // Resolve the "gemini-flash" family preference to Google's moving alias before the
  // wire call (Google 404s the literal alias). Shared with
  // resume-generate.js; passthrough when it hasn't loaded.
  const wireModel =
    typeof window !== "undefined" &&
    typeof window.JobBoredResolveGeminiFlashAlias === "function"
      ? window.JobBoredResolveGeminiFlashAlias(resolvedModel)
      : resolvedModel === "gemini-flash" ? "gemini-flash-latest" : resolvedModel;
  // BEAUDIT B17: the key travels in x-goog-api-key, never in the URL.
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(wireModel)}:generateContent`;
  const wantJson = !!(opts && opts.json);
  const generationConfig = {
    maxOutputTokens: wantJson ? output.outputBudget("gemini", wireModel) : output.shortOutputBudget("gemini", wireModel),
    thinkingConfig: output.geminiThinkingConfig(wireModel),
    temperature: 0.5,
  };
  if (wantJson) generationConfig.responseMimeType = "application/json";
  const body = {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: "user", parts: [{ text: user }] }],
    generationConfig,
  };
  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
    body: JSON.stringify(body),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.error?.message || `Gemini HTTP ${resp.status}`);
  }
  const candidate = data.candidates?.[0];
  if (candidate?.finishReason === "MAX_TOKENS") {
    if (!retriedTruncation) return callDiscoveryAiGemini(system, user, apiKey, model, opts, true);
    throw new Error(`Gemini model ${wireModel} reached its output limit after a retry.`);
  }
  const text =
    candidate?.content?.parts?.map((p) => p.text || "").join("") || "";
  if (!text.trim()) {
    // Surface the real reason instead of a generic "Empty response".
    // Common cases: MAX_TOKENS (thinking eats the budget), SAFETY,
    // RECITATION, or upstream finish reasons that need the user to retry
    // with different input rather than silently fail.
    const reason = candidate?.finishReason || data.promptFeedback?.blockReason;
    if (reason === "SAFETY" || reason === "RECITATION") {
      throw new Error(
        `Gemini blocked the response (${reason}). Try Show me more, or remove sensitive content from your resume.`,
      );
    }
    if (reason) throw new Error(`Gemini returned no text (${reason}).`);
    throw new Error("Empty response from Gemini");
  }
  return text.trim();
}

async function callDiscoveryAiOpenAI(system, user, apiKey, model) {
  const m = model || "gpt-4o-mini";
  const body = {
    model: m,
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
    temperature: 0.5,
    ...output.outputLimitField("openai", m, 8192),
  };
  const resp = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok)
    throw new Error(data.error?.message || `OpenAI HTTP ${resp.status}`);
  const text = data.choices?.[0]?.message?.content || "";
  if (!text.trim()) throw new Error("Empty response from OpenAI");
  return text.trim();
}

async function callDiscoveryAiAnthropic(system, user, apiKey, model) {
  const body = {
    model: model || "claude-sonnet-4-6",
    ...(output.shortOutputBudget("anthropic", model || "claude-sonnet-4-6") === undefined ? {} : { max_tokens: output.shortOutputBudget("anthropic", model || "claude-sonnet-4-6") }),
    system,
    messages: [{ role: "user", content: user }],
  };
  const resp = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true",
    },
    body: JSON.stringify(body),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok)
    throw new Error(data.error?.message || `Anthropic HTTP ${resp.status}`);
  const text = Array.isArray(data.content)
    ? data.content
        .filter((b) => b.type === "text")
        .map((b) => b.text || "")
        .join("")
    : "";
  if (!text.trim()) throw new Error("Empty response from Anthropic");
  return text.trim();
}

/**
 * Shared OpenAI-compatible chat/completions call (OpenRouter, local Ollama, and
 * any other /v1/chat/completions endpoint). Authorization is sent only when a
 * key is provided (Ollama ignores it). opts.json bumps the output cap so a
 * longer JSON response isn't truncated.
 */
async function callDiscoveryAiOpenAICompatible(endpoint, system, user, apiKey, model, opts) {
  const wantJson = !!(opts && opts.json);
  const body = {
    model,
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
    temperature: 0.5,
    ...output.outputLimitField("openrouter", model, wantJson ? undefined : 8192),
  };
  const headers = { "Content-Type": "application/json" };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  let resp;
  try {
    resp = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
  } catch (e) {
    throw new Error(
      "Couldn't reach the AI provider. Check your connection (or that your local model server is running).",
    );
  }
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.error?.message || `AI provider HTTP ${resp.status}`);
  }
  const text = data.choices?.[0]?.message?.content || "";
  if (!text.trim()) throw new Error("Empty response from the AI provider");
  return text.trim();
}

async function callDiscoveryAiOpenRouter(system, user, apiKey, model, baseUrl, opts) {
  const base = String(baseUrl || "https://openrouter.ai/api/v1").replace(
    /\/+$/,
    "",
  );
  return callDiscoveryAiOpenAICompatible(
    `${base}/chat/completions`,
    system,
    user,
    apiKey,
    model || "openai/gpt-oss-120b:free",
    opts,
  );
}

async function callDiscoveryAiLocal(system, user, apiKey, model, baseUrl, opts) {
  const base = String(baseUrl || "http://127.0.0.1:11434/v1").replace(
    /\/+$/,
    "",
  );
  return callDiscoveryAiOpenAICompatible(
    `${base}/chat/completions`,
    system,
    user,
    apiKey || "",
    model || "gemma4:e2b",
    opts,
  );
}

/**
 * Provider-agnostic completion: routes a system+user prompt to whichever AI
 * provider the user configured in the first-run wizard / Settings, using that
 * provider's key + model. Returns raw text (callers parse JSON themselves).
 *
 * This is what lets onboarding role suggestions / "edges" and discovery strata
 * work with OpenRouter (the cold-start default), local Ollama, Gemini, OpenAI,
 * or Anthropic without each feature hardcoding Gemini. The key is guaranteed by
 * the first-run wizard's Provider step, so a missing key here is an edge case
 * that points the user back to Settings rather than a per-feature key gate.
 */
async function callConfiguredAi(system, user, opts) {
  const shared =
    window.CommandCenterBrowserAiProvider || window.CommandCenterResumeGenerate;
  if (
    shared &&
    typeof shared.callConfiguredAi === "function" &&
    shared.callConfiguredAi !== callConfiguredAi
  ) {
    return shared.callConfiguredAi(system, user, opts);
  }

  const gen = window.CommandCenterResumeGenerate;
  const g =
    gen && typeof gen.getResumeGenerationConfig === "function"
      ? gen.getResumeGenerationConfig()
      : {};
  const provider = g.provider || "gemini";
  const needKey = (label) => {
    throw new Error(`Add your ${label} key in Settings to use AI suggestions.`);
  };
  switch (provider) {
    case "openrouter":
      if (!g.resumeOpenRouterApiKey) needKey("OpenRouter");
      return callDiscoveryAiOpenRouter(
        system,
        user,
        g.resumeOpenRouterApiKey,
        g.resumeOpenRouterModel,
        g.resumeOpenRouterBaseUrl,
        opts,
      );
    case "local":
      // Local servers (Ollama) usually need no key — base URL + model suffice.
      return callDiscoveryAiLocal(
        system,
        user,
        g.resumeLocalApiKey,
        g.resumeLocalModel,
        g.resumeLocalBaseUrl,
        opts,
      );
    case "openai":
      if (!g.resumeOpenAIApiKey) needKey("OpenAI");
      return callDiscoveryAiOpenAI(
        system,
        user,
        g.resumeOpenAIApiKey,
        g.resumeOpenAIModel,
      );
    case "anthropic":
      if (!g.resumeAnthropicApiKey) needKey("Anthropic");
      return callDiscoveryAiAnthropic(
        system,
        user,
        g.resumeAnthropicApiKey,
        g.resumeAnthropicModel,
      );
    case "webhook":
      throw new Error(
        "Your AI provider is set to a custom webhook, which doesn't support inline suggestions. Switch to OpenRouter, Gemini, OpenAI, Anthropic, or local in Settings.",
      );
    case "gemini":
    default:
      if (!g.resumeGeminiApiKey) needKey("Gemini");
      return callDiscoveryAiGemini(
        system,
        user,
        g.resumeGeminiApiKey,
        g.resumeGeminiModel,
        opts,
      );
  }
}

/**
 * Discovery drawer sub-tab controller. Mirrors the WAI-ARIA tabs pattern
 * used by settings-tabs.js but scoped to the drawer (Search · Sources ·
 * Automation · Connection · History).
 *
 * Exposed on window.JobBoredDiscoveryDrawerSubtabs so adapter code
 * (settings-discovery-adapters.js) can deep-link into a sub-tab when
 * opening the drawer in response to a Settings-era flow (e.g. Cloudflare
 * relay return, Apps Script remediation, webhook focus).
 */
const DISCOVERY_SUBTAB_ORDER = [
  "search",
  "sources",
  "automation",
  "connection",
  "history",
  "hunts", // HOLES HUNT-FE: hunts-ui.js mounts #dd-panel-hunts
];
let activeDiscoverySubtab = "search";

function setDiscoveryDrawerSubtab(subtab, opts) {
  const drawer = discoveryDrawerEl();
  if (!drawer) return;
  const id = String(subtab || "search");
  if (DISCOVERY_SUBTAB_ORDER.indexOf(id) === -1) return;
  DISCOVERY_SUBTAB_ORDER.forEach((tid) => {
    const btn = drawer.querySelector(`#dd-tab-${tid}`);
    const panel = drawer.querySelector(`#dd-panel-${tid}`);
    if (btn) {
      btn.setAttribute("aria-selected", tid === id ? "true" : "false");
      btn.setAttribute("tabindex", tid === id ? "0" : "-1");
    }
    if (panel) panel.hidden = tid !== id;
  });
  activeDiscoverySubtab = id;
  const silent = opts && opts.silent;
  if (!silent) {
    const activeBtn = drawer.querySelector(`#dd-tab-${id}`);
    if (activeBtn) activeBtn.focus();
  }
}

function initDiscoverySubtabs() {
  const drawer = discoveryDrawerEl();
  if (!drawer) return;
  const tablist = drawer.querySelector("#discoverySubtabs");
  if (!tablist) return;
  if (tablist.dataset.subtabBound === "true") return;
  tablist.dataset.subtabBound = "true";
  const buttons = tablist.querySelectorAll('[role="tab"]');
  buttons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-subtab");
      if (id) setDiscoveryDrawerSubtab(id);
    });
    btn.addEventListener("keydown", (e) => {
      const idx = DISCOVERY_SUBTAB_ORDER.indexOf(activeDiscoverySubtab);
      if (idx === -1) return;
      let next = -1;
      if (e.key === "ArrowRight" || e.key === "ArrowDown") {
        next = (idx + 1) % DISCOVERY_SUBTAB_ORDER.length;
      } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
        next =
          (idx - 1 + DISCOVERY_SUBTAB_ORDER.length) %
          DISCOVERY_SUBTAB_ORDER.length;
      } else if (e.key === "Home") {
        next = 0;
      } else if (e.key === "End") {
        next = DISCOVERY_SUBTAB_ORDER.length - 1;
      }
      if (next >= 0) {
        e.preventDefault();
        setDiscoveryDrawerSubtab(DISCOVERY_SUBTAB_ORDER[next]);
      }
    });
  });
  // Open the runs log and setup doctor from the History sub-tab.
  const openRunsBtn = drawer.querySelector("#discoveryDrawerOpenRunsBtn");
  if (openRunsBtn && openRunsBtn.dataset.bound !== "true") {
    openRunsBtn.dataset.bound = "true";
    openRunsBtn.addEventListener("click", () => {
      closeDiscoveryDrawer();
      const runsBtn = document.getElementById("runsBtn");
      if (runsBtn) runsBtn.click();
    });
  }
  const openDoctorBtn = drawer.querySelector("#discoveryDrawerOpenDoctorBtn");
  if (openDoctorBtn && openDoctorBtn.dataset.bound !== "true") {
    openDoctorBtn.dataset.bound = "true";
    openDoctorBtn.addEventListener("click", () => {
      closeDiscoveryDrawer();
      const doctorBtn = document.getElementById("setupDoctorBtn");
      if (doctorBtn) doctorBtn.click();
    });
  }
  setDiscoveryDrawerSubtab("search", { silent: true });
}

function initDiscoveryDrawer() {
  const drawer = discoveryDrawerEl();
  const runBtn = document.getElementById("discoveryPrefsRun");
  if (!drawer) return;

  const addInstead = document.getElementById("discoveryDrawerAddInstead");
  if (addInstead) addInstead.addEventListener("click", openAddJobInstead);

  document.addEventListener("jobbored:job-discovery-run-updated", () => {
    if (isDiscoveryDrawerOpen()) syncDiscoveryDrawerLiveRun();
  });
  document.addEventListener("jobbored:run-viewer-changed", () => {
    if (isDiscoveryDrawerOpen()) syncDiscoveryDrawerLiveRun();
  });

  const editProfile = document.getElementById("dpProfileEditBtn");
  if (editProfile) editProfile.addEventListener("click", expandProfileFields);

  // Close on backdrop, close button, cancel button, or any data-action="close-discovery-drawer"
  drawer.addEventListener("click", (e) => {
    const target = e.target;
    if (!(target instanceof Element)) return;
    if (handleLiveRunActionClick(target)) return;
    if (target.dataset && target.dataset.action === "close-discovery-drawer") {
      closeDiscoveryDrawer();
      return;
    }
    const close = target.closest('[data-action="close-discovery-drawer"]');
    if (close) closeDiscoveryDrawer();
  });

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !isDiscoveryDrawerOpen()) return;
    // UX01 C8 (FD-20): Esc closes the coachmark first, not the whole drawer.
    const coach = window.JobBoredDiscoveryCoach;
    if (coach && typeof coach.isActive === "function" && coach.isActive()) {
      coach.dismiss();
      return;
    }
    closeDiscoveryDrawer();
  });

  /* ---- First-run coach: "?" button restarts the walkthrough ---- */
  const coachBtn = document.getElementById("discoveryDrawerCoachBtn");
  if (coachBtn && coachBtn.dataset.bound !== "true") {
    coachBtn.dataset.bound = "true";
    coachBtn.addEventListener("click", () => {
      try {
        const coach = window.JobBoredDiscoveryCoach;
        if (coach && typeof coach.start === "function") {
          coach.start({ force: true });
        }
      } catch (err) {
        console.warn("[JobBored] discovery coach restart:", err);
      }
    });
  }

  /* ---- Source preset mutual-exclusivity ---- */
  document
    .querySelectorAll('input[name="dpSourcePreset"]')
    .forEach((el) => {
      el.addEventListener("change", () => {
        const checked = document.querySelector(
          'input[name="dpSourcePreset"]:checked',
        );
        syncSourcePresetUi(checked ? normalizeSourcePreset(checked.value) : "");
      });
    });

  /* ---- Company chip controls (allow + block) ---- */
  function bindChipInput(inputId, addBtnId, listKind) {
    const input = document.getElementById(inputId);
    const addBtn = document.getElementById(addBtnId);
    function commit() {
      if (!input) return;
      const v = input.value;
      if (v && v.trim()) {
        addCompanyChip(listKind, v);
        input.value = "";
      }
    }
    if (input) {
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          commit();
        }
      });
    }
    if (addBtn) addBtn.addEventListener("click", commit);
  }
  bindChipInput("dpCompanyAllowlistInput", "dpCompanyAllowlistAddBtn", "allow");
  bindChipInput("dpCompanyBlocklistInput", "dpCompanyBlocklistAddBtn", "block");

  // Chip remove handler — delegated for both lists.
  drawer.addEventListener("click", (e) => {
    const target = e.target;
    if (!(target instanceof Element)) return;
    const btn = target.closest('[data-action="remove-chip"]');
    if (!btn) return;
    const list = btn.getAttribute("data-list");
    const value = btn.getAttribute("data-value");
    if (!list || !value) return;
    if (list === "allow" || list === "block") removeCompanyChip(list, value);
  });

  /* ---- Scrape job listing (optional context for AI ideas) ---- */
  const scrapeBtn = document.getElementById("dpScrapeBtn");
  let scrapedJobData = null;

  if (scrapeBtn) {
    scrapeBtn.addEventListener("click", async () => {
      const urlInput = document.getElementById("dpJobUrl");
      const statusEl = document.getElementById("dpScrapeStatus");
      const url = urlInput ? urlInput.value.trim() : "";
      if (!url) {
        if (statusEl) {
          statusEl.textContent = "Paste a URL first.";
          statusEl.hidden = false;
        }
        return;
      }
      const base = h("getJobPostingScrapeUrl", );
      if (!base) {
        if (statusEl) {
          statusEl.textContent =
            "No scraper configured. Set one in Settings, or run JobBored on your own computer.";
          statusEl.hidden = false;
        }
        return;
      }
      scrapeBtn.disabled = true;
      scrapeBtn.textContent = "Scraping...";
      if (statusEl) {
        statusEl.textContent = "Fetching job listing...";
        statusEl.setAttribute("role", "status");
        statusEl.hidden = false;
      }
      let timer = null;
      try {
        const ctrl = new AbortController();
        timer = setTimeout(() => ctrl.abort(), 45_000);
        const res = await apiFetch(`${base}/api/scrape-job`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url }),
          signal: ctrl.signal,
        });
        clearTimeout(timer);
        timer = null;
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          const error = new Error(data.error || `HTTP ${res.status}`);
          error.scrapeFailureMessage = formatScrapeFailure(data, res.status, url);
          throw error;
        }
        scrapedJobData = data;
        const title = data.title || "Untitled";
        const company = data.company || "";
        if (statusEl) {
          statusEl.textContent = `Scraped: ${title}${company ? " at " + company : ""}`;
          statusEl.setAttribute("role", "status");
          statusEl.hidden = false;
        }
      } catch (err) {
        scrapedJobData = null;
        if (statusEl) {
          statusEl.textContent = formatScrapeRequestError(err, url, base);
          statusEl.setAttribute("role", "alert");
          statusEl.hidden = false;
        }
      } finally {
        if (timer) clearTimeout(timer);
        scrapeBtn.disabled = false;
        scrapeBtn.textContent = "Scrape";
      }
    });
  }

  /* ---- AI ideation: generate Safe / Adjacent / Stretch strata ---- */
  const suggestBtn = document.getElementById("dpSuggestBtn");
  if (suggestBtn) {
    suggestBtn.addEventListener("click", async () => {
      suggestBtn.disabled = true;
      const originalLabel = suggestBtn.textContent;
      suggestBtn.textContent = "Analyzing...";
      const grid = document.getElementById("dpStrataGrid");
      const status = document.getElementById("dpSuggestStatus");
      if (status) {
        status.textContent = "Generating ideas…";
        status.hidden = false;
      }
      try {
        const strata = await generateDiscoverySuggestions(scrapedJobData);
        discoveryDrawerState.strata = strata;
        renderStrataCards(strata);
        if (grid) grid.hidden = false;
        if (status) status.hidden = true;
      } catch (err) {
        if (status) {
          status.textContent = `AI ideas failed: ${err.message || err}`;
          status.hidden = false;
        }
        h("showToast", `AI ideas failed: ${err.message || err}`, "error");
      } finally {
        suggestBtn.disabled = false;
        suggestBtn.textContent = originalLabel;
      }
    });
  }

  /* ---- Apply a stratum to the drawer fields ---- */
  drawer.addEventListener("click", (e) => {
    const target = e.target;
    if (!(target instanceof Element)) return;
    const applyBtn = target.closest('[data-action="apply-stratum"]');
    if (!applyBtn) return;
    const card = applyBtn.closest("[data-stratum]");
    if (!card) return;
    const key = card.getAttribute("data-stratum");
    const strata = discoveryDrawerState.strata;
    if (!strata || !strata[key]) return;
    applyStratumToDrawer(strata[key]);
    h("showToast", `Applied "${key}" search variant`, "success");
  });

  /* ---- Run discovery (saves drawer fields, dispatches webhook) ---- */
  if (runBtn) {
    runBtn.addEventListener("click", async () => {
      if (runBtn.dataset.mode === "setup") {
        closeDiscoveryDrawer();
        openSetupFromDrawer();
        return;
      }
      const UC = window.CommandCenterUserContent;
      const val = (id) => {
        const el = document.getElementById(id);
        return el ? el.value : "";
      };

      const finalTargetRoles = val("dpTargetRoles").trim();
      const finalKeywordsInclude = val("dpKeywordsInclude").trim();

      if (!finalTargetRoles && !finalKeywordsInclude) {
        h("showToast",
          "Add target roles or keywords, or pick an AI idea above.",
          "warning",
          true,
        );
        const grid = document.getElementById("dpStrataGrid");
        if (grid && grid.hidden) {
          // Auto-trigger AI generation when intent is blank.
          const sb = document.getElementById("dpSuggestBtn");
          if (sb && !sb.disabled) sb.click();
        }
        return;
      }

      const gwEl = document.getElementById("dpGroundedWeb");
      const groundedWebEnabled = gwEl ? gwEl.checked : true;
      const selectedPresetEl = document.querySelector(
        'input[name="dpSourcePreset"]:checked',
      );
      const sourcePreset = selectedPresetEl
        ? normalizeSourcePreset(selectedPresetEl.value)
        : "";
      const companyAllowlist = sanitizeCompanyEntries(
        discoveryDrawerState.allow,
      );
      const companyBlocklist = sanitizeCompanyEntries(
        discoveryDrawerState.block,
      );

      if (UC && typeof UC.saveDiscoveryProfile === "function") {
        // When the master Fit Profile is the source of truth, strip the
        // fit-profile-driven fields (targetRoles, locations, remotePolicy,
        // seniority) from the IndexedDB save. This prevents per-run edits
        // from drifting the local cache away from ~/.jobbored/profile.json.
        // Legacy fields (sourcePreset, maxLeadsPerRun, etc.) still persist.
        const hasMasterProfile = !!discoveryRunProfileState.baseProfile;
        const savePayload = hasMasterProfile
          ? {
              keywordsInclude: finalKeywordsInclude,
              keywordsExclude: val("dpKeywordsExclude"),
              maxLeadsPerRun: val("dpMaxLeads"),
              groundedWebEnabled,
              sourcePreset,
              companyAllowlist,
              companyBlocklist,
            }
          : {
              targetRoles: finalTargetRoles,
              locations: val("dpLocations"),
              remotePolicy: val("dpRemotePolicy"),
              seniority: val("dpSeniority"),
              keywordsInclude: finalKeywordsInclude,
              keywordsExclude: val("dpKeywordsExclude"),
              maxLeadsPerRun: val("dpMaxLeads"),
              groundedWebEnabled,
              sourcePreset,
              companyAllowlist,
              companyBlocklist,
            };
        await UC.saveDiscoveryProfile(savePayload);
      }
      /* Build the request ONCE here and hand that same object to
         triggerDiscoveryRun below. This is the load-bearing half of the
         preview contract — the run that ships is the run that was built, so
         variationKey and token cannot drift between what we show and what we
         send — and it holds whether or not the preview surface is rendered. */
      let payload;
      try {
        const readinessApi = window.JobBoredDiscovery.readiness;
        // D16: re-sending a dispatch that may already have started keeps its
        // variation key, so the preview shows the request that ships.
        const orchestration = window.JobBoredDiscovery.runOrchestration;
        const redelivery =
          orchestration && typeof orchestration.getPendingRedeliveryIdentity === "function"
            ? orchestration.getPendingRedeliveryIdentity()
            : null;
        payload = await readinessApi.buildDiscoveryWebhookPayload(undefined, {
          trigger: "manual",
          ...(redelivery ? { variationKey: redelivery.variationKey } : {}),
        });
      } catch (err) {
        h("showToast", err && err.message ? err.message : String(err), "error", true);
        return;
      }

      /* Rendering the preview is feature-detected on its own surface, the way
         every other cross-lane surface in this build is. The preview module
         and its template arrive with index.html tags this file does not own,
         so a hard requirement here would make a discovery run impossible
         until those tags land. When the surface IS present the guard is
         strict: a parity refusal (the payload is not the canonical shared
         shape) or a broken template aborts the run rather than shipping a
         request the user was never shown. */
      const previewApi = window.JobBoredDiscoveryRunPreview;
      const previewMount = document.getElementById("discoveryRunPreviewMount");
      const previewTemplate = document.getElementById(
        "discoveryRunPreviewTemplate",
      );
      if (previewApi && typeof previewApi.buildDiscoveryRunPreview === "function") {
        try {
          const preview = previewApi.buildDiscoveryRunPreview(payload);
          if (!previewMount || !previewTemplate || !previewTemplate.content) {
            throw new Error("Discovery run preview markup is unavailable.");
          }
          const content = previewTemplate.content.cloneNode(true);
          const summary = content.querySelector(
            "[data-discovery-run-preview-summary]",
          );
          if (!summary) {
            throw new Error("Discovery run preview output is unavailable.");
          }
          summary.textContent = preview.summaryLines.join("\n");
          const details = content.querySelector(
            "[data-discovery-run-preview-details]",
          );
          if (details) {
            details.textContent = (preview.detailLines || []).join("\n");
          }
          previewMount.replaceChildren(content);
          previewMount.hidden = false;
        } catch (err) {
          h("showToast", err && err.message ? err.message : String(err), "error", true);
          return;
        }
      }
      const openBtn = document.getElementById("discoveryBtn");
      if (openBtn) {
        openBtn.disabled = true;
        openBtn.classList.add("loading");
      }
      // D10: the button always comes back, and only a run that started
      // closes the drawer — a refusal keeps the user's context (and, for
      // run_active, the live card of the run that is already going).
      let result = null;
      try {
        result = await h("triggerDiscoveryRun", { trigger: "manual", payload });
      } catch (err) {
        h("showToast", err && err.message ? err.message : String(err), "error", true);
      } finally {
        if (openBtn) {
          openBtn.classList.remove("loading");
        }
        h("syncDiscoveryButtonState", );
      }
      if (result && result.ok) closeDiscoveryDrawer();
    });
  }
}

/**
 * Paint the three AI strata cards from a normalized strata payload.
 */
function renderStrataCards(strata) {
  const keys = ["safe", "adjacent", "stretch"];
  for (const key of keys) {
    const card = document.querySelector(
      `.dp-stratum-card[data-stratum="${key}"]`,
    );
    if (!card) continue;
    const v = (strata && strata[key]) || normalizeStratum({});
    const set = (field, value) => {
      const el = card.querySelector(`[data-field="${field}"]`);
      if (el) el.textContent = value || "—";
    };
    set("rationale", v.rationale);
    set("targetRoles", v.targetRoles);
    set("locations", v.locations);
    set("keywordsInclude", v.keywordsInclude);
    set(
      "companies",
      Array.isArray(v.companyAllowlist) && v.companyAllowlist.length
        ? v.companyAllowlist.slice(0, 8).join(", ")
        : "—",
    );
  }
}

/**
 * Replace the drawer intent fields and company chips with the selected stratum.
 * The user can still edit before running.
 */
function applyStratumToDrawer(stratum) {
  const setVal = (id, v) => {
    const el = document.getElementById(id);
    if (el) el.value = v || "";
  };
  setVal("dpTargetRoles", stratum.targetRoles);
  setVal("dpLocations", stratum.locations);
  setChoiceValue("dpRemotePolicy", stratum.remotePolicy, normalizeRemoteChoice);
  setChoiceValue("dpSeniority", stratum.seniority, normalizeSeniorityChoice);
  setVal("dpKeywordsInclude", stratum.keywordsInclude);
  setVal("dpKeywordsExclude", stratum.keywordsExclude);
  if (stratum.sourcePreset) {
    syncSourcePresetUi(normalizeSourcePreset(stratum.sourcePreset));
  }
  // The idea just rewrote the search: show the fields it changed.
  syncProfileSummary({ expand: true });
  // Auto-include companies (replace allowlist with the stratum's selection).
  discoveryDrawerState.allow = sanitizeCompanyEntries(
    Array.isArray(stratum.companyAllowlist) ? stratum.companyAllowlist : [],
  );
  renderCompanyChips("allow");
}

function initDiscoveryButton() {
  const openBtn = document.getElementById("discoveryBtn");
  if (!openBtn) return;

  // The Run-discovery help dialog this used to close is deleted with the
  // other four discovery modals (ONE-FLOW-ONBOARDING-SPEC §7) — it had no
  // opener left, only closers. The button opens the drawer.
  openBtn.addEventListener("click", () => {
    openDiscoveryDrawer();
  });

  h("syncDiscoveryButtonState", );
}

  Object.assign(drawer, {
    syncDiscoveryDrawerFooter,
    syncDiscoveryDrawerLiveRun,
    openDiscoveryDrawer,
    closeDiscoveryDrawer,
    isDiscoveryDrawerOpen,
    initDiscoveryDrawer,
    initDiscoverySubtabs,
    initDiscoveryButton,
    loadMasterFitProfile,
    getEffectiveFitProfileFields,
    shouldShowFitProfileBanner,
    buildSearchProfileSummary,
    normalizeRemoteChoice,
    normalizeSeniorityChoice,
    humanToTargetSeniority,
    mergeKeywordList,
    syncProfileSummary,
    getDiscoveryRunProfileState() {
      return discoveryRunProfileState;
    },
    getDiscoveryDrawerState() {
      return discoveryDrawerState;
    },
    normalizeSourcePreset,
    syncSourcePresetUi,
    sanitizeCompanyEntries,
    warnDiscoverySourceReadinessBeforeRun,
    refreshDiscoveryDrawerSourceReadiness,
    generateDiscoverySuggestions,
    normalizeStratum,
    applyStratumToDrawer,
    parseJsonSafeForSuggestions,
    resolveGeminiModel,
    callDiscoveryAiGemini,
    callDiscoveryAiOpenAI,
    callDiscoveryAiAnthropic,
    callDiscoveryAiOpenRouter,
    callDiscoveryAiLocal,
    callConfiguredAi,
    formatScrapeFailure,
    formatScrapeRequestError,
    setDiscoveryDrawerSubtab,
    getActiveDiscoverySubtab() {
      return activeDiscoverySubtab;
    },
  });

  window.JobBoredDiscoveryDrawerSubtabs = {
    setActiveSubtab: setDiscoveryDrawerSubtab,
    getActiveSubtab: () => activeDiscoverySubtab,
    ORDER: DISCOVERY_SUBTAB_ORDER.slice(),
  };

  window.openDiscoveryDrawer = openDiscoveryDrawer;
  window.closeDiscoveryDrawer = closeDiscoveryDrawer;
})();
