import { stripHtml } from "../browser/selectors/shared.ts";

/** Longest Summary (AD) cell discovery writes, ellipsis included. */
export const JOB_SUMMARY_MAX_LENGTH = 160;

// A short leading line with no sentence ending is a section heading.
const HEADING_MAX_WORDS = 6;
// Headings whose section describes the employer rather than the job.
const ABOUT_COMPANY_HEADING =
  /^(?:about\s+(?:us|the\s+company|the\s+team|our\s+company)|who\s+we\s+are|company\s+(?:overview|description)|our\s+(?:company|story|mission))\b/i;
// A label glued to the front of the first sentence ("About the role: ...").
const LEADING_LABEL =
  /^(?:about\s+(?:us|the\s+company|the\s+role|the\s+job|the\s+position|this\s+role)|who\s+we\s+are|job\s+description|job\s+summary|role\s+overview|overview|description|summary)\s*[:\-–—]\s*/i;
const HAS_BLOCK_TAG = /<(?:br|p|div|li|h[1-6]|ul|ol|tr|section)\b/i;
const BLOCK_BREAK =
  /<(?:br\s*\/?|\/p|\/div|\/li|\/h[1-6]|\/ul|\/ol|\/tr|\/section|li\b[^>]*|h[1-6]\b[^>]*)>/gi;

function isHeading(line: string): boolean {
  if (/[.!?]$/.test(line)) return false;
  const words = line.replace(/:$/, "").split(/\s+/).filter(Boolean);
  return words.length > 0 && words.length <= HEADING_MAX_WORDS;
}

function toLines(input: string): string[] {
  let html = String(input || "");
  // Greenhouse ships its description entity-encoded (&lt;p&gt;...).
  if (/&lt;\/?[a-z]/i.test(html)) {
    html = html
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"')
      .replace(/&amp;/gi, "&");
  }
  // In markup, raw line breaks are just wrapping; block tags mark the lines.
  if (HAS_BLOCK_TAG.test(html)) html = html.replace(/\s*[\r\n]+\s*/g, " ");
  return html
    .replace(BLOCK_BREAK, "\n")
    .split(/\r?\n/)
    .map((line) => stripHtml(line).replace(/^[•·▪◦*\-–—]\s+/, ""))
    .filter(Boolean);
}

/** Drop leading headings, and the whole section under an about-the-company heading. */
function dropLeadingBoilerplate(lines: string[]): string[] {
  let index = 0;
  while (index < lines.length && isHeading(lines[index])) {
    const aboutCompany = ABOUT_COMPANY_HEADING.test(lines[index]);
    index += 1;
    if (aboutCompany) {
      while (index < lines.length && !isHeading(lines[index])) index += 1;
    }
  }
  const rest = lines.slice(index);
  if (rest.length) return rest;
  // Nothing but the employer section: keep its text, minus the headings.
  const body = lines.filter((line) => !isHeading(line));
  return body.length ? body : lines;
}

function truncate(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  // Whole sentences read best when they fill most of the cell.
  const sentences = text.match(/[^.!?]+[.!?]+(?:\s+|$)/g) || [];
  let whole = "";
  for (const sentence of sentences) {
    if ((whole + sentence).trim().length > maxLength) break;
    whole += sentence;
  }
  whole = whole.trim();
  if (whole.length >= maxLength / 2) return whole;
  let cut = text.slice(0, maxLength - 1);
  // Never end on half of a surrogate pair (an emoji or other astral character).
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  const lastSpace = cut.lastIndexOf(" ");
  if (lastSpace > maxLength / 2) cut = cut.slice(0, lastSpace);
  return `${cut.replace(/[\s,;:\-–—(]+$/, "")}…`;
}

/**
 * One plain-text line for the Summary column (AD), drawn from a posting's
 * description: HTML removed, leading headings and an "About us" section
 * skipped, whitespace collapsed, and cut at a word boundary with "…" when
 * longer than maxLength. Returns "" for an empty description.
 */
export function buildJobSummary(
  descriptionText: string | undefined | null,
  maxLength: number = JOB_SUMMARY_MAX_LENGTH,
): string {
  const lines = dropLeadingBoilerplate(toLines(descriptionText || ""));
  const text = lines
    .join(" ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(LEADING_LABEL, "")
    .trim();
  if (!text) return "";
  return truncate(text, maxLength);
}
