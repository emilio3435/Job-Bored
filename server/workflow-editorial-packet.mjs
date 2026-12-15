import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buildDocx } from "./materials-export.mjs";
import { validateLedger } from "./materials-ledger.mjs";
import { monogramLogo } from "./materials-monogram.mjs";
import { openPdfSession } from "./materials-pdf.mjs";
import { contactLink, renderDocument, validateRenderModel } from "./materials-render.mjs";
import { resolveFamily, templateIdsFor } from "./materials-templates.mjs";
import { applyWorkflowEditorialMarks } from "./workflow-editorial-marks.mjs";

/** @typedef {import("./materials-render.mjs").RenderModel} RenderModel */
/** @typedef {import("./materials-render.mjs").Entry} Entry */
/** @typedef {import("./materials-render.mjs").Section} Section */
/** @typedef {import("./materials-render.mjs").Run} Run */
/** @typedef {import("./materials-render.mjs").Logo} Logo */
/** @typedef {import("./materials-pdf.mjs").PdfSession} PdfSession */
/** @typedef {{ text: string, claimId?: string, supportClaimIds?: string[], metricTokens?: string[], links?: { text: string, href: string }[] }} Span */
/** @typedef {{ organization: string, id?: string, scope?: string, title?: string, dates?: string, bullets?: Span[], logo?: Logo }} PreparedEntry */
/** @typedef {{ name: string, headline?: string, contact?: Record<string, string | { text: string, href?: string }> }} Candidate */
/** @typedef {{ recipient: {name?: string, title?: string, organization: string}, subject: string, date: string, salutation: string, paragraphs: Span[], signoff: string, signature: string }} PreparedLetter */
/** @typedef {{ headline: string, summary: Span | null, experience?: PreparedEntry[], projects?: PreparedEntry[], skills?: Span[], recognition?: Span[], education?: Span[], languages?: Span[] }} PreparedResume */
/** @typedef {{ candidate: Candidate, resume: PreparedResume, letter?: PreparedLetter, provenance?: Record<string, string> }} PreparedPacket */
/** @typedef {{ document: "resume" | "coverLetter", name: string, format: "html" | "pdf" | "docx" }} Output */
/** @typedef {{ html: string, pages: number, pageBreakBeforeSection?: number, cut?: number, repeated?: string[] }} ResumeLayout */

const OUTPUTS = /** @type {const} */ ([
  { document: "resume", name: "Resume.html", format: "html" },
  { document: "resume", name: "Resume.pdf", format: "pdf" },
  { document: "resume", name: "Resume.docx", format: "docx" },
  { document: "coverLetter", name: "Cover-Letter.html", format: "html" },
  { document: "coverLetter", name: "Cover-Letter.pdf", format: "pdf" },
  { document: "coverLetter", name: "Cover-Letter.docx", format: "docx" },
]);
const SCOPES = new Set(["employment", "project", "prior-project", "earlier-venture"]);
/* Families whose every printed word the packet audit can map: approved
   text, a structural label, or the chrome familyChrome lists. A draft that
   asks for any other family prints Editorial. */
const PACKET_FAMILIES = new Set(["editorial", "folio"]);

/** @param {unknown} template */
function packetFamily(template) {
  const id = String(template || "").trim().toLowerCase();
  return resolveFamily(PACKET_FAMILIES.has(id) ? id : "editorial");
}

/**
 * Approved text a family prints a second time as page furniture, so the
 * audit maps it instead of reporting a repeat. Folio's colophon repeats the
 * name and the site at the foot of every page.
 * @param {{ id: string }} family @param {PreparedPacket} prepared @param {number} resumePages
 */
function familyChrome(family, prepared, resumePages) {
  if (family.id !== "folio") return { resume: [], coverLetter: [] };
  const site = prepared.candidate.contact?.portfolio;
  const foot = [prepared.candidate.name, typeof site === "string" ? site : site?.text].filter(/** @returns {value is string} */ value => Boolean(value));
  return { resume: Array.from({ length: resumePages }, () => foot).flat(), coverLetter: [...foot] };
}
/* Families that print consecutive roles at one employer under a single
   employer heading. Editorial keeps one heading per role. */
