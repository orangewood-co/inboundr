import { Mark, mergeAttributes } from "@tiptap/core"

import type { AttributeSource } from "./attributes"

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    comment: {
      /** Anchors the comment thread to the current selection. */
      setComment: (threadId: string) => ReturnType
      /** Removes every anchor of the thread from the document. */
      unsetComment: (threadId: string) => ReturnType
    }
  }
}

/**
 * Anchors an inline comment thread to a range of text:
 * `<span data-comment-id="threadId">`. Threads themselves live in the
 * database; the document only records where they point.
 */
export const CommentMark = Mark.create({
  name: "comment",
  // Different threads may overlap the same text.
  excludes: "",
  inclusive: false,

  addAttributes() {
    return {
      threadId: {
        default: null,
        parseHTML: (element: AttributeSource) => element.getAttribute("data-comment-id"),
        renderHTML: (attributes: Record<string, unknown>) =>
          attributes.threadId ? { "data-comment-id": String(attributes.threadId) } : {},
      },
    }
  },

  parseHTML() {
    return [{ tag: "span[data-comment-id]" }]
  },

  renderHTML({ HTMLAttributes }) {
    return ["span", mergeAttributes({ class: "wiki-comment" }, HTMLAttributes), 0]
  },

  addCommands() {
    return {
      setComment:
        (threadId) =>
        ({ commands }) =>
          commands.setMark(this.name, { threadId }),
      unsetComment:
        (threadId) =>
        ({ tr, state, dispatch }) => {
          const type = state.schema.marks[this.name]
          if (!type) return false
          let found = false
          state.doc.descendants((node, pos) => {
            for (const mark of node.marks) {
              if (mark.type === type && mark.attrs.threadId === threadId) {
                tr.removeMark(pos, pos + node.nodeSize, mark)
                found = true
              }
            }
          })
          if (found && dispatch) dispatch(tr)
          return found
        },
    }
  },
})
