import { createContext, forwardRef, useContext, useEffect, useImperativeHandle, useRef, useState } from "react"
import {
  Extension,
  Node,
  NodeViewContent,
  NodeViewWrapper,
  ReactNodeViewRenderer,
  ReactRenderer,
  mergeAttributes,
  type Content,
  type NodeViewProps,
} from "@tiptap/react"
import Image from "@tiptap/extension-image"
import Suggestion, { type SuggestionKeyDownProps, type SuggestionProps } from "@tiptap/suggestion"
import { PluginKey, type Transaction } from "@tiptap/pm/state"
import {
  AlertTriangleIcon,
  Building2Icon,
  CheckCircle2Icon,
  FileIcon,
  FileTextIcon,
  FolderKanbanIcon,
  IdCardIcon,
  InfoIcon,
  LockIcon,
  OctagonAlertIcon,
  PackageIcon,
  PlusIcon,
  type LucideIcon,
} from "lucide-react"
import { toast } from "sonner"

import { createSuggestionPopup, type SuggestionPopup } from "@/components/editor/suggestion-popup"
import { downloadEditorFile, resolveEditorFileUrl } from "@/lib/editor-files"
import { formatFileSize } from "@/lib/email-reply"
import { cn } from "@/lib/utils"
import {
  searchWikiPages,
  wikiPageTitle,
  type WikiLinkedPage,
  type WikiRecordType,
} from "@/lib/wiki"

// ---------------------------------------------------------------------------
// Shared context for node views (current titles of linked pages, navigation)
// ---------------------------------------------------------------------------

export interface WikiEditorContextValue {
  /** Server-resolved state of pages this page links to; overrides stale chip labels. */
  linkedPages: Record<string, WikiLinkedPage>
  openPage: (pageId: string) => void
  openRecord: (type: WikiRecordType, id: string, label: string) => void
}

export const WikiEditorContext = createContext<WikiEditorContextValue>({
  linkedPages: {},
  openPage: () => {},
  openRecord: () => {},
})

function dataAttribute(name: string, attributeName: string) {
  return {
    default: null as string | null,
    parseHTML: (element: HTMLElement) => element.getAttribute(name),
    renderHTML: (attributes: Record<string, unknown>) =>
      attributes[attributeName] ? { [name]: String(attributes[attributeName]) } : {},
  }
}

// ---------------------------------------------------------------------------
// Page links: <span data-type="wiki-page" data-page-id data-label>
// ---------------------------------------------------------------------------

function WikiPageLinkView({ node }: NodeViewProps) {
  const { linkedPages, openPage } = useContext(WikiEditorContext)
  const pageId = String(node.attrs.pageId ?? "")
  const known = linkedPages[pageId]
  const state = known?.state ?? "active"
  const label =
    state === "restricted"
      ? "Unavailable page"
      : state === "missing"
        ? "Deleted page"
        : known?.title !== undefined
          ? wikiPageTitle(known)
          : String(node.attrs.label || "Untitled")
  const icon = state === "active" || state === "trashed" ? known?.icon : null

  return (
    <NodeViewWrapper
      as="span"
      className={cn("wiki-page-link", state !== "active" && "wiki-page-link-dead")}
      data-drag-handle=""
      title={
        state === "trashed"
          ? "This page is in the trash"
          : state === "restricted"
            ? "This page was deleted, or it's in a space you can't access"
            : undefined
      }
      onClick={(event: React.MouseEvent) => {
        event.preventDefault()
        if (state === "restricted" || state === "missing") return
        openPage(pageId)
      }}
    >
      {state === "restricted" ? (
        <LockIcon className="wiki-chip-icon" />
      ) : icon ? (
        <span className="wiki-chip-emoji">{icon}</span>
      ) : (
        <FileTextIcon className="wiki-chip-icon" />
      )}
      <span className={cn(state === "trashed" && "line-through")}>{label}</span>
    </NodeViewWrapper>
  )
}