const GROUPED_FAMILIES = new Set(["folio"]);

/**
 * Experience entries in order, consecutive ones at the same employer
 * together. The employer must be written identically: the one printed
 * heading then stands for every role's approved employer name. A role joins
 * the heading above only when both it and the role before it have a title,
 * and that role prints dates or a line beneath its title: two titles never
 * print back to back, where the audit could read them as one phrase. A
 * family that does not group keeps each entry alone.
 * @param {PreparedEntry[]} entries @param {{ id: string }} family @returns {PreparedEntry[][]}
 */
function employerRuns(entries, family) {
  /** @type {PreparedEntry[][]} */
  const runs = [];
  for (const entry of entries) {
    const run = runs.at(-1);
    const above = run?.at(-1);
    const same = run && above && Boolean(entry.organization) && run[0].organization === entry.organization && (run[0].scope || "") === (entry.scope || "");
    const separated = above && Boolean(entry.title && above.title && (above.dates || above.bullets?.length));
    if (same && separated && GROUPED_FAMILIES.has(family.id)) run.push(entry);
    else runs.push([entry]);
  }
  return runs;
}

/**
 * The experience entries (by position) whose employer name the heading
 * above already prints, so the audit expects that name once per heading.
 * @param {PreparedEntry[]} entries @param {{ id: string }} family
 */
function headedAbove(entries, family) {
  let index = 0;
  return employerRuns(entries, family).flatMap((run) => {
    const start = index;
    index += run.length;
    return run.slice(1).map((_entry, offset) => start + offset + 1);
  });
}
const CONTACT_KINDS = /** @type {const} */ ([
  ["location", "location"], ["phone", "phone"], ["email", "email"],
  ["linkedin", "linkedin"], ["portfolio", "site"],
]);

/** @param {string} message @param {string} code */
function renderError(message, code) {
  return Object.assign(new Error(message), { code });
}

