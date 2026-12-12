/* The fact check's PDF reader, part of JobBored so the check reads a PDF the
   same way on every machine. It used to shell out to Poppler (pdftotext,
   pdfinfo), which this Mac has from Homebrew but a fresh Mac and the CI
   runners do not, so there the check read nothing and every document
   "needed you" (Wave 9 C2).

   It reads what the PDF draws, not what JobBored meant to draw: every glyph
   in every page's content, forms included, through the font's own text
   mapping, in the order the page paints it (Chromium paints in document
   order). Anything it does not understand (encryption, compressed object
   streams, an unknown filter, a glyph with no text mapping) makes the whole
   file unreadable, so an unread glyph can never pass as checked. Invisible
   and off-page text is read like any other.

   Every glyph is kept as printed: a hyphen at a line end stays, so a wrapped
   "10-12" never reads as a printed "1012" (the documents set no automatic
   hyphenation, so every printed hyphen is text). The documents print no page
   numbers either, so every line is checked: a number anywhere on the page
   must be approved text. */
import { constants, inflateSync } from "node:zlib";

const MAX_INFLATED = 64_000_000;
const MAX_TEXT = 2_000_000;
const MAX_FORM_DEPTH = 8;
const MAX_PAGES = 200;
/* Chromium paints a space glyph for every space in the text, so most word
   breaks are explicit. Two boxes set side by side have none: there a gap
   this share of the font size wider than the line's usual letter gap (its
   letter-spacing) is a word break. */
const WORD_GAP = 0.15;
/* A gap a font size wide or more on one baseline is a separate column of
   text (a date beside a title), kept on its own line as pdftotext does. */
const COLUMN_GAP = 1;

class Name {
  /** @param {string} name */
  constructor(name) { this.name = name; }
}
class Ref {
  /** @param {number} num */
  constructor(num) { this.num = num; }
}
class Op {
  /** @param {string} op */
  constructor(op) { this.op = op; }
}
class Stream {
  /** @param {Record<string, any>} dict @param {Buffer} raw */
  constructor(dict, raw) { this.dict = dict; this.raw = raw; }
}

/** @param {string} message @returns {never} */
function unreadable(message) { throw new Error(`PDF: ${message}`); }

const SPACE = new Set([0, 9, 10, 12, 13, 32]);
const DELIMITER = new Set([..."()<>[]{}/%"].map((char) => char.charCodeAt(0)));
const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;

class Lexer {
  /** @param {Buffer} bytes @param {number} [pos] @param {boolean} [content] content-stream mode: bare words are operators */
  constructor(bytes, pos = 0, content = false) { this.bytes = bytes; this.pos = pos; this.content = content; }

  skipSpace() {
    const { bytes } = this;
    while (this.pos < bytes.length) {
      if (SPACE.has(bytes[this.pos])) this.pos++;
      else if (bytes[this.pos] === 37) while (this.pos < bytes.length && bytes[this.pos] !== 10 && bytes[this.pos] !== 13) this.pos++;
      else break;
    }
  }

  word() {
    const start = this.pos;
    while (this.pos < this.bytes.length && !SPACE.has(this.bytes[this.pos]) && !DELIMITER.has(this.bytes[this.pos])) this.pos++;
    return this.bytes.toString("latin1", start, this.pos);
  }

  /** @returns {boolean} */
  done() { this.skipSpace(); return this.pos >= this.bytes.length; }