export const WikiPageLink = Node.create({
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
    return [
      "span",
      mergeAttributes({ "data-type": "wiki-page" }, HTMLAttributes),
      String(node.attrs.label || "Untitled"),
    ]
  },

  renderText({ node }) {
    return String(node.attrs.label || "Untitled")
  },

  addNodeView() {
    return ReactNodeViewRenderer(WikiPageLinkView, { as: "span" })
  },
})

// ---------------------------------------------------------------------------
// Record chips: <span data-type="record" data-record-type data-record-id data-label>
// ---------------------------------------------------------------------------

export const RECORD_TYPE_ICONS: Record<WikiRecordType, LucideIcon> = {
  customer: Building2Icon,
  project: FolderKanbanIcon,
  employee: IdCardIcon,
  product: PackageIcon,
}

function RecordChipView({ node }: NodeViewProps) {
  const { openRecord } = useContext(WikiEditorContext)
  const type = node.attrs.recordType as WikiRecordType
  const Icon = RECORD_TYPE_ICONS[type] ?? FileIcon
  const label = String(node.attrs.label || "Record")

  return (
    <NodeViewWrapper
      as="span"
      className="wiki-record-chip"
      data-record-type={type}
      onClick={(event: React.MouseEvent) => {
        event.preventDefault()
        if (node.attrs.recordId) openRecord(type, String(node.attrs.recordId), label)
      }}
    >
      <Icon className="wiki-chip-icon" />
      <span>{label}</span>
    </NodeViewWrapper>
  )
}

export const RecordChip = Node.create({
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
    return [
      "span",
      mergeAttributes({ "data-type": "record" }, HTMLAttributes),
      String(node.attrs.label || "Record"),
    ]
  },

  renderText({ node }) {
    return String(node.attrs.label || "Record")
  },

  addNodeView() {
    return ReactNodeViewRenderer(RecordChipView, { as: "span" })
  },
})

// ---------------------------------------------------------------------------
// File attachments: <span data-type="attachment" data-key data-label data-size data-content-type>
// ---------------------------------------------------------------------------

function AttachmentChipView({ node }: NodeViewProps) {
  const [downloading, setDownloading] = useState(false)
  const name = String(node.attrs.label || "File")
  const size = Number(node.attrs.size) || 0

  return (
    <NodeViewWrapper
      as="span"
      className={cn("wiki-attachment-chip", downloading && "opacity-60")}
      onClick={async (event: React.MouseEvent) => {
        event.preventDefault()
        if (!node.attrs.fileKey || downloading) return
        setDownloading(true)
        try {
          await downloadEditorFile({
            key: String(node.attrs.fileKey),
            name,
            contentType: String(node.attrs.contentType || "application/octet-stream"),
            size,
          })
        } catch (err) {
          toast.error(err instanceof Error ? err.message : "Failed to download the file")
        } finally {
          setDownloading(false)
        }
      }}
    >
      <FileIcon className="wiki-chip-icon" />
      <span>{name}</span>
      {size > 0 && <span className="wiki-chip-meta">{formatFileSize(size)}</span>}
    </NodeViewWrapper>
  )
}

export const AttachmentChip = Node.create({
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
    return [
      "span",
      mergeAttributes({ "data-type": "attachment" }, HTMLAttributes),
      String(node.attrs.label || "File"),
    ]
  },

  renderText({ node }) {
    return String(node.attrs.label || "File")
  },

  addNodeView() {
    return ReactNodeViewRenderer(AttachmentChipView, { as: "span" })
  },
})

// ---------------------------------------------------------------------------
// Images: keep the storage key, never persist the expiring signed URL
// ---------------------------------------------------------------------------

