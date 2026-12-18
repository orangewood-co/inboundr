import path from "node:path";
import JSZip from "jszip";
import { Marked, type Tokens } from "marked";

import { createUploadKey, deleteObject, getObjectBuffer, keyBelongsToPrefix, putObjectBuffer } from "./storage.service";
import { type WikiAccessContext } from "./wiki-access.service";
import { WikiError, createPage, updatePage } from "./wiki.service";

/**
 * Imports Markdown into the Wiki: single .md/.txt files, or zip archives
 * exported from Notion ("Markdown & CSV") or Obsidian (a zipped vault).
 * Folders become the page tree, links between notes become page links and
 * images are copied into storage.
 */

const MAX_PAGES = 300;
const MAX_IMAGES = 200;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_MARKDOWN_BYTES = 2 * 1024 * 1024;
const MAX_UNZIPPED_BYTES = 200 * 1024 * 1024;

const IMAGE_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};
const MARKDOWN_EXTENSIONS = new Set([".md", ".markdown", ".txt"]);

/** Notion appends a 32-hex id to every exported file and folder name. */
const NOTION_ID = /\s+[0-9a-f]{32}$/i;

interface ImportNode {
  /** Path without extension, "/"-separated, relative to the archive root. */
  key: string;
  title: string;
  /** Markdown source; null for folders without a note of their own. */
  markdown: string | null;
  /** Directory of the source file, to resolve relative links and images. */
  dir: string;
  parentKey: string | null;
  pageId?: string;
}

function cleanName(name: string) {
  return name.replace(NOTION_ID, "").trim() || "Untitled";
}

function stripFrontMatter(markdown: string) {
  return markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
}

