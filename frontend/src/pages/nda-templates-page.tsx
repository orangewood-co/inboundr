import { type ReactNode, useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { ArrowLeftIcon, CopyIcon, EyeIcon, FileTextIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react"
import { toast } from "sonner"

import { AppLayout } from "@/components/app-layout"
import { EmptyState, ErrorState } from "@/components/list-states"
import { errorMessage } from "@/components/ndas/nda-new-utils"
import { NdaTemplateEditor } from "@/components/ndas/nda-template-editor"
import {
  NdaTemplatePreviewDialog,
  type NdaTemplatePreviewRequest,
} from "@/components/ndas/nda-template-preview-dialog"
import { NDA_TEMPLATES_QUERY_KEY, ndaTemplatesQueryOptions } from "@/components/ndas/nda-template-query"
import {
  blankTemplateInput,
  duplicateTemplateInput,
  templateToInput,
} from "@/components/ndas/nda-template-utils"
import { PageHeader } from "@/components/page-header"
import { SiteHeader } from "@/components/site-header"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { formatRelativeTime } from "@/lib/format"
import {
  deleteNdaTemplate,
  NDA_KIND_LABELS,
  previewNdaTemplate,
  type NdaTemplate,
  type NdaTemplateInput,
} from "@/lib/ndas"

interface EditorSession {
  /** Remounts the editor for each new session. */
  key: string
  templateId: string | null
  initial: NdaTemplateInput
  heading: string
}

export default function NdaTemplatesPage() {
  const queryClient = useQueryClient()
  const templatesQuery = useQuery(ndaTemplatesQueryOptions)
  const [editor, setEditor] = useState<EditorSession | null>(null)
  const [preview, setPreview] = useState<NdaTemplatePreviewRequest | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<NdaTemplate | null>(null)

  const templates = templatesQuery.data?.templates ?? []
  const builtins = templates.filter((template) => template.builtin)
  const custom = templates.filter((template) => !template.builtin)

  function startEditor(session: Omit<EditorSession, "key">) {
    setEditor({ ...session, key: crypto.randomUUID() })
  }

  function previewTemplate(template: NdaTemplate) {
    setPreview({ name: template.name, load: () => previewNdaTemplate({ templateId: template.id }) })
  }

  const breadcrumbs = editor
    ? [{ label: "NDAs", href: "/ndas" }, { label: "Templates" }, { label: editor.heading }]
    : [{ label: "NDAs", href: "/ndas" }, { label: "Templates" }]

  return (
    <AppLayout>
      <SiteHeader breadcrumbs={breadcrumbs} />
      {/* Keyed so switching between the list and the editor starts at the top. */}
      <main key={editor ? editor.key : "list"} className="flex-1 overflow-auto">
        <div className="mx-auto max-w-6xl p-6 lg:p-8">
          {editor ? (
            <NdaTemplateEditor
              key={editor.key}
              templateId={editor.templateId}
              initial={editor.initial}
              heading={editor.heading}
              placeholders={templatesQuery.data?.placeholders ?? []}
              onSaved={async () => {
                await queryClient.invalidateQueries({ queryKey: NDA_TEMPLATES_QUERY_KEY })
                setEditor(null)
              }}
              onExit={() => setEditor(null)}
            />
          ) : (
            <>
              <PageHeader
                title="NDA Templates"
                description="Reusable NDA wording for your team. Duplicate a built-in template to adapt it."
                actions={
                  <>
                    <Button variant="outline" asChild>
                      <Link to="/ndas">
                        <ArrowLeftIcon />
                        Back to NDAs
                      </Link>
                    </Button>
                    <Button
                      onClick={() =>
                        startEditor({ templateId: null, initial: blankTemplateInput(), heading: "New Template" })
                      }
                      disabled={!templatesQuery.isSuccess}
                    >
                      <PlusIcon />
                      New Template
                    </Button>
                  </>
                }
              />

              {templatesQuery.isPending ? (
                <div className="mt-8 grid gap-3">
                  <Skeleton className="h-5 w-40" />
                  <Skeleton className="h-24 rounded-xl" />
                  <Skeleton className="h-24 rounded-xl" />
                </div>
              ) : templatesQuery.isError ? (
                <div className="mt-8 rounded-xl border">
                  <ErrorState
                    message={errorMessage(templatesQuery.error, "Couldn't load templates")}
                    onRetry={() => void templatesQuery.refetch()}
                  />
                </div>
              ) : (
                <div className="mt-8 grid gap-8">
                  <section className="grid gap-3">
                    <div>
                      <h2 className="text-sm font-semibold">Your Templates</h2>
                      <p className="text-xs text-muted-foreground">Wording your organization has customized.</p>
                    </div>
                    {custom.length === 0 ? (
                      <div className="rounded-xl border border-dashed">
                        <EmptyState
                          icon={FileTextIcon}
                          title="No Custom Templates Yet"
                          description="Duplicate a built-in template below to adapt its wording, or start from a blank one."
                          action={
                            <Button
                              size="sm"
                              variant="outline"
                              onClick={() =>
                                startEditor({ templateId: null, initial: blankTemplateInput(), heading: "New Template" })
                              }
                            >
                              <PlusIcon />
                              New Template
                            </Button>
                          }
                        />
                      </div>
                    ) : (
                      <ul className="divide-y rounded-xl border bg-card">
                        {custom.map((template) => (
                          <TemplateRow
                            key={template.id}
                            template={template}
                            actions={
                              <>
                                <Button variant="ghost" size="sm" onClick={() => previewTemplate(template)}>
                                  <EyeIcon />
                                  Preview
                                </Button>
                                <Button
                                  variant="outline"
                                  size="sm"
                                  onClick={() =>
                                    startEditor({
                                      templateId: template.id,
                                      initial: templateToInput(template),
                                      heading: "Edit Template",
                                    })
                                  }
                                >
                                  <PencilIcon />
                                  Edit
                                </Button>
                                <Tooltip>
                                  <TooltipTrigger asChild>
                                    <Button
                                      variant="ghost"
                                      size="icon-sm"
                                      className="text-muted-foreground hover:text-destructive"
                                      onClick={() => setDeleteTarget(template)}
                                      aria-label={`Delete ${template.name}`}
                                    >
                                      <Trash2Icon />
                                    </Button>
                                  </TooltipTrigger>
                                  <TooltipContent>Delete template</TooltipContent>
                                </Tooltip>
                              </>
                            }
                          />
                        ))}
                      </ul>
                    )}
                  </section>

                  <section className="grid gap-3">
                    <div>
                      <h2 className="text-sm font-semibold">Built-in Templates</h2>
                      <p className="text-xs text-muted-foreground">Read-only starting points maintained by inboundr.</p>
                    </div>
                    <ul className="divide-y rounded-xl border bg-card">
                      {builtins.map((template) => (
                        <TemplateRow
                          key={template.id}
                          template={template}
                          actions={
                            <>
                              <Button variant="ghost" size="sm" onClick={() => previewTemplate(template)}>
                                <EyeIcon />
                                Preview
                              </Button>
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() =>
                                  startEditor({
                                    templateId: null,
                                    initial: duplicateTemplateInput(template),
                                    heading: "Customize Template",
                                  })
                                }
                              >
                                <CopyIcon />
                                Duplicate to Customize
                              </Button>
                            </>
                          }
                        />
                      ))}
                    </ul>
                  </section>

                  <p className="text-xs text-muted-foreground">
                    Templates are a starting point, not legal advice. Have important wording reviewed by your counsel.
                  </p>
                </div>
              )}
            </>
          )}
        </div>
      </main>

      <NdaTemplatePreviewDialog request={preview} onClose={() => setPreview(null)} />
      <DeleteTemplateDialog
        template={deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onDeleted={() => queryClient.invalidateQueries({ queryKey: NDA_TEMPLATES_QUERY_KEY })}
      />
    </AppLayout>
  )
}

function TemplateRow({ template, actions }: { template: NdaTemplate; actions: ReactNode }) {
  const clauseCount = template.content.clauses.length
  return (
    <li className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-lg border bg-muted/50">
          <FileTextIcon className="size-4 text-muted-foreground" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="truncate text-sm font-semibold">{template.name}</h3>
            {template.builtin ? <Badge variant="secondary">Built-in</Badge> : null}
            <Badge variant="outline">{NDA_KIND_LABELS[template.kind]}</Badge>
          </div>
          {template.description ? (
            <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{template.description}</p>
          ) : null}
          <p className="mt-1 text-[11px] text-muted-foreground">
            {clauseCount} {clauseCount === 1 ? "clause" : "clauses"}
            {template.updatedAt ? ` · Updated ${formatRelativeTime(template.updatedAt)}` : null}
          </p>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2 self-end sm:self-auto">{actions}</div>
    </li>
  )
}

function DeleteTemplateDialog({
  template,
  onClose,
  onDeleted,
}: {
  template: NdaTemplate | null
  onClose: () => void
  onDeleted: () => Promise<void>
}) {
  const [deleting, setDeleting] = useState(false)

  async function confirm() {
    if (!template) return
    setDeleting(true)
    try {
      await deleteNdaTemplate(template.id)
      toast.success(`Deleted ${template.name}`)
      await onDeleted()
      onClose()
    } catch (err) {
      toast.error(errorMessage(err, "Couldn't delete the template"))
    } finally {
      setDeleting(false)
    }
  }

  return (
    <Dialog open={template !== null} onOpenChange={(open) => !open && !deleting && onClose()}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>Delete This Template?</DialogTitle>
          <DialogDescription>
            <span className="font-medium text-foreground">{template?.name}</span> will be removed for everyone in your
            organization. NDAs already created from it keep their documents.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={deleting}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={() => void confirm()} disabled={deleting}>
            {deleting ? <Spinner data-icon="inline-start" /> : null}
            Delete Template
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
