import mongoose, { Schema, type Document, type Types } from "mongoose";

export type NdaTemplateKind = "mutual" | "one_way";

export interface INdaTemplateClause {
  heading: string;
  body: string;
}

/**
 * Structured agreement text. Strings may contain `{{placeholders}}` that are
 * substituted with the NDA's template data when the PDF is generated; see
 * NDA_TEMPLATE_PLACEHOLDERS in services/nda-templates.ts.
 */
export interface INdaTemplateContent {
  title: string;
  preamble: string;
  clauses: INdaTemplateClause[];
  closing: string;
}

/** An organization's own reusable NDA wording. Built-in templates live in code. */
export interface INdaTemplate extends Document {
  organizationId: Types.ObjectId;
  name: string;
  description: string;
  kind: NdaTemplateKind;
  content: INdaTemplateContent;
  createdByUserId: string;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const clauseSchema = new Schema<INdaTemplateClause>(
  {
    heading: { type: String, default: "", trim: true, maxlength: 200 },
    body: { type: String, required: true, trim: true, maxlength: 8000 },
  },
  { _id: false }
);

const contentSchema = new Schema<INdaTemplateContent>(
  {
    title: { type: String, required: true, trim: true, maxlength: 200 },
    preamble: { type: String, default: "", trim: true, maxlength: 8000 },
    clauses: { type: [clauseSchema], default: [] },
    closing: { type: String, default: "", trim: true, maxlength: 4000 },
  },
  { _id: false }
);

const ndaTemplateSchema = new Schema<INdaTemplate>(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    description: { type: String, default: "", trim: true, maxlength: 500 },
    kind: { type: String, enum: ["mutual", "one_way"], required: true },
    content: { type: contentSchema, required: true },
    createdByUserId: { type: String, required: true },
    archivedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

ndaTemplateSchema.index({ organizationId: 1, archivedAt: 1, updatedAt: -1 });

export const NdaTemplate = mongoose.model<INdaTemplate>("NdaTemplate", ndaTemplateSchema);
