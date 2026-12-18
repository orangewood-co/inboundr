import { useEffect, useRef, useState } from "react"
import { HocuspocusProvider, WebSocketStatus } from "@hocuspocus/provider"

import { API_ORIGIN } from "@/lib/env"
import { getActiveOrganizationId } from "@/lib/organization-context"

/** Distinct, readable caret colors (on light and dark backgrounds). */
const CARET_COLORS = [
  "#2563eb",
  "#db2777",
  "#16a34a",
  "#ea580c",
  "#7c3aed",
  "#0891b2",
  "#ca8a04",
  "#dc2626",
  "#4f46e5",
  "#059669",
]

export function wikiCaretColor(userId: string) {
  let hash = 0
  for (let i = 0; i < userId.length; i++) hash = userId.charCodeAt(i) + ((hash << 5) - hash)
  return CARET_COLORS[Math.abs(hash) % CARET_COLORS.length]
}

function collabUrl() {
  const url = new URL(API_ORIGIN)
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:"
  url.pathname = "/api/v1/wiki/collab"
  url.search = ""
  const organizationId = getActiveOrganizationId()
  if (organizationId) url.searchParams.set("organizationId", organizationId)
  return url.toString()
}

export interface WikiCollabPeer {
  clientId: number
  userId: string
  name: string
  image: string | null
  color: string
  /** Has a caret in the document. */
  editing: boolean
}

/** A save the server made (from anyone's edits, or a title/icon change). */
export interface WikiSavedEvent {
  type: "saved"
  title: string
  icon: string | null
  revision: number
  lastEditedAt: string
  updatedByUserId: string
  contentChanged: boolean
}

export type WikiCollabConnection = "connecting" | "connected" | "offline" | "denied"

export interface WikiCollabState {
  provider: HocuspocusProvider | null
  /** The document has loaded from the server at least once. */
  synced: boolean
  connection: WikiCollabConnection
  /** The server only lets this person follow along. */
  readOnly: boolean
  /** Local changes the server hasn't confirmed yet. */
  unsynced: boolean
  peers: WikiCollabPeer[]
}

const INITIAL: Omit<WikiCollabState, "provider"> = {
  synced: false,
  connection: "connecting",
  readOnly: false,
  unsynced: false,
  peers: [],
}

/** How long a closed page keeps its connection to send edits still in flight. */
const UNSYNCED_GRACE_MS = 15_000

/**
 * Opens the live (Yjs) document of a Wiki page. The connection authenticates
 * with the session cookie, like the rest of the API.
 */
export function useWikiCollab({
  pageId,
  user,
  onSaved,
  onCommentsChanged,
}: {
  pageId: string
  user: { id: string; name: string; image: string | null } | null
  onSaved?: (event: WikiSavedEvent) => void
  onCommentsChanged?: () => void
}): WikiCollabState {
  const [provider, setProvider] = useState<HocuspocusProvider | null>(null)
  const [state, setState] = useState(INITIAL)
  const handlersRef = useRef({ onSaved, onCommentsChanged })
  useEffect(() => {
    handlersRef.current = { onSaved, onCommentsChanged }
  }, [onSaved, onCommentsChanged])

  const userId = user?.id ?? null

  useEffect(() => {
    if (!userId) return
    const instance = new HocuspocusProvider({
      url: collabUrl(),
      name: `wiki-page:${pageId}`,
      // The server reads the session cookie; the token only triggers authentication.
      token: "session",
    })
    const update = (patch: Partial<typeof INITIAL>) => setState((current) => ({ ...current, ...patch }))

    instance.on("status", ({ status }: { status: WebSocketStatus }) => {
      update({
        connection:
          status === WebSocketStatus.Connected
            ? "connected"
            : status === WebSocketStatus.Connecting
              ? "connecting"
              : "offline",
      })
    })
    instance.on("authenticated", ({ scope }: { scope: string }) => update({ readOnly: scope === "readonly" }))
    instance.on("authenticationFailed", () => update({ connection: "denied" }))
    instance.on("synced", ({ state: isSynced }: { state: boolean }) => {
      if (isSynced) update({ synced: true })
    })
    instance.on("unsyncedChanges", ({ number }: { number: number }) => update({ unsynced: number > 0 }))
    instance.on("stateless", ({ payload }: { payload: string }) => {
      try {
        const message = JSON.parse(payload) as { type?: string }
        if (message.type === "saved") handlersRef.current.onSaved?.(message as WikiSavedEvent)
        if (message.type === "comments") handlersRef.current.onCommentsChanged?.()
      } catch {
        // Not ours.
      }
    })

    const awareness = instance.awareness
    const readPeers = () => {
      if (!awareness) return
      const byUser = new Map<string, WikiCollabPeer>()
      awareness.getStates().forEach((value, clientId) => {
        if (clientId === awareness.clientID) return
        const peer = value.user as { id?: string; name?: string; image?: string | null; color?: string } | undefined
        if (!peer?.id || peer.id === userId) return
        const editing = Boolean(value.cursor)
        const existing = byUser.get(peer.id)
        if (existing && (existing.editing || !editing)) return
        byUser.set(peer.id, {
          clientId,
          userId: peer.id,
          name: peer.name ?? "Someone",
          image: peer.image ?? null,
          color: peer.color ?? wikiCaretColor(peer.id),
          editing,
        })
      })
      update({ peers: [...byUser.values()] })
    }
    awareness?.on("change", readPeers)

    // eslint-disable-next-line react-hooks/set-state-in-effect -- the provider is an external resource created here
    setProvider(instance)
    setState(INITIAL)

    return () => {
      awareness?.off("change", readPeers)
      // Leave presence right away, but give unsent edits a moment to reach the server.
      awareness?.setLocalState(null)
      if (!instance.hasUnsyncedChanges) {
        instance.destroy()
        return
      }
      const timer = window.setTimeout(() => instance.destroy(), UNSYNCED_GRACE_MS)
      instance.on("unsyncedChanges", ({ number }: { number: number }) => {
        if (number > 0) return
        window.clearTimeout(timer)
        instance.destroy()
      })
    }
  }, [pageId, userId])

  return { provider, ...state }
}
