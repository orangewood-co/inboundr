/**
 * Inline chips that reference records in other modules. They serialize as
 * `<span data-type="...">` (like mentions) so the server-side sanitizer can
 * whitelist exactly that shape, and the stored HTML stays renderable without
 * the editor. Defined in the shared Wiki schema so the collaboration server
 * understands them too.
 */
export { DriveFileChip, FormLinkChip } from "@inboundr/wiki-schema"

export interface DriveFileChipAttrs {
  nodeId: string
  label: string
}

export interface FormLinkChipAttrs {
  formId: string
  slug: string
  label: string
}
