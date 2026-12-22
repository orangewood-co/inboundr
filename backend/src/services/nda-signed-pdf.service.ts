import { readFile } from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";
import fontkit from "@pdf-lib/fontkit";
import {
  EncryptedPDFError,
  PDFDocument,
  degrees,
  rgb,
  setCharacterSpacing,
  type Color,
  type PDFFont,
  type PDFImage,
  type PDFPage,
} from "pdf-lib";
import {
  NdaPdfError,
  type BuildSignedNdaPdfInput,
  type BuiltSignedNdaPdf,
  type InspectedPdf,
  type SignedPdfEvent,
  type SignedPdfField,
  type SignedPdfSigner,
} from "./nda-pdf.types";

/* ------------------------------------------------------------------ */
/* Loading                                                              */
/* ------------------------------------------------------------------ */

const ENCRYPTED_MESSAGE =
  "This PDF is password-protected or has editing restrictions. Remove the password or restrictions (for example, save or print it as a new PDF) and upload it again.";
const UNREADABLE_MESSAGE = "This PDF could not be read. Try re-exporting it and uploading again.";
const NO_PAGES_MESSAGE = "This PDF has no pages.";

function isEncryptedPdfError(err: unknown): boolean {
  // pdf-lib's errors are ES5-compiled, so `instanceof` fails at runtime.
  return (
    err instanceof EncryptedPDFError ||
    (err instanceof Error && err.message.includes("is encrypted"))
  );
}

async function openPdf(buffer: Buffer): Promise<{ pdf: PDFDocument; pages: PDFPage[] }> {
  let pdf: PDFDocument;
  try {
    pdf = await PDFDocument.load(buffer, { updateMetadata: false });
  } catch (err) {
    throw new NdaPdfError(isEncryptedPdfError(err) ? ENCRYPTED_MESSAGE : UNREADABLE_MESSAGE);
  }
  // pdf-lib parses leniently: a damaged file can load and only fail once the
  // page tree is touched.
  let pages: PDFPage[];
  try {
    pages = pdf.getPages();
  } catch {
    throw new NdaPdfError(UNREADABLE_MESSAGE);
  }
  if (pages.length === 0) throw new NdaPdfError(NO_PAGES_MESSAGE);
  return { pdf, pages };
}

export async function inspectPdf(buffer: Buffer): Promise<InspectedPdf> {
  const { pages } = await openPdf(buffer);
  return { pageCount: pages.length };
}

/* ------------------------------------------------------------------ */
/* Fonts and text                                                       */
/* ------------------------------------------------------------------ */

const FONTS_DIR = path.join(import.meta.dir, "..", "assets", "fonts");

const FONT_FILES = {
  sans: "IBMPlexSans-Regular.ttf",
  sansMedium: "IBMPlexSans-Medium.ttf",
  sansSemiBold: "IBMPlexSans-SemiBold.ttf",
  mono: "IBMPlexMono-Regular.ttf",
  serif: "Newsreader-SemiBold.ttf",
} as const;
type FontKey = keyof typeof FONT_FILES;

/** Cap height as a fraction of the font size, used to centre text optically. */
const CAP_HEIGHT: Record<FontKey, number> = {
  sans: 0.698,
  sansMedium: 0.698,
  sansSemiBold: 0.698,
  mono: 0.698,
  serif: 0.67,
};

interface Face {
  key: FontKey;
  font: PDFFont;
  glyphs: Set<number>;
}

const fontFiles = new Map<FontKey, Promise<Uint8Array>>();
const glyphSets = new Map<FontKey, Set<number>>();

function fontBytes(key: FontKey): Promise<Uint8Array> {
  let bytes = fontFiles.get(key);
  if (!bytes) {
    bytes = readFile(path.join(FONTS_DIR, FONT_FILES[key])).then((file) => new Uint8Array(file));
    bytes.catch(() => fontFiles.delete(key));
    fontFiles.set(key, bytes);
  }
  return bytes;
}

/** Embeds each font at most once per document, and only when first used. */
function fontLoader(pdf: PDFDocument): (key: FontKey) => Promise<Face> {
  pdf.registerFontkit(fontkit);
  const faces = new Map<FontKey, Promise<Face>>();
  return (key) => {
    let face = faces.get(key);
    if (!face) {
      face = fontBytes(key).then(async (bytes) => {
        const font = await pdf.embedFont(bytes, { subset: true });
        let glyphs = glyphSets.get(key);
        if (!glyphs) {
          glyphs = new Set(font.getCharacterSet());
          glyphSets.set(key, glyphs);
        }
        return { key, font, glyphs };
      });
      faces.set(key, face);
    }
    return face;
  };
}

/** User text as the stamper sees it: composed, with any run of whitespace or control characters as one space. */
function textChars(value: string): string[] {
  return Array.from(value.normalize("NFC").replace(/[\s\p{Cc}]+/gu, " "));
}

/**
 * Reduces arbitrary user text to one line the font can draw. Characters the
 * font lacks would render as empty boxes, so letters and digits from scripts
 * it does not cover become "?" (the reader can see something was there) and
 * emoji, joiners and combining marks are dropped.
 */
function drawable(value: string | null | undefined, face: Face): string {
  if (!value) return "";
  let out = "";
  for (const char of textChars(value)) {
    if (face.glyphs.has(char.codePointAt(0) ?? 0)) out += char;
    else if (/[\p{L}\p{N}]/u.test(char)) out += "?";
  }
  return out.replace(/ {2,}/g, " ").trim();
}

// Invisible formatting characters and variation selectors: dropping them
// changes nothing a reader can see.
const INVISIBLE = /^[\p{Cf}\u{FE00}-\u{FE0F}]$/u;
const TEXT_FONTS: FontKey[] = ["sans", "sansMedium", "sansSemiBold"];
let textGlyphs: Promise<Set<number>> | null = null;

