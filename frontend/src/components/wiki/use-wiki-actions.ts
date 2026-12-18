import { useCallback } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import { toast } from "sonner"

import {
  createWikiPage,
  duplicateWikiPage,
  moveWikiPage,
  setWikiFavorite,
  trashWikiPage,
  wikiKeys,
  type WikiNavigation,
} from "@/lib/wiki"

function errorMessage(err: unknown, fallback: string) {
  return err instanceof Error ? err.message : fallback
}

/**
 * Page operations shared by the sidebar tree, the page header and the home
 * page. Each one keeps the navigation cache in sync and reports failures.
 */
export function useWikiActions() {
  const queryClient = useQueryClient()
  const navigate = useNavigate()

  const refreshNavigation = useCallback(
    () => queryClient.invalidateQueries({ queryKey: wikiKeys.navigation }),
    [queryClient]
  )

  const openPage = useCallback(
    (pageId: string) => void navigate({ to: "/wiki/$pageId", params: { pageId } }),
    [navigate]
  )

  const createPage = useCallback(
    async (input: {
      spaceId: string
      parentId?: string | null
      title?: string
      templateId?: string
      open?: boolean
    }) => {
      try {
        const { page } = await createWikiPage({
          spaceId: input.spaceId,
          parentId: input.parentId ?? null,
          title: input.title,
          templateId: input.templateId,
        })
        await refreshNavigation()
        if (input.parentId) {
          void queryClient.invalidateQueries({ queryKey: wikiKeys.page(input.parentId) })
        }
        if (input.open !== false) openPage(page.id)
        return page
      } catch (err) {
        toast.error(errorMessage(err, "Failed to create the page"))
        throw err
      }
    },
    [openPage, queryClient, refreshNavigation]
  )

  const duplicatePage = useCallback(
    async (pageId: string) => {
      try {
        const { page } = await duplicateWikiPage(pageId)
        await refreshNavigation()
        toast.success("Page duplicated")
        openPage(page.id)
      } catch (err) {
        toast.error(errorMessage(err, "Failed to duplicate the page"))
      }
    },
    [openPage, refreshNavigation]
  )

  const trashPage = useCallback(
    async (pageId: string, options: { currentPageId?: string | null } = {}) => {
      const navigation = queryClient.getQueryData<WikiNavigation>(wikiKeys.navigation)
      const page = navigation?.pages.find((entry) => entry.id === pageId)
      try {
        await trashWikiPage(pageId)
        await Promise.all([
          refreshNavigation(),
          queryClient.invalidateQueries({ queryKey: wikiKeys.trash }),
        ])
        toast.success("Moved to trash")

        // If the open page (or one of its ancestors) was trashed, step out of it.
        const current = options.currentPageId
        if (current && navigation) {
          let cursor: string | null = current
          const byId = new Map(navigation.pages.map((entry) => [entry.id, entry]))
          while (cursor) {
            if (cursor === pageId) {
              if (page?.parentId) openPage(page.parentId)
              else void navigate({ to: "/wiki" })
              break
            }
            cursor = byId.get(cursor)?.parentId ?? null
          }
        }
      } catch (err) {
        toast.error(errorMessage(err, "Failed to move the page to the trash"))
      }
    },
    [navigate, openPage, queryClient, refreshNavigation]
  )

  const movePage = useCallback(
    async (pageId: string, target: { spaceId: string; parentId: string | null; index?: number }) => {
      try {
        await moveWikiPage(pageId, target)
        await refreshNavigation()
        void queryClient.invalidateQueries({ queryKey: wikiKeys.page(pageId) })
      } catch (err) {
        toast.error(errorMessage(err, "Failed to move the page"))
        await refreshNavigation()
      }
    },
    [queryClient, refreshNavigation]
  )

  const toggleFavorite = useCallback(
    async (pageId: string, favorite: boolean) => {
      // Optimistic: the star should react immediately.
      queryClient.setQueryData<WikiNavigation>(wikiKeys.navigation, (current) =>
        current
          ? {
              ...current,
              favoritePageIds: favorite
                ? [...new Set([...current.favoritePageIds, pageId])]
                : current.favoritePageIds.filter((id) => id !== pageId),
            }
          : current
      )
      try {
        await setWikiFavorite(pageId, favorite)
      } catch (err) {
        toast.error(errorMessage(err, "Failed to update favorites"))
      } finally {
        void refreshNavigation()
      }
    },
    [queryClient, refreshNavigation]
  )

  return { openPage, createPage, duplicatePage, trashPage, movePage, toggleFavorite, refreshNavigation }
}