/** @param {Span} span @returns {Run[]} */
function textRuns({ text, metricTokens = [] }) {
  const tokens = [...new Set(metricTokens.filter(Boolean))].sort((a, b) => b.length - a.length);
  if (!tokens.length) return [{ t: text }];
  const alternatives = tokens.map(token => token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const re = new RegExp(`(?<![\\w$#])(${alternatives})(?![\\w%])`, "g");
  /** @type {Run[]} */
  const runs = [];
  let cursor = 0;
  for (const match of text.matchAll(re)) {
    const index = /** @type {number} */ (match.index);
    if (index > cursor) runs.push({ t: text.slice(cursor, index) });
    runs.push({ n: match[0] });
    cursor = index + match[0].length;
  }
  if (cursor < text.length) runs.push({ t: text.slice(cursor) });
  return runs.length ? runs : [{ t: text }];
}

/** @param {Span} span */
function claimIds(span) {
  return [...new Set([...(span.claimId ? [span.claimId] : []), ...span.supportClaimIds || []])];
}

/** @param {Span} span */
function supported(span) {
  if (!span.claimId) throw renderError("A résumé claim is missing its approved claim ID.", "editorial_claim_missing");
  return { claimId: span.claimId, runs: textRuns(span) };
}

/** @param {Candidate} candidate */
function contactOf(candidate) {
  return CONTACT_KINDS.flatMap(([key, kind]) => {
    const value = candidate.contact?.[key];
    if (!value) return [];
    const field = typeof value === "string" ? { kind, text: value } : { kind, ...value };
    if (!field.text) return [];
    const href = contactLink(field);
    return [{ kind, text: field.text, ...(href ? { href } : {}) }];
  });
}

/** @param {Logo | undefined} logo @param {string} organization */
function approvedMark(logo, organization) {
  if (logo?.alt && /^data:image\/(?:svg\+xml|png|jpeg|webp);base64,[a-z0-9+/]+=*$/i.test(logo.src)) return logo;
  return monogramLogo(organization);
}

/**
 * @param {PreparedEntry[]} entries @param {string} kind @param {string} label
 * @param {{ id: string }} family several roles at one employer print under
 *   one heading in a family that groups them: the entry then carries no
 *   seat or dates of its own, and each role names its bullets
 * @returns {Section}
 */
function careerSection(entries, kind, label, family) {
  const runs = kind === "experience" ? employerRuns(entries, family) : entries.map(entry => [entry]);
  let index = 0;
  return {
    kind, label,
    entries: runs.map((run) => {
      const [entry] = run;
      const several = run.length > 1;
      const at = index;
      index += run.length;
      const bullets = run.flatMap(role => role.bullets || []);
      return {
        employerId: `${kind}-${at + 1}-${entry.id || "entry"}`,
        org: entry.organization,
        scope: entry.scope && SCOPES.has(entry.scope) ? entry.scope : kind === "experience" ? "employment" : "project",
        meta: several ? [] : [entry.dates].filter(/** @returns {value is string} */ value => Boolean(value)),
        ...(!several && entry.title ? { seat: entry.title } : {}),
        logo: approvedMark(run.find(role => role.logo)?.logo, entry.organization),
        ...(bullets.length ? {
          bullets: bullets.map(span => ({
            ...supported(span),
            ...(span.supportClaimIds?.length ? { supportClaimIds: span.supportClaimIds } : {}),
          })),
        } : {}),
        ...(several ? {
          roles: run.map(role => ({
            seat: role.title || "",
            meta: [role.dates].filter(/** @returns {value is string} */ value => Boolean(value)),
            claimIds: (role.bullets || []).map(span => supported(span).claimId),
          })),
        } : {}),
      };
    }),
  };
}

/** @param {PreparedLetter} letter @param {string} templateId @returns {NonNullable<RenderModel["documents"]["coverLetter"]>} */
function correspondence(letter, templateId) {
  const proofBeats = ["analytics-proof", "ai-ops-proof"];
  const paragraphs = letter.paragraphs.map((span, index) => ({
    id: `paragraph-${index + 1}`,
    beat: index === 0 ? "thesis" : index === letter.paragraphs.length - 1 ? "next-step" : proofBeats[(index - 1) % proofBeats.length],
    text: span.text,
    ...(span.claimId ? { claimId: span.claimId } : {}),
    ...(span.supportClaimIds?.length ? { supportClaimIds: span.supportClaimIds } : {}),
    ...(span.links?.length ? { links: span.links } : {}),
  }));
  const from = paragraphs.find(p => p.claimId && proofBeats.includes(p.beat));
  const quote = from?.text.match(/^.{1,138}?[.!?](?=\s|$)/u)?.[0];
  const recipient = [...new Set([letter.recipient.name, letter.recipient.title, letter.recipient.organization].filter(
    /** @returns {value is string} */ value => Boolean(value),
  ))];
  return {
    templateId,
    rail: [
      { label: "To", lines: recipient },
      { label: "Re", lines: [letter.subject] },
      ...(letter.date ? [{ label: "Date", lines: [letter.date] }] : []),
    ],
    salutation: letter.salutation,
    paragraphs,
    ...(from && quote ? { pullQuote: { text: quote, fromParagraph: from.id } } : {}),
    signoff: letter.signoff,
    signature: letter.signature,
  };
}

/**
 * Adapt one approved composition. Keep the same lines and claim addresses for
 * the HTML preview, print output and Word. Role relevance and selection have
 * already been decided upstream.
 * @param {PreparedPacket} prepared
 * @param {{ master?: boolean, template?: string }} [options] template: the
 *   family to print in (PACKET_FAMILIES); anything else prints Editorial
 * @returns {RenderModel}
 */
export function buildEditorialRenderModel(prepared, { master = false, template } = {}) {
  const family = packetFamily(template);
  const ids = templateIdsFor(family);
  const resume = prepared.resume;
  /** @type {Section[]} */
  const sections = [];
  if (resume.experience?.length) sections.push(careerSection(resume.experience, "experience", "Professional Experience", family));
  if (resume.projects?.length) sections.push(careerSection(resume.projects, "projects", "Projects", family));
  const details = /** @type {const} */ ([
    ["skills", "skills", "Skills"],
    ["recognition", "recognition", "Recognition & Results"],
    ["education", "credentials", "Education"],
    ["languages", "languages", "Languages"],
  ]);
  for (const [key, kind, label] of details) {
    const spans = resume[key] || [];
    if (spans.length) sections.push({ kind, label, lines: spans.map(supported) });
  }
  const summaryClaims = resume.summary ? claimIds(resume.summary) : [];
  if (resume.summary && !summaryClaims.length) throw renderError("The résumé summary is missing its approved claim IDs.", "editorial_claim_missing");
  /** @type {RenderModel} */
  const model = {
    contract: "materials.render-model.v1",
    template: { family: family.id, version: family.version, pageBudget: master ? 2 : 1 },
    ...(prepared.provenance ? { provenance: prepared.provenance } : {}),
    identity: { name: prepared.candidate.name, target: resume.headline, contact: contactOf(prepared.candidate) },
    documents: {
      resume: {
        templateId: ids.resume,
        statement: {
          runs: resume.summary ? textRuns(resume.summary) : [{ t: "" }],
          ...(summaryClaims.length ? { claimIds: summaryClaims } : {}),
        },
        sections,
      },
      ...(prepared.letter ? { coverLetter: correspondence(prepared.letter, ids.coverLetter) } : {}),
    },
  };
  const valid = validateRenderModel(model);
  if (!valid.ok) throw renderError(`Editorial export input is incomplete: ${valid.errors.slice(0, 3).join(", ")}.`, "editorial_model_invalid");
  return model;
}

/**
 * Build the master from the reviewed ledger without adding wording to its
 * claims. The candidate metadata and summary come from the approved profile.
 *
 * @param {{ ledger:unknown, candidate:Candidate, summary:Span, logos?:Record<string, Logo> }} input
 * @returns {PreparedPacket}
 */
export function prepareEditorialMaster({ ledger, candidate, summary, logos = {} }) {
  const result = validateLedger(ledger);
  if (!result.ok) throw renderError("Choose a valid approved materials.claim-ledger.v1 to render the master.", "editorial_ledger_invalid");
  const source = /** @type {{
    ledgerHash: string, sources?: { id: string }[],
    claims: { id: string, employerId?:string|null, kind:string, text:string, verified:boolean, sourceRefs?:string[], attribution?:string, review?:string, metrics?:{token:string}[] }[],
    employers: { id:string, name:string, title?:string, start?:string|null, end?:string|null, scope?:string }[],
    toolInventory?: { tool:string, level:string, evidence?:string }[]
  }} */ (result.ledger);
  const sourceIds = new Set((source.sources || []).map(s => s.id));
  const verified = source.claims.filter(claim => claim.verified && !claim.attribution && !claim.review
    && claim.sourceRefs?.some(ref => sourceIds.has(ref.split("#")[0])));
  const approvedIds = new Set(verified.map(claim => claim.id));
  if (claimIds(summary).some(id => !approvedIds.has(id))) {
    throw renderError("The master summary points to a claim outside the approved ledger.", "editorial_claim_missing");
  }
  /** @param {typeof source.claims[number]} claim */
  const span = (claim) => ({ text: claim.text, claimId: claim.id, metricTokens: (claim.metrics || []).map(m => m.token) });
  const entries = source.employers.map(employer => ({
    id: employer.id,
    organization: employer.name,
    title: employer.title,
    dates: [employer.start, employer.end].filter(Boolean).join(" — "),
    scope: employer.scope || "employment",
    bullets: verified.filter(claim => claim.employerId === employer.id).map(span),
    logo: logos[employer.id],
  }));
  const credentials = verified.filter(claim => claim.kind === "credential");
  const isLanguage = (/** @type {typeof source.claims[number]} */ claim) => /\blanguages?\b|\bnative\b|\bfluent\b|\bbilingual\b/i.test(claim.text);
  const evidenceById = new Map(verified.map(claim => [claim.id, claim]));
  const skills = (source.toolInventory || []).flatMap(tool => {
    const claim = tool.evidence ? evidenceById.get(tool.evidence) : null;
    return tool.level === "owned" && claim ? [{ text: tool.tool, claimId: claim.id }] : [];
  });
  return {
    candidate,
    provenance: { evidenceVersion: source.ledgerHash },
    resume: {
      headline: candidate.headline || "",
      summary,
      experience: entries.filter(entry => entry.scope === "employment"),
      projects: entries.filter(entry => entry.scope !== "employment"),
      skills: skills.length ? skills : credentials.filter(claim => !isLanguage(claim)).map(span),
      recognition: verified.filter(claim => claim.kind === "achievement"
        && entries.some(entry => entry.id === claim.employerId && entry.scope === "employment")).map(span),
      education: verified.filter(claim => claim.kind === "education").map(span),
      languages: credentials.filter(isLanguage).map(span),
    },
  };
}

/** @param {RenderModel} model @param {PdfSession} session */
export async function rasterizeMarks(model, session) {
  const printModel = structuredClone(model);
  const sections = model.documents.resume?.sections || [];
  for (const [index, section] of (printModel.documents.resume?.sections || []).entries()) {
    for (const [at, entry] of (section.entries || []).entries()) {
      if (!entry.logo) continue;
      /* A logo that can't be drawn never fails the draft: that employer
         loses the logo in every format alike and keeps its monogram. */
      try { entry.logo.src = await session.rasterize(entry.logo.src); }
      catch {
        delete entry.logo;
        const source = sections[index]?.entries?.[at];
        if (source) delete source.logo;
      }
    }
  }
  return printModel;
}

/**
 * Every place a two-page résumé may continue, in reading order: between
 * bullets inside one employer (the continued employer repeats its name,
 * role and dates), between entries inside a career section (the continued
 * section repeats its heading), and between sections. Each cut holds the
 * first and second page section lists and the employer heading text page
 * two repeats. An employer with several roles keeps on each page the roles
 * printed there and may also continue between two roles, even where a role
 * has no bullets: page two repeats the employer's name, and the title and
 * dates of a role only when the cut falls inside that role. The entry's
 * bullets follow its roles in order, so a role's bullets are the next
 * `claimIds.length` of them.
 * @param {Section[]} sections @returns {{pages: [Section[], Section[]], repeated: string[]}[]}
 */
export function resumeCuts(sections) {
  /** @type {{pages: [Section[], Section[]], repeated: string[]}[]} */
  const cuts = [];
  sections.forEach((section, index) => {
    const entries = section.entries || [];
    entries.forEach((entry, at) => {
      const bullets = entry.bullets || [];
      /** @param {number} line @param {Partial<typeof entry>} first @param {Partial<typeof entry>} rest @param {string[]} repeated */
      const within = (line, first, rest, repeated) => cuts.push({
        pages: [
          [...sections.slice(0, index), { ...section, entries: [...entries.slice(0, at), { ...entry, ...(entry.bullets ? { bullets: bullets.slice(0, line) } : {}), ...first }] }],
          [{ ...section, entries: [{ ...entry, ...(entry.bullets ? { bullets: bullets.slice(line) } : {}), ...rest }, ...entries.slice(at + 1)] }, ...sections.slice(index + 1)],
        ],
        repeated: repeated.filter(Boolean),
      });
      const roles = entry.roles || [];
      if (roles.length) {
        let start = 0;
        roles.forEach((role, r) => {
          const end = start + role.claimIds.length;
          for (let line = start + 1; line < end; line++) {
            within(line, { roles: roles.slice(0, r + 1) }, { roles: roles.slice(r) }, [entry.org, typeof role.seat === "string" ? role.seat : "", ...role.meta]);
          }
          if (r + 1 < roles.length) within(end, { roles: roles.slice(0, r + 1) }, { roles: roles.slice(r + 1) }, [entry.org]);
          start = end;
        });
      } else {
        for (let line = 1; line < bullets.length; line++) {
          within(line, {}, {}, [entry.org, typeof entry.seat === "string" ? entry.seat : "", ...(entry.meta || [])]);
        }
      }
      if (at + 1 < entries.length) {
        cuts.push({
          pages: [
            [...sections.slice(0, index), { ...section, entries: entries.slice(0, at + 1) }],
            [{ ...section, entries: entries.slice(at + 1) }, ...sections.slice(index + 1)],
          ],
          repeated: [],
        });
      }
    });
    if (index + 1 < sections.length) cuts.push({ pages: [sections.slice(0, index + 1), sections.slice(index + 1)], repeated: [] });
  });
  return cuts;
}

/**
 * One page when the résumé fits; otherwise the latest continuation point
 * whose first page still fits, so page one is full before page two starts.
 * @param {RenderModel} model @param {PdfSession} session @param {boolean} master @returns {Promise<ResumeLayout>}
 */
async function resumeLayout(model, session, master) {
  const sections = model.documents.resume?.sections || [];
  const family = resolveFamily(model.template.family, model.template.version);
  const measurement = { bottomMarginIn: family.fit.bottomMarginIn };
  if (!master) {
    for (const fitTokens of [[], ["resume-tight"]]) {
      const html = renderDocument(model, "resume", { fitVerified: true, fitTokens });
      const layout = await session.measure(html, measurement);
      if (layout.fits) return { html, pages: 1 };
    }
  }
  const fit = { fitVerified: true, fitTokens: ["resume-tight"] };
  const cuts = resumeCuts(sections);
  /** @param {Section[]} first */
  const firstFits = async (first) => (await session.measure(renderDocument(model, "resume", { ...fit, resumePages: [first] }), measurement)).fits;
  /* The first page grows with each later cut, so its fit is monotonic:
     find the last cut that still fits. */
  let low = 0;
  let high = cuts.length - 1;
  let best = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (await firstFits(cuts[mid].pages[0])) { best = mid; low = mid + 1; } else high = mid - 1;
  }
  for (let index = best; index >= 0; index--) {
    const [first, rest] = cuts[index].pages;
    const continuation = {
      ...model,
      documents: { ...model.documents, resume: { .../** @type {NonNullable<RenderModel["documents"]["resume"]>} */ (model.documents.resume), sections: rest } },
    };
    if (!(await session.measure(renderDocument(continuation, "resume", { ...fit, resumePageNumber: 2 }), measurement)).fits) break;
    return { html: renderDocument(model, "resume", { ...fit, resumePages: [first, rest] }), pages: 2, pageBreakBeforeSection: first.length, cut: index, repeated: cuts[index].repeated };
  }
  throw renderError("The approved résumé exceeds its print layout. Review the selected evidence and retry.", "editorial_resume_overflow");
}

