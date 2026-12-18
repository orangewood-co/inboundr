import type { AnyExtension } from "@tiptap/core"
import { Details, DetailsContent, DetailsSummary } from "@tiptap/extension-details"
import Highlight from "@tiptap/extension-highlight"
import { TaskItem, TaskList } from "@tiptap/extension-list"
import { TableKit } from "@tiptap/extension-table"
import StarterKit from "@tiptap/starter-kit"

import { CalloutBase, WikiImageBase } from "./blocks"
import {
  AttachmentChipBase,
  DriveFileChip,
  FormLinkChip,
  MemberMentionBase,
  RecordChipBase,
  WikiPageLinkBase,
} from "./chips"
import { CommentMark } from "./comments"

export * from "./blocks"
export * from "./chips"
export * from "./comments"
export { dataAttribute } from "./attributes"

/** The Yjs XML fragment that holds a Wiki page. */
export const WIKI_COLLAB_FIELD = "default"

/** Schema nodes the browser replaces with versions that add node views. */
export interface WikiExtensionOverrides {
  wikiPageLink?: AnyExtension
  recordChip?: AnyExtension
  attachmentChip?: AnyExtension
  image?: AnyExtension
  callout?: AnyExtension
  mention?: AnyExtension
  driveFile?: AnyExtension
  formLink?: AnyExtension
}

/**
 * Every extension that shapes a Wiki document. The editor and the server must
 * build their schema from this one list, or content the other side doesn't
 * know is silently dropped when converting between HTML, JSON and Yjs.
 */
export function wikiExtensions(
  options: {
    overrides?: WikiExtensionOverrides
    /** Yjs brings its own undo history; the built-in one must be off. */
    collaboration?: boolean
  } = {}
): AnyExtension[] {
  const overrides = options.overrides ?? {}
  return [
    StarterKit.configure({
      heading: { levels: [1, 2, 3] },
      link: {
        openOnClick: true,
        autolink: true,
        HTMLAttributes: { rel: "noopener noreferrer", target: "_blank" },
      },
      ...(options.collaboration ? { undoRedo: false } : {}),
    }),
    TaskList,
    TaskItem.configure({ nested: true }),
    TableKit.configure({ table: { resizable: true } }),
    Details.configure({ persist: true }),
    DetailsSummary,
    DetailsContent,
    Highlight,
    overrides.callout ?? CalloutBase,
    overrides.image ?? WikiImageBase,
    overrides.wikiPageLink ?? WikiPageLinkBase,
    overrides.recordChip ?? RecordChipBase,
    overrides.attachmentChip ?? AttachmentChipBase,
    overrides.driveFile ?? DriveFileChip,
    overrides.formLink ?? FormLinkChip,
    overrides.mention ?? MemberMentionBase,
    CommentMark,
  ]
}
