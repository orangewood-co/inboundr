import { useCallback, useEffect, useState } from "react"

import { fetchSigningDocument } from "@/lib/sign-api"

import { describeError } from "./format"

type PdfPagesModule = typeof import("./pdf-pages")

let loadedModule: PdfPagesModule | null = null
let pendingModule: Promise<PdfPagesModule> | null = null

/**
 * Loads the PDF renderer on demand (it is most of this page's weight).
 *
 * pdfjs-dist is only a transitive dependency of react-pdf, and Bun's isolated
 * installs keep it out of reach of this package, so Vite cannot resolve
 * "pdfjs-dist/build/pdf.worker.min.mjs" for a separate worker file. react-pdf's
 * worker entry is resolvable and registers the parser on globalThis.pdfjsWorker,
 * which pdf.js then runs on the main thread. Nothing is loaded from a CDN.
 */
export function loadPdfPages(): Promise<PdfPagesModule> {
  if (loadedModule) return Promise.resolve(loadedModule)
  if (!pendingModule) {
    const pending = (async () => {
      await import("react-pdf/dist/pdf.worker.entry.js")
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

export type DocumentBytes =
  | { status: "loading"; retry: () => void }
  | { status: "error"; error: string; retry: () => void }
  | { status: "ready"; bytes: ArrayBuffer; retry: () => void }

export function useSigningDocument(token: string, version: string): DocumentBytes {
  const key = `${token}:${version}`
  const [attempt, setAttempt] = useState(0)
  const requestKey = `${key}#${attempt}`
  const [failure, setFailure] = useState<{ requestKey: string; error: string } | null>(null)
  const [, setLoadedKey] = useState<string | null>(null)

  useEffect(() => {
    if (loadedDocuments.has(key)) return
    let alive = true
    prefetchSigningDocument(token, version).then(
      () => alive && setLoadedKey(requestKey),
      (error: unknown) => alive && setFailure({ requestKey, error: describeError(error, "The document could not be loaded.") })
    )
    return () => {
      alive = false
    }
  }, [key, requestKey, token, version])

  const retry = useCallback(() => setAttempt((value) => value + 1), [])
  const bytes = loadedDocuments.get(key)
  if (bytes) return { status: "ready", bytes, retry }
  if (failure?.requestKey === requestKey) return { status: "error", error: failure.error, retry }
  return { status: "loading", retry }
}
