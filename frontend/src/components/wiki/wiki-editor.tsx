import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react"
import { getHTMLFromFragment } from "@tiptap/core"
import { EditorContent, useEditor, type AnyExtension, type Editor } from "@tiptap/react"
import { BubbleMenu } from "@tiptap/react/menus"
import Collaboration from "@tiptap/extension-collaboration"
import CollaborationCaret from "@tiptap/extension-collaboration-caret"
import { DragHandle } from "@tiptap/extension-drag-handle-react"
import { Placeholder } from "@tiptap/extensions"
import { ySyncPluginKey } from "@tiptap/y-tiptap"
import type { HocuspocusProvider } from "@hocuspocus/provider"
import { WIKI_COLLAB_FIELD, wikiExtensions } from "@inboundr/wiki-schema"
import { TextSelection, type Transaction } from "@tiptap/pm/state"
import {
  AtSignIcon,
  BoldIcon,
  Building2Icon,
  ChevronRightSquareIcon,
  CodeIcon,
  Columns3Icon,
  FilePlus2Icon,
  FileTextIcon,
  FolderKanbanIcon,
  GripVerticalIcon,
  HighlighterIcon,
  IdCardIcon,
  ImageIcon,
  ItalicIcon,
  Link2Icon,
  Link2OffIcon,
  ListChecksIcon,
  MessageSquarePlusIcon,
  MessageSquareWarningIcon,
  PackageIcon,
  Rows3Icon,
  SparklesIcon,
  StrikethroughIcon,
  Table2Icon,
  Trash2Icon,
  UnderlineIcon,
  type LucideIcon,
} from "lucide-react"
import { toast } from "sonner"

import { handleChipElementClick } from "@/components/editor/chip-actions"
import { DriveFilePickerDialog } from "@/components/editor/drive-file-picker-dialog"
import { FormPickerDialog } from "@/components/editor/form-picker-dialog"
import { mentionSuggestionOptions } from "@/components/editor/mention-suggestion"
import { MemberMention } from "@/components/editor/rich-editor"
import { SLASH_MENU_ITEMS, SlashCommand, type SlashMenuItem } from "@/components/editor/slash-command"
import {
  AttachmentChip,
  Callout,
  PageLinkSuggestion,
  RecordChip,
  WikiEditorContext,
  WikiImage,
  WikiPageLink,
  type WikiEditorContextValue,
} from "@/components/wiki/wiki-extensions"
import { WikiAiPanel, type WikiAiRequest } from "@/components/wiki/wiki-ai-panel"
import { WikiRecordPickerDialog } from "@/components/wiki/wiki-record-picker-dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import {
  EDITOR_FILE_ACCEPT,
  EDITOR_IMAGE_TYPES,
  uploadEditorFile,
} from "@/lib/editor-files"
import { cn } from "@/lib/utils"
import { newWikiCommentId, type WikiAiAction, type WikiRecordType } from "@/lib/wiki"
import { wikiHtmlToMarkdown } from "@/lib/wiki-markdown"

export interface WikiEditorHandle {
  /** Null when the editor isn't mounted (never treat that as an empty page). */
  getHtml: () => string | null
  isEmpty: () => boolean
  isUploading: () => boolean
  /** Replaces the document without firing onChange (reloads, templates, restores). */
  setContent: (html: string) => void
  focus: (position?: "start" | "end") => void
  /** Ids of comment threads anchored in the document. */
  commentIds: () => string[]
  /** Removes a thread's anchor (the text stays). */
  removeComment: (threadId: string) => void
  /** Scrolls a thread's anchored text into view. */
  revealComment: (threadId: string) => void
  /** The document as shown on screen (images resolved), for printing. */
  getRenderedHtml: () => string | null
}

export interface WikiCollabUser {
  id: string
  name: string
  image: string | null
  color: string
}

export interface WikiEditorCollab {
  provider: HocuspocusProvider
  user: WikiCollabUser
}

