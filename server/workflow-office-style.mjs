import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { voiceProfilePath, parseVoiceProfile } from "./materials-voice-profile.mjs";

export const OFFICE_STYLE_ID = "office-v3";
export const LEGACY_STYLE_ID = "legacy";
export const STYLE_SCOPE = Object.freeze(["resume", "coverLetter"]);

/** @typedef {"job" | "client" | "prospect"} WorkflowAudience */
/** @typedef {{id: "office-v3" | "legacy", revision: string, hash: string, scope: readonly string[], rules: readonly string[], avoid: readonly string[]}} EditorialStyle */
/** @typedef {EditorialStyle & {id: "office-v3"}} OfficeStyle */

const RULES = Object.freeze({
  opening: ["choose one real detail", "start with a useful detail", "verified observation"],
  bridge: ["select one or two examples", "genuine link", "grounded bridge"],
  close: ["one first move", "one ask", "one proportionate invitation"],
  ownership: ["ownership and meaning", "level of ownership", "preserve the source"],
  rhythm: ["read aloud", "read it aloud", "natural contractions"],
});
const AVOID = ["I'm writing to express my interest", "perfect fit", "proven track record", "revolutionize", "game-changing", "unlock the full potential", "keen interest", "results-driven professional"];

/** @param {string | Buffer} value */
export function workflowSha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

/** @param {string} code @param {string} message @param {number} [statusCode] */
export function workflowOfficeError(code, message, statusCode = 422) {
  return Object.assign(new Error(message), { code, statusCode });
}

/** @param {unknown} value @returns {WorkflowAudience | undefined} */
export function normalizeWorkflowAudience(value) {
  if (value === undefined || value === null || value === "") return undefined;
  if (value === "job" || value === "role" || value === "application") return "job";
  if (value === "client" || value === "consulting" || value === "consulting_client") return "client";
  if (value === "prospect" || value === "introduction" || value === "prospect_intro") return "prospect";
  throw workflowOfficeError("unknown_audience", "Choose a job, client or prospect audience.", 400);
}

/** @param {unknown} value @returns {"office-v3" | "legacy" | undefined} */
export function normalizeOfficeStyleId(value) {
  if (value === undefined || value === null || value === "") return undefined;
  if (value === OFFICE_STYLE_ID || value === LEGACY_STYLE_ID) return value;
  throw workflowOfficeError("unknown_style", "Choose Office V3 or the existing voice.", 400);
}

/**
 * Only this small vocabulary of recognized editorial controls crosses the
 * style boundary. Arbitrary prose, examples, URLs and commands stay on disk.
 * @param {string} markdown @returns {OfficeStyle}
 */
