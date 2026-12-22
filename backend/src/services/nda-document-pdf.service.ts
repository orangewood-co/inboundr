import path from "node:path";
import PDFDocument from "pdfkit";
import type {
  GenerateNdaDocumentInput,
  GeneratedNdaDocument,
  GeneratedNdaField,
  NdaPartyKey,
} from "./nda-pdf.types";
import { ndaPlaceholderValues, renderNdaTemplateText } from "./nda-templates";

const FONTS_DIR = path.join(import.meta.dir, "..", "assets", "fonts");

const FONT = {
  serif: "Newsreader-Regular",
  serifItalic: "Newsreader-Italic",
  serifMedium: "Newsreader-Medium",
  serifSemiBold: "Newsreader-SemiBold",
  sans: "IBMPlexSans-Regular",
  sansMedium: "IBMPlexSans-Medium",
} as const;

const MARGIN = { top: 64, bottom: 76, left: 64, right: 64 };

const COLOR = {
  text: "#111827",
  secondary: "#374151",
  muted: "#6b7280",
  rule: "#d1d5db",
  signatureRule: "#4b5563",
};

// Newsreader's ascender as a fraction of the em. pdfkit positions text by the
// top of its line box, so this is how far below `y` the baseline falls.
const SERIF_ASCENT = 0.735;

interface TextStyle {
  font: string;
  size: number;
  lineGap: number;
  color: string;
  characterSpacing?: number;
}

const STYLE = {
  title: { font: FONT.serifMedium, size: 17, lineGap: 5, color: COLOR.text, characterSpacing: 1.6 },
  label: { font: FONT.sansMedium, size: 7, lineGap: 0, color: COLOR.muted, characterSpacing: 1.1 },
  partyName: { font: FONT.serifSemiBold, size: 11.5, lineGap: 2.5, color: COLOR.text },
  partyAddress: { font: FONT.serif, size: 10, lineGap: 2.5, color: COLOR.secondary },
  body: { font: FONT.serif, size: 10.75, lineGap: 4.5, color: COLOR.text },
  heading: { font: FONT.serifSemiBold, size: 10.75, lineGap: 4.5, color: COLOR.text },
  behalf: { font: FONT.serifItalic, size: 10, lineGap: 2, color: COLOR.muted },
  signatoryLabel: { font: FONT.serif, size: 10.5, lineGap: 3, color: COLOR.muted },
  signatoryValue: { font: FONT.serif, size: 10.5, lineGap: 3, color: COLOR.text },
  footer: { font: FONT.sans, size: 7.5, lineGap: 0, color: COLOR.muted },
} satisfies Record<string, TextStyle>;

const SPACING = {
  paragraph: 7,
  item: 3,
  clause: 12,
  heading: 3,
  clauseIndent: 26,
  itemIndent: 24,
  afterParties: 26,
  beforeClosing: 14,
  beforeSignatures: 30,
};

// Backstops against absurd input. Generous enough that values within the NDA
// service's length limits (names 200, signatories 160, addresses 500) are never
// clipped, yet a signature block can never outgrow a page.
const MAX_LINES = {
  title: 8,
  partyName: 8,
  address: 12,
  signatoryValue: 6,
};

const SIGNATURE = {
  columnWidth: 210,
  areaHeight: 56,
  fieldWidth: 190,
  dateFieldWidth: 110,
  dateFieldHeight: 16,
  // How far the date field's box extends below the "Date:" baseline. The stamper centres
  // the value vertically in the box, and this offset lands its baseline on the label's.
  dateFieldDescent: 4.5,
  rowGap: 5,
  // The date field's box rises above its baseline, so it needs more clearance
  // from the row above than plain text rows do.
  dateRowGap: 10,
};

type Doc = PDFKit.PDFDocument;

type Block =
  | { kind: "paragraph"; text: string; newChunk: boolean }
  | { kind: "item"; label: string; text: string; newChunk: boolean };

interface SignatureParty {
  party: NdaPartyKey;
  role: string;
  name: string;
  signatory: string;
  title: string;
  x: number;
}

