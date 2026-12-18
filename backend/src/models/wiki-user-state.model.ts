import mongoose, { Schema, type Document, type Types } from "mongoose";

/**
 * Per-user wiki bookkeeping: favorites, recently visited pages and live
 * presence. Kept apart from WikiPage so reading or starring a page never
 * touches the page document (and its revision).
 */

export interface IWikiFavorite extends Document {
  organizationId: Types.ObjectId;
  userId: string;
  pageId: Types.ObjectId;
  createdAt: Date;
}

const wikiFavoriteSchema = new Schema<IWikiFavorite>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: "Organization", required: true },
    userId: { type: String, required: true },
    pageId: { type: Schema.Types.ObjectId, ref: "WikiPage", required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

wikiFavoriteSchema.index({ organizationId: 1, userId: 1, pageId: 1 }, { unique: true });
wikiFavoriteSchema.index({ pageId: 1 });

export const WikiFavorite = mongoose.model<IWikiFavorite>("WikiFavorite", wikiFavoriteSchema);

export interface IWikiPageVisit extends Document {
  organizationId: Types.ObjectId;
  userId: string;
  pageId: Types.ObjectId;
  visitedAt: Date;
}

const wikiPageVisitSchema = new Schema<IWikiPageVisit>({
  organizationId: { type: Schema.Types.ObjectId, ref: "Organization", required: true },
  userId: { type: String, required: true },
  pageId: { type: Schema.Types.ObjectId, ref: "WikiPage", required: true },
  visitedAt: { type: Date, required: true },
});

wikiPageVisitSchema.index({ organizationId: 1, userId: 1, pageId: 1 }, { unique: true });
wikiPageVisitSchema.index({ organizationId: 1, userId: 1, visitedAt: -1 });
wikiPageVisitSchema.index({ pageId: 1 });

export const WikiPageVisit = mongoose.model<IWikiPageVisit>("WikiPageVisit", wikiPageVisitSchema);