/** Notion (and many notes) start with "# Title": use it as the title, not as content. */
function splitTitle(markdown: string, fallback: string) {
  const match = markdown.match(/^\s*#\s+(.+?)\s*#*\s*(?:\r?\n|$)/);
  if (!match) return { title: fallback, body: markdown };
  return { title: match[1]!.trim() || fallback, body: markdown.slice(match[0].length) };
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

function decodePath(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

class ArchiveFiles {
  private files = new Map<string, () => Promise<Buffer>>();
  private sizes = new Map<string, number>();

  add(filePath: string, size: number, read: () => Promise<Buffer>) {
    const normalized = filePath.replace(/\\/g, "/").replace(/^\/+/, "");
    this.files.set(normalized.toLowerCase(), read);
    this.sizes.set(normalized.toLowerCase(), size);
  }

  get(filePath: string) {
    return this.files.get(filePath.toLowerCase()) ?? null;
  }

  size(filePath: string) {
    return this.sizes.get(filePath.toLowerCase()) ?? 0;
  }

  /** Obsidian embeds name files without folders: find one by its name. */
  findByName(name: string) {
    const target = name.toLowerCase();
    for (const key of this.files.keys()) {
      if (key === target || key.endsWith(`/${target}`)) return key;
    }
    return null;
  }
}

async function readArchive(buffer: Buffer, fileName: string) {
  const markdownFiles: Array<{ path: string; content: string }> = [];
  const assets = new ArchiveFiles();
  const ext = path.extname(fileName).toLowerCase();

  if (MARKDOWN_EXTENSIONS.has(ext)) {
    if (buffer.length > MAX_MARKDOWN_BYTES) throw new WikiError("This file is too large to import", 400);
    markdownFiles.push({ path: fileName, content: buffer.toString("utf8") });
    return { markdownFiles, assets };
  }
  if (ext !== ".zip") throw new WikiError("Import a .md file or a .zip export from Notion or Obsidian", 400);

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(buffer);
  } catch {
    throw new WikiError("This zip file couldn't be opened", 400);
  }

  let entries = Object.values(zip.files).filter((entry) => !entry.dir);
  // Notion wraps large exports in a zip of zips ("Export-...-Part-1.zip").
  const inner = entries.filter((entry) => entry.name.toLowerCase().endsWith(".zip"));
  if (inner.length > 0 && inner.length === entries.length) {
    const merged = new JSZip();
    for (const entry of inner) {
      const nested = await JSZip.loadAsync(await entry.async("nodebuffer")).catch(() => null);
      if (!nested) continue;
      for (const file of Object.values(nested.files)) {
        if (!file.dir) merged.file(file.name, await file.async("nodebuffer"));
      }
    }
    zip = merged;
    entries = Object.values(zip.files).filter((entry) => !entry.dir);
  }

  let total = 0;
  for (const entry of entries) {
    const name = entry.name.replace(/\\/g, "/");
    // Skip macOS metadata and Obsidian's own settings.
    if (name.startsWith("__MACOSX/") || name.split("/").some((part) => part.startsWith("."))) continue;
    const entryExt = path.extname(name).toLowerCase();
    // Sizes come from the zip directory; don't trust them for the total alone.
    const declared = (entry as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0;
    if (MARKDOWN_EXTENSIONS.has(entryExt)) {
      const content = await entry.async("string");
      total += content.length;
      if (total > MAX_UNZIPPED_BYTES) throw new WikiError("This archive is too large to import", 400);
      if (content.length > MAX_MARKDOWN_BYTES) continue;
      markdownFiles.push({ path: name, content });
      if (markdownFiles.length > MAX_PAGES) {
        throw new WikiError(`Import up to ${MAX_PAGES} pages at a time`, 400);
      }
    } else if (IMAGE_TYPES[entryExt]) {
      assets.add(name, declared, () => entry.async("nodebuffer"));
    }
  }
  return { markdownFiles, assets };
}

/** Files and folders → page nodes (a folder next to a same-named note holds its sub-pages). */
export function buildImportTree(markdownFiles: Array<{ path: string; content: string }>) {
  const nodes = new Map<string, ImportNode>();
  const ensureFolder = (dir: string): string | null => {
    if (!dir || dir === ".") return null;
    if (nodes.has(dir)) return dir;
    const parentDir = path.posix.dirname(dir);
    const parentKey = ensureFolder(parentDir === "." ? "" : parentDir);
    nodes.set(dir, {
      key: dir,
      title: cleanName(path.posix.basename(dir)),
      markdown: null,
      dir,
      parentKey,
    });
    return dir;
  };

  // Notes first, so a folder named like a note attaches to that note.
  const sorted = [...markdownFiles].sort((a, b) => a.path.split("/").length - b.path.split("/").length);
  for (const file of sorted) {
    const filePath = file.path.replace(/\\/g, "/");
    const dir = path.posix.dirname(filePath) === "." ? "" : path.posix.dirname(filePath);
    const key = filePath.replace(/\.(md|markdown|txt)$/i, "");
    const fallback = cleanName(path.posix.basename(key));
    const { title, body } = splitTitle(stripFrontMatter(file.content), fallback);
    const existing = nodes.get(key);
    if (existing) {
      // A folder created earlier for this note's children.
      existing.title = title;
      existing.markdown = body;
      existing.dir = dir;
      continue;
    }
    nodes.set(key, { key, title, markdown: body, dir, parentKey: ensureFolder(dir) });
  }

  // A single top folder (most exports) adds nothing: drop it.
  const roots = [...nodes.values()].filter((node) => node.parentKey === null);
  if (roots.length === 1 && roots[0]!.markdown === null && nodes.size > 1) {
    const top = roots[0]!;
    nodes.delete(top.key);
    for (const node of nodes.values()) if (node.parentKey === top.key) node.parentKey = null;
  }
  return nodes;
}

function depthOf(node: ImportNode, nodes: Map<string, ImportNode>) {
  let depth = 0;
  let cursor = node.parentKey;
  while (cursor && depth < 100) {
    depth++;
    cursor = nodes.get(cursor)?.parentKey ?? null;
  }
  return depth;
}

/** Markdown → HTML the editor understands; links and images resolved through the import. */
export function renderImportedMarkdown(
  markdown: string,
  resolve: {
    pageLink: (target: string) => { id: string; title: string } | null;
    image: (target: string) => string | null;
  }
) {
  // Obsidian's ![[image.png]] and [[Note|Alias]] become placeholders (private-use
  // characters survive Markdown untouched) that are swapped for HTML at the end.
  const snippets: string[] = [];
  const placeholder = (html: string) => `\uE000${snippets.push(html) - 1}\uE001`;
  const pageChip = (page: { id: string; title: string }) =>
    `<span data-type="wiki-page" data-page-id="${page.id}" data-label="${escapeHtml(page.title)}">${escapeHtml(page.title)}</span>`;

  let source = markdown.replace(/!\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g, (_match, target: string) => {
    const key = resolve.image(target.trim());
    return key ? placeholder(`<img data-key="${escapeHtml(key)}" alt="${escapeHtml(path.posix.basename(target))}">`) : "";
  });
  source = source.replace(/\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]/g, (_match, target: string, alias?: string) => {
    const page = resolve.pageLink(target.trim());
    return page ? placeholder(pageChip(page)) : (alias ?? target).trim();
  });

  const marked = new Marked({
    gfm: true,
    renderer: {
      // Raw HTML in notes shows as text.
      html(token: Tokens.HTML | Tokens.Tag) {
        return escapeHtml(token.text);
      },
      link(this: { parser: { parseInline: (tokens: Tokens.Generic[]) => string } }, token: Tokens.Link) {
        const label = this.parser.parseInline(token.tokens as Tokens.Generic[]);
        const href = token.href.trim();
        if (/^(https?:|mailto:|tel:)/i.test(href)) return `<a href="${escapeHtml(href)}">${label}</a>`;
        // Links to other notes in the export.
        if (!/^[a-z][a-z0-9+.-]*:/i.test(href)) {
          const page = resolve.pageLink(decodePath(href.replace(/#.*$/, "")));
          if (page) return pageChip(page);
        }
        return label;
      },
      image(token: Tokens.Image) {
        const href = token.href.trim();
        if (/^https?:/i.test(href)) return `<img src="${escapeHtml(href)}" alt="${escapeHtml(token.text)}">`;
        const key = resolve.image(decodePath(href));
        return key ? `<img data-key="${escapeHtml(key)}" alt="${escapeHtml(token.text)}">` : escapeHtml(token.text);
      },
    },
  });

  let html = marked.parse(source, { async: false }) as string;
  html = html.replace(/\uE000(\d+)\uE001/g, (_match, index: string) => snippets[Number(index)] ?? "");
  // GFM task lists → the editor's task list markup.
  html = html
    .replace(
      /<li>(\s*<p>)?\s*<input (checked="" )?disabled="" type="checkbox">\s*/g,
      (_m, p: string | undefined, checked: string | undefined) =>
        `<li data-type="taskItem" data-checked="${checked ? "true" : "false"}">${p ?? ""}`
    )
    .replace(/<ul>(\s*<li data-type="taskItem")/g, '<ul data-type="taskList">$1');
  return html;
}

export interface WikiImportInput {
  key?: unknown;
  fileName?: unknown;
  spaceId?: unknown;
  parentId?: unknown;
}

export async function importWikiFiles(ctx: WikiAccessContext, input: WikiImportInput) {
  const key = typeof input.key === "string" ? input.key : "";
  const fileName = typeof input.fileName === "string" ? path.basename(input.fileName) : "";
  if (!key || !keyBelongsToPrefix(key, ["wiki", String(ctx.organizationId)])) {
    throw new WikiError("Upload the file first", 400);
  }
  if (!fileName) throw new WikiError("Missing file name", 400);
  const parentId = typeof input.parentId === "string" && input.parentId ? input.parentId : null;

  let buffer: Buffer;
  try {
    buffer = await getObjectBuffer(key);
  } catch {
    throw new WikiError("The uploaded file couldn't be read", 400);
  }

  try {
    const { markdownFiles, assets } = await readArchive(buffer, fileName);
    if (markdownFiles.length === 0) {
      throw new WikiError("No Markdown files found. From Notion, export as \"Markdown & CSV\".", 400);
    }
    const nodes = buildImportTree(markdownFiles);
    const ordered = [...nodes.values()].sort((a, b) => depthOf(a, nodes) - depthOf(b, nodes));

    // 1. Create every page (parents first), so links can point at them.
    const skipped: string[] = [];
    for (const node of ordered) {
      const parent = node.parentKey ? nodes.get(node.parentKey) : null;
      const create = (under: string | null) =>
        createPage(ctx, { spaceId: input.spaceId, parentId: under ?? undefined, title: node.title });
      try {
        const page = await create(parent?.pageId ?? parentId).catch(async (err) => {
          // Too deep: keep the page, one level up from where it would go.
          if (err instanceof WikiError && err.statusCode === 400 && parent) return create(parentId);
          throw err;
        });
        node.pageId = page.id;
      } catch (err) {
        if (err instanceof WikiError && (err.statusCode === 403 || err.statusCode === 404)) throw err;
        skipped.push(node.title);
      }
    }

    // Lookups for links: by path (with or without extension) and by note name.
    const byPath = new Map<string, ImportNode>();
    const byName = new Map<string, ImportNode>();
    for (const node of nodes.values()) {
      if (!node.pageId) continue;
      byPath.set(node.key.toLowerCase(), node);
      const base = path.posix.basename(node.key);
      byName.set(base.toLowerCase(), node);
      byName.set(cleanName(base).toLowerCase(), node);
    }

    // 2. Copy images into storage (once each).
    const uploaded = new Map<string, string>();
    let imageCount = 0;
    const uploadImage = async (archivePath: string) => {
      if (uploaded.has(archivePath)) return uploaded.get(archivePath)!;
      if (imageCount >= MAX_IMAGES) return null;
      const read = assets.get(archivePath);
      if (!read) return null;
      const body = await read();
      if (body.length > MAX_IMAGE_BYTES) return null;
      imageCount++;
      const contentType = IMAGE_TYPES[path.extname(archivePath).toLowerCase()]!;
      const storageKey = createUploadKey({
        scope: "wiki",
        organizationId: String(ctx.organizationId),
        fileName: path.posix.basename(archivePath),
        contentType,
        size: body.length,
        prefixParts: ["pages"],
      });
      await putObjectBuffer({ key: storageKey, body, contentType });
      uploaded.set(archivePath, storageKey);
      return storageKey;
    };

    // 3. Fill in content.
    for (const node of nodes.values()) {
      if (!node.pageId || !node.markdown?.trim()) continue;
      const imagePaths = new Map<string, string>();
      const resolveImagePath = (target: string) => {
        const joined = path.posix.normalize(path.posix.join(node.dir, target)).replace(/^\.\//, "");
        if (assets.get(joined)) return joined;
        return assets.findByName(path.posix.basename(target));
      };
      // Upload referenced images before rendering (rendering is synchronous).
      const references = [
        ...[...node.markdown.matchAll(/!\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)].map((m) => decodePath(m[1] ?? "")),
        ...[...node.markdown.matchAll(/!\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g)].map((m) => (m[1] ?? "").trim()),
      ].filter((target) => target && !/^https?:/i.test(target));
      for (const target of references) {
        const archivePath = resolveImagePath(target);
        if (!archivePath) continue;
        try {
          const storageKey = await uploadImage(archivePath);
          if (storageKey) imagePaths.set(target, storageKey);
        } catch (err) {
          console.error("Wiki import: failed to copy an image:", err);
        }
      }

      const html = renderImportedMarkdown(node.markdown, {
        image: (target) => imagePaths.get(target) ?? null,
        pageLink: (target) => {
          const withoutExt = target.replace(/\.(md|markdown|txt)$/i, "");
          const relative = path.posix.normalize(path.posix.join(node.dir, withoutExt)).toLowerCase();
          const match =
            byPath.get(relative) ??
            byPath.get(withoutExt.toLowerCase()) ??
            byName.get(path.posix.basename(withoutExt).toLowerCase()) ??
            byName.get(cleanName(path.posix.basename(withoutExt)).toLowerCase());
          return match?.pageId ? { id: match.pageId, title: match.title } : null;
        },
      });
      try {
        await updatePage(ctx, node.pageId, { contentHtml: html, force: true });
      } catch (err) {
        console.error("Wiki import: failed to save a page:", err);
        skipped.push(node.title);
      }
    }

    const created = [...nodes.values()].filter((node) => node.pageId);
    const rootIds = created
      .filter((node) => !node.parentKey || !nodes.get(node.parentKey)?.pageId)
      .map((node) => node.pageId!);
    return { imported: created.length, rootPageIds: rootIds, skipped };
  } finally {
    // The upload was only a carrier for the import.
    await deleteObject(key).catch(() => {});
  }
}
