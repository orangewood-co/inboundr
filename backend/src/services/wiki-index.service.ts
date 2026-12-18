import crypto from "node:crypto";
import { Types } from "mongoose";

import { ensureKnowledgeSchema } from "../db/knowledge-schema";
import { getPostgresPool } from "../db/postgres";
import { WikiPage } from "../models/wiki-page.model";
import { WikiSpace } from "../models/wiki-space.model";
import { chunkText } from "./drive-knowledge.service";
import { embedQuery, embedTexts, toVectorLiteral } from "./embedding.service";

/**
 * Embeds wiki pages for Chat retrieval.
 *
 * Autosave writes a page every couple of seconds while someone types, so
 * indexing is debounced per page (INDEX_DELAY_MS after the last save). Pages
 * whose debounce timer was lost (restart, crash) are picked up by a sweeper
 * that compares `contentHash` with `indexedHash`.
 */

const INDEX_DELAY_MS = 45_000;
const SWEEP_INTERVAL_MS = 5 * 60_000;
const SWEEP_BATCH = 25;
const INSERT_BATCH_ROWS = 100;

const pendingTimers = new Map<string, ReturnType<typeof setTimeout>>();
let sweeper: ReturnType<typeof setInterval> | null = null;

function embeddingsAvailable(): boolean {
  return Boolean(process.env.OPENAI_API_KEY);
}

export function computeWikiContentHash(title: string, contentText: string): string {
  return crypto.createHash("sha256").update(`${title}\n\n${contentText}`).digest("hex");
}

export function scheduleWikiPageIndex(pageId: Types.ObjectId | string): void {
  if (!embeddingsAvailable()) return;
  const key = String(pageId);
  const existing = pendingTimers.get(key);
  if (existing) clearTimeout(existing);
  pendingTimers.set(
    key,
    setTimeout(() => {
      pendingTimers.delete(key);
      indexWikiPage(key).catch((err) => console.error(`Failed to index wiki page ${key}:`, err));
    }, INDEX_DELAY_MS)
  );
}

