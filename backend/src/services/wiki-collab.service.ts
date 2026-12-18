import type { Server as HttpServer } from "node:http";
import { Hocuspocus } from "@hocuspocus/server";
import { fromNodeHeaders } from "better-auth/node";
import { WebSocketServer } from "ws";
import * as Y from "yjs";

import { auth } from "../lib/auth";
import { WikiPage } from "../models/wiki-page.model";
import { WikiPageDoc } from "../models/wiki-page-doc.model";
import { getEmployeeAccessState } from "./employee-access.service";
import { hasEffectiveFeature } from "./entitlement.service";
import { getOrganizationContextForUser } from "./organization.service";
import { canEdit } from "./wiki-access.service";
import { pageIdFromDocumentName, registerWikiCollabInstance } from "./wiki-collab-hub";
import { setYDocFromWikiHtml, yDocToWikiHtml } from "./wiki-doc.service";
import { applyCollabContent, getWikiPageAccess } from "./wiki.service";

/**
 * Real-time co-editing of Wiki pages (Hocuspocus/Yjs), served from the API
 * process on /api/v1/wiki/collab. One process holds every open document, which
 * fits the single-instance deployment; running several API instances would
 * need the Hocuspocus Redis extension.
 */

export const WIKI_COLLAB_PATH = "/api/v1/wiki/collab";

export interface WikiCollabContext {
  userId: string;
  organizationId: string;
  pageId: string;
  canEdit: boolean;
  system?: boolean;
}

/** documentName → the last person who changed it since the last store. */
const pendingAuthors = new Map<string, string>();

async function authenticate(input: {
  documentName: string;
  requestHeaders: Parameters<typeof fromNodeHeaders>[0];
  requestParameters: { get(name: string): string | null };
}): Promise<WikiCollabContext> {
  const pageId = pageIdFromDocumentName(input.documentName);
  if (!pageId) throw new Error("Unknown document");

  const session = await auth.api.getSession({ headers: fromNodeHeaders(input.requestHeaders) });
  if (!session?.user) throw new Error("Unauthorized");

  const { organization, membership } = await getOrganizationContextForUser(
    session.user,
    input.requestParameters.get("organizationId")
  );
  if (organization.status === "suspended") throw new Error("Organization suspended");
  if (!hasEffectiveFeature(organization, "wiki")) throw new Error("Wiki is not available");
  const access = await getEmployeeAccessState({
    organizationId: organization._id,
    organizationMemberId: membership._id,
    role: membership.role,
  });
  if (!access.enabled || (access.restricted && !access.allowedModules.includes("wiki"))) {
    throw new Error("Wiki is not available");
  }

  const { page, role } = await getWikiPageAccess(
    {
      organizationId: organization._id,
      userId: session.user.id,
      isOrgManager: membership.role === "owner" || membership.role === "admin",
    },
    pageId
  );

  return {
    userId: session.user.id,
    organizationId: String(organization._id),
    pageId,
    canEdit: canEdit(role) && page.status === "active",
  };
}

/** Saves the Yjs state and, if someone edited, the page's HTML projection. */
async function persistDocument(documentName: string, document: Y.Doc): Promise<void> {
  const pageId = pageIdFromDocumentName(documentName);
  if (!pageId) return;

  const author = pendingAuthors.get(documentName);
  pendingAuthors.delete(documentName);
  if (author) {
    try {
      await applyCollabContent(pageId, yDocToWikiHtml(document), author);
    } catch (err) {
      // Try again with the next store; the Yjs state below is saved regardless.
      if (!pendingAuthors.has(documentName)) pendingAuthors.set(documentName, author);
      console.error(`Failed to save Wiki page ${pageId} from its live document:`, err);
    }
  }

  const page = await WikiPage.findById(pageId).select("organizationId revision").lean();
  if (!page) return;
  await WikiPageDoc.updateOne(
    { pageId: page._id },
    {
      $set: {
        organizationId: page.organizationId,
        state: Buffer.from(Y.encodeStateAsUpdate(document)),
        revision: page.revision,
      },
    },
    { upsert: true }
  );
}

const hocuspocus = new Hocuspocus({
  name: "inboundr-wiki",
  quiet: true,
  // Persist (and re-index, version, notify) a few seconds after typing pauses,
  // and at least every 20s during long sessions.
  debounce: 4000,
  maxDebounce: 20000,

  async onAuthenticate({ documentName, requestHeaders, requestParameters, connectionConfig }) {
    const context = await authenticate({ documentName, requestHeaders, requestParameters });
    // Viewers (and anyone on a trashed page) follow along read-only.
    if (!context.canEdit) connectionConfig.readOnly = true;
    return context;
  },

  async onLoadDocument({ documentName, document }) {
    const pageId = pageIdFromDocumentName(documentName);
    if (!pageId) throw new Error("Unknown document");
    const [page, stored] = await Promise.all([
      WikiPage.findById(pageId).select("contentHtml revision").lean(),
      WikiPageDoc.findOne({ pageId }).lean(),
    ]);
    if (!page) throw new Error("Page not found");

    if (stored) Y.applyUpdate(document, new Uint8Array(stored.state));
    // First open, or the page changed while nobody had it open (restore,
    // import): bring the document in line with the stored HTML.
    if (!stored || stored.revision !== page.revision) {
      setYDocFromWikiHtml(document, page.contentHtml);
    }
  },

  async onChange({ documentName, context }) {
    const ctx = context as Partial<WikiCollabContext> | undefined;
    if (!ctx?.userId || ctx.system) return;
    pendingAuthors.set(documentName, ctx.userId);
  },

  async onStoreDocument({ documentName, document }) {
    await persistDocument(documentName, document);
  },

  async afterUnloadDocument({ documentName }) {
    pendingAuthors.delete(documentName);
  },
});

registerWikiCollabInstance(hocuspocus, async (documentName) => {
  const document = hocuspocus.documents.get(documentName);
  if (document) await persistDocument(documentName, document);
});

export function attachWikiCollabServer(server: HttpServer): void {
  const wss = new WebSocketServer({ noServer: true });

  server.on("upgrade", (req, socket, head) => {
    const host = req.headers.host ?? "localhost";
    const url = new URL(req.url ?? "", `http://${host}`);
    if (url.pathname !== WIKI_COLLAB_PATH) return;

    wss.handleUpgrade(req, socket, head, (ws) => {
      hocuspocus.handleConnection(ws, req);
    });
  });
}

/** Saves every open document (on shutdown, so nothing typed is lost). */
export async function flushWikiCollabDocuments(): Promise<void> {
  await Promise.all(
    [...hocuspocus.documents.entries()].map(([name, document]) =>
      persistDocument(name, document).catch((err) =>
        console.error(`Failed to save Wiki document ${name} on shutdown:`, err)
      )
    )
  );
}
