import mongoose, { Schema, type Document, type Types } from "mongoose";

/**
 * Things a wiki page can reference. "page" powers backlinks; the record types
 * power the "Mentioned in Wiki" panels on those records' detail pages.
 */
export const WIKI_LINK_TARGET_TYPES = [
  "page",
  "customer",
  "project",
  "employee",
  "product",
] as const;
export type WikiLinkTargetType = (typeof WIKI_LINK_TARGET_TYPES)[number];

/** One row per (source page, target) pair; rebuilt whenever the page is saved. */
export interface IWikiLink extends Document {
  organizationId: Types.ObjectId;
  sourcePageId: Types.ObjectId;
  sourceSpaceId: Types.ObjectId;
  targetType: WikiLinkTargetType;
  targetId: string;
  createdAt: Date;
  updatedAt: Date;
}

const wikiLinkSchema = new Schema<IWikiLink>(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
    },
    sourcePageId: { type: Schema.Types.ObjectId, ref: "WikiPage", required: true },
    sourceSpaceId: { type: Schema.Types.ObjectId, ref: "WikiSpace", required: true },
    targetType: { type: String, enum: WIKI_LINK_TARGET_TYPES, required: true },
    targetId: { type: String, required: true },
  },
  { timestamps: true }
);

wikiLinkSchema.index({ organizationId: 1, targetType: 1, targetId: 1 });
wikiLinkSchema.index({ sourcePageId: 1 });

export const WikiLink = mongoose.model<IWikiLink>("WikiLink", wikiLinkSchema);