/** Code points every weight of the stamper's text face can draw. */
function printableGlyphs(): Promise<Set<number>> {
  if (!textGlyphs) {
    textGlyphs = Promise.all(
      TEXT_FONTS.map(async (key) => new Set(fontkit.create(await fontBytes(key)).characterSet))
    ).then(([first, ...rest]) => new Set([...(first ?? [])].filter((cp) => rest.every((set) => set.has(cp)))));
    textGlyphs.catch(() => {
      textGlyphs = null;
    });
  }
  return textGlyphs;
}

/**
 * Whether the stamper and certificate can print this text exactly as typed.
 * IBM Plex Sans covers Latin (with Vietnamese), Greek and Cyrillic and the
 * usual punctuation and currency signs (curly quotes, dashes, the rupee and
 * euro signs); Indic, CJK, Arabic and Hebrew scripts and emoji would come out
 * as "?" or vanish, so callers reject such text instead of stamping it.
 */
export async function isPrintableInSignedPdf(value: string | null | undefined): Promise<boolean> {
  if (!value) return true;
  const glyphs = await printableGlyphs();
  return textChars(value).every(
    (char) => char === " " || INVISIBLE.test(char) || glyphs.has(char.codePointAt(0) ?? 0)
  );
}

const ELLIPSIS = "\u2026";

function widthOf(face: Face, text: string, size: number): number {
  return face.font.widthOfTextAtSize(text, size);
}

/** Longest prefix of `chars` (at least one char) that fits `maxWidth`. */
function fittingPrefix(chars: string[], face: Face, size: number, maxWidth: number, suffix = ""): number {
  let lo = 0;
  let hi = chars.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (widthOf(face, chars.slice(0, mid).join("").trimEnd() + suffix, size) <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

function truncate(text: string, face: Face, size: number, maxWidth: number, force = false): string {
  if (!force && widthOf(face, text, size) <= maxWidth) return text;
  const chars = Array.from(text);
  const kept = fittingPrefix(chars, face, size, maxWidth, ELLIPSIS);
  if (kept === 0) return widthOf(face, ELLIPSIS, size) <= maxWidth ? ELLIPSIS : "";
  return chars.slice(0, kept).join("").trimEnd() + ELLIPSIS;
}

const BREAK_AFTER = new Set([".", "@", ":", "/", "-", "_", ",", ";", ")"]);

/** Greedy word wrap; tokens wider than the line (hashes, long emails) break between characters. */
function wrap(text: string, face: Face, size: number, maxWidth: number, maxLines = Infinity): string[] {
  if (!text) return [];
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    const candidate = line ? `${line} ${word}` : word;
    if (widthOf(face, candidate, size) <= maxWidth) {
      line = candidate;
      continue;
    }
    if (line) lines.push(line);
    let rest = Array.from(word);
    while (rest.length > 0 && widthOf(face, rest.join(""), size) > maxWidth) {
      let take = Math.max(1, fittingPrefix(rest, face, size, maxWidth));
      // Prefer splitting after punctuation so emails and IPv6 addresses stay readable.
      for (let i = take - 1; i >= Math.ceil(take * 0.4); i--) {
        if (BREAK_AFTER.has(rest[i] ?? "")) {
          take = i + 1;
          break;
        }
      }
      lines.push(rest.slice(0, take).join(""));
      rest = rest.slice(take);
    }
    line = rest.join("");
  }
  if (line) lines.push(line);
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  kept[maxLines - 1] = truncate(`${kept[maxLines - 1]} ${lines[maxLines]}`, face, size, maxWidth, true);
  return kept;
}

/* ------------------------------------------------------------------ */
/* Page geometry                                                        */
/* ------------------------------------------------------------------ */

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

type Rotation = 0 | 90 | 180 | 270;

interface DisplayFrame {
  /** Size of the page as a viewer shows it (crop box, rotation applied). */
  width: number;
  height: number;
  rotation: Rotation;
  /** Maps a display point (u from the left, v from the top) to PDF user space. */
  toUser(u: number, v: number): { x: number; y: number };
}

const LETTER: Rect = { x: 0, y: 0, width: 612, height: 792 };

function normalizeRect(rect: Rect): Rect | null {
  const { x, y, width, height } = rect;
  if (![x, y, width, height].every(Number.isFinite) || width === 0 || height === 0) return null;
  return {
    x: Math.min(x, x + width),
    y: Math.min(y, y + height),
    width: Math.abs(width),
    height: Math.abs(height),
  };
}

function intersectRects(a: Rect, b: Rect): Rect | null {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.width, b.x + b.width);
  const y2 = Math.min(a.y + a.height, b.y + b.height);
  return x2 > x1 && y2 > y1 ? { x: x1, y: y1, width: x2 - x1, height: y2 - y1 } : null;
}

function readBox(read: () => Rect): Rect | null {
  try {
    return normalizeRect(read());
  } catch {
    return null;
  }
}

/** Mirrors pdf.js: the CropBox clipped to the MediaBox, else the MediaBox, else Letter. */
function visibleBox(page: PDFPage): Rect {
  const media = readBox(() => page.getMediaBox()) ?? LETTER;
  const crop = readBox(() => page.getCropBox());
  return (crop && intersectRects(crop, media)) ?? media;
}

/** /Rotate normalised like pdf.js: non-multiples of 90 are ignored, the rest wrapped into 0..270. */
function pageRotation(page: PDFPage): Rotation {
  let angle = 0;
  try {
    angle = page.getRotation().angle;
  } catch {
    return 0;
  }
  if (!Number.isFinite(angle) || angle % 90 !== 0) return 0;
  return (((angle % 360) + 360) % 360) as Rotation;
}

/*
 * Field geometry is stored in "display space": fractions of the page as pdf.js
 * shows it, origin top-left, y down. A viewer shows the visible box (cx, cy,
 * cw, ch) turned clockwise by /Rotate, so for R = 90 the box's bottom-left
 * corner lands at the display's top-left, moving right on screen walks up the
 * user-space y axis, and moving down walks along +x. The cases below are that
 * reasoning for each quarter turn. Anything drawn must also be rotated R
 * degrees counter-clockwise in user space to read upright once the viewer
 * applies its clockwise turn; pdf-lib rotates about the anchor it is given,
 * so callers pass the display-space bottom-left of what they draw.
 */