/** Normalizes line endings and drops characters that break pdfkit's text layout. */
function cleanText(value: unknown): string {
  return String(value ?? "")
    .toWellFormed()
    .replace(/\r\n?|[\u2028\u2029]/g, "\n")
    .replace(/\t/g, " ")
    .replace(/[^\P{Cc}\n]/gu, "")
    .trim();
}

function cleanInline(value: unknown): string {
  return cleanText(value).replace(/\s+/g, " ");
}

interface EmbeddedFontInternals {
  widths?: unknown;
  scale?: unknown;
  font?: { getGlyph?: (id: number) => { advanceWidth: number } };
}

/**
 * pdfkit records the .notdef glyph's width in font units rather than PDF units,
 * so in fonts whose em is not 1000 units (Newsreader's is 2000) every character
 * the font lacks is drawn wider than it was measured and lines overflow their
 * column. Corrects the cached width of the current font; a no-op if pdfkit's
 * internals ever change shape.
 */
function fixMissingGlyphWidth(doc: Doc): void {
  const font = (doc as unknown as { _font?: EmbeddedFontInternals })._font;
  if (!font || !Array.isArray(font.widths) || typeof font.scale !== "number") return;
  const advance = font.font?.getGlyph?.(0)?.advanceWidth;
  if (typeof advance === "number") font.widths[0] = advance * font.scale;
}

function applyStyle(doc: Doc, style: TextStyle): Doc {
  return doc.font(style.font).fontSize(style.size).fillColor(style.color);
}

function textOptions(style: TextStyle, width: number): PDFKit.Mixins.TextOptions {
  return { width, lineGap: style.lineGap, characterSpacing: style.characterSpacing ?? 0 };
}

function lineAdvance(doc: Doc, style: TextStyle): number {
  applyStyle(doc, style);
  return doc.currentLineHeight(true) + style.lineGap;
}

/** Height pdfkit will advance `doc.y` by when flowing `text` (includes the trailing line gap). */
function measure(doc: Doc, text: string, style: TextStyle, width: number): number {
  if (!text) return 0;
  applyStyle(doc, style);
  return doc.heightOfString(text, textOptions(style, width));
}

/**
 * Draws text at a fixed position, clipped to `maxLines` with an ellipsis.
 * The explicit height stops pdfkit from ever starting a new page here.
 */
function drawBox(
  doc: Doc,
  text: string,
  x: number,
  y: number,
  width: number,
  style: TextStyle,
  maxLines: number,
  align: "left" | "center" = "left"
): number {
  if (!text) return 0;
  const advance = lineAdvance(doc, style);
  const lines = Math.min(maxLines, Math.max(1, Math.round(measure(doc, text, style, width) / advance)));
  const lineHeight = advance - style.lineGap;
  applyStyle(doc, style);
  doc.text(text, x, y, {
    ...textOptions(style, width),
    align,
    height: (lines - 1) * advance + lineHeight + 0.5,
    ellipsis: true,
  });
  return lines * advance;
}

function boxHeight(doc: Doc, text: string, style: TextStyle, width: number, maxLines: number): number {
  if (!text) return 0;
  const advance = lineAdvance(doc, style);
  return Math.min(maxLines, Math.max(1, Math.round(measure(doc, text, style, width) / advance))) * advance;
}

function pageBottom(doc: Doc): number {
  return doc.page.maxY();
}

function atPageTop(doc: Doc): boolean {
  return doc.y <= doc.page.margins.top + 0.5;
}

function ensureSpace(doc: Doc, height: number): void {
  if (doc.y + height > pageBottom(doc) && !atPageTop(doc)) doc.addPage();
}

function addGap(doc: Doc, gap: number): void {
  if (!atPageTop(doc)) doc.y += gap;
}

const ITEM_RE = /^(\((?:[a-z]{1,2}|[ivxlc]{1,6}|\d{1,3})\))\s+(.+)$/i;

/**
 * Splits template text into paragraphs (blank-line separated) and lettered
 * sub-items ("(a) ..." lines). Single line breaks inside a paragraph are kept.
 */
function parseBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  for (const chunk of text.split(/\n[^\S\n]*\n/)) {
    let current: Block | null = null;
    let newChunk = true;
    for (const rawLine of chunk.split("\n")) {
      const line = rawLine.replace(/\s+/g, " ").trim();
      if (!line) continue;
      const item = ITEM_RE.exec(line);
      if (item) {
        current = { kind: "item", label: item[1] ?? "", text: item[2] ?? "", newChunk };
        blocks.push(current);
      } else if (current?.kind === "paragraph") {
        current.text += `\n${line}`;
      } else {
        current = { kind: "paragraph", text: line, newChunk };
        blocks.push(current);
      }
      newChunk = false;
    }
  }
  return blocks;
}

function blockGap(block: Block, index: number): number {
  if (index === 0) return 0;
  return block.newChunk ? SPACING.paragraph : SPACING.item;
}

function itemIndent(doc: Doc, label: string): number {
  applyStyle(doc, STYLE.body);
  return Math.max(SPACING.itemIndent, doc.widthOfString(label) + 7);
}

function measureBlocks(doc: Doc, blocks: Block[], width: number): number {
  return blocks.reduce((total, block, index) => {
    const indent = block.kind === "item" ? itemIndent(doc, block.label) : 0;
    return total + blockGap(block, index) + measure(doc, block.text, STYLE.body, width - indent);
  }, 0);
}

/**
 * Flows blocks down the page. `marker` (a clause number) is drawn beside the
 * first line of the first block, after any page break, so it never strands.
 */
function flowBlocks(
  doc: Doc,
  blocks: Block[],
  x: number,
  width: number,
  marker?: { text: string; x: number }
): void {
  const advance = lineAdvance(doc, STYLE.body);
  blocks.forEach((block, index) => {
    addGap(doc, blockGap(block, index));
    const indent = block.kind === "item" ? itemIndent(doc, block.label) : 0;
    const height = measure(doc, block.text, STYLE.body, width - indent);
    // Keep at least two lines together so a block never starts with an orphan.
    ensureSpace(doc, Math.min(height, advance * 2) - STYLE.body.lineGap);

    const y = doc.y;
    if (index === 0 && marker) {
      applyStyle(doc, STYLE.heading);
      doc.text(marker.text, marker.x, y, { lineBreak: false });
    }
    if (block.kind === "item") {
      applyStyle(doc, STYLE.body);
      doc.text(block.label, x, y, { lineBreak: false });
    }
    applyStyle(doc, STYLE.body);
    doc.text(block.text, x + indent, y, textOptions(STYLE.body, width - indent));
  });
}

function drawRule(doc: Doc, x1: number, x2: number, y: number, color: string, lineWidth: number): void {
  doc.save().moveTo(x1, y).lineTo(x2, y).lineWidth(lineWidth).strokeColor(color).stroke().restore();
}

function drawTitle(doc: Doc, title: string, contentWidth: number): void {
  const x = MARGIN.left;
  const top = doc.y;
  const height = drawBox(doc, title.toUpperCase(), x, top, contentWidth, STYLE.title, MAX_LINES.title, "center");
  const ruleY = top + height + 6;
  const center = x + contentWidth / 2;
  drawRule(doc, center - 20, center + 20, ruleY, COLOR.text, 0.75);
  doc.y = ruleY + 22;
}

function drawParties(
  doc: Doc,
  parties: Array<{ role: string; name: string; address: string }>,
  contentWidth: number
): void {
  const gutter = 32;
  const columnWidth = (contentWidth - gutter) / 2;
  const top = doc.y;
  drawRule(doc, MARGIN.left, MARGIN.left + contentWidth, top, COLOR.rule, 0.5);

  const labelAdvance = lineAdvance(doc, STYLE.label);
  const columnTop = top + 15;
  let tallest = 0;
  parties.forEach((party, index) => {
    const x = MARGIN.left + index * (columnWidth + gutter);
    let y = columnTop;
    applyStyle(doc, STYLE.label);
    doc.text(party.role.toUpperCase(), x, y, {
      lineBreak: false,
      characterSpacing: STYLE.label.characterSpacing,
    });
    y += labelAdvance + 5;
    y += drawBox(doc, party.name, x, y, columnWidth, STYLE.partyName, MAX_LINES.partyName);
    if (party.address) {
      y += 2;
      y += drawBox(doc, party.address, x, y, columnWidth, STYLE.partyAddress, MAX_LINES.address);
    }
    tallest = Math.max(tallest, y - columnTop);
  });

  const bottom = columnTop + tallest + 10;
  drawRule(doc, MARGIN.left, MARGIN.left + contentWidth, bottom, COLOR.rule, 0.5);
  doc.y = bottom + SPACING.afterParties;
}

