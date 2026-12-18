import type { Hocuspocus } from "@hocuspocus/server";

import { setYDocFromWikiHtml } from "./wiki-doc.service";

/**
 * Lets the rest of the Wiki reach live (open) documents without importing the
 * collaboration server itself: server-side content changes (restores, REST
 * saves, imports) must land in the Yjs document people are editing, or their
 * next sync would quietly undo them.
 */
let instance: Hocuspocus | null = null;
let persist: ((documentName: string) => Promise<void>) | null = null;

const DOCUMENT_PREFIX = "wiki-page:";

export function registerWikiCollabInstance(
  hocuspocus: Hocuspocus,
  persistDocument: (documentName: string) => Promise<void>
): void {
  instance = hocuspocus;
  persist = persistDocument;
}

/**
 * Saves what open documents say right now, before an action that stops them
 * from saving (trashing): otherwise the last few seconds of typing are lost.
 */
export async function flushLiveWikiDocuments(pageIds: string[]): Promise<void> {
  if (!instance || !persist) return;
  const save = persist;
  const names = pageIds.map(wikiDocumentName).filter((name) => instance?.documents.has(name));
  await Promise.all(
    names.map((name) =>
      save(name).catch((err) => console.error(`Failed to save Wiki document ${name}:`, err))
    )
  );
}

export function wikiDocumentName(pageId: string): string {
  return `${DOCUMENT_PREFIX}${pageId}`;
}

export function pageIdFromDocumentName(name: string): string | null {
  if (!name.startsWith(DOCUMENT_PREFIX)) return null;
  const id = name.slice(DOCUMENT_PREFIX.length);
  return /^[a-f\d]{24}$/i.test(id) ? id : null;
}

/** Context of server-made edits; these never count as someone's change. */
export type SystemCollabContext = { system: true; userId: string };

export async function pushHtmlToLiveWikiDocument(pageId: string, html: string, userId: string): Promise<void> {
  const name = wikiDocumentName(pageId);
  if (!instance?.documents.has(name)) return;
  const context: SystemCollabContext = { system: true, userId };
  const connection = await instance.openDirectConnection(name, context);
  try {
    await connection.transact((doc) => setYDocFromWikiHtml(doc, html));
  } finally {
    await connection.disconnect();
  }
}

/**
 * Tells open editors a save landed: title/icon live outside the document, and
 * the revision/editor feed "Edited ... by" and cache refreshes.
 */
export function broadcastWikiPageSaved(
  pageId: string,
  page: {
    title: string;
    icon: string | null;
    revision: number;
    lastEditedAt: string;
    updatedByUserId: string;
    contentChanged: boolean;
  }
): void {
  const document = instance?.documents.get(wikiDocumentName(pageId));
  document?.broadcastStateless(JSON.stringify({ type: "saved", ...page }));
}

/** Tells open editors a comment thread changed, so they refresh their list. */
export function broadcastWikiCommentsChanged(pageId: string, threadId: string): void {
  const document = instance?.documents.get(wikiDocumentName(pageId));
  document?.broadcastStateless(JSON.stringify({ type: "comments", threadId }));
}

/**
 * Drops live connections so clients reconnect and are re-authorized (after
 * trashing, moving or access changes). Editors keep their unsynced changes
 * locally and resend them if they're still allowed to edit.
 */
export function closeWikiCollabConnections(pageIds: string[]): void {
  if (!instance) return;
  for (const pageId of pageIds) {
    const name = wikiDocumentName(pageId);
    if (instance.documents.has(name)) instance.closeConnections(name);
  }
}

/** Page ids of documents currently open. */
export function openWikiDocumentPageIds(): string[] {
  if (!instance) return [];
  return [...instance.documents.keys()]
    .map((name) => pageIdFromDocumentName(name))
    .filter((id): id is string => Boolean(id));
}