  /** @returns {any} */
  value() {
    this.skipSpace();
    const { bytes } = this;
    if (this.pos >= bytes.length) unreadable("ended early");
    const char = bytes[this.pos];
    if (char === 91) {
      this.pos++;
      const list = [];
      for (;;) {
        this.skipSpace();
        if (bytes[this.pos] === 93) { this.pos++; return list; }
        list.push(this.value());
      }
    }
    if (char === 60 && bytes[this.pos + 1] === 60) {
      this.pos += 2;
      /** @type {Record<string, any>} */
      const dict = Object.create(null);
      for (;;) {
        this.skipSpace();
        if (bytes[this.pos] === 62 && bytes[this.pos + 1] === 62) { this.pos += 2; return dict; }
        const key = this.value();
        if (!(key instanceof Name)) unreadable("a dictionary key is not a name");
        dict[key.name] = this.value();
      }
    }
    if (char === 60) {
      const end = bytes.indexOf(62, this.pos);
      if (end < 0) unreadable("a hex string never ends");
      const hex = bytes.toString("latin1", this.pos + 1, end).replace(/\s+/g, "");
      if (/[^0-9a-f]/i.test(hex)) unreadable("a hex string has a non-hex character");
      this.pos = end + 1;
      return Buffer.from(hex.length % 2 ? `${hex}0` : hex, "hex");
    }
    if (char === 40) return this.literal();
    if (char === 47) {
      this.pos++;
      return new Name(this.word().replace(/#([0-9a-f]{2})/gi, (_all, hex) => String.fromCharCode(parseInt(hex, 16))));
    }
    if (DELIMITER.has(char)) unreadable(`unexpected "${String.fromCharCode(char)}"`);
    const token = this.word();
    if (NUMBER.test(token)) {
      const number = Number(token);
      if (!this.content && /^\d+$/.test(token)) {
        // "12 0 R" is a reference to object 12.
        const mark = this.pos;
        this.skipSpace();
        const generation = this.word();
        this.skipSpace();
        if (/^\d+$/.test(generation) && bytes[this.pos] === 82 && (this.pos + 1 >= bytes.length || SPACE.has(bytes[this.pos + 1]) || DELIMITER.has(bytes[this.pos + 1]))) {
          this.pos++;
          return new Ref(number);
        }
        this.pos = mark;
      }
      return number;
    }
    if (token === "true") return true;
    if (token === "false") return false;
    if (token === "null") return null;
    if (this.content && token) return new Op(token);
    return unreadable(`unexpected "${token.slice(0, 20)}"`);
  }

  literal() {
    const { bytes } = this;
    /** @type {number[]} */
    const out = [];
    let depth = 0;
    this.pos++;
    while (this.pos < bytes.length) {
      const char = bytes[this.pos++];
      if (char === 92) {
        const next = bytes[this.pos++];
        const escaped = { 110: 10, 114: 13, 116: 9, 98: 8, 102: 12 }[/** @type {110} */ (next)];
        if (escaped !== undefined) out.push(escaped);
        else if (next >= 48 && next <= 55) {
          let octal = next - 48;
          for (let more = 0; more < 2 && bytes[this.pos] >= 48 && bytes[this.pos] <= 55; more++) octal = octal * 8 + bytes[this.pos++] - 48;
          out.push(octal & 255);
        } else if (next === 13) { if (bytes[this.pos] === 10) this.pos++; } else if (next !== 10) out.push(next);
      } else if (char === 40) { depth++; out.push(char); } else if (char === 41) {
        if (!depth) return Buffer.from(out);
        depth--;
        out.push(char);
      } else if (char === 13) {
        if (bytes[this.pos] === 10) this.pos++;
        out.push(10);
      } else out.push(char);
    }
    return unreadable("a string never ends");
  }
}

/** Every numbered object in the file, read front to back so nothing inside a stream is taken for an object. @param {Buffer} bytes */
function readObjects(bytes) {
  const text = bytes.toString("latin1");
  /** @type {Map<number, any>} */
  const objects = new Map();
  const header = /(?<![\d.])(\d+)\s+\d+\s+obj\b/g;
  for (let match = header.exec(text); match; match = header.exec(text)) {
    const lexer = new Lexer(bytes, match.index + match[0].length);
    let value = lexer.value();
    lexer.skipSpace();
    if (text.startsWith("stream", lexer.pos)) {
      if (!value || typeof value !== "object" || Array.isArray(value)) unreadable("a stream has no dictionary");
      let start = lexer.pos + 6;
      if (bytes[start] === 13) start++;
      if (bytes[start] === 10) start++;
      const length = value.Length;
      let end = typeof length === "number" && length >= 0 && /^\s*endstream/.test(text.slice(start + length, start + length + 12)) ? start + length : -1;
      if (end < 0) {
        end = text.indexOf("endstream", start);
        if (end < 0) unreadable("a stream never ends");
        while (end > start && (bytes[end - 1] === 10 || bytes[end - 1] === 13)) end--;
      }
      value = new Stream(value, bytes.subarray(start, end));
      lexer.pos = text.indexOf("endstream", end) + 9;
    }
    objects.set(Number(match[1]), value);
    header.lastIndex = lexer.pos;
  }
  return { objects, text };
}

/** @param {Buffer} bytes */
function openDocument(bytes) {
  const { objects, text } = readObjects(bytes);
  /** @param {any} value @returns {any} */
  const resolve = (value) => {
    for (let hops = 0; value instanceof Ref; hops++) {
      if (hops > 32 || !objects.has(value.num)) unreadable("a reference points nowhere");
      value = objects.get(value.num);
    }
    return value;
  };
  for (const trailer of text.matchAll(/trailer\s*<</g)) {
    if (new Lexer(bytes, /** @type {number} */ (trailer.index) + 7).value().Encrypt !== undefined) unreadable("the file is encrypted");
  }
  /** @type {Record<string, any>[]} */
  const catalogs = [];
  for (const value of objects.values()) {
    const dict = value instanceof Stream ? value.dict : value;
    const type = dict && typeof dict === "object" ? resolve(dict.Type) : null;
    if (type instanceof Name && type.name === "ObjStm") unreadable("objects are packed in a compressed stream");
    if (type instanceof Name && type.name === "XRef" && dict.Encrypt !== undefined) unreadable("the file is encrypted");
    if (type instanceof Name && type.name === "Catalog") catalogs.push(dict);
  }
  if (catalogs.length !== 1) unreadable("there is no single document catalog");
  return { resolve, catalog: catalogs[0] };
}

/** @param {Stream} stream @param {(value: any) => any} resolve */
function decodeStream(stream, resolve) {
  const filter = resolve(stream.dict.Filter);
  const filters = (Array.isArray(filter) ? filter : filter ? [filter] : []).map(resolve);
  const parms = resolve(stream.dict.DecodeParms);
  let data = stream.raw;
  for (const [index, entry] of filters.entries()) {
    const name = entry instanceof Name ? entry.name : "";
    const parm = resolve(Array.isArray(parms) ? parms[index] : parms);
    if (name !== "FlateDecode" && name !== "Fl") unreadable(`unsupported stream filter ${name || "?"}`);
    if (parm && resolve(parm.Predictor) > 1) unreadable("unsupported stream predictor");
    data = inflateSync(data, { maxOutputLength: MAX_INFLATED, finishFlush: constants.Z_SYNC_FLUSH });
  }
  return data;
}

/** @param {Buffer} bytes UTF-16BE */
function utf16(bytes) {
  let text = "";
  for (let at = 0; at + 1 < bytes.length; at += 2) text += String.fromCharCode(bytes.readUInt16BE(at));
  return text;
}

/** @param {Buffer} bytes */
function codeOf(bytes) { return bytes.reduce((code, byte) => code * 256 + byte, 0); }

/** A ToUnicode CMap: code to text. @param {Buffer} data */
function parseToUnicode(data) {
  /** @type {Map<number, string>} */
  const map = new Map();
  const lexer = new Lexer(data, 0, true);
  /** @type {any[]} */
  let operands = [];
  while (!lexer.done()) {
    const value = lexer.value();
    if (!(value instanceof Op)) { operands.push(value); continue; }
    if (value.op === "endbfchar") {
      for (let at = 0; at + 1 < operands.length; at += 2) {
        if (Buffer.isBuffer(operands[at]) && Buffer.isBuffer(operands[at + 1])) map.set(codeOf(operands[at]), utf16(operands[at + 1]));
      }
    } else if (value.op === "endbfrange") {
      for (let at = 0; at + 2 < operands.length; at += 3) {
        const [low, high, target] = operands.slice(at, at + 3);
        if (!Buffer.isBuffer(low) || !Buffer.isBuffer(high)) unreadable("a text mapping range is malformed");
        const first = codeOf(low);
        const last = codeOf(high);
        if (last < first || last - first > 65_535) unreadable("a text mapping range is malformed");
        for (let code = first; code <= last; code++) {
          if (Array.isArray(target)) {
            if (Buffer.isBuffer(target[code - first])) map.set(code, utf16(target[code - first]));
          } else if (Buffer.isBuffer(target) && target.length >= 2) {
            const units = utf16(target);
            map.set(code, units.slice(0, -1) + String.fromCharCode(units.charCodeAt(units.length - 1) + code - first));
          } else unreadable("a text mapping range is malformed");
        }
      }
    }
    operands = [];
  }
  return map;
}

/* Fonts with no ToUnicode map are read only where the encoding leaves no
   doubt: printable ASCII in a standard encoding. Anything else is unread. */
/** @param {Record<string, any>} font @param {(value: any) => any} resolve @returns {(code: number) => string | undefined} */
function simpleEncoding(font, resolve) {
  const encoding = resolve(font.Encoding);
  const base = encoding instanceof Name ? encoding.name : resolve(encoding?.BaseEncoding)?.name || "StandardEncoding";
  if (!["StandardEncoding", "WinAnsiEncoding", "MacRomanEncoding"].includes(base)) return () => undefined;
  /** @type {Map<number, string | undefined>} */
  const differences = new Map();
  const list = resolve(encoding?.Differences);
  if (Array.isArray(list)) {
    let code = 0;
    for (const entry of list.map(resolve)) {
      if (typeof entry === "number") code = entry;
      else if (entry instanceof Name) {
        const uni = /^uni([0-9A-F]{4})$/.exec(entry.name);
        differences.set(code++, uni ? String.fromCharCode(parseInt(uni[1], 16)) : /^[A-Za-z]$/.test(entry.name) ? entry.name : undefined);
      }
    }
  }
  return (code) => {
    if (differences.has(code)) return differences.get(code);
    if (code < 32 || code > 126) return undefined;
    if (base === "StandardEncoding" && code === 39) return "’";
    if (base === "StandardEncoding" && code === 96) return "‘";
    return String.fromCharCode(code);
  };
}

/** @typedef {{twoByte: boolean, text: (code: number) => string, width: (code: number) => number}} Font */

/** @param {any} value @param {(value: any) => any} resolve @param {WeakMap<object, Font>} cache @returns {Font} */
function loadFont(value, resolve, cache) {
  const font = resolve(value);
  if (!font || typeof font !== "object") unreadable("a font is missing");
  const cached = cache.get(font);
  if (cached) return cached;
  const subtype = resolve(font.Subtype)?.name;
  const toUnicode = resolve(font.ToUnicode);
  const mapped = toUnicode instanceof Stream ? parseToUnicode(decodeStream(toUnicode, resolve)) : null;
  /** @type {(code: number) => number} */
  let width;
  let twoByte = false;
  /** @type {(code: number) => string | undefined} */
  let fallback = () => undefined;
  if (subtype === "Type0") {
    const encoding = resolve(font.Encoding);
    if (!(encoding instanceof Name) || !["Identity-H", "Identity-V"].includes(encoding.name)) unreadable("a font uses an unsupported encoding");
    twoByte = true;
    const descendant = resolve(resolve(font.DescendantFonts)?.[0]) || {};
    const fallbackWidth = Number(resolve(descendant.DW) ?? 1000);
    /** @type {Map<number, number>} */
    const widths = new Map();
    const list = (resolve(descendant.W) || []).map(resolve);
    for (let at = 0; at < list.length;) {
      const first = list[at];
      if (Array.isArray(list[at + 1])) {
        resolve(list[at + 1]).forEach((/** @type {any} */ entry, /** @type {number} */ index) => widths.set(first + index, Number(resolve(entry))));
        at += 2;
      } else {
        for (let code = first; code <= list[at + 1] && code - first <= 65_535; code++) widths.set(code, Number(list[at + 2]));
        at += 3;
      }
    }
    width = (code) => (widths.get(code) ?? fallbackWidth) / 1000;
  } else {
    const first = Number(resolve(font.FirstChar) ?? 0);
    const widths = (resolve(font.Widths) || []).map(resolve);
    const matrix = subtype === "Type3" ? (resolve(font.FontMatrix) || []).map(resolve) : null;
    const scale = matrix ? Number(matrix[0]) : 1 / 1000;
    // Without widths a glyph is taken as half the font size wide: it only places word gaps.
    width = (code) => (typeof widths[code - first] === "number" ? widths[code - first] * scale : 0.5);
    if (subtype !== "Type3") fallback = simpleEncoding(font, resolve);
  }
  /** @type {Font} */
  const loaded = {
    twoByte,
    width,
    text: (code) => {
      const text = mapped?.get(code) ?? fallback(code);
      if (text === undefined) unreadable("a glyph has no text mapping");
      return text;
    },
  };
  cache.set(font, loaded);
  return loaded;
}

/** @param {number[]} m @param {number[]} n */
function multiply(m, n) {
  return [
    m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5],
  ];
}

/** @typedef {{text: string, x: number, y: number, endX: number, size: number}} Glyph */

/** Every glyph a page paints, in paint order. @param {Buffer} content @param {Record<string, any>} resources @param {(value: any) => any} resolve @param {WeakMap<object, Font>} fonts @param {number[]} ctm @param {Glyph[]} out @param {number} depth */
function paintText(content, resources, resolve, fonts, ctm, out, depth) {
  if (depth > MAX_FORM_DEPTH) unreadable("forms nest too deep");
  const identity = [1, 0, 0, 1, 0, 0];
  let state = { ctm, font: /** @type {Font | null} */ (null), size: 0, charSpace: 0, wordSpace: 0, scale: 1, leading: 0, rise: 0 };
  /** @type {typeof state[]} */
  const saved = [];
  let tm = identity;
  let tlm = identity;
  const lexer = new Lexer(content, 0, true);
  /** @type {any[]} */
  let operands = [];
  const fontOf = (/** @type {string} */ name) => loadFont(resolve(resolve(resources?.Font)?.[name]), resolve, fonts);
  const moveTo = (/** @type {number} */ tx, /** @type {number} */ ty) => { tlm = multiply([1, 0, 0, 1, tx, ty], tlm); tm = tlm; };
  /** @param {Buffer} string */
  const show = (string) => {
    const { font } = state;
    if (!font) unreadable("text is shown with no font");
    if (!Buffer.isBuffer(string)) unreadable("text is not a string");
    if (font.twoByte && string.length % 2) unreadable("two-byte text has an odd length");
    for (let at = 0; at < string.length; at += font.twoByte ? 2 : 1) {
      const code = font.twoByte ? string.readUInt16BE(at) : string[at];
      const trm = multiply(multiply([state.size * state.scale, 0, 0, state.size, 0, state.rise], tm), state.ctm);
      const advance = font.width(code);
      out.push({ text: font.text(code), x: trm[4], y: trm[5], endX: trm[4] + advance * trm[0], size: Math.hypot(trm[2], trm[3]) || Math.hypot(trm[0], trm[1]) });
      const space = !font.twoByte && code === 32 ? state.wordSpace : 0;
      tm = multiply([1, 0, 0, 1, (advance * state.size + state.charSpace + space) * state.scale, 0], tm);
    }
  };
  while (!lexer.done()) {
    const value = lexer.value();
    if (!(value instanceof Op)) { operands.push(value); continue; }
    const args = operands;
    operands = [];
    switch (value.op) {
      case "q": saved.push({ ...state }); break;
      case "Q": state = saved.pop() || state; break;
      case "cm": state.ctm = multiply(args.slice(-6), state.ctm); break;
      case "BT": tm = identity; tlm = identity; break;
      case "Tf": state.font = fontOf(args[0]?.name); state.size = Number(args[1]); break;
      case "Tc": state.charSpace = Number(args[0]); break;
      case "Tw": state.wordSpace = Number(args[0]); break;
      case "Tz": state.scale = Number(args[0]) / 100; break;
      case "TL": state.leading = Number(args[0]); break;
      case "Ts": state.rise = Number(args[0]); break;
      case "Td": moveTo(Number(args[0]), Number(args[1])); break;
      case "TD": state.leading = -Number(args[1]); moveTo(Number(args[0]), Number(args[1])); break;
      case "Tm": tlm = args.slice(-6).map(Number); tm = tlm; break;
      case "T*": moveTo(0, -state.leading); break;
      case "Tj": show(args[0]); break;
      case "'": moveTo(0, -state.leading); show(args[0]); break;
      case "\"": state.wordSpace = Number(args[0]); state.charSpace = Number(args[1]); moveTo(0, -state.leading); show(args[2]); break;
      case "TJ":
        for (const entry of Array.isArray(args[0]) ? args[0] : unreadable("TJ without a list")) {
          if (typeof entry === "number") tm = multiply([1, 0, 0, 1, (-entry / 1000) * state.size * state.scale, 0], tm);
          else show(entry);
        }
        break;
      case "ID": {
        // Inline image data is binary: skip to its end marker.
        const end = content.toString("latin1", lexer.pos).search(/\sEI(?:\s|$)/);
        if (end < 0) unreadable("an inline image never ends");
        lexer.pos += end + 3;
        break;
      }
      case "Do": {
        const object = resolve(resolve(resources?.XObject)?.[args[0]?.name]);
        if (object instanceof Stream && resolve(object.dict.Subtype)?.name === "Form") {
          const matrix = (resolve(object.dict.Matrix) || identity).map(resolve);
          paintText(decodeStream(object, resolve), resolve(object.dict.Resources) || resources, resolve, fonts, multiply(matrix, state.ctm), out, depth + 1);
        }
        break;
      }
      default: break;
    }
  }
}

/** Glyphs to lines: a new line where the baseline moves, the pen jumps back or a column starts. @param {Glyph[]} glyphs */
function glyphLines(glyphs) {
  /** @type {Glyph[][]} */
  const rows = [];
  for (const glyph of glyphs) {
    const row = rows.at(-1);
    const last = row?.at(-1);
    const size = glyph.size || 1;
    if (!row || !last || Math.abs(glyph.y - last.y) > 0.5 * Math.max(size, last.size || 1) || glyph.x < last.endX - 0.5 * size || glyph.x - last.endX > COLUMN_GAP * size) rows.push([glyph]);
    else row.push(glyph);
  }
  const blank = (/** @type {Glyph} */ glyph) => !glyph.text.trim();
  return rows.map((row) => {
    const gaps = row.slice(1).flatMap((glyph, at) => (blank(glyph) || blank(row[at]) ? [] : [glyph.x - row[at].endX])).sort((a, b) => a - b);
    const letterGap = Math.max(0, gaps[Math.floor(gaps.length / 2)] ?? 0);
    let text = row[0].text;
    for (let at = 1; at < row.length; at++) {
      const glyph = row[at];
      const gap = glyph.x - row[at - 1].endX;
      if (!blank(glyph) && !blank(row[at - 1]) && gap - letterGap > WORD_GAP * (glyph.size || 1)) text += " ";
      text += glyph.text;
    }
    return text.replace(/\s+/gu, " ").trim();
  }).filter(Boolean);
}

/**
 * The text lines and link targets of a PDF, read by JobBored itself.
 * @param {Buffer} bytes
 * @returns {{lines: string[], links: string[], issues: string[]}}
 */
export function readPdf(bytes) {
  if (!bytes.subarray(0, 5).equals(Buffer.from("%PDF-"))) unreadable("not a PDF");
  const { resolve, catalog } = openDocument(bytes);
  /** @type {WeakMap<object, Font>} */
  const fonts = new WeakMap();
  /** @type {string[]} */
  const lines = [];
  /** @type {string[]} */
  const links = [];
  /** @type {string[]} */
  const issues = [];
  let pages = 0;
  /** @param {any} node @param {any} resources @param {number} depth */
  const walk = (node, resources, depth) => {
    const page = resolve(node);
    if (!page || typeof page !== "object" || depth > 32) unreadable("the page tree is malformed");
    const own = resolve(page.Resources) || resources;
    const kids = resolve(page.Kids);
    if (Array.isArray(kids)) { for (const kid of kids) walk(kid, own, depth + 1); return; }
    if (++pages > MAX_PAGES) unreadable("too many pages");
    const contents = resolve(page.Contents);
    const streams = (Array.isArray(contents) ? contents.map(resolve) : contents ? [contents] : []);
    const data = Buffer.concat(streams.flatMap((stream) => (stream instanceof Stream ? [decodeStream(stream, resolve), Buffer.from("\n")] : unreadable("page content is not a stream"))));
    /** @type {Glyph[]} */
    const glyphs = [];
    paintText(data, own, resolve, fonts, [1, 0, 0, 1, 0, 0], glyphs, 0);
    lines.push(...glyphLines(glyphs));
    for (const entry of resolve(page.Annots) || []) {
      const annotation = resolve(entry);
      if (resolve(annotation?.Subtype)?.name !== "Link") {
        issues.push("The PDF export contains an annotation that is not a link.");
        continue;
      }
      const action = resolve(annotation.A);
      if (resolve(action?.S)?.name !== "URI") continue;
      const target = resolve(action.URI);
      if (Buffer.isBuffer(target)) links.push(target[0] === 0xfe && target[1] === 0xff ? utf16(target.subarray(2)) : target.toString("latin1"));
    }
  };
  walk(catalog.Pages, null, 0);
  if (!pages) unreadable("there are no pages");
  if (lines.reduce((total, line) => total + line.length, 0) > MAX_TEXT) unreadable("too much text");
  return { lines, links, issues: [...new Set(issues)] };
}
