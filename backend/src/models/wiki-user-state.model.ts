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

/**
 * Heartbeat rows for "who else is here". Stored in Mongo (not process memory)
 * so presence stays correct with more than one API instance; the TTL index
 * cleans up rows from closed tabs.
 */
export interface IWikiPresence extends Document {
  organizationId: Types.ObjectId;
  pageId: Types.ObjectId;
  userId: string;
  editing: boolean;
  lastSeenAt: Date;
}

const wikiPresenceSchema = new Schema<IWikiPresence>({
  organizationId: { type: Schema.Types.ObjectId, ref: "Organization", required: true },
  pageId: { type: Schema.Types.ObjectId, ref: "WikiPage", required: true },
  userId: { type: String, required: true },
  editing: { type: Boolean, default: false },
  lastSeenAt: { type: Date, required: true },
});

wikiPresenceSchema.index({ pageId: 1, userId: 1 }, { unique: true });
wikiPresenceSchema.index({ lastSeenAt: 1 }, { expireAfterSeconds: 300 });

export const WikiPresence = mongoose.model<IWikiPresence>("WikiPresence", wikiPresenceSchema);
