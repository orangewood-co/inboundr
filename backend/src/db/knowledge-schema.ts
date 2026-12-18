import { getPostgresPool } from "./postgres";

export const KNOWLEDGE_EMBEDDING_DIMENSIONS = 1536;

let schemaReady: Promise<void> | null = null;

/**
 * Idempotently provisions the pgvector extension, the chunk table, and the
 * indexes used for org-scoped cosine retrieval. Safe to call repeatedly; the
 * underlying work only runs once per process.
 */
export function ensureKnowledgeSchema(): Promise<void> {
  if (!schemaReady) {
    schemaReady = provisionSchema().catch((err) => {
      schemaReady = null;
      throw err;
    });
  }
  return schemaReady;
}

async function provisionSchema(): Promise<void> {
  const client = await getPostgresPool().connect();
  try {
    await client.query("CREATE EXTENSION IF NOT EXISTS vector");
    await client.query(`
      CREATE TABLE IF NOT EXISTS drive_document_chunks (
        id BIGSERIAL PRIMARY KEY,
        organization_id TEXT NOT NULL,
        node_id TEXT NOT NULL,
        folder_id TEXT,
        file_name TEXT NOT NULL,
        chunk_index INTEGER NOT NULL,
        content TEXT NOT NULL,
        embedding vector(${KNOWLEDGE_EMBEDDING_DIMENSIONS}) NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS drive_document_chunks_org_node_idx
        ON drive_document_chunks (organization_id, node_id)
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS drive_document_chunks_embedding_idx
        ON drive_document_chunks
        USING hnsw (embedding vector_cosine_ops)
    `);

    // Wiki pages: retrieval is filtered by space so Chat only ever quotes
    // pages the asking user can open.
    await client.query(`
      CREATE TABLE IF NOT EXISTS wiki_page_chunks (
        id BIGSERIAL PRIMARY KEY,
        organization_id TEXT NOT NULL,
        space_id TEXT NOT NULL,
        page_id TEXT NOT NULL,
        page_title TEXT NOT NULL,
        chunk_index INTEGER NOT NULL,
        content TEXT NOT NULL,
        embedding vector(${KNOWLEDGE_EMBEDDING_DIMENSIONS}) NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS wiki_page_chunks_org_space_idx
        ON wiki_page_chunks (organization_id, space_id)
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS wiki_page_chunks_page_idx
        ON wiki_page_chunks (page_id)
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS wiki_page_chunks_embedding_idx
        ON wiki_page_chunks
        USING hnsw (embedding vector_cosine_ops)
    `);
  } finally {
    client.release();
  }
}