function displayFrame(page: PDFPage): DisplayFrame {
  const { x: cx, y: cy, width: cw, height: ch } = visibleBox(page);
  const rotation = pageRotation(page);
  const quarterTurn = rotation === 90 || rotation === 270;
  return {
    width: quarterTurn ? ch : cw,
    height: quarterTurn ? cw : ch,
    rotation,
    toUser(u, v) {
      switch (rotation) {
        case 90:
          return { x: cx + v, y: cy + u };
        case 180:
          return { x: cx + cw - u, y: cy + v };
        case 270:
          return { x: cx + cw - v, y: cy + ch - u };
        default:
          return { x: cx + u, y: cy + ch - v };
      }
    },
  };
}

interface DisplayBox {
  u: number;
  v: number;
  width: number;
  height: number;
}

function fieldBox(field: SignedPdfField, frame: DisplayFrame): DisplayBox | null {
  const { x, y, width, height } = field;
  if (![x, y, width, height].every(Number.isFinite)) return null;
  const left = Math.min(Math.max(x, 0), 1);
  const top = Math.min(Math.max(y, 0), 1);
  const w = Math.min(width, 1 - left);
  const h = Math.min(height, 1 - top);
  if (w <= 0 || h <= 0) return null;
  return { u: left * frame.width, v: top * frame.height, width: w * frame.width, height: h * frame.height };
}

function drawTextAt(
  page: PDFPage,
  frame: DisplayFrame,
  text: string,
  u: number,
  baseline: number,
  face: Face,
  size: number,
  color: Color
): void {
  const at = frame.toUser(u, baseline);
  page.drawText(text, { x: at.x, y: at.y, font: face.font, size, color, rotate: degrees(frame.rotation) });
}

/* ------------------------------------------------------------------ */
/* Stamping                                                             */
/* ------------------------------------------------------------------ */

const STAMP_INK = rgb(0.067, 0.094, 0.153);
const MARKER_GREY = rgb(0.53, 0.55, 0.59);
const STAMP_PADDING = 2;
const STAMP_MIN_SIZE = 6;
const STAMP_MAX_SIZE = 12;
const MARKER_SIZE = 6.5;

/* ------------------------------------------------------------------ */
/* Signature images                                                     */
/* ------------------------------------------------------------------ */

/** The signing page exports at most 1200x400, so these leave ample headroom. */
export const MAX_SIGNATURE_SIDE = 2048;
export const MAX_SIGNATURE_PIXELS = 1_000_000;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
// Animation chunks give each frame its own size, which the decoder trusts.
const APNG_CHUNKS = new Set(["acTL", "fcTL", "fdAT"]);
const PNG_CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const PNG_BIT_DEPTHS: Record<number, number[]> = {
  0: [1, 2, 4, 8, 16],
  2: [8, 16],
  3: [1, 2, 4, 8],
  4: [8, 16],
  6: [8, 16],
};
// Adam7 passes as [x0, y0, dx, dy]; a plain image is one pass over every pixel.
const ADAM7_PASSES = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
] as const;
const SINGLE_PASS = [[0, 0, 1, 1]] as const;

export class SignatureImageError extends Error {
  constructor(
    readonly problem: "invalid" | "too_large",
    message: string
  ) {
    super(message);
    this.name = "SignatureImageError";
  }
}

/**
 * Checks a PNG without decoding it. pdf-lib's decoder sizes its buffers from
 * the last IHDR it meets (or an animation frame's header) and ignores CRCs, so
 * a 100-byte file can make it allocate and filter gigabytes. Here every chunk
 * is bounds- and CRC-checked, the one IHDR must come first, animation chunks
 * are refused, and the pixel stream is inflated, capped at the size the header
 * implies, to prove it holds exactly the scanlines the header declares.
 */
export function inspectSignaturePng(bytes: Uint8Array): { width: number; height: number } {
  const invalid = (detail: string) => new SignatureImageError("invalid", `Invalid PNG: ${detail}`);
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (data.length < PNG_SIGNATURE.length || !data.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
    throw invalid("not a PNG file");
  }

  let header: { width: number; height: number; depth: number; colorType: number; interlaced: boolean } | null = null;
  let hasPalette = false;
  let ended = false;
  const idat: Buffer[] = [];
  let idatDone = false;
  let offset = PNG_SIGNATURE.length;

  while (!ended) {
    if (offset + 12 > data.length) throw invalid("missing IEND");
    const length = data.readUInt32BE(offset);
    const end = offset + 12 + length;
    if (length > 0x7fffffff || end > data.length) throw invalid("chunk runs past the end of the file");
    const type = data.toString("latin1", offset + 4, offset + 8);
    if (!/^[A-Za-z]{4}$/.test(type)) throw invalid("malformed chunk");
    if (zlib.crc32(data.subarray(offset + 4, end - 4)) !== data.readUInt32BE(end - 4)) {
      throw invalid(`${type} chunk is corrupt`);
    }
    const body = data.subarray(offset + 8, end - 4);
    if (!header && type !== "IHDR") throw invalid("IHDR must come first");
    if (APNG_CHUNKS.has(type)) throw invalid("animated PNGs are not supported");
    if (idat.length > 0 && type !== "IDAT") idatDone = true;

    switch (type) {
      case "IHDR": {
        if (header) throw invalid("more than one IHDR");
        if (length !== 13) throw invalid("IHDR has the wrong length");
        const width = body.readUInt32BE(0);
        const height = body.readUInt32BE(4);
        const depth = body.readUInt8(8);
        const colorType = body.readUInt8(9);
        const interlace = body.readUInt8(12);
        // Byte 10 is the compression method and byte 11 the filter method; PNG defines only 0 for both.
        if (!PNG_BIT_DEPTHS[colorType]?.includes(depth) || body[10] !== 0 || body[11] !== 0 || interlace > 1) {
          throw invalid("unsupported image format");
        }
        if (!width || !height) throw invalid("image has no pixels");
        if (width > MAX_SIGNATURE_SIDE || height > MAX_SIGNATURE_SIDE || width * height > MAX_SIGNATURE_PIXELS) {
          throw new SignatureImageError("too_large", `PNG is ${width}x${height}, larger than allowed`);
        }
        header = { width, height, depth, colorType, interlaced: interlace === 1 };
        break;
      }
      case "PLTE":
        if (idat.length > 0 || length === 0 || length % 3 !== 0 || length > 768) throw invalid("bad palette");
        hasPalette = true;
        break;
      case "IDAT":
        if (idatDone) throw invalid("IDAT chunks are not consecutive");
        idat.push(body);
        break;
      case "IEND":
        if (length !== 0) throw invalid("IEND has data");
        ended = true;
        break;
    }
    offset = end;
  }
  if (offset !== data.length) throw invalid("data after IEND");
  if (!header || idat.length === 0) throw invalid("no image data");
  if (header.colorType === 3 && !hasPalette) throw invalid("palette image without a palette");

  // Each scanline is one filter byte plus the packed pixels of that pass's row.
  const bitsPerPixel = header.depth * (PNG_CHANNELS[header.colorType] ?? 0);
  const rows: Array<{ length: number; count: number }> = [];
  for (const [x0, y0, dx, dy] of header.interlaced ? ADAM7_PASSES : SINGLE_PASS) {
    const passWidth = Math.ceil((header.width - x0) / dx);
    const passHeight = Math.ceil((header.height - y0) / dy);
    if (passWidth > 0 && passHeight > 0) {
      rows.push({ length: 1 + Math.ceil((passWidth * bitsPerPixel) / 8), count: passHeight });
    }
  }
  const expected = rows.reduce((sum, row) => sum + row.length * row.count, 0);

  let pixels: Buffer;
  try {
    pixels = zlib.inflateSync(Buffer.concat(idat), { maxOutputLength: expected });
  } catch {
    throw invalid("pixel data is corrupt or larger than the header says");
  }
  if (pixels.length !== expected) throw invalid("pixel data does not match the header");
  let at = 0;
  for (const row of rows) {
    for (let i = 0; i < row.count; i++, at += row.length) {
      if (pixels[at]! > 4) throw invalid("unknown scanline filter");
    }
  }
  return { width: header.width, height: header.height };
}

