import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react"
import { EditorContent, useEditor, type AnyExtension, type Editor } from "@tiptap/react"
import { BubbleMenu } from "@tiptap/react/menus"
import StarterKit from "@tiptap/starter-kit"
import { TaskItem, TaskList } from "@tiptap/extension-list"
import { TableKit } from "@tiptap/extension-table"
import { Details, DetailsContent, DetailsSummary } from "@tiptap/extension-details"
import Highlight from "@tiptap/extension-highlight"
import { Placeholder } from "@tiptap/extensions"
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
  HighlighterIcon,
  IdCardIcon,
  ImageIcon,
  ItalicIcon,
  Link2Icon,
  Link2OffIcon,
  ListChecksIcon,
  MessageSquareWarningIcon,
  PackageIcon,
  Rows3Icon,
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
import { DriveFileChip, FormLinkChip } from "@/components/editor/module-nodes"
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
import { WikiRecordPickerDialog } from "@/components/wiki/wiki-record-picker-dialog"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import {
  EDITOR_FILE_ACCEPT,
  EDITOR_IMAGE_TYPES,
  resolveEditorFileUrl,
  uploadEditorFile,
} from "@/lib/editor-files"
import { cn } from "@/lib/utils"
import type { WikiRecordType } from "@/lib/wiki"

export interface WikiEditorHandle {
  /** Null when the editor isn't mounted (never treat that as an empty page). */
  getHtml: () => string | null
  isEmpty: () => boolean
  isUploading: () => boolean
  /** Replaces the document without firing onChange (reloads, templates, restores). */
  setContent: (html: string) => void
  focus: (position?: "start" | "end") => void
}

export interface WikiEditorProps extends WikiEditorContextValue {
  editorRef: React.RefObject<WikiEditorHandle | null>
  pageId: string | null
  initialHtml: string
  editable: boolean
  /** Fired for user edits only (not setContent). */
  onChange?: () => void
  onFocusChange?: (focused: boolean) => void
  onSaveShortcut?: () => void
  /** Creates a sub-page of the current page ("[[New title" and "/sub-page"). */
  createSubpage?: (title: string) => Promise<{ id: string; title: string; icon: string | null }>
  /** Moves focus to the title when Up is pressed on the first line. */
  onExitTop?: () => void
  className?: string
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
  initialHtml,
  editable,
  onChange,
  onFocusChange,
  onSaveShortcut,
  createSubpage,
  onExitTop,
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
  const fileInputRef = useRef<HTMLInputElement>(null)
  const imageInputRef = useRef<HTMLInputElement>(null)

  // TipTap captures options once; callbacks reach the latest props via refs.
  const callbacksRef = useRef({ onChange, onFocusChange, onSaveShortcut, createSubpage, onExitTop })
  useEffect(() => {
    callbacksRef.current = { onChange, onFocusChange, onSaveShortcut, createSubpage, onExitTop }
  }, [onChange, onFocusChange, onSaveShortcut, createSubpage, onExitTop])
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
    ]

    const list: AnyExtension[] = [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
        link: {
          openOnClick: true,
          autolink: true,
          HTMLAttributes: { rel: "noopener noreferrer", target: "_blank" },
        },
      }),
      TaskList,
      TaskItem.configure({ nested: true }),
      TableKit.configure({ table: { resizable: true } }),
      Details.configure({ persist: true }),
      DetailsSummary,
      DetailsContent,
      Highlight,
      Callout,
      WikiImage.configure({ inline: false, allowBase64: false }),
      WikiPageLink,
      RecordChip,
      AttachmentChip,
      DriveFileChip,
      FormLinkChip,
      MemberMention.configure({ suggestion: mentionSuggestionOptions }),
      // These callbacks read refs only when the user picks an item, never during render.
      // eslint-disable-next-line react-hooks/refs
      PageLinkSuggestion.configure({ currentPageId: pageId, createPage }),
      // eslint-disable-next-line react-hooks/refs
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
    return list
    // Extensions are fixed for the lifetime of a mount (the page view remounts per page).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const editor = useEditor({
    extensions,
    content: initialHtml,
    editable,
    shouldRerenderOnTransaction: true,
    // Only real document edits count (setContent() and setEditable() don't emit).
    onUpdate: ({ transaction }) => {
      if (!transaction.docChanged) return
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
          .then(async (attachment) => ({
            attachment,
            url: EDITOR_IMAGE_TYPES.includes(attachment.contentType)
              ? await resolveEditorFileUrl(attachment.key)
              : null,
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
          const { attachment, url } = result
          const content = url
            ? { type: "image", attrs: { src: url, alt: attachment.name, "data-key": attachment.key } }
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

        <EditorContent editor={editor} />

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
