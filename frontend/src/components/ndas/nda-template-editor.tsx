import { type FocusEvent, type FormEvent, useEffect, useRef, useState } from "react"
import { useBlocker } from "@tanstack/react-router"
import { ArrowDownIcon, ArrowLeftIcon, ArrowUpIcon, BracesIcon, EyeIcon, PlusIcon, Trash2Icon } from "lucide-react"
import { toast } from "sonner"

import { NdaNewField, NdaNewInput, NdaNewSection, NdaNewTextarea } from "@/components/ndas/nda-new-fields"
import { errorMessage, firstErrorId, focusField } from "@/components/ndas/nda-new-utils"
import {
  NdaTemplatePreviewDialog,
  type NdaTemplatePreviewRequest,
} from "@/components/ndas/nda-template-preview-dialog"
import {
  editorFieldOrder,
  editorSnapshot,
  NDA_TEMPLATE_MAX_CLAUSES,
  newClause,
  toEditorValues,
  toTemplateContent,
  toTemplateInput,
  validateTemplateEditor,
  type NdaClauseDraft,
  type NdaTemplateEditorValues,
} from "@/components/ndas/nda-template-utils"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import {
  createNdaTemplate,
  previewNdaTemplate,
  updateNdaTemplate,
  type NdaTemplate,
  type NdaTemplateInput,
  type NdaTemplatePlaceholder,
} from "@/lib/ndas"

type TextField = HTMLInputElement | HTMLTextAreaElement