/** Inspects a signature PNG, then decodes it once the way stamping will, to prove it can be stamped. */
export async function verifySignatureImage(bytes: Uint8Array): Promise<{ width: number; height: number }> {
  const declared = inspectSignaturePng(bytes);
  let decoded: PDFImage;
  try {
    decoded = await (await PDFDocument.create()).embedPng(bytes);
  } catch {
    throw new SignatureImageError("invalid", "Invalid PNG: it could not be decoded");
  }
  if (decoded.width !== declared.width || decoded.height !== declared.height) {
    throw new SignatureImageError("invalid", "Invalid PNG: decoded size does not match its header");
  }
  return declared;
}

function isJpeg(bytes: Buffer): boolean {
  return bytes.length > 2 && bytes[0] === 0xff && bytes[1] === 0xd8;
}

/**
 * Embeds each distinct image once. A PNG is inspected before pdf-lib decodes
 * it, so nothing stored before submission checks existed can blow up a build.
 * A preview skips an image it cannot use; the certified copy refuses to be
 * built without it rather than certify a document missing a signature.
 */
function imageEmbedder(
  pdf: PDFDocument,
  reference: string,
  final: boolean
): (bytes: Buffer | null) => Promise<PDFImage | null> {
  const cache = new Map<Buffer, Promise<PDFImage | null>>();
  return (bytes) => {
    if (!bytes || bytes.length === 0) return Promise.resolve(null);
    let image = cache.get(bytes);
    if (!image) {
      image = (async () => {
        if (isJpeg(bytes)) return pdf.embedJpg(bytes);
        inspectSignaturePng(bytes);
        return pdf.embedPng(bytes);
      })().catch((err: unknown) => {
        if (final) throw new NdaPdfError(`A signature image on ${reference} cannot be used: ${String(err)}`);
        console.warn(`Skipping unreadable signature image on ${reference}:`, err);
        return null;
      });
      cache.set(bytes, image);
    }
    return image;
  };
}

function stampImage(page: PDFPage, frame: DisplayFrame, box: DisplayBox, image: PDFImage): void {
  if (image.width <= 0 || image.height <= 0) return;
  const scale = Math.min(box.width / image.width, box.height / image.height);
  const width = image.width * scale;
  const height = image.height * scale;
  const bottom = box.v + (box.height + height) / 2;
  const at = frame.toUser(box.u, bottom);
  page.drawImage(image, { x: at.x, y: at.y, width, height, rotate: degrees(frame.rotation) });
}

function stampText(page: PDFPage, frame: DisplayFrame, box: DisplayBox, value: string | null, face: Face): void {
  const text = drawable(value, face);
  if (!text) return;
  const padding = Math.min(STAMP_PADDING, box.width / 4);
  const available = box.width - padding * 2;
  if (available <= 0) return;
  let size = Math.min(STAMP_MAX_SIZE, Math.max(STAMP_MIN_SIZE, box.height * 0.62));
  const natural = widthOf(face, text, size);
  if (natural > available) {
    size = Math.max(STAMP_MIN_SIZE, Math.floor(((size * available) / natural) * 100) / 100);
  }
  const fitted = truncate(text, face, size, available);
  if (!fitted) return;
  const baseline = box.v + (box.height + CAP_HEIGHT[face.key] * size) / 2;
  drawTextAt(page, frame, fitted, box.u + padding, baseline, face, size, STAMP_INK);
}

function stampMarker(page: PDFPage, frame: DisplayFrame, reference: string, face: Face): void {
  const inset = Math.min(12, frame.width * 0.03);
  const text = truncate(
    drawable(`Document ID: ${reference} \u00b7 Signed with Inboundr`, face),
    face,
    MARKER_SIZE,
    frame.width - inset * 2
  );
  if (!text) return;
  drawTextAt(page, frame, text, inset, inset + MARKER_SIZE * 0.25, face, MARKER_SIZE, MARKER_GREY);
}

/* ------------------------------------------------------------------ */
/* Certificate of completion                                            */
/* ------------------------------------------------------------------ */