function WikiImageView({ node, selected }: NodeViewProps) {
  const key = node.attrs["data-key"] as string | null
  const fallbackSrc = (node.attrs.src as string | null) ?? null
  const [resolved, setResolved] = useState<{ key: string; url: string | null } | null>(null)

  useEffect(() => {
    if (!key) return
    let cancelled = false
    resolveEditorFileUrl(key)
      .then((url) => !cancelled && setResolved({ key, url }))
      .catch(() => !cancelled && setResolved({ key, url: null }))
    return () => {
      cancelled = true
    }
  }, [key])

  const src = key ? (resolved?.key === key ? resolved.url : null) : fallbackSrc
  const failed = key !== null && resolved?.key === key && resolved.url === null

  return (
    <NodeViewWrapper className="wiki-image" data-drag-handle="">
      {src ? (
        <img
          src={src}
          alt={String(node.attrs.alt ?? "")}
          className={cn(selected && "ring-2 ring-primary ring-offset-2 ring-offset-background")}
          draggable={false}
        />
      ) : (
        <span className="wiki-image-placeholder">{failed ? "Image unavailable" : "Loading image..."}</span>
      )}
    </NodeViewWrapper>
  )
}

export const WikiImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      "data-key": {
        default: null,
        parseHTML: (element: HTMLElement) => element.getAttribute("data-key"),
        renderHTML: (attributes: Record<string, unknown>) =>
          attributes["data-key"] ? { "data-key": attributes["data-key"] } : {},
      },
    }
  },

  // Stored uploads carry only data-key (no src), so match those too.
  parseHTML() {
    return [{ tag: "img[data-key]" }, { tag: 'img[src]:not([src^="data:"])' }]
  },

  renderHTML({ HTMLAttributes }) {
    const attributes = mergeAttributes(this.options.HTMLAttributes, HTMLAttributes)
    // Signed URLs expire: stored HTML references the key, readers resolve it.
    if (attributes["data-key"]) delete attributes.src
    return ["img", attributes]
  },

  addNodeView() {
    return ReactNodeViewRenderer(WikiImageView)
  },
})

// ---------------------------------------------------------------------------
// Callouts: <div data-type="callout" data-variant>
// ---------------------------------------------------------------------------

export type CalloutVariant = "info" | "warning" | "success" | "danger"

const CALLOUT_VARIANTS: Array<{ variant: CalloutVariant; icon: LucideIcon; label: string }> = [
  { variant: "info", icon: InfoIcon, label: "Info" },
  { variant: "warning", icon: AlertTriangleIcon, label: "Warning" },
  { variant: "success", icon: CheckCircle2Icon, label: "Success" },
  { variant: "danger", icon: OctagonAlertIcon, label: "Danger" },
]

function CalloutView({ node, updateAttributes, editor }: NodeViewProps) {
  const current =
    CALLOUT_VARIANTS.find((entry) => entry.variant === node.attrs.variant) ?? CALLOUT_VARIANTS[0]!
  const Icon = current.icon

  return (
    <NodeViewWrapper className="wiki-callout" data-variant={current.variant}>
      <button
        type="button"
        contentEditable={false}
        className="wiki-callout-icon"
        disabled={!editor.isEditable}
        title={editor.isEditable ? `${current.label} (click to change)` : current.label}
        onClick={() => {
          const index = CALLOUT_VARIANTS.indexOf(current)
          updateAttributes({ variant: CALLOUT_VARIANTS[(index + 1) % CALLOUT_VARIANTS.length]!.variant })
        }}
      >
        <Icon className="size-4" />
      </button>
      <NodeViewContent className="wiki-callout-body" />
    </NodeViewWrapper>
  )
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    callout: {
      toggleCallout: (variant?: CalloutVariant) => ReturnType
    }
  }
}