export interface WikiEditorProps extends WikiEditorContextValue {
  editorRef: React.RefObject<WikiEditorHandle | null>
  pageId: string | null
  /** Content for a static editor. Ignored when `collab` is set (the Yjs document is the source). */
  initialHtml?: string
  /** Live co-editing: the document comes from, and syncs through, this provider. */
  collab?: WikiEditorCollab | null
  editable: boolean
  /** Fired for user edits only (not setContent). */
  onChange?: () => void
  onFocusChange?: (focused: boolean) => void
  onSaveShortcut?: () => void
  /** Creates a sub-page of the current page ("[[New title" and "/sub-page"). */
  createSubpage?: (title: string) => Promise<{ id: string; title: string; icon: string | null }>
  /** Moves focus to the title when Up is pressed on the first line. */
  onExitTop?: () => void
  /** Adds "Comment" to the selection menu; the selection is anchored before this is called. */
  onStartComment?: (anchor: { threadId: string; quote: string }) => void
  /** Clicked on commented text. */
  onCommentClick?: (threadId: string) => void
  /** Offers AI writing help (selection menu and "/" commands). */
  aiEnabled?: boolean
  className?: string
}

const AI_SELECTION_ACTIONS: Array<{ action: WikiAiAction; label: string }> = [
  { action: "improve", label: "Improve Writing" },
  { action: "fix", label: "Fix Spelling & Grammar" },
  { action: "shorter", label: "Make Shorter" },
  { action: "longer", label: "Make Longer" },
  { action: "simplify", label: "Simplify Language" },
  { action: "professional", label: "Professional Tone" },
  { action: "casual", label: "Casual Tone" },
  { action: "summarize", label: "Summarize" },
  { action: "action-items", label: "Extract Action Items" },
]

/** The selection (or cursor) as an AI request. */
function aiRequestFor(
  editor: Editor,
  request: Pick<WikiAiRequest, "action" | "label" | "needsPrompt" | "promptPlaceholder">
): WikiAiRequest {
  const { from, to } = editor.state.selection
  const selection =
    to > from ? wikiHtmlToMarkdown(getHTMLFromFragment(editor.state.selection.content().content, editor.schema)) : ""
  const before =
    request.action === "continue"
      ? editor.state.doc.textBetween(Math.max(0, from - 6000), from, "\n\n", " ")
      : undefined
  return { ...request, from, to, selection, before }
}

function keepSelection(event: React.MouseEvent) {
  event.preventDefault()
}

function MenuButton({
  label,
  icon: Icon,
  active,
  onClick,
  destructive,
}: {
  label: string
  icon: LucideIcon
  active?: boolean
  onClick: () => void
  destructive?: boolean
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onMouseDown={keepSelection}
          onClick={onClick}
          aria-label={label}
          className={cn(
            "size-7 text-muted-foreground hover:text-foreground",
            active && "bg-muted text-foreground",
            destructive && "hover:text-destructive"
          )}
        >
          <Icon className="size-3.5" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  )
}

function promptForLink(editor: Editor) {
  if (editor.isActive("link")) {
    editor.chain().focus().unsetLink().run()
    return
  }
  const previous = (editor.getAttributes("link").href as string | undefined) ?? ""
  const href = window.prompt("Link URL", previous || "https://")
  if (href === null) return
  const trimmed = href.trim()
  if (!trimmed) return
  editor.chain().focus().extendMarkRange("link").setLink({ href: trimmed }).run()
}