async function replaceChunks(input: {
  organizationId: string;
  spaceId: string;
  pageId: string;
  title: string;
  chunks: string[];
  embeddings: number[][];
}): Promise<void> {
  const client = await getPostgresPool().connect();
  try {
    await client.query("BEGIN");
    await client.query("DELETE FROM wiki_page_chunks WHERE page_id = $1", [input.pageId]);

    for (let offset = 0; offset < input.chunks.length; offset += INSERT_BATCH_ROWS) {
      const batch = input.chunks.slice(offset, offset + INSERT_BATCH_ROWS);
      const values: string[] = [];
      const params: unknown[] = [];
      batch.forEach((chunk, i) => {
        const base = i * 7;
        values.push(
          `($${base + 1},$${base + 2},$${base + 3},$${base + 4},$${base + 5},$${base + 6},$${base + 7}::vector)`
        );
        params.push(
          input.organizationId,
          input.spaceId,
          input.pageId,
          input.title,
          offset + i,
          chunk,
          toVectorLiteral(input.embeddings[offset + i]!)
        );
      });
      await client.query(
        `INSERT INTO wiki_page_chunks
           (organization_id, space_id, page_id, page_title, chunk_index, content, embedding)
         VALUES ${values.join(",")}`,
        params
      );
    }

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function indexWikiPage(pageId: string): Promise<void> {
  if (!embeddingsAvailable()) return;
  const page = await WikiPage.findById(pageId)
    .select("organizationId spaceId title contentText contentHash indexedHash status")
    .lean();
  if (!page) {
    await removeWikiPagesFromIndex([pageId]);
    return;
  }
  if (page.status !== "active") {
    await removeWikiPagesFromIndex([pageId]);
    return;
  }
  const space = await WikiSpace.findById(page.spaceId).select("status").lean();
  if (!space || space.status !== "active") {
    // Archived spaces stay out of Chat.
    await removeWikiPagesFromIndex([pageId]);
    return;
  }

  const contentHash = page.contentHash ?? computeWikiContentHash(page.title, page.contentText);
  if (page.indexedHash === contentHash) return;

  await ensureKnowledgeSchema();
  const title = page.title || "Untitled";
  const chunks = chunkText(page.contentText);

  if (chunks.length === 0) {
    await getPostgresPool().query("DELETE FROM wiki_page_chunks WHERE page_id = $1", [pageId]);
  } else {
    // The title rides along with every chunk so a snippet deep in a long
    // page still matches questions phrased around the page's topic.
    const embeddings = await embedTexts(chunks.map((chunk) => `${title}\n\n${chunk}`));

    // Embedding takes a while: the page may have been moved or trashed since.
    // Write the chunks under its current space, or not at all.
    const latest = await WikiPage.findById(pageId).select("spaceId status").lean();
    if (!latest || latest.status !== "active") {
      await removeWikiPagesFromIndex([pageId]);
      return;
    }
    await replaceChunks({
      organizationId: String(page.organizationId),
      spaceId: String(latest.spaceId),
      pageId,
      title,
      chunks,
      embeddings,
    });
  }

  // Only mark indexed if nobody saved in the meantime.
  await WikiPage.updateOne({ _id: page._id, contentHash: page.contentHash }, { indexedHash: contentHash });
}

export async function removeWikiPagesFromIndex(pageIds: string[]): Promise<void> {
  if (pageIds.length === 0) return;
  for (const id of pageIds) {
    const timer = pendingTimers.get(id);
    if (timer) clearTimeout(timer);
    pendingTimers.delete(id);
  }
  try {
    await ensureKnowledgeSchema();
    await getPostgresPool().query("DELETE FROM wiki_page_chunks WHERE page_id = ANY($1::text[])", [
      pageIds,
    ]);
  } catch (err) {
    console.error("Failed to remove wiki pages from the chat index:", err);
  }
}

/** Keeps retrieval filtering correct after pages move between spaces. */
export async function updateIndexedWikiPagesSpace(pageIds: string[], spaceId: string): Promise<void> {
  if (pageIds.length === 0) return;
  try {
    await ensureKnowledgeSchema();
    await getPostgresPool().query(
      "UPDATE wiki_page_chunks SET space_id = $1 WHERE page_id = ANY($2::text[])",
      [spaceId, pageIds]
    );
  } catch (err) {
    console.error("Failed to update the space of indexed wiki pages:", err);
  }
}

async function sweepStalePages(): Promise<void> {
  const settledBefore = new Date(Date.now() - INDEX_DELAY_MS);
  const stale = await WikiPage.find({
    status: "active",
    lastEditedAt: { $lt: settledBefore },
    contentHash: { $ne: null },
    $expr: { $ne: ["$contentHash", "$indexedHash"] },
  })
    .select("_id")
    .limit(SWEEP_BATCH)
    .lean();

  for (const page of stale) {
    const id = String(page._id);
    if (pendingTimers.has(id)) continue;
    try {
      await indexWikiPage(id);
    } catch (err) {
      console.error(`Failed to index wiki page ${id}:`, err);
    }
  }
}

export function startWikiIndexSweeper(): void {
  if (sweeper || !embeddingsAvailable()) return;
  sweeper = setInterval(() => {
    sweepStalePages().catch((err) => console.error("Wiki index sweep failed:", err));
  }, SWEEP_INTERVAL_MS);
}

export function stopWikiIndexSweeper(): void {
  if (sweeper) clearInterval(sweeper);
  sweeper = null;
}

export type WikiKnowledgeMatch = {
  pageId: string;
  spaceId: string;
  title: string;
  content: string;
  score: number;
};

export async function searchWikiKnowledge(input: {
  organizationId: string;
  spaceIds: string[];
  /** Pages shared with the user outside those spaces. */
  pageIds?: string[];
  query: string;
  limit?: number;
}): Promise<WikiKnowledgeMatch[]> {
  const sharedPageIds = input.pageIds ?? [];
  if (input.spaceIds.length === 0 && sharedPageIds.length === 0) return [];
  await ensureKnowledgeSchema();

  const limit = Math.min(Math.max(input.limit ?? 5, 1), 8);
  const literal = toVectorLiteral(await embedQuery(input.query));
  const rows = await queryNearestChunks({
    literal,
    organizationId: input.organizationId,
    spaceIds: input.spaceIds,
    pageIds: sharedPageIds,
    // Over-fetch: some rows may be dropped by the access re-check below.
    limit: limit * 3,
  });

  // The index can lag behind moves and trashing (and Postgres writes can fail
  // independently of Mongo), so Mongo stays the source of truth for access.
  const allowedSpaces = new Set(input.spaceIds);
  const allowedPages = new Set(sharedPageIds);
  const pageIds = [...new Set(rows.map((row) => row.page_id))].filter((id) => Types.ObjectId.isValid(id));
  const livePages = await WikiPage.find({
    _id: { $in: pageIds },
    organizationId: input.organizationId,
    status: "active",
  })
    .select("spaceId title")
    .lean();
  const liveById = new Map(
    livePages
      .filter((page) => allowedSpaces.has(String(page.spaceId)) || allowedPages.has(String(page._id)))
      .map((page) => [String(page._id), page])
  );

  return rows
    .filter((row) => liveById.has(row.page_id))
    .slice(0, limit)
    .map((row) => ({
      pageId: row.page_id,
      spaceId: String(liveById.get(row.page_id)!.spaceId),
      title: liveById.get(row.page_id)!.title || row.page_title,
      content: row.content,
      score: Number(row.score),
    }));
}

type ChunkRow = { page_id: string; space_id: string; page_title: string; content: string; score: string };

/**
 * Nearest chunks within the given spaces. HNSW applies the WHERE filter after
 * the graph search, so on a table shared by many orgs a small org could get few
 * or no rows. Widen the candidate list, and use pgvector 0.8+ iterative scans
 * when available.
 */
async function queryNearestChunks(input: {
  literal: string;
  organizationId: string;
  spaceIds: string[];
  pageIds: string[];
  limit: number;
}): Promise<ChunkRow[]> {
  const client = await getPostgresPool().connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL hnsw.ef_search = 200");
    await client.query("SAVEPOINT iterative_scan");
    try {
      await client.query("SET LOCAL hnsw.iterative_scan = relaxed_order");
    } catch {
      // pgvector < 0.8: keep the wider ef_search only.
      await client.query("ROLLBACK TO SAVEPOINT iterative_scan");
    }
    const result = await client.query<ChunkRow>(
      `SELECT page_id, space_id, page_title, content, 1 - (embedding <=> $1::vector) AS score
         FROM wiki_page_chunks
        WHERE organization_id = $2
          AND (space_id = ANY($3::text[]) OR page_id = ANY($5::text[]))
        ORDER BY embedding <=> $1::vector
        LIMIT $4`,
      [input.literal, input.organizationId, input.spaceIds, input.limit, input.pageIds]
    );
    await client.query("COMMIT");
    return result.rows;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