export const Callout = Node.create({
  name: "callout",
  group: "block",
  content: "block+",
  defining: true,

  addAttributes() {
    return {
      variant: {
        default: "info",
        parseHTML: (element: HTMLElement) => element.getAttribute("data-variant") || "info",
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

  addNodeView() {
    return ReactNodeViewRenderer(CalloutView)
  },
})

// ---------------------------------------------------------------------------
// "[[" page link picker
// ---------------------------------------------------------------------------

interface PageLinkItem {
  kind: "page" | "create"
  id: string
  title: string
  icon: string | null
  subtitle: string
}

interface PageLinkListRef {
  onKeyDown: (props: SuggestionKeyDownProps) => boolean
}

// Rendered imperatively by the suggestion plugin, so fast refresh does not apply.
// eslint-disable-next-line react-refresh/only-export-components
const PageLinkList = forwardRef<PageLinkListRef, SuggestionProps<PageLinkItem, PageLinkItem>>(
  function PageLinkList({ items, command, query }, ref) {
    const [selectedIndex, setSelectedIndex] = useState(0)
    const listRef = useRef<HTMLDivElement>(null)

    useEffect(() => {
      setSelectedIndex(0)
    }, [items])

    useEffect(() => {
      listRef.current?.querySelector(`[data-index="${selectedIndex}"]`)?.scrollIntoView({ block: "nearest" })
    }, [selectedIndex])

    useImperativeHandle(ref, () => ({
      onKeyDown: ({ event }) => {
        if (event.key === "ArrowUp") {
          setSelectedIndex((index) => (index + items.length - 1) % Math.max(items.length, 1))
          return true
        }
        if (event.key === "ArrowDown") {
          setSelectedIndex((index) => (index + 1) % Math.max(items.length, 1))
          return true
        }
        if (event.key === "Enter" || event.key === "Tab") {
          const item = items[selectedIndex]
          if (!item) return false
          command(item)
          return true
        }
        return false
      },
    }))

    return (
      <div
        ref={listRef}
        className="max-h-80 w-72 overflow-y-auto rounded-lg border bg-popover p-1 text-popover-foreground shadow-md"
      >
        <p className="px-2 pb-1 pt-1.5 text-[11px] font-medium text-muted-foreground">Link to Page</p>
        {items.length === 0 ? (
          <p className="px-2 pb-1.5 text-[13px] text-muted-foreground">
            {query.trim() ? "No pages found" : "Type to search pages"}
          </p>
        ) : (
          items.map((item, index) => (
            <button
              key={`${item.kind}-${item.id}`}
              type="button"
              data-index={index}
              className={cn(
                "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left",
                index === selectedIndex && "bg-muted"
              )}
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setSelectedIndex(index)}
              onClick={() => command(item)}
            >
              <span className="flex size-6 shrink-0 items-center justify-center rounded border bg-background text-xs">
                {item.kind === "create" ? (
                  <PlusIcon className="size-3.5 text-muted-foreground" />
                ) : item.icon ? (
                  item.icon
                ) : (
                  <FileTextIcon className="size-3.5 text-muted-foreground" />
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px]">{item.title}</span>
                {item.subtitle && (
                  <span className="block truncate text-[11px] text-muted-foreground">{item.subtitle}</span>
                )}
              </span>
            </button>
          ))
        )}
      </div>
    )
  }
)

export interface PageLinkSuggestionOptions {
  /** Excluded from results (a page shouldn't link to itself). */
  currentPageId: string | null
  /** Creates a sub-page for "Create …"; null disables the option. */
  createPage: ((title: string) => Promise<{ id: string; title: string; icon: string | null }>) | null
}

export const PageLinkSuggestion = Extension.create<PageLinkSuggestionOptions>({
  name: "pageLinkSuggestion",

  addOptions() {
    return { currentPageId: null, createPage: null }
  },

  addProseMirrorPlugins() {
    const options = this.options
    let requestId = 0

    return [
      Suggestion<PageLinkItem, PageLinkItem>({
        editor: this.editor,
        pluginKey: new PluginKey("pageLinkSuggestion"),
        char: "[[",
        allowSpaces: true,
        allowedPrefixes: null,
        // Stop matching at "]]" or once it reads like a sentence, so Enter at the
        // end of a line can't turn a paragraph into a page title.
        allow: ({ state, range }) => {
          const query = state.doc.textBetween(range.from, range.to, "\n").slice(2)
          return (
            !query.includes("]]") &&
            !query.includes("\n") &&
            query.length <= 60 &&
            query.trim().split(/\s+/).length <= 6
          )
        },
        items: async ({ query }) => {
          const trimmed = query.replace(/\]+$/, "").trim()
          const current = ++requestId
          let pages: PageLinkItem[] = []
          try {
            const result = await searchWikiPages(trimmed, 8)
            pages = result.pages
              .filter((page) => page.id !== options.currentPageId)
              .map((page) => ({
                kind: "page" as const,
                id: page.id,
                title: wikiPageTitle(page),
                icon: page.icon,
                subtitle: page.spaceName,
              }))
          } catch {
            pages = []
          }
          // A slower earlier request must not overwrite newer results.
          if (current !== requestId) return []
          if (trimmed && options.createPage) {
            pages.push({
              kind: "create",
              id: `create:${trimmed}`,
              title: `Create “${trimmed}”`,
              icon: null,
              subtitle: "New sub-page",
            })
          }
          return pages
        },
        command: ({ editor, range, props }) => {
          const insert = (page: { id: string; title: string }) =>
            editor
              .chain()
              .focus()
              .deleteRange(range)
              .insertContent([
                { type: "wikiPageLink", attrs: { pageId: page.id, label: page.title } },
                { type: "text", text: " " },
              ])
              .run()

          if (props.kind === "page") {
            insert({ id: props.id, title: props.title })
            return
          }
          if (!options.createPage) return

          // Remove the "[[title" text right away (this closes the popup, so a
          // second Enter can't create a duplicate), then put the link wherever
          // that spot has moved to by the time the page exists.
          const title = props.id.slice("create:".length)
          let position = range.from
          editor.chain().focus().deleteRange(range).run()
          const track = ({ transaction }: { transaction: Transaction }) => {
            position = transaction.mapping.map(position, -1)
          }
          editor.on("transaction", track)
          const insertAtPosition = (content: Content) => {
            if (editor.isDestroyed) return
            const at = Math.min(position, editor.state.doc.content.size)
            editor.chain().insertContentAt(at, content, { updateSelection: false }).run()
          }
          options
            .createPage(title)
            .then((page) => {
              const at = Math.min(position, editor.state.doc.content.size)
              const next = editor.state.doc.textBetween(at, Math.min(at + 1, editor.state.doc.content.size))
              const link = { type: "wikiPageLink", attrs: { pageId: page.id, label: page.title || title } }
              insertAtPosition(next && /\s/.test(next) ? [link] : [link, { type: "text", text: " " }])
            })
            .catch((err) => {
              insertAtPosition(title)
              toast.error(err instanceof Error ? err.message : "Failed to create the page")
            })
            .finally(() => editor.off("transaction", track))
        },
        render: () => {
          let component: ReactRenderer<PageLinkListRef, SuggestionProps<PageLinkItem, PageLinkItem>>
          let popup: SuggestionPopup | null = null

          return {
            onStart: (props) => {
              component = new ReactRenderer(PageLinkList, { props, editor: props.editor })
              popup = createSuggestionPopup(component.element as HTMLElement)
              popup.updatePosition(props.clientRect)
            },
            onUpdate: (props) => {
              component.updateProps(props)
              popup?.show()
              popup?.updatePosition(props.clientRect)
            },
            onKeyDown: (props) => {
              if (props.event.key === "Escape") {
                popup?.hide()
                return true
              }
              return component.ref?.onKeyDown(props) ?? false
            },
            onExit: () => {
              popup?.destroy()
              popup = null
              component.destroy()
            },
          }
        },
      }),
    ]
  },
})
