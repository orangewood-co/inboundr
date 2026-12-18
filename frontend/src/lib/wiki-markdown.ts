import { Marked, type Tokens } from "marked"
import TurndownService from "turndown"

/**
 * Markdown <-> HTML for the Wiki editor (AI results, Markdown import/export).
 * Markdown from outside (models, files) is untrusted: raw HTML is shown as
 * text, links keep safe schemes only and images are reduced to their alt text.
 */

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)
}

function safeHref(href: string) {
  const trimmed = href.trim()
  if (/^(https?:|mailto:|tel:)/i.test(trimmed)) return trimmed
  // Relative links (e.g. /wiki/...) stay inside the app.
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed
  return null
}

const markdown = new Marked({
  gfm: true,
  renderer: {
    html(token: Tokens.HTML | Tokens.Tag) {
      return escapeHtml(token.text)
    },
    link(this: { parser: { parseInline: (tokens: Tokens.Generic[]) => string } }, token: Tokens.Link) {
      const label = this.parser.parseInline(token.tokens as Tokens.Generic[])
      const href = safeHref(token.href)
      return href ? `<a href="${escapeHtml(href)}">${label}</a>` : label
    },
    image(token: Tokens.Image) {
      return escapeHtml(token.text || "")
    },
  },
})

/** GFM task lists come out as checkboxes in list items; the editor wants its own task nodes. */
function toEditorTaskLists(html: string) {
  if (!html.includes('type="checkbox"')) return html
  const doc = new DOMParser().parseFromString(`<div>${html}</div>`, "text/html")
  const root = doc.body.firstElementChild as HTMLElement
  for (const list of Array.from(root.querySelectorAll("ul"))) {
    const items = Array.from(list.children).filter((child) => child.tagName === "LI")
    const isTaskList =
      items.length > 0 && items.every((item) => item.querySelector(":scope > input[type=checkbox], :scope > p > input[type=checkbox]"))
    if (!isTaskList) continue
    list.setAttribute("data-type", "taskList")
    for (const item of items) {
      const checkbox = item.querySelector("input[type=checkbox]") as HTMLInputElement | null
      item.setAttribute("data-type", "taskItem")
      item.setAttribute("data-checked", checkbox?.hasAttribute("checked") ? "true" : "false")
      checkbox?.remove()
    }
  }
  return root.innerHTML
}

export function wikiMarkdownToHtml(source: string): string {
  const html = markdown.parse(source, { async: false }) as string
  return toEditorTaskLists(html.trim())
}

let turndown: TurndownService | null = null

function turndownService() {
  if (turndown) return turndown
  const service = new TurndownService({
    headingStyle: "atx",
    codeBlockStyle: "fenced",
    bulletListMarker: "-",
    emDelimiter: "*",
  })
  service.addRule("taskItem", {
    filter: (node) => node.nodeName === "LI" && node.getAttribute("data-type") === "taskItem",
    replacement: (content, node) => {
      const checked = (node as HTMLElement).getAttribute("data-checked") === "true"
      return `- [${checked ? "x" : " "}] ${content.replace(/^\n+|\n+$/g, "").replace(/\n+/g, "\n  ")}\n`
    },
  })
  service.addRule("taskCheckbox", {
    filter: (node) => node.nodeName === "LABEL" && Boolean(node.querySelector("input[type=checkbox]")),
    replacement: () => "",
  })
  service.addRule("chip", {
    // Page links, mentions, records and files read as their label.
    filter: (node) => node.nodeName === "SPAN" && Boolean((node as HTMLElement).getAttribute("data-type")),
    replacement: (_content, node) => {
      const element = node as HTMLElement
      const label = element.getAttribute("data-label") || element.textContent || ""
      return element.getAttribute("data-type") === "mention" ? `@${label}` : label
    },
  })
  service.addRule("highlight", { filter: ["mark"], replacement: (content) => `==${content}==` })
  service.addRule("strike", { filter: ["s", "del"], replacement: (content) => `~~${content}~~` })
  service.addRule("table", {
    filter: "table",
    replacement: (_content, node) => `\n\n${tableToMarkdown(node as HTMLTableElement)}\n\n`,
  })
  turndown = service
  return service
}

function tableToMarkdown(table: HTMLTableElement) {
  const rows = Array.from(table.rows).map((row) =>
    Array.from(row.cells).map((cell) => (cell.textContent ?? "").replace(/\|/g, "\\|").replace(/\s+/g, " ").trim())
  )
  if (rows.length === 0) return ""
  const width = Math.max(...rows.map((row) => row.length))
  const pad = (row: string[]) => [...row, ...Array(width - row.length).fill("")]
  const [head, ...body] = rows.map(pad)
  return [
    `| ${head!.join(" | ")} |`,
    `| ${Array(width).fill("---").join(" | ")} |`,
    ...body.map((row) => `| ${row.join(" | ")} |`),
  ].join("\n")
}

export function wikiHtmlToMarkdown(html: string): string {
  return turndownService().turndown(html).trim()
}
