import mongoose, { Schema, type Document, type Types } from "mongoose";

export type WikiPageStatus = "active" | "trashed";

/** What a page share grants (space admins keep administering the space). */
export const WIKI_SHARE_ROLES = ["viewer", "editor"] as const;
export type WikiShareRole = (typeof WIKI_SHARE_ROLES)[number];

export interface IWikiPageShare {
  userId: string;
  role: WikiShareRole;
  sharedByUserId: string;
  sharedAt: Date;
}

/** "This page is current": who keeps it up to date, and until when it's trusted. */
export interface IWikiPageVerification {
  ownerUserId: string | null;
  verifiedAt: Date | null;
  verifiedByUserId: string | null;
  /** Days a verification lasts; null = until someone removes it. */
  intervalDays: number | null;
  expiresAt: Date | null;
  /** When the owner was last told it expired (so they're told once per expiry). */
  expiryNotifiedAt: Date | null;
}

export interface IWikiPublicShare {
  enabled: boolean;
  /** Unguessable; resetting it revokes every copy of the old link. */
  token: string | null;
  enabledByUserId: string | null;
  enabledAt: Date | null;
}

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
  /**
   * People given access to this page (and its sub-pages) beyond what its
   * space grants. Effective access is the stronger of the two.
   */
  shares: IWikiPageShare[];
  /** Read-only link that works without signing in. Off unless an editor turns it on. */
  publicShare: IWikiPublicShare;
  /** Null until someone verifies the page. */
  verification: IWikiPageVerification | null;
  createdByUserId: string;
  updatedByUserId: string;
  /** Last content/title edit (not moves or reorders). */
  lastEditedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const wikiPageShareSchema = new Schema<IWikiPageShare>(
  {
    userId: { type: String, required: true },
    role: { type: String, enum: WIKI_SHARE_ROLES, required: true },
    sharedByUserId: { type: String, required: true },
    sharedAt: { type: Date, required: true },
  },
  { _id: false }
);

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
    shares: { type: [wikiPageShareSchema], default: [] },
    verification: {
      type: new Schema<IWikiPageVerification>(
        {
          ownerUserId: { type: String, default: null },
          verifiedAt: { type: Date, default: null },
          verifiedByUserId: { type: String, default: null },
          intervalDays: { type: Number, default: null },
          expiresAt: { type: Date, default: null },
          expiryNotifiedAt: { type: Date, default: null },
        },
        { _id: false }
      ),
      default: null,
    },
    publicShare: {
      enabled: { type: Boolean, default: false },
      token: { type: String, default: null },
      enabledByUserId: { type: String, default: null },
      enabledAt: { type: Date, default: null },
    },
    createdByUserId: { type: String, required: true },
    updatedByUserId: { type: String, required: true },
    lastEditedAt: { type: Date, default: () => new Date() },
  },
  { timestamps: true }
);

wikiPageSchema.index({ organizationId: 1, spaceId: 1, status: 1, parentId: 1, order: 1 });
wikiPageSchema.index({ organizationId: 1, status: 1, lastEditedAt: -1 });
wikiPageSchema.index({ trashedWithPageId: 1 });
wikiPageSchema.index({ organizationId: 1, "shares.userId": 1 });
wikiPageSchema.index({ "verification.expiresAt": 1 }, { sparse: true });
wikiPageSchema.index(
  { "publicShare.token": 1 },
  { unique: true, partialFilterExpression: { "publicShare.token": { $type: "string" } } }
);

export const WikiPage = mongoose.model<IWikiPage>("WikiPage", wikiPageSchema);
