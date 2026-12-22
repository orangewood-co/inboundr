import { useCallback, useEffect, useRef, useState } from "react"

import { fetchSigningDocument, SigningApiError } from "@/lib/sign-api"

import { describeError } from "./format"

type PdfPagesModule = typeof import("./pdf-pages")

let loadedModule: PdfPagesModule | null = null
let pendingModule: Promise<PdfPagesModule> | null = null

/**
 * Loads the PDF renderer on demand (it is most of this page's weight). Its
 * worker and data files come from this app's own origin; see pdf-pages.tsx.
 */
export function loadPdfPages(): Promise<PdfPagesModule> {
  if (loadedModule) return Promise.resolve(loadedModule)
  if (!pendingModule) {
    const pending = (async () => {
      const mod = await import("./pdf-pages")
      loadedModule = mod
      return mod
    })()
    pending.catch(() => {
      pendingModule = null
    })
    pendingModule = pending
  }
  return pendingModule
}

export function usePdfPages() {
  const [state, setState] = useState<{ mod: PdfPagesModule | null; failed: boolean }>(() => ({
    mod: loadedModule,
    failed: false,
  }))
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (state.mod) return
    let alive = true
    loadPdfPages().then(
      (mod) => alive && setState({ mod, failed: false }),
      () => alive && setState({ mod: null, failed: true })
    )
    return () => {
      alive = false
    }
  }, [attempt, state.mod])

  const retry = useCallback(() => {
    setState({ mod: null, failed: false })
    setAttempt((value) => value + 1)
  }, [])

  return { mod: state.mod, failed: state.failed, retry }
}

const loadedDocuments = new Map<string, ArrayBuffer>()
const pendingDocuments = new Map<string, Promise<ArrayBuffer>>()

/** Starts (or joins) the download of a document version. Safe to call early. */
export function prefetchSigningDocument(token: string, version: string): Promise<ArrayBuffer> {
  const key = `${token}:${version}`
  const loaded = loadedDocuments.get(key)
  if (loaded) return Promise.resolve(loaded)
  let pending = pendingDocuments.get(key)
  if (!pending) {
    pending = fetchSigningDocument(token).then(
      (bytes) => {
        loadedDocuments.set(key, bytes)
        pendingDocuments.delete(key)
        return bytes
      },
      (error: unknown) => {
        pendingDocuments.delete(key)
        throw error
      }
    )
    pendingDocuments.set(key, pending)
  }
  return pending
}

interface DocumentControls {
  /** Tries a failed download again. */
  retry: () => void
  /** Drops the bytes and downloads them again, for when they would not open. */
  reload: () => void
  /** Changes on every retry or reload, so viewers can start over. */
  generation: number
}

export type DocumentBytes = DocumentControls &
  ({ status: "loading" } | { status: "error"; error: string } | { status: "ready"; bytes: ArrayBuffer })

/**
 * `onWithheld` runs when the server refuses the document (403): it was voided
 * or expired, or it is no longer this signer's turn, and the session says which.
 */
export function useSigningDocument(token: string, version: string, onWithheld?: () => void): DocumentBytes {
  const key = `${token}:${version}`
  const [attempt, setAttempt] = useState(0)
  const requestKey = `${key}#${attempt}`
  const [failure, setFailure] = useState<{ requestKey: string; error: string } | null>(null)
  const [, setLoadedKey] = useState<string | null>(null)
  const onWithheldRef = useRef(onWithheld)

  useEffect(() => {
    onWithheldRef.current = onWithheld
  })

  useEffect(() => {
    if (loadedDocuments.has(key)) return
    let alive = true
    prefetchSigningDocument(token, version).then(
      () => alive && setLoadedKey(requestKey),
      (error: unknown) => {
        if (!alive) return
        setFailure({ requestKey, error: describeError(error, "The document could not be loaded.") })
        if (error instanceof SigningApiError && error.status === 403) onWithheldRef.current?.()
      }
    )
    return () => {
      alive = false
    }
  }, [key, requestKey, token, version])

  const retry = useCallback(() => setAttempt((value) => value + 1), [])
  // Bytes that would not open may not be the PDF at all (a proxy's error page,
  // a cut-off download), so parsing them again can never succeed.
  const reload = useCallback(() => {
    loadedDocuments.delete(key)
    setAttempt((value) => value + 1)
  }, [key])
  const controls = { retry, reload, generation: attempt }

  const bytes = loadedDocuments.get(key)
  if (bytes) return { status: "ready", bytes, ...controls }
  if (failure?.requestKey === requestKey) return { status: "error", error: failure.error, ...controls }
  return { status: "loading", ...controls }
}
