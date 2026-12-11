// One plain-text line for the Pipeline Summary column (AD), drawn from a
// posting's description. See docs/DISCOVERY-JOB-SUMMARY-SPEC.md (Decision 5).
//
// Descriptions are untrusted third-party text, so this file avoids
// backtracking-prone patterns: HTML is walked with indexOf (linear), tag
// patterns are bounded, and the input is capped before any regex runs.

/** Longest Summary (AD) cell, in Unicode code points, ellipsis included. */
export const JOB_SUMMARY_MAX_LENGTH = 160;
/** Only the start of a description is read; summaries come from the top. */
export const JOB_SUMMARY_MAX_INPUT = 50_000;

type Block = { text: string; heading: boolean };

const BLOCK_TAGS = new Set([
  "p", "div", "li", "ul", "ol", "h1", "h2", "h3", "h4", "h5", "h6", "br", "tr", "td",
  "section", "article", "header", "footer", "blockquote",
]);
const HTML_HINT = /<\/?(?:p|div|li|ul|ol|h[1-6]|br|tr|td|section|article|header|footer|blockquote|strong|b|span|em|a)\b[^<>]{0,500}>/i;
const ENCODED_TAG = /&lt;\/?[a-z][^&<>]{0,500}&gt;/i;
const NAMED_ENTITIES: Record<string, string> = {
  nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", rsquo: "’", lsquo: "‘",
  ldquo: "“", rdquo: "”", mdash: "—", ndash: "–", hellip: "…", bull: "•",
};

// Sections that describe the employer, pay, perks or process, not the job.
const SKIP_HEADING =
  /^(?:about\s+(?:us|the\s+company|the\s+team|our\s+(?:company|team)|[\p{Lu}][\w&.'’ -]*)|who\s+we\s+are|our\s+(?:company|story|mission|values|culture|team|benefits)|company\s+(?:overview|description|background)|life\s+at\b|why\s+(?:join|work)|benefits|perks|what\s+we\s+offer|compensation|salary|pay(?:\s+range)?|total\s+rewards|equal\s+(?:employment\s+)?opportunity|eeo|diversity|accommodations?|privacy|how\s+to\s+apply|application\s+process|interview\s+process|location|our\s+commitment)\b/iu;
// Sections that describe the role itself.
const ROLE_HEADING =
  /^(?:about\s+(?:the|this)\s+(?:role|job|position|opportunity|team\s+and\s+role)|the\s+(?:role|job|position|opportunity)|role\s+(?:overview|summary|description)|job\s+(?:summary|description|overview)|position\s+(?:summary|overview|description)|overview|summary|description|what\s+you(?:'|’)?ll\s+(?:do|be\s+doing|work\s+on)|what\s+you\s+will\s+do|responsibilities|key\s+responsibilities|your\s+(?:role|impact|responsibilities|mission)|in\s+this\s+role|the\s+impact\s+you(?:'|’)?ll\s+have)\b/i;
// Whole-line forms for plain text: the label must be all there is.
const SKIP_HEADING_LINE = new RegExp(`${SKIP_HEADING.source.replace(/\\b$/, "")}$`, SKIP_HEADING.flags);
const ROLE_HEADING_LINE = new RegExp(`${ROLE_HEADING.source.replace(/\\b$/, "")}$`, ROLE_HEADING.flags);
// Plain text has no markup, so a heading is only a line that is a known label.
const PLAIN_HEADING_MAX_WORDS = 8;
const LEADING_LABEL =
  /^(?:about\s+(?:the|this)\s+(?:role|job|position)|job\s+(?:summary|description)|role\s+overview|position\s+summary|overview|summary|description)\s*[:\-–—]\s+/i;

const EMPLOYER_OPENERS = [
  /^founded\s+in\b/i,
  /^(?:we\s+are|we['’]re)\s+(?:a|an|the|one\s+of)\b/i,
  /^our\s+(?:mission|company|story|vision|team\s+is)\b/i,
  /^join\s+(?:us|our\s+team)\b(?!\s+as\b)/i,
  /\bequal\s+(?:employment\s+)?opportunity\s+employer\b/i,
  /\bis\s+an?\s+(?:equal\s+opportunity|e-verify|affirmative\s+action)\b/i,
  /\b(?:privacy\s+(?:notice|policy)|cookie\s+policy|we\s+use\s+cookies)\b/i,
];
const COMPANY_VERBS =
  "is|was|has|have|builds|helps|makes|creates|provides|offers|powers|develops|delivers|enables|believes|exists|operates|serves|designs|connects|brings|empowers|['’]s";

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function decodeEncodedMarkup(input: string): string {
  // Greenhouse ships content entity-encoded (&lt;p&gt;...). Decode once.
  if (!/<[a-z/]/i.test(input) && ENCODED_TAG.test(input)) {
    return input
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&amp;/gi, "&");
  }
  return input;
}

/** First JOB_SUMMARY_MAX_INPUT code units, never ending on half a surrogate pair (#8). */
function capInput(text: string): string {
  if (text.length <= JOB_SUMMARY_MAX_INPUT) return text;
  const code = text.charCodeAt(JOB_SUMMARY_MAX_INPUT - 1);
  return text.slice(0, code >= 0xd800 && code <= 0xdbff ? JOB_SUMMARY_MAX_INPUT - 1 : JOB_SUMMARY_MAX_INPUT);
}

function safeCodePoint(code: number): string {
  return Number.isInteger(code) && code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
    ? String.fromCodePoint(code)
    : " ";
}

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,8});/gi, (whole, body: string) => {
    if (body[0] === "#") {
      return safeCodePoint(
        body[1] === "x" || body[1] === "X" ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10),
      );
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? whole;
  });
}

