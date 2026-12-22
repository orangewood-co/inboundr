import mongoose, { Schema, type Document, type Types } from "mongoose";

export const NDA_EVENT_TYPES = [
  "created",
  "sent",
  "email_failed",
  "viewed",
  "consent_accepted",
  "signed",
  "declined",
  "reminder_sent",
  "link_copied",
  "signer_updated",
  "voided",
  "expired",
  "completed",
  "downloaded",
] as const;
export type NdaEventType = (typeof NDA_EVENT_TYPES)[number];

export type NdaEventActorType = "user" | "signer" | "system";

/**
 * Append-only audit trail for an NDA. Rows are never updated: the certificate
 * of completion is rendered straight from this collection.
 */
export interface INdaEvent extends Document {
  ndaId: Types.ObjectId;
  organizationId: Types.ObjectId;
  type: NdaEventType;
  actorType: NdaEventActorType;
  actorUserId: string | null;
  signerId: string | null;
  actorName: string;
  actorEmail: string;
  ip: string | null;
  userAgent: string | null;
  metadata: Record<string, unknown>;
  createdAt: Date;
}

const ndaEventSchema = new Schema<INdaEvent>(
  {
    ndaId: { type: Schema.Types.ObjectId, ref: "Nda", required: true, index: true },
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    type: { type: String, enum: NDA_EVENT_TYPES, required: true },
    actorType: { type: String, enum: ["user", "signer", "system"], required: true },
    actorUserId: { type: String, default: null },
    signerId: { type: String, default: null },
    actorName: { type: String, default: "", trim: true, maxlength: 200 },
    actorEmail: { type: String, default: "", trim: true, lowercase: true, maxlength: 320 },
    ip: { type: String, default: null, maxlength: 64 },
    userAgent: { type: String, default: null, maxlength: 512 },
    metadata: { type: Schema.Types.Mixed, default: () => ({}) },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

ndaEventSchema.index({ ndaId: 1, createdAt: 1 });

export const NdaEvent = mongoose.model<INdaEvent>("NdaEvent", ndaEventSchema);