function drawClauses(
  doc: Doc,
  clauses: Array<{ heading: string; blocks: Block[] }>,
  contentWidth: number
): void {
  const x = MARGIN.left + SPACING.clauseIndent;
  const width = contentWidth - SPACING.clauseIndent;
  const bodyAdvance = lineAdvance(doc, STYLE.body);

  clauses.forEach((clause, index) => {
    const number = `${index + 1}.`;
    addGap(doc, SPACING.clause);

    if (!clause.heading) {
      flowBlocks(doc, clause.blocks, x, width, { text: number, x: MARGIN.left });
      return;
    }

    const headingHeight = measure(doc, clause.heading, STYLE.heading, width);
    const first = clause.blocks[0];
    const firstIndent = first?.kind === "item" ? itemIndent(doc, first.label) : 0;
    const firstHeight = first ? measure(doc, first.text, STYLE.body, width - firstIndent) : 0;
    // Keep the heading with the first two lines of its body.
    ensureSpace(
      doc,
      headingHeight + SPACING.heading + Math.min(firstHeight, bodyAdvance * 2) - STYLE.body.lineGap
    );

    const y = doc.y;
    applyStyle(doc, STYLE.heading);
    doc.text(number, MARGIN.left, y, { lineBreak: false });
    doc.text(clause.heading, x, y, textOptions(STYLE.heading, width));
    doc.y += SPACING.heading;
    flowBlocks(doc, clause.blocks, x, width);
  });
}

interface SignatureLayout {
  height: number;
  headerHeight: number;
  labelWidth: number;
}

interface SignatureRow {
  label: string;
  value: string;
  maxLines: number;
  gapBefore: number;
  isDate?: boolean;
}

function signatureRows(party: SignatureParty): SignatureRow[] {
  return [
    { label: "Name:", value: party.signatory, maxLines: MAX_LINES.signatoryValue, gapBefore: 0 },
    ...(party.title
      ? [{ label: "Title:", value: party.title, maxLines: MAX_LINES.signatoryValue, gapBefore: SIGNATURE.rowGap }]
      : []),
    { label: "Date:", value: "", maxLines: 1, gapBefore: SIGNATURE.dateRowGap, isDate: true },
  ];
}

function measureSignatures(doc: Doc, parties: SignatureParty[]): SignatureLayout {
  const width = SIGNATURE.columnWidth;
  applyStyle(doc, STYLE.signatoryLabel);
  const labelWidth = Math.max(...["Name:", "Title:", "Date:"].map((label) => doc.widthOfString(label))) + 10;

  const labelAdvance = lineAdvance(doc, STYLE.label);
  const behalfAdvance = lineAdvance(doc, STYLE.behalf);
  const rowAdvance = lineAdvance(doc, STYLE.signatoryValue);

  const headerHeight = Math.max(
    ...parties.map(
      (party) => labelAdvance + 6 + behalfAdvance + boxHeight(doc, party.name, STYLE.partyName, width, MAX_LINES.partyName)
    )
  );
  const rowsHeight = Math.max(
    ...parties.map((party) =>
      signatureRows(party).reduce(
        (total, row) =>
          total +
          row.gapBefore +
          Math.max(rowAdvance, boxHeight(doc, row.value, STYLE.signatoryValue, width - labelWidth, row.maxLines)),
        0
      )
    )
  );
  // header, gap, signature area, gap below the rule, rows, room below "Date:".
  const height = headerHeight + 4 + SIGNATURE.areaHeight + 10 + rowsHeight + 6;
  return { height, headerHeight, labelWidth };
}