/** Strip trailing colons and whitespace without a `[:\s]+$` scan. */
function trimLabel(text: string): string {
  let end = text.length;
  while (end > 0 && (text[end - 1] === ":" || /\s/.test(text[end - 1]))) end -= 1;
  return text.slice(0, end);
}

type HtmlToken =
  | { kind: "text"; text: string }
  | { kind: "tag"; name: string; closing: boolean };

/** Linear HTML tokenizer: indexOf only; script/style bodies are skipped. */
function tokenizeHtml(html: string): HtmlToken[] {
  const out: HtmlToken[] = [];
  const lower = html.toLowerCase();
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt < 0) {
      out.push({ kind: "text", text: html.slice(i) });
      break;
    }
    if (lt > i) out.push({ kind: "text", text: html.slice(i, lt) });
    const next = html[lt + 1] || "";
    if (!/[a-zA-Z/!]/.test(next)) {
      out.push({ kind: "text", text: "<" });
      i = lt + 1;
      continue;
    }
    if (html.startsWith("<!--", lt)) {
      // A comment runs to "-->", whatever ">" it holds.
      const end = html.indexOf("-->", lt + 4);
      i = end < 0 ? html.length : end + 3;
      continue;
    }
    // The tag ends at the first ">" outside a quoted attribute value. Each
    // character is visited once, so the walk stays linear.
    let gt = -1;
    let quote = "";
    for (let k = lt + 1; k < html.length; k += 1) {
      const ch = html[k];
      if (quote) {
        if (ch === quote) quote = "";
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ">") {
        gt = k;
        break;
      }
    }
    if (gt < 0) break; // an unterminated tag ends the readable text
    const closing = next === "/";
    let j = lt + (closing ? 2 : 1);
    let name = "";
    while (j < gt && name.length < 16 && /[a-zA-Z0-9]/.test(html[j])) name += html[j++].toLowerCase();
    i = gt + 1;
    if (!closing && (name === "script" || name === "style")) {
      const end = lower.indexOf(`</${name}`, i);
      const endGt = end < 0 ? -1 : html.indexOf(">", end);
      i = endGt < 0 ? html.length : endGt + 1;
      continue;
    }
    out.push({ kind: "tag", name, closing });
  }
  return out;
}

function cleanLine(text: string): string {
  return text
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F-\u009F\u2028\u2029]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[•·▪◦●○■□▸►*\-–—]+\s*/, "")
    .trim();
}

function htmlBlocks(html: string): Block[] {
  const blocks: Block[] = [];
  let inHeading = false;
  let parts: string[] = [];
  let boldDepth = 0;
  let textInBold = false;
  let textOutsideBold = false;
  const flush = () => {
    const text = cleanLine(parts.join(""));
    // A block whose whole text sits inside strong/b reads as a heading.
    const boldOnly = textInBold && !textOutsideBold && !/[.!?]$/.test(text);
    if (text) blocks.push({ text, heading: inHeading || boldOnly });
    parts = [];
    boldDepth = 0;
    textInBold = false;
    textOutsideBold = false;
  };
  for (const token of tokenizeHtml(html)) {
    if (token.kind === "text") {
      const text = decodeEntities(token.text);
      parts.push(text);
      if (text.trim()) {
        if (boldDepth > 0) textInBold = true;
        else textOutsideBold = true;
      }
      continue;
    }
    if (BLOCK_TAGS.has(token.name)) {
      flush();
      if (/^h[1-6]$/.test(token.name)) inHeading = !token.closing;
      continue;
    }
    if (token.name === "strong" || token.name === "b") {
      boldDepth = Math.max(0, boldDepth + (token.closing ? -1 : 1));
    }
    parts.push(" ");
  }
  flush();
  return blocks;
}

