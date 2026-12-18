import { useEffect, useState, useSyncExternalStore } from "react"

import { updateNda, type NdaDetail, type UpdateNdaInput } from "@/lib/ndas"

export const NDA_AUTOSAVE_DELAY_MS = 800

export type NdaSaveStatus = "saved" | "pending" | "saving" | "error"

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

/**
 * Serialized autosave for a draft NDA. Patches are merged (newer keys win)
 * while they wait, and only one PATCH is ever in flight: anything scheduled
 * meanwhile goes out as a single follow-up request once it settles. Callers
 * always send whole lists (signers, fields), so the last request to land
 * carries the latest state.
 */
export class NdaSaveQueue {
  private readonly ndaId: string
  private pending: UpdateNdaInput | null = null
  private inFlight: Promise<boolean> | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private handlers: NdaSaveHandlers | null = null
  private paused = false
  private state: NdaSaveState = { status: "saved", error: null }
  private readonly listeners = new Set<() => void>()

  constructor(ndaId: string) {
    this.ndaId = ndaId
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getState = (): NdaSaveState => this.state

  get hasUnsavedChanges(): boolean {
    return this.pending !== null || this.inFlight !== null
  }

  connect(handlers: NdaSaveHandlers): void {
    this.handlers = handlers
  }

  disconnect(): void {
    this.handlers = null
  }

  schedule(patch: UpdateNdaInput, delay = NDA_AUTOSAVE_DELAY_MS): void {
    this.pending = { ...this.pending, ...patch }
    if (this.paused) return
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

  /** Drops unsent changes for good; used once the draft no longer exists. */
  discard(): void {
    this.paused = true
    this.clearTimer()
    this.pending = null
    this.setState({ status: "saved", error: null })
  }

  private async drain(): Promise<void> {
    for (;;) {
      if (this.inFlight) {
        const ok = await this.inFlight
        if (!ok)
          throw new Error(this.state.error ?? "Couldn't save your changes")
        continue
      }
      if (!this.pending || this.paused) return
      const payload = this.pending
      this.pending = null
      this.inFlight = this.send(payload)
    }
  }

  private async send(payload: UpdateNdaInput): Promise<boolean> {
    this.setState({ status: "saving", error: null })
    try {
      const nda = await updateNda(this.ndaId, payload)
      this.inFlight = null
      this.handlers?.onSaved(nda)
      this.setState({ status: this.pending ? "pending" : "saved", error: null })
      return true
    } catch (error) {
      this.inFlight = null
      // Put the failed patch back underneath anything newer, so a retry (or
      // the next edit) resends it without undoing later changes.
      this.pending = { ...payload, ...this.pending }
      this.setState({ status: "error", error: errorMessage(error) })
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
 * unmounts (navigation, or the shell switching views) and the browser warns
 * before a reload or tab close would drop them.
 */
export function useNdaSaveQueue(
  ndaId: string,
  onSaved: (nda: NdaDetail) => void
) {
  const [queue] = useState(() => new NdaSaveQueue(ndaId))
  const state = useSyncExternalStore(queue.subscribe, queue.getState)

  useEffect(() => {
    queue.connect({ onSaved })
    return () => queue.disconnect()
  }, [queue, onSaved])

  useEffect(() => {
    function handleBeforeUnload(event: BeforeUnloadEvent) {
      if (!queue.hasUnsavedChanges) return
      queue.flush().catch(() => undefined)
      event.preventDefault()
    }
    window.addEventListener("beforeunload", handleBeforeUnload)
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload)
      queue.flush().catch(() => undefined)
    }
  }, [queue])

  return { queue, state }
}
