import { Node, mergeAttributes } from "@tiptap/core"
import Image from "@tiptap/extension-image"

import type { AttributeSource } from "./attributes"

export type CalloutVariant = "info" | "warning" | "success" | "danger"

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    callout: {
      toggleCallout: (variant?: CalloutVariant) => ReturnType
    }
  }
}

/** `<div data-type="callout" data-variant>` wrapping blocks. */
export const CalloutBase = Node.create({
  name: "callout",
  group: "block",
  content: "block+",
  defining: true,

  addAttributes() {
    return {
      variant: {
        default: "info",
        parseHTML: (element: AttributeSource) => element.getAttribute("data-variant") || "info",
        renderHTML: (attributes: Record<string, unknown>) => ({
          "data-variant": attributes.variant || "info",
        }),
      },
    }
  },

  parseHTML() {
    return [{ tag: 'div[data-type="callout"]' }]
  },

  renderHTML({ HTMLAttributes }) {
    return ["div", mergeAttributes({ "data-type": "callout" }, HTMLAttributes), 0]
  },

  addCommands() {
    return {
      toggleCallout:
        (variant = "info") =>
        ({ commands, editor }) =>
          editor.isActive(this.name) ? commands.lift(this.name) : commands.wrapIn(this.name, { variant }),
    }
  },
})

/**
 * Images. Uploads keep only their storage key (`data-key`): signed URLs
 * expire, so readers resolve the key when rendering.
 */
export const WikiImageBase = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      "data-key": {
        default: null,
        parseHTML: (element: AttributeSource) => element.getAttribute("data-key"),
        renderHTML: (attributes: Record<string, unknown>) =>
          attributes["data-key"] ? { "data-key": attributes["data-key"] } : {},
      },
    }
  },

  parseHTML() {
    return [{ tag: "img[data-key]" }, { tag: 'img[src]:not([src^="data:"])' }]
  },

  renderHTML({ HTMLAttributes }) {
    const attributes = mergeAttributes(this.options.HTMLAttributes, HTMLAttributes)
    if (attributes["data-key"]) delete attributes.src
    return ["img", attributes]
  },
}).configure({ inline: false, allowBase64: false })
