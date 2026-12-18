import { tool } from "ai";
import { z } from "zod";

import type { AuthenticatedRequest, OrganizationRequest } from "../middleware/auth.middleware";
import { getEmployeeAccessState } from "../services/employee-access.service";
import { hasEffectiveFeature } from "../services/entitlement.service";
import { readableWikiScope } from "../services/wiki-access.service";
import { searchWikiKnowledge } from "../services/wiki-index.service";

type WikiToolContext = {
  user: AuthenticatedRequest["user"];
  organization: OrganizationRequest["organization"];
  organizationMembership: OrganizationRequest["organizationMembership"];
};

const MAX_SNIPPET_CHARS = 1500;

async function canUseWiki(context: WikiToolContext): Promise<boolean> {
  if (!hasEffectiveFeature(context.organization, "wiki")) return false;
  const access = await getEmployeeAccessState({
    organizationId: context.organization._id,
    organizationMemberId: context.organizationMembership?._id ?? null,
    role: context.organizationMembership.role,
  });
  return access.enabled && (!access.restricted || access.allowedModules.includes("wiki"));
}

export function createWikiTools(context: WikiToolContext) {
  return {
    searchWiki: tool({
      description:
        "Search the organization's Wiki pages (team docs, SOPs, meeting notes, account plans and the user's private notes). Only returns pages the user can open. Use it for questions about internal processes, policies, decisions or anything the team may have written down. Always cite the page titles in your answer.",
      inputSchema: z.object({
        query: z
          .string()
          .min(1)
          .describe("A natural-language search query describing the information you need."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(8)
          .optional()
          .default(5)
          .describe("Maximum number of page snippets to return."),
      }),
      execute: async ({ query, limit }) => {
        if (!(await canUseWiki(context))) {
          return { query, matchCount: 0, matches: [], unavailable: true };
        }

        const scope = await readableWikiScope({
          organizationId: context.organization._id,
          userId: context.user.id,
          isOrgManager:
            context.organizationMembership.role === "owner" ||
            context.organizationMembership.role === "admin",
        });
        const matches = await searchWikiKnowledge({
          organizationId: context.organization._id.toString(),
          spaceIds: scope.spaces.strings,
          pageIds: scope.shared.strings,
          query,
          limit,
        });

        return {
          query,
          matchCount: matches.length,
          matches: matches.map((match) => ({
            pageId: match.pageId,
            title: match.title,
            url: `/wiki/${match.pageId}`,
            score: Number(match.score.toFixed(4)),
            snippet: match.content.slice(0, MAX_SNIPPET_CHARS),
          })),
        };
      },
    }),
  };
}