export function NdaTemplateEditor({
  templateId,
  initial,
  heading,
  placeholders,
  onSaved,
  onExit,
}: {
  /** Null when creating (from scratch or from a duplicated template). */
  templateId: string | null
  initial: NdaTemplateInput
  heading: string
  placeholders: NdaTemplatePlaceholder[]
  onSaved: (template: NdaTemplate) => Promise<void> | void
  onExit: () => void
}) {
  const [values, setValues] = useState<NdaTemplateEditorValues>(() => toEditorValues(initial))
  const [baseline] = useState(() => editorSnapshot(toEditorValues(initial)))
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const [preview, setPreview] = useState<NdaTemplatePreviewRequest | null>(null)
  const [confirmExit, setConfirmExit] = useState(false)
  const [autoFocusClause, setAutoFocusClause] = useState<string | null>(null)
  const lastField = useRef<TextField | null>(null)

  const dirty = editorSnapshot(values) !== baseline
  const dirtyRef = useRef(dirty)
  const leaving = useRef(false)
  useEffect(() => {
    dirtyRef.current = dirty
  }, [dirty])

  const blocker = useBlocker({
    shouldBlockFn: () => dirtyRef.current && !leaving.current,
    enableBeforeUnload: () => dirtyRef.current && !leaving.current,
    withResolver: true,
  })

  function update(patch: Partial<NdaTemplateEditorValues>, clear: string[] = []) {
    setValues((current) => ({ ...current, ...patch }))
    if (clear.length) clearErrors(clear)
  }

  function clearErrors(ids: string[]) {
    setErrors((current) => {
      if (!ids.some((id) => current[id])) return current
      const next = { ...current }
      for (const id of ids) delete next[id]
      return next
    })
  }

  function updateClause(key: string, patch: Partial<Omit<NdaClauseDraft, "key">>) {
    setValues((current) => ({
      ...current,
      clauses: current.clauses.map((clause) => (clause.key === key ? { ...clause, ...patch } : clause)),
    }))
    // Any clause with text satisfies the "at least one clause" rule shown on the first clause.
    clearErrors([`clause-${key}-body`, ...(patch.body?.trim() ? values.clauses.map((c) => `clause-${c.key}-body`) : [])])
  }

  function addClause() {
    const clause = newClause()
    setValues((current) => ({ ...current, clauses: [...current.clauses, clause] }))
    setAutoFocusClause(clause.key)
    clearErrors(["template-clauses"])
  }

  function removeClause(key: string) {
    setValues((current) => ({ ...current, clauses: current.clauses.filter((clause) => clause.key !== key) }))
    clearErrors([`clause-${key}-body`])
  }

  function moveClause(index: number, direction: -1 | 1) {
    setValues((current) => {
      const target = index + direction
      if (target < 0 || target >= current.clauses.length) return current
      const clauses = [...current.clauses]
      ;[clauses[index], clauses[target]] = [clauses[target], clauses[index]]
      return { ...current, clauses }
    })
  }

  /* --------------------------- placeholders --------------------------- */

  function rememberField(event: FocusEvent<TextField>) {
    lastField.current = event.currentTarget
  }

  /** Writes a new value into whichever wording field the element id belongs to. */
  function applyToField(id: string, value: string): boolean {
    if (id === "template-title") update({ title: value }, ["template-title"])
    else if (id === "template-preamble") update({ preamble: value })
    else if (id === "template-closing") update({ closing: value })
    else {
      const match = /^clause-(.+)-(heading|body)$/.exec(id)
      if (!match) return false
      updateClause(match[1], match[2] === "heading" ? { heading: value } : { body: value })
    }
    return true
  }

  function insertPlaceholder(key: string) {
    const token = `{{${key}}}`
    const element = lastField.current
    if (!element || !element.isConnected) {
      navigator.clipboard
        .writeText(token)
        .then(() => toast.success(`Copied ${token}. Paste it into any text field.`))
        .catch(() => toast.error("Couldn't copy to the clipboard"))
      return
    }
    const start = element.selectionStart ?? element.value.length
    const end = element.selectionEnd ?? start
    if (!applyToField(element.id, element.value.slice(0, start) + token + element.value.slice(end))) return
    const caret = start + token.length
    window.requestAnimationFrame(() => {
      element.focus()
      element.setSelectionRange(caret, caret)
    })
  }

  /* ------------------------------ actions ------------------------------ */

  function showErrors(nextErrors: Record<string, string>): boolean {
    setErrors(nextErrors)
    const first = firstErrorId(nextErrors, editorFieldOrder(values))
    if (first) focusField(first)
    return Boolean(first)
  }

  function openPreview() {
    if (showErrors(validateTemplateEditor(values, true))) return
    const content = toTemplateContent(values)
    const kind = values.kind
    setPreview({
      name: values.name.trim() || content.title,
      load: () => previewNdaTemplate({ content, kind }),
    })
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving || showErrors(validateTemplateEditor(values))) return

    setSaving(true)
    try {
      const payload = toTemplateInput(values)
      const saved = templateId ? await updateNdaTemplate(templateId, payload) : await createNdaTemplate(payload)
      leaving.current = true
      toast.success(templateId ? "Template saved" : "Template created")
      await onSaved(saved)
    } catch (err) {
      leaving.current = false
      toast.error(errorMessage(err, "Couldn't save the template"))
      setSaving(false)
    }
  }

  function requestExit() {
    if (dirty) setConfirmExit(true)
    else onExit()
  }

  const discardOpen = blocker.status === "blocked" || confirmExit

  return (
    <form onSubmit={handleSubmit} noValidate>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <Button type="button" variant="ghost" size="icon-sm" onClick={requestExit} aria-label="Back to templates">
            <ArrowLeftIcon />
          </Button>
          <div className="min-w-0">
            <h1 className="truncate text-2xl font-semibold tracking-tight">{heading}</h1>
            <p className="text-sm text-muted-foreground">
              {dirty ? "Unsaved changes" : templateId ? "All changes saved" : "Not saved yet"}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Button type="button" variant="outline" onClick={openPreview}>
            <EyeIcon />
            Preview
          </Button>
          <Button type="button" variant="ghost" onClick={requestExit} disabled={saving}>
            Cancel
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? <Spinner data-icon="inline-start" /> : null}
            Save Template
          </Button>
        </div>
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_280px]">
        <div className="grid min-w-0 content-start gap-5">
          <NdaNewSection title="Details" description="How the template appears when someone creates an NDA.">
            <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_200px]">
              <NdaNewInput
                id="template-name"
                label="Name"
                value={values.name}
                onValueChange={(name) => update({ name }, ["template-name"])}
                error={errors["template-name"]}
                placeholder="e.g. Vendor NDA"
                maxLength={120}
              />
              <NdaNewField
                id="template-kind"
                label="Type"
                hint={values.kind === "mutual" ? "Both parties share information." : "One party shares information."}
              >
                <Select
                  value={values.kind}
                  onValueChange={(kind) => update({ kind: kind === "one_way" ? "one_way" : "mutual" })}
                >
                  <SelectTrigger id="template-kind" className="w-full" aria-describedby="template-kind-hint">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="mutual">Mutual</SelectItem>
                    <SelectItem value="one_way">One-Way</SelectItem>
                  </SelectContent>
                </Select>
              </NdaNewField>
            </div>
            <NdaNewInput
              id="template-description"
              label="Description"
              optional
              value={values.description}
              onValueChange={(description) => update({ description })}
              placeholder="When your team should use this template"
              maxLength={500}
            />
          </NdaNewSection>

          <NdaNewSection title="Wording" description="The text of the agreement, in the order it appears.">
            <NdaNewInput
              id="template-title"
              label="Document title"
              value={values.title}
              onValueChange={(title) => update({ title }, ["template-title"])}
              onFocus={rememberField}
              error={errors["template-title"]}
              placeholder="Non-Disclosure Agreement"
              maxLength={200}
            />
            <NdaNewTextarea
              id="template-preamble"
              label="Preamble"
              optional
              value={values.preamble}
              onValueChange={(preamble) => update({ preamble })}
              onFocus={rememberField}
              placeholder="This Agreement is made on {{effective_date}} between {{party_a_name}} and {{party_b_name}}…"
              maxLength={8000}
              rows={4}
            />

            <div id="template-clauses" className="grid gap-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xs font-medium">Clauses</h3>
                <span className="text-xs text-muted-foreground">
                  {values.clauses.length} of {NDA_TEMPLATE_MAX_CLAUSES}
                </span>
              </div>
              {errors["template-clauses"] ? (
                <p className="text-xs text-destructive">{errors["template-clauses"]}</p>
              ) : null}
              <ol className="grid gap-3">
                {values.clauses.map((clause, index) => (
                  <li key={clause.key} className="rounded-lg border bg-background p-3">
                    <div className="mb-3 flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-muted-foreground">Clause {index + 1}</span>
                      <div className="flex items-center gap-0.5">
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          onClick={() => moveClause(index, -1)}
                          disabled={index === 0}
                          aria-label={`Move clause ${index + 1} up`}
                        >
                          <ArrowUpIcon />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          onClick={() => moveClause(index, 1)}
                          disabled={index === values.clauses.length - 1}
                          aria-label={`Move clause ${index + 1} down`}
                        >
                          <ArrowDownIcon />
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          className="text-muted-foreground hover:text-destructive"
                          onClick={() => removeClause(clause.key)}
                          aria-label={`Remove clause ${index + 1}`}
                        >
                          <Trash2Icon />
                        </Button>
                      </div>
                    </div>
                    <div className="grid gap-3">
                      <NdaNewInput
                        id={`clause-${clause.key}-heading`}
                        label="Heading"
                        optional
                        value={clause.heading}
                        onValueChange={(heading) => updateClause(clause.key, { heading })}
                        onFocus={rememberField}
                        placeholder="e.g. Confidential Information"
                        maxLength={200}
                        autoFocus={autoFocusClause === clause.key}
                      />
                      <NdaNewTextarea
                        id={`clause-${clause.key}-body`}
                        label="Text"
                        value={clause.body}
                        onValueChange={(body) => updateClause(clause.key, { body })}
                        onFocus={rememberField}
                        error={errors[`clause-${clause.key}-body`]}
                        maxLength={8000}
                        rows={4}
                      />
                    </div>
                  </li>
                ))}
              </ol>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="w-fit"
                onClick={addClause}
                disabled={values.clauses.length >= NDA_TEMPLATE_MAX_CLAUSES}
              >
                <PlusIcon />
                Add Clause
              </Button>
            </div>

            <NdaNewTextarea
              id="template-closing"
              label="Closing"
              optional
              value={values.closing}
              onValueChange={(closing) => update({ closing })}
              onFocus={rememberField}
              placeholder="IN WITNESS WHEREOF, the parties have signed this Agreement as of {{effective_date}}."
              maxLength={4000}
              rows={3}
            />
          </NdaNewSection>
        </div>

        <aside className="min-w-0 lg:sticky lg:top-6 lg:self-start">
          <div className="rounded-xl border bg-card">
            <div className="flex items-center gap-2 border-b px-4 py-3">
              <BracesIcon className="size-4 text-muted-foreground" />
              <h2 className="text-sm font-semibold">Placeholders</h2>
            </div>
            <div className="grid gap-3 p-4">
              <p className="text-xs text-muted-foreground">
                Each NDA fills these in with its own details. Click one to insert it at your cursor.
              </p>
              {placeholders.length === 0 ? (
                <p className="text-xs text-muted-foreground">No placeholders are available.</p>
              ) : (
                <ul className="grid gap-1.5 lg:max-h-[60svh] lg:overflow-y-auto">
                  {placeholders.map((placeholder) => (
                    <li key={placeholder.key}>
                      <button
                        type="button"
                        // Keep focus (and the caret) in the field being edited.
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => insertPlaceholder(placeholder.key)}
                        className="flex w-full flex-col items-start gap-0.5 rounded-md border bg-background px-2.5 py-1.5 text-left transition-colors outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
                      >
                        <code className="font-mono text-xs text-foreground">{`{{${placeholder.key}}}`}</code>
                        <span className="text-[11px] text-muted-foreground">{placeholder.label}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </aside>
      </div>

      <NdaTemplatePreviewDialog request={preview} onClose={() => setPreview(null)} />

      <Dialog
        open={discardOpen}
        onOpenChange={(open) => {
          if (open) return
          if (blocker.status === "blocked") blocker.reset()
          setConfirmExit(false)
        }}
      >
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>Discard Unsaved Changes?</DialogTitle>
            <DialogDescription>Your edits to this template haven't been saved and will be lost.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                if (blocker.status === "blocked") blocker.reset()
                setConfirmExit(false)
              }}
            >
              Keep Editing
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                leaving.current = true
                if (blocker.status === "blocked") {
                  blocker.proceed()
                } else {
                  setConfirmExit(false)
                  onExit()
                }
              }}
            >
              Discard Changes
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </form>
  )
}