const A4 = { width: 595.28, height: 841.89 };
const MARGIN_X = 56;
const CONTENT_TOP = 58;
const CONTENT_BOTTOM = A4.height - 64;
const CONTENT_WIDTH = A4.width - MARGIN_X * 2;

const hex = (value: string): Color =>
  rgb(
    parseInt(value.slice(1, 3), 16) / 255,
    parseInt(value.slice(3, 5), 16) / 255,
    parseInt(value.slice(5, 7), 16) / 255
  );

const C = {
  ink: hex("#111827"),
  body: hex("#374151"),
  muted: hex("#6b7280"),
  faint: hex("#9ca3af"),
  rule: hex("#e5e7eb"),
  hairline: hex("#eef0f3"),
  soft: hex("#f8f9fb"),
  line: hex("#d1d5db"),
  green: hex("#047857"),
  amber: hex("#b45309"),
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const NOT_RECORDED = "Not recorded";
const EM_DASH = "\u2014";

function formatUtc(value: Date | string | null | undefined): string {
  if (!value) return NOT_RECORDED;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return NOT_RECORDED;
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}, ` +
    `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())} UTC`
  );
}

const SIGNATURE_KIND_LABEL: Record<string, string> = {
  drawn: "Drawn",
  typed: "Typed",
  uploaded: "Uploaded",
};

interface Style {
  face: Face;
  size: number;
  color: Color;
  lineHeight: number;
  tracking?: number;
  uppercase?: boolean;
}

interface CertificateFaces {
  sans: Face;
  medium: Face;
  semibold: Face;
  mono: Face;
  serif: Face;
}

class CertificateWriter {
  readonly pages: PDFPage[] = [];
  private page!: PDFPage;
  y = CONTENT_TOP;

  constructor(private readonly pdf: PDFDocument) {
    this.addPage();
  }

  addPage(): void {
    this.page = this.pdf.addPage([A4.width, A4.height]);
    this.pages.push(this.page);
    this.y = CONTENT_TOP;
  }

  /** Starts a new page unless `height` more points fit on this one. */
  ensure(height: number): boolean {
    if (this.y + height <= CONTENT_BOTTOM || this.y === CONTENT_TOP) return false;
    this.addPage();
    return true;
  }

  lines(text: string | null | undefined, style: Style, width: number, maxLines?: number): string[] {
    const clean = drawable(style.uppercase ? text?.toUpperCase() : text, style.face);
    if (style.tracking) return clean ? [clean] : [];
    return wrap(clean, style.face, style.size, width, maxLines);
  }

  /** Draws pre-wrapped lines with their first line box at `top`; returns the block height. */
  draw(lines: string[], style: Style, x: number, top: number, align: "left" | "right" = "left", width = 0): number {
    const capOffset = (style.lineHeight + CAP_HEIGHT[style.face.key] * style.size) / 2;
    lines.forEach((line, index) => {
      const lineX = align === "right" ? x + width - widthOf(style.face, line, style.size) : x;
      if (style.tracking) this.page.pushOperators(setCharacterSpacing(style.tracking));
      this.page.drawText(line, {
        x: lineX,
        y: A4.height - (top + index * style.lineHeight + capOffset),
        font: style.face.font,
        size: style.size,
        color: style.color,
      });
      if (style.tracking) this.page.pushOperators(setCharacterSpacing(0));
    });
    return lines.length * style.lineHeight;
  }

  rule(top: number, color: Color = C.rule, x = MARGIN_X, width = CONTENT_WIDTH, thickness = 0.75): void {
    this.page.drawLine({
      start: { x, y: A4.height - top },
      end: { x: x + width, y: A4.height - top },
      thickness,
      color,
    });
  }

  rect(x: number, top: number, width: number, height: number, options: { fill?: Color; border?: Color }): void {
    this.page.drawRectangle({
      x,
      y: A4.height - top - height,
      width,
      height,
      color: options.fill,
      borderColor: options.border,
      borderWidth: options.border ? 0.75 : 0,
    });
  }

  dot(x: number, centre: number, radius: number, color: Color): void {
    this.page.drawCircle({ x, y: A4.height - centre, size: radius, color });
  }

  image(image: PDFImage, x: number, top: number, width: number, height: number): void {
    this.page.drawImage(image, { x, y: A4.height - top - height, width, height });
  }
}

interface CertificateInput {
  input: BuildSignedNdaPdfInput;
  originalPageCount: number;
  faces: CertificateFaces;
  images: Map<string, PDFImage | null>;
}

function drawCertificate(pdf: PDFDocument, { input, originalPageCount, faces, images }: CertificateInput): void {
  const f = faces;
  const doc = new CertificateWriter(pdf);

  const label: Style = { face: f.semibold, size: 6.6, color: C.muted, lineHeight: 10, tracking: 0.7, uppercase: true };
  const value: Style = { face: f.sans, size: 9, color: C.ink, lineHeight: 12.5 };
  const valueMuted: Style = { ...value, color: C.body };
  const mono: Style = { face: f.mono, size: 8, color: C.ink, lineHeight: 11.5 };
  const small: Style = { face: f.sans, size: 8, color: C.ink, lineHeight: 11 };
  const smallLabel: Style = { face: f.sans, size: 7.6, color: C.muted, lineHeight: 11 };
  const smallMono: Style = { face: f.mono, size: 7.4, color: C.ink, lineHeight: 11 };
  const sectionTitle: Style = { face: f.semibold, size: 10.5, color: C.ink, lineHeight: 14 };
  const sectionMeta: Style = { face: f.sans, size: 8, color: C.muted, lineHeight: 14 };

  const sectionHeading = (title: string, meta: string) => {
    doc.draw([title], sectionTitle, MARGIN_X, doc.y);
    if (meta) doc.draw(doc.lines(meta, sectionMeta, CONTENT_WIDTH), sectionMeta, MARGIN_X, doc.y, "right", CONTENT_WIDTH);
    doc.y += sectionTitle.lineHeight + 4;
    doc.rule(doc.y, C.ink, MARGIN_X, CONTENT_WIDTH, 0.9);
    doc.y += 12;
  };
  const SECTION_HEADING_HEIGHT = sectionTitle.lineHeight + 16;

  /* Masthead */
  const mastheadRef: Style = { ...mono, color: C.muted, lineHeight: label.lineHeight };
  doc.draw(doc.lines("Electronic signature record", label, CONTENT_WIDTH), label, MARGIN_X, doc.y);
  doc.draw(doc.lines(input.reference, mastheadRef, CONTENT_WIDTH, 1), mastheadRef, MARGIN_X, doc.y, "right", CONTENT_WIDTH);
  doc.y += 20;
  const heading: Style = { face: f.serif, size: 27, color: C.ink, lineHeight: 34 };
  doc.y += doc.draw(["Certificate of Completion"], heading, MARGIN_X, doc.y);
  const titleStyle: Style = { face: f.medium, size: 12.5, color: C.body, lineHeight: 17 };
  doc.y += doc.draw(doc.lines(input.title || input.reference, titleStyle, CONTENT_WIDTH, 3), titleStyle, MARGIN_X, doc.y) + 6;

  const signedCount = input.signers.filter((signer) => signer.signedAt).length;
  const complete = Boolean(input.completedAt);
  const status: Style = { face: f.medium, size: 8.5, color: complete ? C.green : C.amber, lineHeight: 12 };
  const statusText = complete
    ? `Completed \u00b7 ${signedCount === 1 ? "The signer has" : `All ${signedCount} signers have`} signed`
    : `In progress \u00b7 ${signedCount} of ${input.signers.length} signers have signed`;
  doc.dot(MARGIN_X + 3, doc.y + status.lineHeight / 2, 2.6, status.color);
  doc.y += doc.draw(doc.lines(statusText, status, CONTENT_WIDTH - 12), status, MARGIN_X + 11, doc.y) + 22;

  /* Document summary */
  sectionHeading("Document", "");
  const gap = 18;
  const columnWidth = (CONTENT_WIDTH - gap * 2) / 3;
  type Cell = { label: string; values: Array<{ text: string; style: Style }> };
  const grid = (cells: Cell[]) => {
    const blocks = cells.map((cell) => ({
      label: doc.lines(cell.label, label, columnWidth),
      values: cell.values.map((entry) => ({ lines: doc.lines(entry.text, entry.style, columnWidth, 3), style: entry.style })),
    }));
    const height = Math.max(
      ...blocks.map(
        (block) =>
          block.label.length * label.lineHeight +
          3 +
          block.values.reduce((sum, entry) => sum + entry.lines.length * entry.style.lineHeight, 0)
      )
    );
    doc.ensure(height);
    blocks.forEach((block, index) => {
      const x = MARGIN_X + index * (columnWidth + gap);
      let top = doc.y + doc.draw(block.label, label, x, doc.y) + 3;
      for (const entry of block.values) top += doc.draw(entry.lines, entry.style, x, top);
    });
    doc.y += height + 14;
  };
  const one = (text: string, style: Style = value) => [
    { text, style: text === NOT_RECORDED || text === EM_DASH ? { ...style, color: C.faint } : style },
  ];
  grid([
    { label: "Reference", values: one(input.reference) },
    { label: "Organization", values: one(input.organizationName || EM_DASH) },
    {
      label: "Sent by",
      values: [
        { text: input.senderName || EM_DASH, style: value },
        ...(input.senderEmail ? [{ text: input.senderEmail, style: valueMuted }] : []),
      ],
    },
  ]);
  grid([
    { label: "Created", values: one(formatUtc(input.createdAt)) },
    { label: "Sent for signature", values: one(formatUtc(input.sentAt)) },
    { label: "Completed", values: one(formatUtc(input.completedAt)) },
  ]);
  grid([
    { label: "Original document", values: one(`${originalPageCount} ${originalPageCount === 1 ? "page" : "pages"}`) },
    { label: "Signers", values: one(String(input.signers.length)) },
    { label: "Time zone", values: one("All times in UTC") },
  ]);
  const hashLabel = doc.lines("SHA-256 fingerprint of the original document", label, CONTENT_WIDTH);
  const hashLines = doc.lines(input.originalSha256 || NOT_RECORDED, mono, CONTENT_WIDTH);
  doc.ensure(hashLabel.length * label.lineHeight + 3 + hashLines.length * mono.lineHeight);
  doc.y += doc.draw(hashLabel, label, MARGIN_X, doc.y) + 3;
  doc.y += doc.draw(hashLines, mono, MARGIN_X, doc.y) + 26;

  /* Signers */
  const padX = 14;
  const padY = 13;
  const inner = CONTENT_WIDTH - padX * 2;
  const sigWidth = 168;
  const sigHeight = 46;
  const identityWidth = inner - sigWidth - 20;
  const listGap = 22;
  const listWidth = (inner - listGap) / 2;
  const listLabelWidth = 96;
  const listValueWidth = listWidth - listLabelWidth - 8;
  const nameStyle: Style = { face: f.semibold, size: 11, color: C.ink, lineHeight: 15 };
  const emailStyle: Style = { face: f.sans, size: 9, color: C.body, lineHeight: 12.5 };
  const metaStyle: Style = { face: f.sans, size: 8.4, color: C.muted, lineHeight: 12 };
  const caption: Style = { face: f.sans, size: 7.4, color: C.muted, lineHeight: 10 };

  type Row = { label: string[]; value: string[]; valueStyle: Style };
  const row = (labelText: string, text: string | null, style: Style = small, maxLines = 3): Row => {
    const valueStyle = text && text !== NOT_RECORDED ? style : { ...small, color: C.faint };
    return {
      label: doc.lines(labelText, smallLabel, listLabelWidth),
      value: doc.lines(text || NOT_RECORDED, valueStyle, listValueWidth, maxLines),
      valueStyle,
    };
  };
  const rowHeight = (r: Row) => Math.max(r.label.length * smallLabel.lineHeight, r.value.length * r.valueStyle.lineHeight);
  const listHeight = (rows: Row[]) => rows.reduce((sum, r) => sum + rowHeight(r) + 4, 0) - 4;
  const drawList = (rows: Row[], x: number, top: number) => {
    for (const r of rows) {
      doc.draw(r.label, smallLabel, x, top);
      doc.draw(r.value, r.valueStyle, x + listLabelWidth + 8, top);
      top += rowHeight(r) + 4;
    }
  };

  const cards = input.signers.map((signer) => {
    const kind = signer.signatureKind ? SIGNATURE_KIND_LABEL[signer.signatureKind] ?? signer.signatureKind : null;
    const identity = [
      { lines: doc.lines(signer.name || signer.email || "Signer", nameStyle, identityWidth, 2), style: nameStyle },
      { lines: signer.name ? doc.lines(signer.email, emailStyle, identityWidth, 2) : [], style: emailStyle },
      {
        lines: doc.lines([signer.role, signer.title, signer.company].filter((part) => part?.trim()).join(" \u00b7 "), metaStyle, identityWidth, 4),
        style: metaStyle,
      },
    ];
    const identityHeight = identity.reduce((sum, block) => sum + block.lines.length * block.style.lineHeight, 0) + 2;
    const timeline = [
      row("Sent", formatUtc(signer.sentAt)),
      row("Viewed", formatUtc(signer.viewedAt)),
      row("Consent to electronic records and signatures", formatUtc(signer.consentAcceptedAt)),
      row("Signed", formatUtc(signer.signedAt)),
    ];
    const userAgent = signer.signedUserAgent?.trim() ?? "";
    const details = [
      row("Signature", kind ? `${kind} signature` : null),
      row("IP address", signer.signedIp, smallMono),
      // Long user agents are cut to three lines; the full string stays in the database.
      row("User agent", userAgent.slice(0, 240), { ...small, color: C.body }, 3),
    ];
    const topHeight = Math.max(identityHeight, sigHeight + 4 + caption.lineHeight);
    const bottomHeight = Math.max(listHeight(timeline), listHeight(details));
    const height = padY + topHeight + 12 + 12 + bottomHeight + padY;
    return { signer, kind, identity, timeline, details, topHeight, height };
  });

  doc.ensure(SECTION_HEADING_HEIGHT + (cards[0]?.height ?? 0));
  sectionHeading("Signers", `${input.signers.length} ${input.signers.length === 1 ? "signer" : "signers"}`);
  for (const card of cards) {
    if (doc.ensure(card.height)) {
      doc.draw(["Signers (continued)"], sectionMeta, MARGIN_X, doc.y);
      doc.y += sectionMeta.lineHeight + 6;
    }
    const top = doc.y;
    const left = MARGIN_X + padX;
    doc.rect(MARGIN_X, top, CONTENT_WIDTH, card.height, { border: C.rule });

    let y = top + padY;
    for (const block of card.identity) y += doc.draw(block.lines, block.style, left, y);

    const sigX = MARGIN_X + CONTENT_WIDTH - padX - sigWidth;
    const sigLine = top + padY + sigHeight;
    const image = images.get(card.signer.id) ?? null;
    if (image && image.width > 0 && image.height > 0) {
      const scale = Math.min((sigWidth - 8) / image.width, (sigHeight - 4) / image.height);
      const w = image.width * scale;
      const h = image.height * scale;
      doc.image(image, sigX + 4, sigLine - 2 - h, w, h);
    } else {
      doc.draw(["No signature image"], { ...caption, color: C.faint }, sigX + 4, sigLine - 16);
    }
    doc.rule(sigLine, C.line, sigX, sigWidth, 0.75);
    const captionText = card.kind ? `${card.kind} signature` : "Signature";
    doc.draw(doc.lines(captionText, caption, sigWidth), caption, sigX, sigLine + 4);

    const divider = top + padY + card.topHeight + 12;
    doc.rule(divider, C.hairline, left, inner, 0.75);
    drawList(card.timeline, left, divider + 12);
    drawList(card.details, left + listWidth + listGap, divider + 12);

    doc.y = top + card.height + 12;
  }
  doc.y += 14;

  /* Audit trail */
  const columns = [
    { key: "time", title: "Time (UTC)", width: 104 },
    { key: "activity", title: "Activity", width: 0 },
    { key: "actor", title: "Actor", width: 126 },
    { key: "ip", title: "IP address", width: 80 },
  ] as const;
  const columnGap = 10;
  const fixed = columns.reduce((sum, column) => sum + column.width, 0);
  const widths = columns.map((column) => column.width || CONTENT_WIDTH - fixed - columnGap * (columns.length - 1));
  const offsets = widths.map((_, index) => MARGIN_X + widths.slice(0, index).reduce((sum, w) => sum + w + columnGap, 0));
  const cellPad = 5.5;
  const tableHeaderHeight = label.lineHeight + 8;
  const cell: Style = { face: f.sans, size: 8, color: C.ink, lineHeight: 11 };
  const cellMuted: Style = { ...cell, color: C.body };
  const cellMono: Style = { face: f.mono, size: 7.3, color: C.body, lineHeight: 11 };
  const cellFaint: Style = { ...cell, color: C.faint };

  const tableHeader = () => {
    columns.forEach((column, index) => doc.draw(doc.lines(column.title, label, widths[index] ?? 0), label, offsets[index] ?? MARGIN_X, doc.y));
    doc.y += tableHeaderHeight - 4;
    doc.rule(doc.y, C.line);
    doc.y += 4;
  };

  const rows = input.events.map((event: SignedPdfEvent) => {
    const cells = [
      { lines: doc.lines(formatUtc(event.createdAt), cellMuted, widths[0] ?? 0), style: cellMuted },
      { lines: doc.lines(event.description, cell, widths[1] ?? 0, 8), style: cell },
      event.actorEmail
        ? { lines: doc.lines(event.actorEmail, cellMuted, widths[2] ?? 0, 4), style: cellMuted }
        : { lines: [EM_DASH], style: cellFaint },
      event.ip
        ? { lines: doc.lines(event.ip, cellMono, widths[3] ?? 0, 3), style: cellMono }
        : { lines: [EM_DASH], style: cellFaint },
    ];
    const height = Math.max(...cells.map((c) => c.lines.length * c.style.lineHeight)) + cellPad * 2;
    return { cells, height };
  });

  const eventCount = input.events.length;
  doc.ensure(SECTION_HEADING_HEIGHT + tableHeaderHeight + (rows[0]?.height ?? 30));
  sectionHeading("Audit trail", `${eventCount} ${eventCount === 1 ? "event" : "events"}`);
  tableHeader();
  if (rows.length === 0) {
    doc.draw(["No events were recorded."], cellFaint, MARGIN_X, doc.y + cellPad);
    doc.y += cell.lineHeight + cellPad * 2;
  }
  rows.forEach((r, index) => {
    if (doc.ensure(r.height)) {
      doc.draw(["Audit trail (continued)"], sectionMeta, MARGIN_X, doc.y);
      doc.y += sectionMeta.lineHeight + 8;
      tableHeader();
    }
    r.cells.forEach((c, column) => doc.draw(c.lines, c.style, offsets[column] ?? MARGIN_X, doc.y + cellPad));
    doc.y += r.height;
    if (index < rows.length - 1) doc.rule(doc.y, C.hairline);
  });
  doc.rule(doc.y, C.line);
  doc.y += 24;

  /* Closing note */
  const note: Style = { face: f.sans, size: 7.8, color: C.body, lineHeight: 11.5 };
  const noteTitle: Style = { face: f.semibold, size: 7.8, color: C.ink, lineHeight: 11.5 };
  const notePad = 12;
  const noteText =
    `This certificate was generated by Inboundr on ${formatUtc(new Date())} and forms part of document ${input.reference}. ` +
    "Before signing, each signer agreed to use electronic records and signatures for this document. " +
    "Times are recorded in Coordinated Universal Time (UTC). The SHA-256 fingerprint identifies the original document exactly as it was sent for signature.";
  const noteLines = doc.lines(noteText, note, CONTENT_WIDTH - notePad * 2);
  const noteHeight = notePad * 2 + noteTitle.lineHeight + 2 + noteLines.length * note.lineHeight;
  doc.ensure(noteHeight);
  doc.rect(MARGIN_X, doc.y, CONTENT_WIDTH, noteHeight, { fill: C.soft });
  doc.draw(["About this record"], noteTitle, MARGIN_X + notePad, doc.y + notePad);
  doc.draw(noteLines, note, MARGIN_X + notePad, doc.y + notePad + noteTitle.lineHeight + 2);
  doc.y += noteHeight;

  /* Footers, once the page count is known */
  const footer: Style = { face: f.sans, size: 7.2, color: C.muted, lineHeight: 10 };
  const footerLeft = drawable(`Certificate of Completion \u00b7 ${input.reference}`, f.sans);
  doc.pages.forEach((page, index) => {
    const top = A4.height - 50;
    page.drawLine({
      start: { x: MARGIN_X, y: A4.height - top },
      end: { x: MARGIN_X + CONTENT_WIDTH, y: A4.height - top },
      thickness: 0.6,
      color: C.rule,
    });
    const baseline = A4.height - (top + 8 + (footer.lineHeight + CAP_HEIGHT.sans * footer.size) / 2);
    page.drawText(footerLeft, { x: MARGIN_X, y: baseline, font: f.sans.font, size: footer.size, color: footer.color });
    const pageText = `Page ${index + 1} of ${doc.pages.length}`;
    page.drawText(pageText, {
      x: MARGIN_X + CONTENT_WIDTH - widthOf(f.sans, pageText, footer.size),
      y: baseline,
      font: f.sans.font,
      size: footer.size,
      color: footer.color,
    });
  });
}

/* ------------------------------------------------------------------ */
/* Assembly                                                             */
/* ------------------------------------------------------------------ */

export async function buildSignedNdaPdf(input: BuildSignedNdaPdfInput): Promise<BuiltSignedNdaPdf> {
  const { pdf, pages } = await openPdf(input.original);
  const final = input.mode === "final";
  const face = fontLoader(pdf);
  const embedImage = imageEmbedder(pdf, input.reference, final);
  const signers = new Map<string, SignedPdfSigner>(input.signers.map((signer) => [signer.id, signer]));
  const frames = pages.map(displayFrame);

  for (const field of input.fields) {
    const signer = signers.get(field.signerId);
    if (!final && !signer?.signedAt) continue;
    if (!Number.isInteger(field.page) || field.page < 0 || field.page >= pages.length) continue;
    const page = pages[field.page];
    const frame = frames[field.page];
    if (!page || !frame) continue;
    const box = fieldBox(field, frame);
    if (!box) continue;

    if (field.type === "signature" || field.type === "initials") {
      const bytes = field.type === "signature" ? signer?.signatureImage : signer?.initialsImage;
      const image = await embedImage(bytes ?? null);
      if (image) stampImage(page, frame, box, image);
    } else {
      stampText(page, frame, box, field.value, await face("sans"));
    }
  }

  if (final) {
    const sans = await face("sans");
    pages.forEach((page, index) => {
      const frame = frames[index];
      if (frame) stampMarker(page, frame, input.reference, sans);
    });

    const images = new Map<string, PDFImage | null>();
    for (const signer of input.signers) images.set(signer.id, await embedImage(signer.signatureImage));
    const [serif, medium, semibold, mono] = await Promise.all([
      face("serif"),
      face("sansMedium"),
      face("sansSemiBold"),
      face("mono"),
    ]);
    drawCertificate(pdf, {
      input,
      originalPageCount: pages.length,
      faces: { sans, medium, semibold, mono, serif },
      images,
    });
  }

  const title = input.title || input.reference;
  pdf.setTitle(title, { showInWindowTitleBar: true });
  pdf.setSubject(
    final
      ? `${input.reference}: electronically signed, with certificate of completion`
      : `${input.reference}: signatures in progress`
  );
  pdf.setCreator("Inboundr");
  pdf.setProducer("Inboundr");
  pdf.setModificationDate(new Date());

  const bytes = await pdf.save();
  return { buffer: Buffer.from(bytes), pageCount: pdf.getPageCount() };
}