export function WikiEditor({
  editorRef,
  pageId,
  initialHtml = "",
  collab = null,
  editable,
  onChange,
  onFocusChange,
  onSaveShortcut,
  createSubpage,
  onExitTop,
  onStartComment,
  onCommentClick,
  aiEnabled = false,
  linkedPages,
  openPage,
  openRecord,
  className,
}: WikiEditorProps) {
  const [drivePickerOpen, setDrivePickerOpen] = useState(false)
  const [formPickerOpen, setFormPickerOpen] = useState(false)
  const [recordPickerType, setRecordPickerType] = useState<WikiRecordType | null>(null)
  const [uploadingCount, setUploadingCount] = useState(0)
  const [uploadRequest, setUploadRequest] = useState<{ count: number; imagesOnly: boolean }>({
    count: 0,
    imagesOnly: false,
  })
  const [aiRequest, setAiRequest] = useState<WikiAiRequest | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const imageInputRef = useRef<HTMLInputElement>(null)

  // TipTap captures options once; callbacks reach the latest props via refs.
  const callbacksRef = useRef({ onChange, onFocusChange, onSaveShortcut, createSubpage, onExitTop, onCommentClick })
  useEffect(() => {
    callbacksRef.current = { onChange, onFocusChange, onSaveShortcut, createSubpage, onExitTop, onCommentClick }
  }, [onChange, onFocusChange, onSaveShortcut, createSubpage, onExitTop, onCommentClick])
  const handleIncomingFilesRef = useRef<(files: File[], insertAt?: number) => void>(() => {})

  const extensions = useMemo(() => {
    const createPage = (title: string) => {
      const create = callbacksRef.current.createSubpage
      if (!create) return Promise.reject(new Error("Pages can't be created here"))
      return create(title)
    }

    const block = (id: string) => SLASH_MENU_ITEMS.find((item) => item.id === id)!
    const items: SlashMenuItem[] = [
      block("text"),
      block("h1"),
      block("h2"),
      block("h3"),
      block("bullet-list"),
      block("ordered-list"),
      {
        id: "task-list",
        label: "To-do List",
        description: "Track tasks with checkboxes",
        keywords: "todo task checklist checkbox",
        section: "Blocks",
        icon: ListChecksIcon,
        run: (editor) => editor.chain().focus().toggleTaskList().run(),
      },
      {
        id: "toggle",
        label: "Toggle",
        description: "Collapsible section",
        keywords: "toggle details collapse accordion expand",
        section: "Blocks",
        icon: ChevronRightSquareIcon,
        run: (editor) => editor.chain().focus().setDetails().run(),
      },
      {
        id: "callout",
        label: "Callout",
        description: "Highlight a note or warning",
        keywords: "callout note info warning tip alert",
        section: "Blocks",
        icon: MessageSquareWarningIcon,
        run: (editor) => editor.chain().focus().toggleCallout("info").run(),
      },
      block("quote"),
      block("code-block"),
      {
        id: "table",
        label: "Table",
        description: "Rows and columns",
        keywords: "table grid rows columns spreadsheet",
        section: "Blocks",
        icon: Table2Icon,
        run: (editor) =>
          editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
      },
      block("divider"),
      {
        id: "page-link",
        label: "Link to Page",
        description: "Reference another Wiki page",
        keywords: "page link wiki backlink reference [[",
        section: "Wiki",
        icon: FileTextIcon,
        run: (editor) => editor.chain().focus().insertContent("[[").run(),
      },
      {
        id: "sub-page",
        label: "Sub-page",
        description: "Create a page inside this one",
        keywords: "subpage sub page child nested new",
        section: "Wiki",
        icon: FilePlus2Icon,
        run: (editor) => {
          createPage("")
            .then((page) =>
              editor
                .chain()
                .focus()
                .insertContent([
                  { type: "wikiPageLink", attrs: { pageId: page.id, label: page.title || "Untitled" } },
                  { type: "text", text: " " },
                ])
                .run()
            )
            .catch((err) => toast.error(err instanceof Error ? err.message : "Failed to create the page"))
        },
      },
      {
        id: "mention",
        label: "Mention Person",
        description: "Notify a teammate",
        keywords: "mention person people user notify @",
        section: "Wiki",
        icon: AtSignIcon,
        run: (editor) => editor.chain().focus().insertContent("@").run(),
      },
      {
        id: "customer",
        label: "Customer",
        description: "Link a customer record",
        keywords: "customer client account company record",
        section: "Records",
        icon: Building2Icon,
        run: () => setRecordPickerType("customer"),
      },
      {
        id: "project",
        label: "Project",
        description: "Link a project",
        keywords: "project record",
        section: "Records",
        icon: FolderKanbanIcon,
        run: () => setRecordPickerType("project"),
      },
      {
        id: "employee",
        label: "Employee",
        description: "Link an employee",
        keywords: "employee person staff team record",
        section: "Records",
        icon: IdCardIcon,
        run: () => setRecordPickerType("employee"),
      },
      {
        id: "product",
        label: "Product",
        description: "Link a catalog product",
        keywords: "product catalog sku item record",
        section: "Records",
        icon: PackageIcon,
        run: () => setRecordPickerType("product"),
      },
      {
        id: "image",
        label: "Image",
        description: "Upload an image",
        keywords: "image photo picture upload",
        section: "Insert",
        icon: ImageIcon,
        run: () => setUploadRequest((current) => ({ count: current.count + 1, imagesOnly: true })),
      },
      {
        ...block("upload"),
        run: () => setUploadRequest((current) => ({ count: current.count + 1, imagesOnly: false })),
      },
      { ...block("drive-file"), run: () => setDrivePickerOpen(true) },
      { ...block("form"), run: () => setFormPickerOpen(true) },
      block("link"),
      ...(aiEnabled
        ? ([
            {
              id: "ai-write",
              label: "Ask AI to Write",
              description: "Draft from a prompt",
              keywords: "ai write draft generate gpt assistant",
              section: "AI",
              icon: SparklesIcon,
              run: (editor) =>
                setAiRequest(
                  aiRequestFor(editor, {
                    action: "draft",
                    label: "Ask AI to Write",
                    needsPrompt: true,
                    promptPlaceholder: "e.g. an onboarding checklist for new sales reps",
                  })
                ),
            },
            {
              id: "ai-continue",
              label: "Continue Writing",
              description: "Pick up where the page leaves off",
              keywords: "ai continue write more next",
              section: "AI",
              icon: SparklesIcon,
              run: (editor) => setAiRequest(aiRequestFor(editor, { action: "continue", label: "Continue Writing" })),
            },
            {
              id: "ai-summarize",
              label: "Summarize Page",
              description: "A short summary of this page",
              keywords: "ai summary summarize tldr",
              section: "AI",
              icon: SparklesIcon,
              run: (editor) => setAiRequest(aiRequestFor(editor, { action: "summarize", label: "Summarize Page" })),
            },
            {
              id: "ai-action-items",
              label: "Find Action Items",
              description: "To-dos mentioned on this page",
              keywords: "ai action items todo tasks follow up",
              section: "AI",
              icon: SparklesIcon,
              run: (editor) =>
                setAiRequest(aiRequestFor(editor, { action: "action-items", label: "Find Action Items" })),
            },
            {
              id: "ai-ask",
              label: "Ask About This Page",
              description: "Get an answer from the page",
              keywords: "ai ask question answer",
              section: "AI",
              icon: SparklesIcon,
              run: (editor) =>
                setAiRequest(
                  aiRequestFor(editor, {
                    action: "ask",
                    label: "Ask About This Page",
                    needsPrompt: true,
                    promptPlaceholder: "Ask a question about this page...",
                  })
                ),
            },
          ] satisfies SlashMenuItem[])
        : []),
    ]

    const list: AnyExtension[] = [
      ...wikiExtensions({
        collaboration: collab !== null,
        overrides: {
          wikiPageLink: WikiPageLink,
          recordChip: RecordChip,
          attachmentChip: AttachmentChip,
          image: WikiImage.configure({ inline: false, allowBase64: false }),
          callout: Callout,
          mention: MemberMention.configure({ suggestion: mentionSuggestionOptions }),
        },
      }),
      // These callbacks read refs only when the user picks an item, never during render.
      // eslint-disable-next-line react-hooks/refs
      PageLinkSuggestion.configure({ currentPageId: pageId, createPage }),
      SlashCommand.configure({ actions: null, items }),
      Placeholder.configure({
        placeholder: ({ node }) => {
          if (node.type.name === "heading") return `Heading ${node.attrs.level}`
          if (node.type.name === "detailsSummary") return "Toggle title"
          return "Type '/' for commands, '[[' to link a page, '@' to mention"
        },
        includeChildren: true,
      }),
    ]
    if (collab) {
      list.push(
        Collaboration.configure({ document: collab.provider.document, field: WIKI_COLLAB_FIELD }),
        CollaborationCaret.configure({
          provider: collab.provider,
          user: { ...collab.user },
        })
      )
    }
    return list
    // Extensions are fixed for the lifetime of a mount (the page view remounts per page).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const editor = useEditor({
    extensions,
    // With collaboration the Yjs document provides the content.
    content: collab ? undefined : initialHtml,
    editable,
    shouldRerenderOnTransaction: true,
    // Only local document edits count (setContent(), setEditable() and changes
    // arriving from collaborators don't).
    onUpdate: ({ transaction }) => {
      if (!transaction.docChanged) return
      const sync = transaction.getMeta(ySyncPluginKey) as { isChangeOrigin?: boolean } | undefined
      if (sync?.isChangeOrigin) return
      callbacksRef.current.onChange?.()
    },
    onFocus: () => callbacksRef.current.onFocusChange?.(true),
    onBlur: () => callbacksRef.current.onFocusChange?.(false),
    editorProps: {
      attributes: {
        class: "wiki-content focus:outline-none",
        "aria-label": "Page content",
      },
      handleKeyDown: (view, event) => {
        if (event.key === "s" && (event.metaKey || event.ctrlKey)) {
          event.preventDefault()
          callbacksRef.current.onSaveShortcut?.()
          return true
        }
        if (event.key === "ArrowUp" && callbacksRef.current.onExitTop) {
          const { $from, empty } = view.state.selection
          // Caret anywhere on the first line of the first block.
          const atFirstBlock = $from.depth >= 1 && $from.index(0) === 0
          if (empty && atFirstBlock && view.endOfTextblock("up")) {
            event.preventDefault()
            callbacksRef.current.onExitTop()
            return true
          }
        }
        return false
      },
      handlePaste: (_view, event) => {
        const files = Array.from(event.clipboardData?.files ?? [])
        if (files.length === 0) return false
        event.preventDefault()
        handleIncomingFilesRef.current(files)
        return true
      },
      handleDrop: (view, event, _slice, moved) => {
        if (moved) return false
        const files = Array.from(event.dataTransfer?.files ?? [])
        if (files.length === 0) return false
        event.preventDefault()
        const dropPos = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos
        handleIncomingFilesRef.current(files, dropPos)
        return true
      },
      handleClick: (_view, _pos, event) => {
        const anchor = (event.target as HTMLElement | null)?.closest?.("[data-comment-id]")
        const threadId = anchor?.getAttribute("data-comment-id")
        if (threadId) callbacksRef.current.onCommentClick?.(threadId)
        // Clicking still places the caret.
        return false
      },
      handleClickOn: (_view, _pos, node, _nodePos, event) => {
        if (node.type.name !== "driveFile" && node.type.name !== "formLink") return false
        const chip = (event.target as HTMLElement).closest("span[data-type]")
        if (!chip) return false
        return handleChipElementClick(chip as HTMLElement)
      },
    },
  })

  const handleIncomingFiles = useCallback(
    (files: File[], insertAt?: number) => {
      if (!editor || !editor.isEditable) return
      const uploads = files.map((file) => {
        setUploadingCount((count) => count + 1)
        return uploadEditorFile(file, "wiki")
          .then((attachment) => ({
            attachment,
            isImage: EDITOR_IMAGE_TYPES.includes(attachment.contentType),
          }))
          .catch((err) => {
            toast.error(err instanceof Error ? err.message : `Failed to upload ${file.name}`)
            return null
          })
          .finally(() => setUploadingCount((count) => count - 1))
      })

      // Insert in the user's file order, each after the previous one. The drop
      // position is remapped through any edits made while files upload.
      void (async () => {
        let position = insertAt
        const track = ({ transaction }: { transaction: Transaction }) => {
          if (position !== undefined) position = transaction.mapping.map(position)
        }
        editor.on("transaction", track)
        try {
        for (const upload of uploads) {
          const result = await upload
          if (!result || editor.isDestroyed) continue
          const { attachment, isImage } = result
          // Images are stored by key only; the node view signs a URL when it renders.
          // A signed URL in the document would expire for everyone else.
          const content = isImage
            ? { type: "image", attrs: { src: null, alt: attachment.name, "data-key": attachment.key } }
            : [
                {
                  type: "attachmentChip",
                  attrs: {
                    fileKey: attachment.key,
                    label: attachment.name,
                    size: String(attachment.size),
                    contentType: attachment.contentType,
                  },
                },
                { type: "text", text: " " },
              ]
          try {
            // No focus(): an upload finishing must not steal the caret from the title.
            if (position !== undefined) {
              editor.chain().insertContentAt(Math.min(position, editor.state.doc.content.size), content).run()
              position = editor.state.selection.to
            } else {
              editor.chain().insertContent(content).run()
            }
          } catch {
            toast.error(`Couldn't insert ${attachment.name}`)
          }
        }
        } finally {
          editor.off("transaction", track)
        }
      })()
    },
    [editor]
  )
  useEffect(() => {
    handleIncomingFilesRef.current = handleIncomingFiles
  }, [handleIncomingFiles])

  useEffect(() => {
    if (uploadRequest.count === 0) return
    ;(uploadRequest.imagesOnly ? imageInputRef : fileInputRef).current?.click()
  }, [uploadRequest])

  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    editor.setEditable(editable, false)
  }, [editor, editable])

  useImperativeHandle(
    editorRef,
    () => ({
      getHtml: () => (editor && !editor.isDestroyed ? editor.getHTML() : null),
      isEmpty: () => editor?.isEmpty ?? true,
      isUploading: () => uploadingCount > 0,
      setContent: (html: string) => {
        if (!editor || editor.isDestroyed) return
        // Reloads/restores aren't user edits: keep them out of undo history so
        // Cmd+Z can't resurrect the replaced content.
        editor
          .chain()
          .command(({ tr }) => {
            tr.setMeta("addToHistory", false)
            return true
          })
          .setContent(html, { emitUpdate: false })
          .run()
      },
      focus: (position = "start") => editor?.chain().focus(position).run(),
      commentIds: () => {
        if (!editor || editor.isDestroyed) return []
        const ids = new Set<string>()
        editor.state.doc.descendants((node) => {
          for (const mark of node.marks) {
            if (mark.type.name === "comment" && mark.attrs.threadId) ids.add(String(mark.attrs.threadId))
          }
        })
        return [...ids]
      },
      removeComment: (threadId: string) => {
        if (!editor || editor.isDestroyed || !editor.isEditable) return
        editor.commands.unsetComment(threadId)
      },
      getRenderedHtml: () => {
        if (!editor || editor.isDestroyed) return null
        const clone = editor.view.dom.cloneNode(true) as HTMLElement
        clone.querySelectorAll("[contenteditable]").forEach((element) => element.removeAttribute("contenteditable"))
        return clone.innerHTML
      },
      revealComment: (threadId: string) => {
        if (!editor || editor.isDestroyed) return
        const element = editor.view.dom.querySelector(`[data-comment-id="${CSS.escape(threadId)}"]`)
        element?.scrollIntoView({ behavior: "smooth", block: "center" })
      },
    }),
    [editor, uploadingCount]
  )

  const contextValue = useMemo(
    () => ({ linkedPages, openPage, openRecord }),
    [linkedPages, openPage, openRecord]
  )

  if (!editor) {
    return <div className={cn("min-h-60 animate-pulse rounded-md bg-muted/30", className)} />
  }

  return (
    <WikiEditorContext.Provider value={contextValue}>
      <div className={cn("relative", className)}>
        {editable && (
          <BubbleMenu
            editor={editor}
            pluginKey="wikiTextMenu"
            shouldShow={({ editor: current, state }) =>
              current.isEditable &&
              !state.selection.empty &&
              state.selection instanceof TextSelection &&
              !current.isActive("codeBlock")
            }
            options={{ placement: "top", offset: 8 }}
            className="flex items-center gap-0.5 rounded-lg border bg-popover p-1 shadow-md"
          >
            <MenuButton label="Bold" icon={BoldIcon} active={editor.isActive("bold")} onClick={() => editor.chain().focus().toggleBold().run()} />
            <MenuButton label="Italic" icon={ItalicIcon} active={editor.isActive("italic")} onClick={() => editor.chain().focus().toggleItalic().run()} />
            <MenuButton label="Underline" icon={UnderlineIcon} active={editor.isActive("underline")} onClick={() => editor.chain().focus().toggleUnderline().run()} />
            <MenuButton label="Strikethrough" icon={StrikethroughIcon} active={editor.isActive("strike")} onClick={() => editor.chain().focus().toggleStrike().run()} />
            <MenuButton label="Code" icon={CodeIcon} active={editor.isActive("code")} onClick={() => editor.chain().focus().toggleCode().run()} />
            <MenuButton label="Highlight" icon={HighlighterIcon} active={editor.isActive("highlight")} onClick={() => editor.chain().focus().toggleHighlight().run()} />
            <span className="mx-0.5 h-4 w-px bg-border" />
            <MenuButton
              label={editor.isActive("link") ? "Remove link" : "Add link"}
              icon={editor.isActive("link") ? Link2OffIcon : Link2Icon}
              active={editor.isActive("link")}
              onClick={() => promptForLink(editor)}
            />
            {aiEnabled && (
              <>
                <span className="mx-0.5 h-4 w-px bg-border" />
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onMouseDown={keepSelection}
                      className="h-7 gap-1 px-2 text-xs text-violet-600 hover:text-violet-700 dark:text-violet-400"
                    >
                      <SparklesIcon className="size-3.5" />
                      Ask AI
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" className="w-56">
                    <DropdownMenuItem
                      onSelect={() =>
                        setAiRequest(
                          aiRequestFor(editor, {
                            action: "custom",
                            label: "Edit with AI",
                            needsPrompt: true,
                            promptPlaceholder: "e.g. turn this into a table",
                          })
                        )
                      }
                    >
                      Edit with Instructions...
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    {AI_SELECTION_ACTIONS.map((item) => (
                      <DropdownMenuItem
                        key={item.action}
                        onSelect={() => setAiRequest(aiRequestFor(editor, { action: item.action, label: item.label }))}
                      >
                        {item.label}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              </>
            )}
            {onStartComment && (
              <>
                <span className="mx-0.5 h-4 w-px bg-border" />
                <MenuButton
                  label="Comment"
                  icon={MessageSquarePlusIcon}
                  onClick={() => {
                    const { from, to } = editor.state.selection
                    const quote = editor.state.doc.textBetween(from, to, " ", " ").trim()
                    if (!quote) return
                    const threadId = newWikiCommentId()
                    editor.chain().setComment(threadId).setTextSelection(to).run()
                    onStartComment({ threadId, quote })
                  }}
                />
              </>
            )}
          </BubbleMenu>
        )}

        {editable && (
          <BubbleMenu
            editor={editor}
            pluginKey="wikiTableMenu"
            shouldShow={({ editor: current, state }) =>
              current.isEditable && state.selection.empty && current.isActive("table")
            }
            options={{ placement: "top-start", offset: 12 }}
            className="flex items-center gap-0.5 rounded-lg border bg-popover p-1 shadow-md"
          >
            <MenuButton label="Add row below" icon={Rows3Icon} onClick={() => editor.chain().focus().addRowAfter().run()} />
            <MenuButton label="Add column right" icon={Columns3Icon} onClick={() => editor.chain().focus().addColumnAfter().run()} />
            <span className="mx-0.5 h-4 w-px bg-border" />
            <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs" onMouseDown={keepSelection} onClick={() => editor.chain().focus().deleteRow().run()}>
              Delete Row
            </Button>
            <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs" onMouseDown={keepSelection} onClick={() => editor.chain().focus().deleteColumn().run()}>
              Delete Column
            </Button>
            <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs" onMouseDown={keepSelection} onClick={() => editor.chain().focus().toggleHeaderRow().run()}>
              Header Row
            </Button>
            <span className="mx-0.5 h-4 w-px bg-border" />
            <MenuButton label="Delete table" icon={Trash2Icon} destructive onClick={() => editor.chain().focus().deleteTable().run()} />
          </BubbleMenu>
        )}

        {editable && (
          <DragHandle editor={editor} className="wiki-drag-handle">
            <div
              className="flex h-6 w-4 cursor-grab items-center justify-center rounded-sm text-muted-foreground/70 hover:bg-muted hover:text-foreground active:cursor-grabbing"
              aria-label="Drag to move block"
            >
              <GripVerticalIcon className="size-3.5" />
            </div>
          </DragHandle>
        )}

        <EditorContent editor={editor} />

        {aiRequest && pageId && (
          <WikiAiPanel
            key={`${aiRequest.action}-${aiRequest.from}-${aiRequest.to}`}
            editor={editor}
            pageId={pageId}
            request={aiRequest}
            onClose={() => setAiRequest(null)}
          />
        )}

        {uploadingCount > 0 && (
          <div className="pointer-events-none fixed bottom-6 right-6 z-40 inline-flex items-center gap-2 rounded-full border bg-popover px-3 py-1.5 text-xs text-muted-foreground shadow-md">
            <Spinner className="size-3.5" />
            Uploading {uploadingCount} {uploadingCount === 1 ? "file" : "files"}...
          </div>
        )}

        <input
          ref={fileInputRef}
          type="file"
          accept={EDITOR_FILE_ACCEPT}
          multiple
          className="hidden"
          onChange={(event) => {
            handleIncomingFiles(Array.from(event.target.files ?? []))
            event.target.value = ""
          }}
        />
        <input
          ref={imageInputRef}
          type="file"
          accept={EDITOR_IMAGE_TYPES.join(",")}
          multiple
          className="hidden"
          onChange={(event) => {
            handleIncomingFiles(Array.from(event.target.files ?? []))
            event.target.value = ""
          }}
        />

        {editable && (
          <>
            <DriveFilePickerDialog
              open={drivePickerOpen}
              onOpenChange={setDrivePickerOpen}
              onSelectFile={(file) => {
                setDrivePickerOpen(false)
                editor
                  .chain()
                  .focus()
                  .insertContent([
                    { type: "driveFile", attrs: { nodeId: file.id, label: file.name } },
                    { type: "text", text: " " },
                  ])
                  .run()
              }}
            />
            <FormPickerDialog
              open={formPickerOpen}
              onOpenChange={setFormPickerOpen}
              onSelectForm={(form) => {
                setFormPickerOpen(false)
                editor
                  .chain()
                  .focus()
                  .insertContent([
                    { type: "formLink", attrs: { formId: form.id, slug: form.slug, label: form.title } },
                    { type: "text", text: " " },
                  ])
                  .run()
              }}
            />
            <WikiRecordPickerDialog
              type={recordPickerType}
              onOpenChange={(open) => {
                if (!open) setRecordPickerType(null)
              }}
              onSelect={(record) => {
                setRecordPickerType(null)
                editor
                  .chain()
                  .focus()
                  .insertContent([
                    {
                      type: "recordChip",
                      attrs: { recordType: record.type, recordId: record.id, label: record.label },
                    },
                    { type: "text", text: " " },
                  ])
                  .run()
              }}
            />
          </>
        )}
      </div>
    </WikiEditorContext.Provider>
  )
}

export default WikiEditor