function plainBlocks(text: string): Block[] {
  let lines = text.split(/\r?\n+/).map(cleanLine).filter(Boolean);
  // Already-flattened text (one line) loses its blocks; sentences stand in,
  // so an employer opener can still be skipped.
  if (lines.length === 1) {
    lines = lines[0].split(/(?<=[.!?])\s+(?=[\p{Lu}"“])/u).map(cleanLine).filter(Boolean);
  }
  return lines
    .map((line) => {
      const label = trimLabel(line);
      const words = label.split(/\s+/).length;
      // The whole line must be a label ("Responsibilities"), or a short
      // unpunctuated line led by one ("Life at Acme"). "In this role you
      // will build APIs." starts with a label but is a sentence (#6).
      const whole = SKIP_HEADING_LINE.test(label) || ROLE_HEADING_LINE.test(label);
      const ledBy = SKIP_HEADING.test(label) || ROLE_HEADING.test(label);
      const known = whole || (ledBy && words <= 4 && !/[.!?]$/.test(label));
      // "Overview: We build..." is a label glued to text, not a heading.
      const glued = /:\s*\S/.test(line);
      return { text: line, heading: known && !glued && words <= PLAIN_HEADING_MAX_WORDS };
    });
}

function isEmployerBlurb(text: string, company: string): boolean {
  if (EMPLOYER_OPENERS.some((re) => re.test(text))) return true;
  const name = company.trim();
  if (!name) return false;
  const n = escapeRegExp(name);
  return (
    new RegExp(`^at\\s+${n}\\b`, "i").test(text) ||
    new RegExp(`^(?:the\\s+)?${n}(?:\\s*,[^,]{0,80},)?\\s+(?:${COMPANY_VERBS})\\b`, "i").test(text) ||
    new RegExp(`^(?:the\\s+)?${n}['’]s\\b`, "i").test(text)
  );
}

function pickBlock(blocks: Block[], company: string): string {
  let section: "neutral" | "role" | "skip" = "neutral";
  let fallback = "";
  for (const block of blocks) {
    if (block.heading) {
      const label = trimLabel(block.text);
      section = ROLE_HEADING.test(label) ? "role" : SKIP_HEADING.test(label) ? "skip" : "neutral";
      continue;
    }
    const text = block.text.replace(LEADING_LABEL, "").trim();
    if (!text || section === "skip") continue;
    if (/^(?:about\s+us|who\s+we\s+are)\s*[:\-–—]/i.test(block.text)) continue;
    if (isEmployerBlurb(text, company)) continue;
    if (section === "role") return text;
    if (!fallback) fallback = text;
  }
  return fallback;
}

function graphemes(text: string): string[] {
  if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
    return Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text), (s) => s.segment);
  }
  return Array.from(text);
}

function codePointLength(text: string): number {
  return Array.from(text).length;
}

/** Cut to at most `max` code points, on a grapheme boundary, ending in "…". */
export function truncateSummary(text: string, max: number = JOB_SUMMARY_MAX_LENGTH): string {
  if (text.length > max * 8) text = text.slice(0, max * 8); // bounded segmentation
  if (codePointLength(text) <= max) return text;
  const budget = max - 1; // room for the ellipsis
  let used = 0;
  let cut = "";
  for (const g of graphemes(text)) {
    const size = codePointLength(g);
    if (used + size > budget) break;
    cut += g;
    used += size;
  }
  const lastSpace = cut.lastIndexOf(" ");
  if (lastSpace > 0 && codePointLength(cut.slice(0, lastSpace)) > budget / 2) cut = cut.slice(0, lastSpace);
  cut = cut.replace(/[\s,;:\-–—(/&]+$/u, "");
  return `${cut}…`;
}

/**
 * Build the Summary line. Accepts HTML (raw or entity-encoded) or plain text.
 * Returns "" when the description is empty or holds only employer boilerplate.
 */
export function buildJobSummary(
  description: string | undefined | null,
  options: { company?: string; maxLength?: number } = {},
): string {
  const input = decodeEncodedMarkup(capInput(String(description || "")));
  if (!input.trim()) return "";
  const isHtml = HTML_HINT.test(input);
  const blocks = isHtml ? htmlBlocks(input) : plainBlocks(input);
  const picked = cleanLine(pickBlock(blocks, options.company || ""));
  if (!picked) return "";
  return truncateSummary(picked, options.maxLength ?? JOB_SUMMARY_MAX_LENGTH);
}

/** Re-clamp a summary from any source to one safe line for the AD cell. */
export function sanitizeJobSummary(value: unknown): string {
  if (typeof value !== "string") return "";
  const line = cleanLine(capInput(value));
  return line ? truncateSummary(line) : "";
}
