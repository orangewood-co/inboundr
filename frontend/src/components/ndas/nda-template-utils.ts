import type { NdaTemplate, NdaTemplateContent, NdaTemplateInput, NdaTemplateKind } from "@/lib/ndas"

export const NDA_TEMPLATE_MAX_CLAUSES = 60

export interface NdaClauseDraft {
  /** Client-only key so inputs keep focus and identity while clauses move. */
  key: string
  heading: string
  body: string
}

export interface NdaTemplateEditorValues {
  name: string
  description: string
  kind: NdaTemplateKind
  title: string
  preamble: string
  clauses: NdaClauseDraft[]
  closing: string
}

export function newClause(patch: Partial<Omit<NdaClauseDraft, "key">> = {}): NdaClauseDraft {
  return { key: crypto.randomUUID(), heading: "", body: "", ...patch }
}

export function blankTemplateInput(): NdaTemplateInput {
  return {
    name: "",
    description: "",
    kind: "mutual",
    content: { title: "Non-Disclosure Agreement", preamble: "", clauses: [{ heading: "", body: "" }], closing: "" },
  }
}

export function duplicateTemplateInput(template: NdaTemplate): NdaTemplateInput {
  return {
    name: `${template.name} (Copy)`.slice(0, 120),
    description: template.description,
    kind: template.kind,
    content: structuredClone(template.content),
  }
}

export function templateToInput(template: NdaTemplate): NdaTemplateInput {
  return {
    name: template.name,
    description: template.description,
    kind: template.kind,
    content: structuredClone(template.content),
  }
}

export function toEditorValues(input: NdaTemplateInput): NdaTemplateEditorValues {
  const clauses = input.content.clauses.map((clause) => newClause(clause))
  return {
    name: input.name,
    description: input.description ?? "",
    kind: input.kind,
    title: input.content.title,
    preamble: input.content.preamble,
    clauses: clauses.length ? clauses : [newClause()],
    closing: input.content.closing,
  }
}

export function toTemplateContent(values: NdaTemplateEditorValues): NdaTemplateContent {
  return {
    title: values.title.trim(),
    preamble: values.preamble.trim(),
    // Completely empty clauses are leftovers from "Add Clause"; the server drops them too.
    clauses: values.clauses
      .filter((clause) => clause.body.trim())
      .map((clause) => ({ heading: clause.heading.trim(), body: clause.body.trim() })),
    closing: values.closing.trim(),
  }
}

export function toTemplateInput(values: NdaTemplateEditorValues): NdaTemplateInput {
  return {
    name: values.name.trim(),
    description: values.description.trim(),
    kind: values.kind,
    content: toTemplateContent(values),
  }
}

/** Comparable form of the editor state (ignores client keys and stray whitespace). */
export function editorSnapshot(values: NdaTemplateEditorValues): string {
  return JSON.stringify(toTemplateInput(values))
}

/** Field ids in on-screen order, so the first invalid one gets focus. */
export function editorFieldOrder(values: NdaTemplateEditorValues): string[] {
  return [
    "template-name",
    "template-title",
    ...values.clauses.map((clause) => `clause-${clause.key}-body`),
  ]
}

/** `forPreview` skips the name, which only matters when saving. */
export function validateTemplateEditor(
  values: NdaTemplateEditorValues,
  forPreview = false
): Record<string, string> {
  const errors: Record<string, string> = {}
  if (!forPreview && !values.name.trim()) errors["template-name"] = "Give the template a name"
  if (!values.title.trim()) errors["template-title"] = "Enter the document title"

  for (const clause of values.clauses) {
    if (clause.heading.trim() && !clause.body.trim()) {
      errors[`clause-${clause.key}-body`] = "Add the clause text, or remove this clause"
    }
  }
  if (!values.clauses.some((clause) => clause.body.trim())) {
    const first = values.clauses[0]
    if (first) errors[`clause-${first.key}-body`] = "Add the text of at least one clause"
    else errors["template-clauses"] = "Add at least one clause"
  }
  return errors
}
