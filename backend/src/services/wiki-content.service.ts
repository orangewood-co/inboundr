import sanitizeHtml from "sanitize-html";
import { htmlToPlainText } from "./rich-text.service";
import type { WikiLinkTargetType } from "../models/wiki-link.model";

/**
 * Wiki pages are authored in the Wiki TipTap editor, which emits more block
 * types than the note editors (tables, checklists, toggles, callouts,
 * highlights, page links and record chips). The editor schema is not a
 * security boundary, so this allowlist mirrors exactly what it can emit.
 */

export const WIKI_CONTENT_MAX_CHARS = 1_500_000;

const PX_VALUE = /^\d{1,4}(\.\d+)?px$/;

export function sanitizeWikiHtml(html: string): string {
  return sanitizeHtml(html.slice(0, WIKI_CONTENT_MAX_CHARS), {
    allowedTags: [
      "p", "br", "strong", "b", "em", "i", "u", "s", "strike", "a", "span", "mark",
      "ul", "ol", "li", "blockquote", "code", "pre", "h1", "h2", "h3", "hr", "img",
      // Checklists: <ul data-type="taskList"><li data-type="taskItem"><label><input><span>
      "label", "input", "div",
      // Toggles
      "details", "summary",
      // Tables
      "table", "colgroup", "col", "thead", "tbody", "tr", "th", "td",
    ],
    allowedAttributes: {
      a: ["href", "target", "rel"],
      img: ["src", "alt", "width", "height", "data-key"],
      span: [
        "data-type",
        // People mentions
        "data-user-id", "data-label",
        // Drive files / forms
        "data-node-id", "data-form-id", "data-slug",
        // Wiki page links
        "data-page-id",
        // Record chips
        "data-record-type", "data-record-id",
        // Uploaded file attachments (storage key, resolved to a signed URL on click)
        "data-key", "data-size", "data-content-type",
        // Inline comment anchors (thread ids)
        "data-comment-id",
      ],
      ul: ["data-type"],
      li: ["data-type", "data-checked"],
      input: ["type", "checked", "disabled"],
      div: ["data-type", "data-variant"],
      details: ["open"],
      ol: ["start"],
      table: ["style"],
      col: ["style"],
      th: ["colspan", "rowspan", "colwidth", "style"],
      td: ["colspan", "rowspan", "colwidth", "style"],
    },
    allowedClasses: {
      details: ["is-open"],
      span: ["wiki-comment"],
      // Code block language hint, e.g. "language-ts".
      code: [/^language-[\w-]+$/],
      pre: [/^language-[\w-]+$/],
    },
    allowedStyles: {
      table: { width: [PX_VALUE], "min-width": [PX_VALUE] },
      col: { width: [PX_VALUE], "min-width": [PX_VALUE] },
      th: { width: [PX_VALUE], "min-width": [PX_VALUE] },
      td: { width: [PX_VALUE], "min-width": [PX_VALUE] },
    },
    allowedSchemes: ["http", "https", "mailto", "tel"],
    allowedSchemesByTag: { img: ["http", "https"] },
    exclusiveFilter: (frame) =>
      // Only checkbox inputs exist in the editor (task items).
      frame.tag === "input" && frame.attribs.type !== "checkbox",
    transformTags: {
      a: sanitizeHtml.simpleTransform("a", { target: "_blank", rel: "noopener noreferrer" }),
    },
  });
}

/**
 * Plain text for search, previews and embeddings. Table cells and task items
 * get separators so their text doesn't run together.
 */
export function wikiHtmlToPlainText(html: string): string {
  const prepared = html
    .replace(/<\/(td|th)>/gi, " \t ")
    .replace(/<\/tr>/gi, "\n")
    .replace(/<li[^>]*data-checked="true"[^>]*>/gi, "<li>[x] ")
    .replace(/<\/summary>/gi, "\n");
  return htmlToPlainText(prepared).replace(/[ \t]+\n/g, "\n");
}

function decodeEntities(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function parseSpanAttributes(html: string): Array<Record<string, string>> {
  const spans: Array<Record<string, string>> = [];
  for (const match of html.matchAll(/<span\b([^>]*)>/gi)) {
    const attrs: Record<string, string> = {};
    for (const attr of (match[1] ?? "").matchAll(/([\w-]+)="([^"]*)"/g)) {
      attrs[attr[1]!.toLowerCase()] = decodeEntities(attr[2] ?? "");
    }
    if (attrs["data-type"]) spans.push(attrs);
  }
  return spans;
}

const RECORD_TYPES = new Set<WikiLinkTargetType>(["customer", "project", "employee", "product"]);
const MAX_REFERENCES = 500;

export interface WikiReferences {
  pageIds: string[];
  records: Array<{ type: WikiLinkTargetType; id: string }>;
  mentionedUserIds: string[];
}

/** Reads page links, record chips and @mentions out of sanitized wiki HTML. */
export function extractWikiReferences(sanitizedHtml: string): WikiReferences {
  const pageIds = new Set<string>();
  const records = new Map<string, { type: WikiLinkTargetType; id: string }>();
  const mentionedUserIds = new Set<string>();

  for (const attrs of parseSpanAttributes(sanitizedHtml)) {
    const type = attrs["data-type"];
    if (type === "wiki-page" && attrs["data-page-id"]) {
      pageIds.add(attrs["data-page-id"]);
    } else if (type === "record") {
      const recordType = attrs["data-record-type"] as WikiLinkTargetType | undefined;
      const recordId = attrs["data-record-id"];
      if (recordType && recordId && RECORD_TYPES.has(recordType)) {
        records.set(`${recordType}:${recordId}`, { type: recordType, id: recordId.slice(0, 200) });
      }
    } else if (type === "mention" && attrs["data-user-id"]) {
      mentionedUserIds.add(attrs["data-user-id"]);
    }
  }

  return {
    pageIds: [...pageIds].slice(0, MAX_REFERENCES),
    records: [...records.values()].slice(0, MAX_REFERENCES),
    mentionedUserIds: [...mentionedUserIds].slice(0, MAX_REFERENCES),
  };
}

export function normalizeWikiTitle(value: unknown): string {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
}

/** Emoji icons only: short, no markup. Anything else clears the icon. */
export function normalizeWikiIcon(value: unknown): string | null {
  const icon = String(value ?? "").trim();
  if (!icon || icon.length > 16 || /[<>"'&\s]/.test(icon)) return null;
  return icon;
}