function drawSignatures(doc: Doc, parties: SignatureParty[], layout: SignatureLayout): GeneratedNdaField[] {
  const top = doc.y;
  const range = doc.bufferedPageRange();
  const pageIndex = range.start + range.count - 1;
  const pageWidth = doc.page.width;
  const pageHeight = doc.page.height;
  const width = SIGNATURE.columnWidth;
  const labelAdvance = lineAdvance(doc, STYLE.label);
  const behalfAdvance = lineAdvance(doc, STYLE.behalf);
  const rowAdvance = lineAdvance(doc, STYLE.signatoryValue);
  const areaTop = top + layout.headerHeight + 4;
  const ruleY = areaTop + SIGNATURE.areaHeight;
  const fields: GeneratedNdaField[] = [];

  const normalized = (party: NdaPartyKey, type: GeneratedNdaField["type"], x: number, y: number, w: number, h: number) => {
    const round = (value: number) => Math.round(Math.min(1, Math.max(0, value)) * 1e6) / 1e6;
    return {
      party,
      type,
      page: pageIndex,
      x: round(x / pageWidth),
      y: round(y / pageHeight),
      width: round(w / pageWidth),
      height: round(h / pageHeight),
    };
  };

  for (const party of parties) {
    const x = party.x;
    let y = top;
    applyStyle(doc, STYLE.label);
    doc.text(party.role.toUpperCase(), x, y, {
      lineBreak: false,
      characterSpacing: STYLE.label.characterSpacing,
    });
    y += labelAdvance + 6;
    drawBox(doc, "For and on behalf of", x, y, width, STYLE.behalf, 1);
    y += behalfAdvance;
    drawBox(doc, party.name, x, y, width, STYLE.partyName, MAX_LINES.partyName);

    drawRule(doc, x, x + width, ruleY, COLOR.signatureRule, 0.6);
    fields.push(normalized(party.party, "signature", x, areaTop, SIGNATURE.fieldWidth, ruleY - 3 - areaTop));

    y = ruleY + 10;
    for (const row of signatureRows(party)) {
      y += row.gapBefore;
      applyStyle(doc, STYLE.signatoryLabel);
      doc.text(row.label, x, y, { lineBreak: false });
      const valueX = x + layout.labelWidth;
      if (row.isDate) {
        const baseline = y + SERIF_ASCENT * STYLE.signatoryValue.size;
        fields.push(
          normalized(
            party.party,
            "date",
            valueX,
            baseline - SIGNATURE.dateFieldHeight + SIGNATURE.dateFieldDescent,
            SIGNATURE.dateFieldWidth,
            SIGNATURE.dateFieldHeight
          )
        );
        y += rowAdvance;
        continue;
      }
      y += Math.max(
        rowAdvance,
        drawBox(doc, row.value, valueX, y, width - layout.labelWidth, STYLE.signatoryValue, row.maxLines)
      );
    }
  }

  doc.y = top + layout.height;
  return fields;
}

function truncateToWidth(doc: Doc, text: string, maxWidth: number): string {
  if (doc.widthOfString(text) <= maxWidth) return text;
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (doc.widthOfString(`${text.slice(0, mid)}…`) <= maxWidth) low = mid;
    else high = mid - 1;
  }
  return low > 0 ? `${text.slice(0, low).trimEnd()}…` : "";
}

function drawFooters(doc: Doc, reference: string, contentWidth: number): void {
  const range = doc.bufferedPageRange();
  for (let index = 0; index < range.count; index += 1) {
    doc.switchToPage(range.start + index);
    const page = doc.page;
    // Text below the bottom margin makes pdfkit add a page; the footer lives there.
    const bottomMargin = page.margins.bottom;
    page.margins.bottom = 0;

    const y = page.height - 46;
    applyStyle(doc, STYLE.footer);
    const pageLabel = `Page ${index + 1} of ${range.count}`;
    const pageLabelWidth = doc.widthOfString(pageLabel);
    const referenceText = truncateToWidth(doc, reference, contentWidth - pageLabelWidth - 24);
    if (referenceText) doc.text(referenceText, MARGIN.left, y, { lineBreak: false });
    doc.text(pageLabel, page.width - MARGIN.right - pageLabelWidth, y, { lineBreak: false });

    page.margins.bottom = bottomMargin;
  }
}

