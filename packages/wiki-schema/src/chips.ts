import { Node, mergeAttributes } from "@tiptap/core"
import Mention from "@tiptap/extension-mention"

import { dataAttribute, type AttributeSource } from "./attributes"

/**
 * Inline chips. They serialize as `<span data-type="...">` so the server-side
 * sanitizer can allow exactly that shape and stored HTML renders without the
 * editor. Node views (icons, click handlers) are added by the browser.
 */

/** `<span data-type="wiki-page" data-page-id data-label>` */
export const WikiPageLinkBase = Node.create({
  name: "wikiPageLink",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      pageId: dataAttribute("data-page-id", "pageId"),
      label: dataAttribute("data-label", "label"),
    }
  },

  parseHTML() {
    return [{ tag: 'span[data-type="wiki-page"]' }]
  },

  renderHTML({ node, HTMLAttributes }) {
    return ["span", mergeAttributes({ "data-type": "wiki-page" }, HTMLAttributes), String(node.attrs.label || "Untitled")]
  },

  renderText({ node }) {
    return String(node.attrs.label || "Untitled")
  },
})

/** `<span data-type="record" data-record-type data-record-id data-label>` */
export const RecordChipBase = Node.create({
  name: "recordChip",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      recordType: dataAttribute("data-record-type", "recordType"),
      recordId: dataAttribute("data-record-id", "recordId"),
      label: dataAttribute("data-label", "label"),
    }
  },

  parseHTML() {
    return [{ tag: 'span[data-type="record"]' }]
  },

  renderHTML({ node, HTMLAttributes }) {
    return ["span", mergeAttributes({ "data-type": "record" }, HTMLAttributes), String(node.attrs.label || "Record")]
  },

  renderText({ node }) {
    return String(node.attrs.label || "Record")
  },
})

/** `<span data-type="attachment" data-key data-label data-size data-content-type>` */
export const AttachmentChipBase = Node.create({
  name: "attachmentChip",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      fileKey: dataAttribute("data-key", "fileKey"),
      label: dataAttribute("data-label", "label"),
      size: dataAttribute("data-size", "size"),
      contentType: dataAttribute("data-content-type", "contentType"),
    }
  },

  parseHTML() {
    return [{ tag: 'span[data-type="attachment"]' }]
  },

  renderHTML({ node, HTMLAttributes }) {
    return ["span", mergeAttributes({ "data-type": "attachment" }, HTMLAttributes), String(node.attrs.label || "File")]
  },

  renderText({ node }) {
    return String(node.attrs.label || "File")
  },
})

/** A Drive file reference: `<span data-type="drive-file" data-node-id data-label>`. */
export const DriveFileChip = Node.create({
  name: "driveFile",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      nodeId: dataAttribute("data-node-id", "nodeId"),
      label: dataAttribute("data-label", "label"),
    }
  },

  parseHTML() {
    return [{ tag: 'span[data-type="drive-file"]' }]
  },

  renderHTML({ node, HTMLAttributes }) {
    return ["span", mergeAttributes({ "data-type": "drive-file" }, HTMLAttributes), String(node.attrs.label ?? "Drive file")]
  },

  renderText({ node }) {
    return String(node.attrs.label ?? "Drive file")
  },
})

/** A form reference: `<span data-type="form-link" data-form-id data-slug data-label>`. */
export const FormLinkChip = Node.create({
  name: "formLink",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      formId: dataAttribute("data-form-id", "formId"),
      slug: dataAttribute("data-slug", "slug"),
      label: dataAttribute("data-label", "label"),
    }
  },

  parseHTML() {
    return [{ tag: 'span[data-type="form-link"]' }]
  },

  renderHTML({ node, HTMLAttributes }) {
    return ["span", mergeAttributes({ "data-type": "form-link" }, HTMLAttributes), String(node.attrs.label ?? "Form")]
  },

  renderText({ node }) {
    return String(node.attrs.label ?? "Form")
  },
})

/**
 * Team mentions: `<span data-type="mention" data-user-id data-label>`. The "@"
 * trigger character adds nothing to the stored HTML.
 */
export const MemberMentionBase = Mention.extend({
  addAttributes() {
    const parent = this.parent?.() ?? {}
    return {
      ...parent,
      id: {
        default: null,
        parseHTML: (element: AttributeSource) => element.getAttribute("data-user-id"),
        renderHTML: (attributes: Record<string, unknown>) => (attributes.id ? { "data-user-id": attributes.id } : {}),
      },
      label: {
        default: null,
        parseHTML: (element: AttributeSource) => element.getAttribute("data-label"),
        renderHTML: (attributes: Record<string, unknown>) =>
          attributes.label ? { "data-label": attributes.label } : {},
      },
      mentionSuggestionChar: {
        ...(parent as Record<string, { default?: unknown }>).mentionSuggestionChar,
        renderHTML: () => ({}),
      },
    }
  },
})
