import mongoose, { Schema, type Document, type Types } from "mongoose";

export type WikiPageStatus = "active" | "trashed";

export interface IWikiPage extends Document {
  organizationId: Types.ObjectId;
  spaceId: Types.ObjectId;
  /** null = top-level page of its space. */
  parentId: Types.ObjectId | null;
  title: string;
  icon: string | null;
  /** Sanitized HTML; the stored HTML is what every reader renders. */
  contentHtml: string;
  /** Derived server-side from contentHtml for search, previews and embeddings. */
  contentText: string;
  /** Sibling order inside (spaceId, parentId). Sparse integers; gaps are fine. */
  order: number;
  /** Bumped on every content save; clients send it back to detect conflicts. */
  revision: number;
  mentionedUserIds: string[];
  status: WikiPageStatus;
  trashedAt: Date | null;
  trashedByUserId: string | null;
  /**
   * The page whose trashing took this one with it. Restoring that page
   * restores exactly the descendants it trashed, not ones trashed earlier.
   */
  trashedWithPageId: Types.ObjectId | null;
  /** sha256 of title + text; compared with indexedHash to find stale embeddings. */
  contentHash: string | null;
  /** contentHash as of the last successful embedding for Chat. */
  indexedHash: string | null;
  createdByUserId: string;
  updatedByUserId: string;
  /** Last content/title edit (not moves or reorders). */
  lastEditedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const wikiPageSchema = new Schema<IWikiPage>(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    spaceId: { type: Schema.Types.ObjectId, ref: "WikiSpace", required: true },
    parentId: { type: Schema.Types.ObjectId, ref: "WikiPage", default: null },
    title: { type: String, default: "", trim: true, maxlength: 200 },
    icon: { type: String, default: null, trim: true, maxlength: 16 },
    contentHtml: { type: String, default: "" },
    contentText: { type: String, default: "" },
    order: { type: Number, default: 0 },
    revision: { type: Number, default: 0 },
    mentionedUserIds: { type: [String], default: [] },
    status: { type: String, enum: ["active", "trashed"], default: "active" },
    trashedAt: { type: Date, default: null },
    trashedByUserId: { type: String, default: null },
    trashedWithPageId: { type: Schema.Types.ObjectId, default: null },
    contentHash: { type: String, default: null },
    indexedHash: { type: String, default: null },
    createdByUserId: { type: String, required: true },
    updatedByUserId: { type: String, required: true },
    lastEditedAt: { type: Date, default: () => new Date() },
  },
  { timestamps: true }
);

wikiPageSchema.index({ organizationId: 1, spaceId: 1, status: 1, parentId: 1, order: 1 });
wikiPageSchema.index({ organizationId: 1, status: 1, lastEditedAt: -1 });
wikiPageSchema.index({ trashedWithPageId: 1 });

export const WikiPage = mongoose.model<IWikiPage>("WikiPage", wikiPageSchema);
