import mongoose, { Schema, type Document, type Types } from "mongoose";

export type WikiPageVersionReason = "edit" | "restore";

/**
 * Point-in-time snapshot of a page. Consecutive saves by the same author are
 * coalesced into one version (see wiki.service `recordVersion`), so history
 * reads as editing sessions instead of one entry per autosave.
 */
export interface IWikiPageVersion extends Document {
  organizationId: Types.ObjectId;
  pageId: Types.ObjectId;
  title: string;
  icon: string | null;
  contentHtml: string;
  revision: number;
  reason: WikiPageVersionReason;
  authorUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

const wikiPageVersionSchema = new Schema<IWikiPageVersion>(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
    },
    pageId: { type: Schema.Types.ObjectId, ref: "WikiPage", required: true },
    title: { type: String, default: "" },
    icon: { type: String, default: null },
    contentHtml: { type: String, default: "" },
    revision: { type: Number, required: true },
    reason: { type: String, enum: ["edit", "restore"], default: "edit" },
    authorUserId: { type: String, required: true },
  },
  { timestamps: true }
);

wikiPageVersionSchema.index({ pageId: 1, updatedAt: -1 });

export const WikiPageVersion = mongoose.model<IWikiPageVersion>(
  "WikiPageVersion",
  wikiPageVersionSchema
);
