/** The part of an HTML element that attribute parsers read (keeps the schema DOM-free for the server). */
export interface AttributeSource {
  getAttribute(name: string): string | null
}

/** An attribute stored as a `data-*` HTML attribute (omitted when empty). */
export function dataAttribute(htmlName: string, attributeName: string) {
  return {
    default: null as string | null,
    parseHTML: (element: AttributeSource) => element.getAttribute(htmlName),
    renderHTML: (attributes: Record<string, unknown>) =>
      attributes[attributeName] ? { [htmlName]: String(attributes[attributeName]) } : {},
  }
}
