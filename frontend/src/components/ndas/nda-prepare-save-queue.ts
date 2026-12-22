import { useEffect, useState, useSyncExternalStore } from "react"
import { toast } from "sonner"

import {
  ndaErrorStatus,
  updateNda,
  type NdaDetail,
  type UpdateNdaInput,
} from "@/lib/ndas"

export const NDA_AUTOSAVE_DELAY_MS = 800

/**
 * - error: the request failed in transit or on the server (5xx); edits are
 *   kept and retried.
 * - rejected: the server refused the content (4xx); it is not resent.
 * - conflict / gone: the draft changed elsewhere, was sent (409), or was
 *   deleted (404); unsent edits are dropped and the queue stops for good.
 */
export type NdaSaveStatus =
  | "saved"
  | "pending"
  | "saving"
  | "error"
  | "rejected"
  | "conflict"
  | "gone"

export interface NdaSaveState {
  status: NdaSaveStatus
  error: string | null
}

interface NdaSaveHandlers {
  onSaved: (nda: NdaDetail) => void
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : "Couldn't save your changes"
}

function isRetryable(error: unknown): boolean {
  const status = ndaErrorStatus(error)
  return status === null || status >= 500 || status === 408 || status === 429
}

/**
 * Serialized autosave for a draft NDA. Patches are merged (newer keys win)
 * while they wait, and only one PATCH is ever in flight: anything scheduled
 * meanwhile goes out as a single follow-up request once it settles. Callers
 * always send whole lists (signers, fields), so the last request to land
 * carries the latest state. Every write carries the revision returned by the
 * previous one, so edits made elsewhere in between are never overwritten.
 */
export class NdaSaveQueue {
  private readonly ndaId: string
  private revisionValue: number | undefined
  private pending: UpdateNdaInput | null = null
  private inFlight: Promise<boolean> | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private handlers: NdaSaveHandlers | null = null
  private paused = false
  private droppedEdits = false
  private label = ""
  private state: NdaSaveState = { status: "saved", error: null }
  private readonly listeners = new Set<() => void>()

