import mongoose, { Schema, type Document, type Types } from "mongoose";

export interface IWikiCommentAttachment {
  key: string;
  name: string;
  contentType: string;
  size: number;
}

export interface IWikiComment {
  _id: Types.ObjectId;
  authorUserId: string;
  bodyHtml: string;
  bodyText: string;
  attachments: IWikiCommentAttachment[];
  mentionedUserIds: string[];
  createdAt: Date;
  editedAt: Date | null;
}

/**
 * A discussion anchored to a range of a Wiki page. The anchor lives in the
 * document itself, as a `comment` mark carrying this thread's id, so it moves
 * with the text as people edit.
 */
export interface IWikiCommentThread extends Document {
  organizationId: Types.ObjectId;
  pageId: Types.ObjectId;
  /** The text that was selected when the thread started (shown if it's later deleted). */
  quote: string;
  resolved: boolean;
  resolvedAt: Date | null;
  resolvedByUserId: string | null;
  createdByUserId: string;
  comments: IWikiComment[];
  lastActivityAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const attachmentSchema = new Schema<IWikiCommentAttachment>(
  {
    key: { type: String, required: true },
    name: { type: String, required: true },
    contentType: { type: String, required: true },
    size: { type: Number, required: true },
  },
  { _id: false }
);

const commentSchema = new Schema<IWikiComment>({
  authorUserId: { type: String, required: true },
  bodyHtml: { type: String, required: true },
  bodyText: { type: String, default: "" },
  attachments: { type: [attachmentSchema], default: [] },
  mentionedUserIds: { type: [String], default: [] },
  createdAt: { type: Date, required: true },
  editedAt: { type: Date, default: null },
});

const wikiCommentThreadSchema = new Schema<IWikiCommentThread>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: "Organization", required: true },
    pageId: { type: Schema.Types.ObjectId, ref: "WikiPage", required: true },
    quote: { type: String, default: "" },
    resolved: { type: Boolean, default: false },
    resolvedAt: { type: Date, default: null },
    resolvedByUserId: { type: String, default: null },
    createdByUserId: { type: String, required: true },
    comments: { type: [commentSchema], default: [] },
    lastActivityAt: { type: Date, required: true },
  },
  { timestamps: true }
);

wikiCommentThreadSchema.index({ pageId: 1, createdAt: 1 });
wikiCommentThreadSchema.index({ organizationId: 1 });

export const WikiCommentThread = mongoose.model<IWikiCommentThread>(
  "WikiCommentThread",
  wikiCommentThreadSchema
);