export function compileOfficeStyle(markdown) {
  if (Buffer.byteLength(markdown) > 65_536 || markdown.includes("\0")) {
    throw workflowOfficeError("office_style_invalid", "Office V3 must be a readable curated Markdown guide.");
  }
  const header = markdown.split(/^##\s/m, 1)[0];
  const revision = /\b(?:source )?revision\s*:?\s*`?([a-f0-9]{7,64})(?=`|[\s.,]|$)/i.exec(header)?.[1]?.toLowerCase();
  if (!revision || !/^#\s+Office V3\b/im.test(header)) {
    throw workflowOfficeError("office_style_invalid", "The Office V3 guide needs its approved source revision.");
  }
  const sections = [...markdown.matchAll(/^##[ \t]+([^\n]+)\n([\s\S]*?)(?=^##[ \t]+|(?![\s\S]))/gm)];
  // Match known controls only in the ordinary rule sections. The comparison
  // examples and source notes are never interpreted as editorial controls.
  const ruleSections = sections
    .filter(([, head]) => /^(voice summary|what my writing should sound like|cover letter voice rules|calibration for the resume|calibration for the final edit)$/i.test(head.trim()))
    .map(([, , body]) => body.toLowerCase()).join("\n");
  const rules = Object.keys(RULES).filter((key) => RULES[/** @type {keyof typeof RULES} */ (key)].some((phrase) => ruleSections.includes(phrase)));
  const avoidSection = sections.find(([, heading]) => /^phrases to avoid$/i.test(heading.trim()))?.[2]?.toLowerCase() || "";
  const avoid = AVOID.filter((phrase) => avoidSection.includes(phrase.toLowerCase()));
  if (!rules.length) throw workflowOfficeError("office_style_invalid", "Office V3 needs at least one recognized editorial rule.");
  return Object.freeze({ id: OFFICE_STYLE_ID, revision, hash: workflowSha256(markdown), scope: STYLE_SCOPE, rules: Object.freeze(rules), avoid: Object.freeze(avoid) });
}

/** @param {string} [path] */
export async function loadOfficeStyle(path = process.env.JOBBORED_EDITORIAL_STYLE_PATH || join(process.env.JOBBORED_HOME || join(homedir(), ".jobbored"), "profile", "JobBored-Office-V3-Style.md")) {
  const markdown = await readFile(path, "utf8").catch(() => {
    throw workflowOfficeError("office_style_missing", "Place the approved Office V3 guide in the local profile, then retry.");
  });
  return compileOfficeStyle(markdown);
}

/**
 * Existing voice files stay in their original profile. A local packet can
 * use their compatible editorial controls without copying factual sections.
 * @param {string} [path] @returns {Promise<EditorialStyle | null>}
 */
export async function loadWorkflowLegacyVoice(path = voiceProfilePath()) {
  const markdown = await readFile(path, "utf8").catch(() => "");
  if (!markdown || Buffer.byteLength(markdown) > 65_536) return null;
  const legacy = parseVoiceProfile(markdown, path);
  const guide = legacy.guideText.toLowerCase();
  const legacyRules = {
    opening: /\bgenuine interest\b|\bspecific (?:problem|detail|observation)\b|\bverifiable\b/,
    bridge: /\bconnect\b|\bproof points?\b|\btransferable\b/,
    close: /\bnext step\b|\binvitation\b|\bone ask\b/,
    ownership: /\bownership\b|\battribut(?:e|ion)\b|\bfactual\b/,
    rhythm: /\bplain language\b|\bshort sentences?\b|\bconversational\b|\bread aloud\b/,
  };
  const rules = Object.keys(legacyRules).filter((key) => legacyRules[/** @type {keyof typeof legacyRules} */ (key)].test(guide));
  const avoid = AVOID.filter((phrase) => legacy.avoid.some(({ note }) => note.toLowerCase().includes(phrase.toLowerCase())));
  if (!rules.length && !avoid.length) return null;
  const hash = workflowSha256(markdown);
  return { id: LEGACY_STYLE_ID, revision: hash.slice(0, 12), hash, scope: STYLE_SCOPE, rules, avoid };
}

/** @param {EditorialStyle} style */
export function officeStyleMetadata({ id, revision, hash, scope }) {
  return { id, revision, hash, scope };
}

/** @param {OfficeStyle} style @param {WorkflowAudience} [audience] @returns {import("./materials-voice-profile.mjs").VoiceProfile} */
export function officeVoiceProfile(style, audience = "job") {
  const relationship = {
    job: "Write to a hiring team as a future colleague. Make a concrete invitation to discuss the work.",
    client: "Write to a client with a stated brief. Suggest a bounded pilot and how they might judge it.",
    prospect: "Write a short introduction to a cold prospect. Ask one low-pressure question about a verifiable observation.",
  }[audience];
  const instructions = {
    opening: "Open on a real specific recipient detail. Keep unknowns in question form.",
    bridge: "Connect one or two approved examples to the priority in plain language.",
    close: "Make one proportionate ask. Describe proposed work as future work.",
    ownership: "Keep titles, dates, attribution, ownership, timeframe, units and realized versus forecast status as approved. Match résumé action verbs to the source ownership.",
    rhythm: "Read each sentence for cadence. Use natural contractions in the letter and compact achievement lines in the résumé.",
  };
  return {
    path: OFFICE_STYLE_ID, guideText: [relationship, ...style.rules.map((rule) => instructions[/** @type {keyof typeof instructions} */ (rule)])].join("\n"),
    facts: [], signatureLines: [], signatureTellLines: [], links: [], samples: [], hookPatterns: [], examples: [],
    avoid: style.avoid.map((phrase) => ({ pattern: phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), note: phrase })),
  };
}