  constructor(ndaId: string, revision: number | undefined) {
    this.ndaId = ndaId
    this.revisionValue = revision
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getState = (): NdaSaveState => this.state

  /** The revision the local edits are based on. */
  get revision(): number | undefined {
    return this.revisionValue
  }

  /** The NDA's title, for messages shown after the editor is gone. */
  get title(): string {
    return this.label
  }

  get hasUnsavedChanges(): boolean {
    return this.pending !== null || this.inFlight !== null
  }

  /** Unsaved edits whose last save attempt failed; leaving now loses them. */
  get hasFailedChanges(): boolean {
    return (
      this.hasUnsavedChanges &&
      (this.state.status === "error" || this.state.status === "rejected")
    )
  }

  /** Whether edits were thrown away when the queue stopped. */
  get dropped(): boolean {
    return this.droppedEdits
  }

  private get stopped(): boolean {
    return this.state.status === "conflict" || this.state.status === "gone"
  }

  connect(handlers: NdaSaveHandlers): void {
    this.handlers = handlers
  }

  disconnect(): void {
    this.handlers = null
  }

  setTitle(title: string): void {
    this.label = title
  }

  schedule(patch: UpdateNdaInput, delay = NDA_AUTOSAVE_DELAY_MS): void {
    if (this.stopped) return
    this.pending = { ...this.pending, ...patch }
    // Content the server refused is not resent on its own; the user reloads the draft.
    if (this.paused || this.state.status === "rejected") return
    this.setState({ status: this.inFlight ? "saving" : "pending", error: null })
    this.clearTimer()
    this.timer = setTimeout(() => {
      this.timer = null
      this.drain().catch(() => undefined)
    }, delay)
  }

  /** Sends everything waiting and resolves once the server has it all; rejects if a save fails. */
  flush(): Promise<void> {
    this.clearTimer()
    return this.drain()
  }

  /**
   * Saves everything waiting, then `patch` on its own, and returns the
   * server's copy. Unlike autosave, a failed write is not kept for a retry.
   */
  async write(patch: UpdateNdaInput): Promise<NdaDetail> {
    await this.flush()
    const request = updateNda(this.ndaId, {
      ...patch,
      revision: this.revisionValue,
    })
    this.inFlight = request.then(
      () => true,
      () => false
    )
    try {
      const nda = await request
      this.revisionValue = nda.revision
      this.handlers?.onSaved(nda)
      return nda
    } catch (error) {
      this.stopOn(error)
      throw error
    } finally {
      this.inFlight = null
    }
  }

  /** Waits for the request in flight (if any) without sending anything new. */
  async settle(): Promise<void> {
    if (this.inFlight) await this.inFlight
  }

  /** Holds unsent changes back, e.g. while the draft is being deleted. */
  pause(): void {
    this.paused = true
    this.clearTimer()
  }

  resume(): void {
    this.paused = false
    if (this.pending) this.schedule({}, 0)
  }

  /** Drops unsent changes for good: the draft is gone or the user chose to discard them. */
  discard(): void {
    this.paused = true
    this.clearTimer()
    this.pending = null
    if (!this.stopped) this.setState({ status: "saved", error: null })
  }

  /**
   * Stops the queue when an NDA request failed because the draft changed
   * elsewhere, was sent (409) or was deleted (404). Returns whether it did.
   */
  stopOn(error: unknown): boolean {
    const status = ndaErrorStatus(error)
    if (status !== 409 && status !== 404) return false
    if (this.stopped) return true
    this.clearTimer()
    this.droppedEdits = this.droppedEdits || this.pending !== null
    this.pending = null
    this.setState({
      status: status === 409 ? "conflict" : "gone",
      error: errorMessage(error),
    })
    return true
  }

  private async drain(): Promise<void> {
    for (;;) {
      if (this.inFlight) {
        const ok = await this.inFlight
        if (!ok)
          throw new Error(this.state.error ?? "Couldn't save your changes")
        continue
      }
      if (this.stopped)
        throw new Error(this.state.error ?? "Couldn't save your changes")
      if (!this.pending || this.paused) return
      if (this.state.status === "rejected")
        throw new Error(this.state.error ?? "Couldn't save your changes")
      const payload = this.pending
      this.pending = null
      this.inFlight = this.send(payload)
    }
  }

  private async send(payload: UpdateNdaInput): Promise<boolean> {
    this.setState({ status: "saving", error: null })
    try {
      const nda = await updateNda(this.ndaId, {
        ...payload,
        revision: this.revisionValue,
      })
      this.inFlight = null
      this.revisionValue = nda.revision
      this.handlers?.onSaved(nda)
      this.setState({ status: this.pending ? "pending" : "saved", error: null })
      return true
    } catch (error) {
      this.inFlight = null
      // Put the failed patch back underneath anything newer, so a retry (or
      // the next edit) resends it without undoing later changes.
      this.pending = { ...payload, ...this.pending }
      if (this.stopOn(error)) return false
      this.setState({
        status: isRetryable(error) ? "error" : "rejected",
        error: errorMessage(error),
      })
      return false
    }
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  private setState(next: NdaSaveState): void {
    if (next.status === this.state.status && next.error === this.state.error)
      return
    this.state = next
    for (const listener of this.listeners) listener()
  }
}

/**
 * One queue per mounted editor. Pending changes are flushed when the editor
 * unmounts (navigation, or the shell switching views), with a toast if that
 * last save fails, and the browser warns before a reload or tab close would
 * drop them. Failed saves are retried when the browser comes back online.
 */
export function useNdaSaveQueue(
  nda: NdaDetail,
  title: string,
  onSaved: (nda: NdaDetail) => void
) {
  const [queue] = useState(() => new NdaSaveQueue(nda._id, nda.revision))
  const state = useSyncExternalStore(queue.subscribe, queue.getState)

  useEffect(() => {
    queue.connect({ onSaved })
    return () => queue.disconnect()
  }, [queue, onSaved])

  useEffect(() => {
    queue.setTitle(title)
  }, [queue, title])

  useEffect(() => {
    function handleOnline() {
      if (queue.getState().status === "error")
        queue.flush().catch(() => undefined)
    }
    window.addEventListener("online", handleOnline)
    return () => window.removeEventListener("online", handleOnline)
  }, [queue])

  useEffect(() => {
    function handleBeforeUnload(event: BeforeUnloadEvent) {
      if (!queue.hasUnsavedChanges) return
      queue.flush().catch(() => undefined)
      event.preventDefault()
    }
    window.addEventListener("beforeunload", handleBeforeUnload)
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload)
      if (!queue.hasUnsavedChanges) return
      const title = queue.title
      queue.flush().catch((error: unknown) => {
        toast.error(`Your latest changes to “${title}” weren't saved`, {
          description: errorMessage(error),
          duration: 20_000,
        })
      })
    }
  }, [queue])

  return { queue, state }
}
