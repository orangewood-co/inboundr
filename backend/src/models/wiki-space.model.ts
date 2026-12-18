import mongoose, { Schema, type Document, type Types } from "mongoose";

export const WIKI_SPACE_KINDS = ["team", "personal"] as const;
export type WikiSpaceKind = (typeof WIKI_SPACE_KINDS)[number];

/** "org": every organization member gets `orgRole`; "restricted": only listed members. */
export const WIKI_SPACE_VISIBILITIES = ["org", "restricted"] as const;
export type WikiSpaceVisibility = (typeof WIKI_SPACE_VISIBILITIES)[number];

/** Ordered weakest → strongest; see `maxWikiRole`. */
export const WIKI_ROLES = ["viewer", "editor", "admin"] as const;
export type WikiRole = (typeof WIKI_ROLES)[number];

export const WIKI_ORG_ROLES = ["viewer", "editor"] as const;
export type WikiOrgRole = (typeof WIKI_ORG_ROLES)[number];

export type WikiSpaceStatus = "active" | "archived";

export interface IWikiSpaceMember {
  userId: string;
  role: WikiRole;
}

export interface IWikiSpace extends Document {
  organizationId: Types.ObjectId;
  kind: WikiSpaceKind;
  name: string;
  description: string | null;
  icon: string | null;
  /** Personal spaces: the only user who can ever open the space. */
  ownerUserId: string | null;
  visibility: WikiSpaceVisibility;
  orgRole: WikiOrgRole;
  members: IWikiSpaceMember[];
  /** Whether editors may turn on public (no sign-in) links for pages here. */
  allowPublicLinks: boolean;
  status: WikiSpaceStatus;
  createdByUserId: string;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const wikiSpaceMemberSchema = new Schema<IWikiSpaceMember>(
  {
    userId: { type: String, required: true },
    role: { type: String, enum: WIKI_ROLES, required: true },
  },
  { _id: false }
);

const wikiSpaceSchema = new Schema<IWikiSpace>(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    kind: { type: String, enum: WIKI_SPACE_KINDS, required: true },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    description: { type: String, default: null, trim: true, maxlength: 500 },
    icon: { type: String, default: null, trim: true, maxlength: 16 },
    ownerUserId: { type: String, default: null },
    visibility: { type: String, enum: WIKI_SPACE_VISIBILITIES, default: "org" },
    orgRole: { type: String, enum: WIKI_ORG_ROLES, default: "editor" },
    members: { type: [wikiSpaceMemberSchema], default: [] },
    allowPublicLinks: { type: Boolean, default: true },
    status: { type: String, enum: ["active", "archived"], default: "active" },
    createdByUserId: { type: String, required: true },
    archivedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

wikiSpaceSchema.index({ organizationId: 1, status: 1, kind: 1 });
wikiSpaceSchema.index({ organizationId: 1, "members.userId": 1 });
// One personal space per user per organization.
wikiSpaceSchema.index(
  { organizationId: 1, ownerUserId: 1 },
  { unique: true, partialFilterExpression: { kind: "personal" } }
);

export const WikiSpace = mongoose.model<IWikiSpace>("WikiSpace", wikiSpaceSchema);
