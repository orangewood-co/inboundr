import mongoose, { Schema, type Document, type Types } from "mongoose";

/**
 * The collaborative (Yjs) state of a Wiki page. The page's `contentHtml` stays
 * the readable projection used for search, Chat, links, history and public
 * pages; this is what live editors sync against.
 */
export interface IWikiPageDoc extends Document {
  organizationId: Types.ObjectId;
  pageId: Types.ObjectId;
  state: Buffer;
  /** The page revision this state was last reconciled with. If the page moved
   * on without it (restored or imported while nobody had it open), the next
   * load rebases the state onto the page's HTML. */
  revision: number;
  createdAt: Date;
  updatedAt: Date;
}

const wikiPageDocSchema = new Schema<IWikiPageDoc>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: "Organization", required: true },
    pageId: { type: Schema.Types.ObjectId, ref: "WikiPage", required: true, unique: true },
    state: { type: Buffer, required: true },
    revision: { type: Number, required: true, default: 0 },
  },
  { timestamps: true }
);

export const WikiPageDoc = mongoose.model<IWikiPageDoc>("WikiPageDoc", wikiPageDocSchema);