function partyRoles(kind: string, disclosingParty: unknown): [string, string] {
  if (kind !== "one_way") return ["First Party", "Second Party"];
  return disclosingParty === "partyB"
    ? ["Receiving Party", "Disclosing Party"]
    : ["Disclosing Party", "Receiving Party"];
}

export async function generateNdaDocumentPdf(
  input: GenerateNdaDocumentInput
): Promise<GeneratedNdaDocument> {
  const kind = input.kind === "one_way" ? "one_way" : "mutual";
  const values = ndaPlaceholderValues(input.data, kind);
  const render = (text: unknown) => cleanText(renderNdaTemplateText(cleanText(text), values));
  const content = input.content ?? { title: "", preamble: "", clauses: [], closing: "" };

  const title =
    cleanInline(render(content.title)) ||
    (kind === "mutual" ? "Mutual Non-Disclosure Agreement" : "Non-Disclosure Agreement");
  const partyAName = cleanInline(values.party_a_name);
  const partyBName = cleanInline(values.party_b_name);
  const [roleA, roleB] = partyRoles(kind, input.data?.disclosingParty);

  const doc = new PDFDocument({
    size: "A4",
    margins: MARGIN,
    bufferPages: true,
    compress: true,
    displayTitle: true,
    info: {
      Title: title,
      Author: partyAName || "Inboundr",
      Subject: title,
      Creator: "Inboundr",
    },
  });
  const done = new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });

  for (const font of Object.values(FONT)) {
    doc.registerFont(font, path.join(FONTS_DIR, `${font}.ttf`));
    doc.font(font);
    fixMissingGlyphWidth(doc);
  }

  const contentWidth = doc.page.width - MARGIN.left - MARGIN.right;

  drawTitle(doc, title, contentWidth);
  drawParties(
    doc,
    [
      { role: roleA, name: partyAName, address: cleanInline(values.party_a_address) },
      { role: roleB, name: partyBName, address: cleanInline(values.party_b_address) },
    ],
    contentWidth
  );

  flowBlocks(doc, parseBlocks(render(content.preamble)), MARGIN.left, contentWidth);

  const clauses = (Array.isArray(content.clauses) ? content.clauses : [])
    .map((clause) => ({
      heading: cleanInline(render(clause?.heading)),
      blocks: parseBlocks(render(clause?.body)),
    }))
    .filter((clause) => clause.heading || clause.blocks.length > 0);
  drawClauses(doc, clauses, contentWidth);

  const signatureParties: SignatureParty[] = [
    {
      party: "partyA",
      role: roleA,
      name: partyAName,
      signatory: cleanInline(values.party_a_signatory),
      title: cleanInline(values.party_a_signatory_title),
      x: MARGIN.left,
    },
    {
      party: "partyB",
      role: roleB,
      name: partyBName,
      signatory: cleanInline(values.party_b_signatory),
      title: cleanInline(values.party_b_signatory_title),
      x: MARGIN.left + contentWidth - SIGNATURE.columnWidth,
    },
  ];
  const signatures = measureSignatures(doc, signatureParties);
  const closing = parseBlocks(render(content.closing));

  addGap(doc, SPACING.beforeClosing);
  if (closing.length > 0) {
    // Move the closing sentence to the signature page rather than leave it alone.
    const together = measureBlocks(doc, closing, contentWidth) + SPACING.beforeSignatures + signatures.height;
    const fullPage = pageBottom(doc) - doc.page.margins.top;
    if (doc.y + together > pageBottom(doc) && together <= fullPage) doc.addPage();
    flowBlocks(doc, closing, MARGIN.left, contentWidth);
  }
  if (doc.y + SPACING.beforeSignatures + signatures.height > pageBottom(doc) && !atPageTop(doc)) {
    doc.addPage();
  } else {
    addGap(doc, SPACING.beforeSignatures);
  }
  const fields = drawSignatures(doc, signatureParties, signatures);

  drawFooters(doc, cleanInline(input.reference), contentWidth);
  const pageCount = doc.bufferedPageRange().count;
  doc.end();

  return { buffer: await done, pageCount, fields };
}
