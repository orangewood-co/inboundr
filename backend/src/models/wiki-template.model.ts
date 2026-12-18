import mongoose, { Schema, type Document, type Types } from "mongoose";

/** Organization-defined page templates ("Save as template"). Built-ins live in code. */
export interface IWikiTemplate extends Document {
  organizationId: Types.ObjectId;
  name: string;
  description: string | null;
  icon: string | null;
  contentHtml: string;
  createdByUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

const wikiTemplateSchema = new Schema<IWikiTemplate>(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    description: { type: String, default: null, trim: true, maxlength: 240 },
    icon: { type: String, default: null, trim: true, maxlength: 16 },
    contentHtml: { type: String, default: "" },
    createdByUserId: { type: String, required: true },
  },
  { timestamps: true }
);

export const WikiTemplate = mongoose.model<IWikiTemplate>("WikiTemplate", wikiTemplateSchema);
