import { getSchema, type JSONContent } from "@tiptap/core";
import { generateHTML, generateJSON } from "@tiptap/html/server";
import { prosemirrorJSONToYXmlFragment, yXmlFragmentToProsemirrorJSON } from "@tiptap/y-tiptap";
import { WIKI_COLLAB_FIELD, wikiExtensions } from "@inboundr/wiki-schema";
import type * as Y from "yjs";

/**
 * Conversions between the stored HTML, ProseMirror JSON and the live Yjs
 * document, all through the one schema the editor uses.
 */
const extensions = wikiExtensions();
const schema = getSchema(extensions);

const EMPTY_DOC: JSONContent = { type: "doc", content: [{ type: "paragraph" }] };

export function wikiHtmlToJson(html: string): JSONContent {
  if (!html.trim()) return EMPTY_DOC;
  return generateJSON(html, extensions);
}

export function wikiJsonToHtml(json: JSONContent): string {
  return generateHTML(json, extensions);
}

/** The page HTML as currently held in a Yjs document. */
export function yDocToWikiHtml(doc: Y.Doc): string {
  const json = yXmlFragmentToProsemirrorJSON(doc.getXmlFragment(WIKI_COLLAB_FIELD)) as JSONContent;
  if (!json.content?.length) return "";
  return wikiJsonToHtml(json);
}

/**
 * Makes the Yjs document hold `html`. Unchanged parts are kept (it's a diff,
 * not a wipe), so cursors of connected editors survive a restore.
 */
export function setYDocFromWikiHtml(doc: Y.Doc, html: string): void {
  const fragment = doc.getXmlFragment(WIKI_COLLAB_FIELD);
  doc.transact(() => {
    prosemirrorJSONToYXmlFragment(schema, wikiHtmlToJson(html), fragment);
  });
}

function withoutCommentMarks(node: JSONContent): JSONContent {
  const next: JSONContent = { ...node };
  if (node.marks) {
    const marks = node.marks.filter((mark) => mark.type !== "comment");
    if (marks.length > 0) next.marks = marks;
    else delete next.marks;
  }
  if (node.content) next.content = node.content.map(withoutCommentMarks);
  return next;
}

/** Drops comment anchors (copies of a page don't share its discussions). */
export function stripWikiCommentMarks(html: string): string {
  if (!html.includes("data-comment-id")) return html;
  return wikiJsonToHtml(withoutCommentMarks(wikiHtmlToJson(html)));
}

/** Storage keys of images and attachments in a page. */
export function wikiFileKeys(json: JSONContent): { images: string[]; files: string[] } {
  const images = new Set<string>();
  const files = new Set<string>();
  const visit = (node: JSONContent) => {
    const key = node.attrs?.["data-key"] ?? node.attrs?.fileKey;
    if (node.type === "image" && typeof key === "string" && key) images.add(key);
    if (node.type === "attachmentChip" && typeof node.attrs?.fileKey === "string" && node.attrs.fileKey) {
      files.add(node.attrs.fileKey);
    }
    node.content?.forEach(visit);
  };
  visit(json);
  return { images: [...images], files: [...files] };
}

/**
 * The page as anonymous readers see it: discussions dropped, links into the
 * workspace (pages, records, people, Drive, forms) reduced to their labels,
 * images pointed at signed URLs and attachments at the public download route.
 */
export function toPublicWikiHtml(
  json: JSONContent,
  options: { imageUrls: Map<string, string>; fileUrl: (key: string) => string }
): string {
  const label = (node: JSONContent, fallback: string) => {
    const value = node.attrs?.label;
    return typeof value === "string" && value.trim() ? value.trim() : fallback;
  };

  const transform = (node: JSONContent): JSONContent | null => {
    const marks = node.marks?.filter((mark) => mark.type !== "comment");
    const base: JSONContent = { ...node, ...(marks?.length ? { marks } : {}) };
    if (!marks?.length) delete base.marks;

    switch (node.type) {
      case "wikiPageLink":
        return { type: "text", text: label(node, "Untitled"), ...(base.marks ? { marks: base.marks } : {}) };
      case "recordChip":
      case "driveFile":
      case "formLink":
        return { type: "text", text: label(node, "Link"), ...(base.marks ? { marks: base.marks } : {}) };
      case "mention":
        return { type: "text", text: `@${label(node, "someone")}`, ...(base.marks ? { marks: base.marks } : {}) };
      case "attachmentChip": {
        const key = node.attrs?.fileKey;
        if (typeof key !== "string" || !key) return null;
        return {
          type: "text",
          text: label(node, "Attachment"),
          marks: [{ type: "link", attrs: { href: options.fileUrl(key), target: "_blank", rel: "noopener noreferrer" } }],
        };
      }
      case "image": {
        const key = node.attrs?.["data-key"];
        if (typeof key === "string" && key) {
          const url = options.imageUrls.get(key);
          if (!url) return null;
          return { ...base, attrs: { ...node.attrs, "data-key": null, src: url } };
        }
        return base;
      }
      default:
        break;
    }
    if (node.content) {
      base.content = node.content.map(transform).filter((child): child is JSONContent => child !== null);
    }
    return base;
  };

  return wikiJsonToHtml(transform(json) ?? EMPTY_DOC);
}
