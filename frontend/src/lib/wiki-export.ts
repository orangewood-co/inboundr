import { wikiHtmlToMarkdown } from "@/lib/wiki-markdown"

function fileNameFor(title: string, extension: string) {
  const base = (title.trim() || "Untitled").replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim()
  return `${base.slice(0, 120)}.${extension}`
}

function download(content: string, fileName: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }))
  const link = document.createElement("a")
  link.href = url
  link.download = fileName
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** Downloads the page as a Markdown file. */
export function exportWikiPageMarkdown(title: string, html: string) {
  const body = wikiHtmlToMarkdown(html)
  const heading = title.trim() ? `# ${title.trim()}\n\n` : ""
  download(`${heading}${body}\n`, fileNameFor(title, "md"), "text/markdown;charset=utf-8")
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)
}

/**
 * Opens the page, as rendered in the editor (images already signed), in a
 * print window; the browser's dialog saves it as PDF.
 */
export function printWikiPage(title: string, icon: string | null, renderedHtml: string) {
  const popup = window.open("", "_blank", "width=900,height=1000")
  if (!popup) return false
  // Reuse the app's styles so the page looks the same on paper.
  const styles = Array.from(document.querySelectorAll('link[rel="stylesheet"], style'))
    .map((node) => node.outerHTML)
    .join("\n")
  popup.document.open()
  popup.document.write(`<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>${escapeHtml(title.trim() || "Untitled")}</title>
${styles}
<style>
  html, body { background: #fff !important; color: #111 !important; height: auto !important; overflow: visible !important; }
  body { margin: 0; }
  .wiki-print { max-width: 760px; margin: 0 auto; padding: 32px 24px; }
  .wiki-print h1.wiki-print-title { font-size: 2rem; font-weight: 700; margin: 0 0 24px; line-height: 1.2; }
  .wiki-print .wiki-print-icon { font-size: 2.5rem; line-height: 1; margin-bottom: 8px; }
  .wiki-print [data-drag-handle], .wiki-print .collaboration-carets__caret, .wiki-print .collaboration-carets__label { display: none !important; }
  .wiki-print [data-comment-id] { background: none !important; border: none !important; }
  @page { margin: 16mm; }
</style>
</head>
<body>
<div class="wiki-print">
  ${icon ? `<div class="wiki-print-icon">${escapeHtml(icon)}</div>` : ""}
  <h1 class="wiki-print-title">${escapeHtml(title.trim() || "Untitled")}</h1>
  <div class="wiki-content">${renderedHtml}</div>
</div>
</body>
</html>`)
  popup.document.close()

  const print = () => {
    popup.focus()
    popup.print()
  }
  // Wait for images (and styles) so they make it onto the page.
  const images = Array.from(popup.document.images)
  const pending = images.filter((image) => !image.complete)
  if (pending.length === 0) {
    window.setTimeout(print, 300)
  } else {
    let left = pending.length
    const done = () => {
      left -= 1
      if (left === 0) print()
    }
    pending.forEach((image) => {
      image.addEventListener("load", done, { once: true })
      image.addEventListener("error", done, { once: true })
    })
    window.setTimeout(print, 5000)
  }
  return true
}