/** @param {RenderModel} model @param {PdfSession} session */
async function letterLayout(model, session) {
  const family = resolveFamily(model.template.family, model.template.version);
  const fitTokens = [];
  for (const next of ["", "tight-1", "tight-2", "tight-3"]) {
    if (next) fitTokens.push(next);
    const html = renderDocument(model, "coverLetter", { fitVerified: true, fitTokens });
    if ((await session.measure(html, { bottomMarginIn: family.fit.bottomMarginIn })).fits) return html;
  }
  throw renderError("The approved letter exceeds US Letter. Review its length and retry.", "editorial_letter_overflow");
}

/**
 * @param {{ workDir:string, prepared:PreparedPacket, template?:string, signal?:AbortSignal }} input
 * @param {{ master?:boolean, openSession?:() => Promise<PdfSession|null> }} [options]
 */
async function renderPacket({ workDir, prepared, template, signal }, { master = false, openSession = openPdfSession } = {}) {
  signal?.throwIfAborted();
  if (!master && !prepared.letter) throw renderError("A paired packet needs an approved letter.", "editorial_letter_missing");
  const model = buildEditorialRenderModel(prepared, { master, template });
  await applyWorkflowEditorialMarks(model);
  await mkdir(workDir, { recursive: true, mode: 0o700 });
  const stage = await mkdtemp(join(workDir, ".editorial-"));
  let session;
  try {
    session = await openSession();
    if (!session) throw renderError("Start the configured local Chromium to print the reviewed packet.", "editorial_browser_unavailable");
    const print = await rasterizeMarks(model, session);
    const resume = await resumeLayout(print, session, master);
    const letter = master ? "" : await letterLayout(print, session);
    const outputs = master ? OUTPUTS.filter(file => file.document === "resume") : OUTPUTS;
    for (const file of outputs) {
      signal?.throwIfAborted();
      const path = join(stage, file.name);
      const isResume = file.document === "resume";
      const html = isResume ? resume.html : letter;
      if (file.format === "html") {
        await writeFile(path, html, { mode: 0o600 });
      } else if (file.format === "docx") {
        /* Word follows the print pages: a section continued on page two
           appears there under its repeated heading. */
        const paged = isResume && resume.cut !== undefined ? resumeCuts(model.documents.resume?.sections || [])[resume.cut].pages : null;
        const wordModel = paged
          ? { ...model, documents: { ...model.documents, resume: { .../** @type {NonNullable<RenderModel["documents"]["resume"]>} */ (model.documents.resume), sections: [...paged[0], ...paged[1]] } } }
          : model;
        await writeFile(path, buildDocx(wordModel, isResume ? "resume" : "cover_letter", {
          compact: isResume,
          pageBreakBeforeSection: isResume ? resume.pageBreakBeforeSection : undefined,
        }), { mode: 0o600 });
      } else {
        const pdf = await session.pdf(html, path);
        if (pdf.pages !== (isResume ? resume.pages : 1) || !pdf.tagged || pdf.blockedRequests || pdf.type3Fonts) {
          throw renderError("Check the exported PDF page count, embedded fonts and document tags before publishing.", "editorial_pdf_invalid");
        }
      }
    }
    signal?.throwIfAborted();
    for (const file of outputs) await rename(join(stage, file.name), join(workDir, file.name));
    return {
      family: model.template.family,
      templateVersion: model.template.version,
      files: outputs.map(file => ({ id: `${file.document}-${file.format}`, name: file.name, format: file.format, kind: file.document })),
      /* What page two repeats, so the factual audit can tell a continuation
         heading from unmapped text: the printed copies repeat the name. */
      continuation: resume.pages > 1
        ? { page: [prepared.candidate?.name || "", ...(resume.repeated || [])].filter(Boolean), word: [...(resume.repeated || [])] }
        : { page: [], word: [] },
      /* Roles printed under the employer heading above them, by position in
         the experience list: the audit expects that employer's name once. */
      headedAbove: headedAbove(prepared.resume.experience || [], resolveFamily(model.template.family, model.template.version)),
      /* Approved text the family repeats as page furniture (HTML and PDF only). */
      chrome: familyChrome(resolveFamily(model.template.family, model.template.version), prepared, resume.pages),
    };
  } finally {
    await session?.close();
    await rm(stage, { recursive: true, force: true });
  }
}

/** @param {Parameters<typeof renderPacket>[0] & {packetId?:string,role?:unknown,dossier?:unknown,brief?:unknown}} input */
export function renderWorkflowPacket(input) {
  return renderPacket(input);
}

/** @param {Parameters<typeof renderPacket>[0]} input */
export function renderEditorialMaster(input) {
  return renderPacket(input, { master: true });
}
