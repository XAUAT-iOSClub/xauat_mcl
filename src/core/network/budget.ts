import { businessError } from '../../shared/errors'

const DEFAULT_CONCURRENCY = Number.POSITIVE_INFINITY
const DEFAULT_BANDWIDTH_KIB = 0
const MAX_CONCURRENCY = 64
const MAX_BANDWIDTH_KIB = 1_000_000
const BANDWIDTH_WINDOW_MS = 1_000
const MAX_BANDWIDTH_DELAY_MS = 60_000

export interface DownloadBudgetConfig {
  /** Global parallel transfer limit. 1..64; settings expose 1..32. */
  concurrency?: number
  /** Global bandwidth limit in KiB/s across all downloads. 0 means unlimited. */
  bandwidthKiB?: number
}

export interface DownloadBudgetSnapshot {
  concurrency: number
  bandwidthKiB: number
  active: number
  queued: number
}

interface SlotWaiter {
  settled: boolean
  grant: () => void
  cancel: () => void
}

interface BudgetState {
  concurrency: number
  bandwidthKiB: number
  active: number
  waiters: SlotWaiter[]
}

const budget: BudgetState = {
  concurrency: DEFAULT_CONCURRENCY,
  bandwidthKiB: DEFAULT_BANDWIDTH_KIB,
  active: 0,
  waiters: []
}

interface BandwidthWindow {
  startedAt: number | undefined
  bytes: number
}

const bandwidthWindow: BandwidthWindow = { startedAt: undefined, bytes: 0 }
/**
 * Serializes window accounting so concurrent chunk callbacks cannot each read
 * the same window snapshot and overshoot the shared limit.
 */
let bandwidthChain: Promise<void> = Promise.resolve()

function pumpSlotWaiters(): void {
  while (budget.waiters.length > 0 && budget.active < budget.concurrency) {
    const waiter = budget.waiters.shift()!
    if (waiter.settled) continue
    waiter.grant()
  }
}

function acquireSlot(signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolveSlot, rejectSlot) => {
    if (signal?.aborted) {
      rejectSlot(businessError('DOWNLOAD_CANCELLED'))
      return
    }
    if (budget.active < budget.concurrency) {
      budget.active += 1
      resolveSlot()
      return
    }
    const onAbort = (): void => waiter.cancel()
    const waiter: SlotWaiter = {
      settled: false,
      grant: () => {
        waiter.settled = true
        detachAbortListener()
        budget.active += 1
        resolveSlot()
      },
      cancel: () => {
        if (waiter.settled) return
        waiter.settled = true
        detachAbortListener()
        const index = budget.waiters.indexOf(waiter)
        if (index >= 0) budget.waiters.splice(index, 1)
        rejectSlot(businessError('DOWNLOAD_CANCELLED'))
      }
    }
    function detachAbortListener(): void {
      if (signal) signal.removeEventListener('abort', onAbort)
    }
    budget.waiters.push(waiter)
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true })
      // The signal may have aborted between the initial check and subscription.
      if (signal.aborted) onAbort()
    }
  })
}

function releaseSlot(): void {
  budget.active = Math.max(0, budget.active - 1)
  pumpSlotWaiters()
}

function delayAbortable(milliseconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolveDelay, rejectDelay) => {
    if (signal?.aborted) {
      rejectDelay(businessError('DOWNLOAD_CANCELLED'))
      return
    }
    const cleanup = (): void => {
      if (signal) signal.removeEventListener('abort', onAbort)
    }
    const onAbort = (): void => {
      clearTimeout(timer)
      cleanup()
      rejectDelay(businessError('DOWNLOAD_CANCELLED'))
    }
    const timer = setTimeout(() => {
      cleanup()
      resolveDelay()
    }, milliseconds)
    timer.unref?.()
    if (signal) signal.addEventListener('abort', onAbort, { once: true })
  })
}

async function reserveBandwidth(bytes: number, signal?: AbortSignal): Promise<void> {
  const limitBytes = budget.bandwidthKiB * 1024
  if (limitBytes <= 0) return
  if (signal?.aborted) throw businessError('DOWNLOAD_CANCELLED')
  const now = Date.now()
  if (
    bandwidthWindow.startedAt === undefined ||
    now - bandwidthWindow.startedAt >= BANDWIDTH_WINDOW_MS
  ) {
    bandwidthWindow.startedAt = now
    bandwidthWindow.bytes = 0
  }
  bandwidthWindow.bytes += bytes
  const overBytes = bandwidthWindow.bytes - limitBytes
  if (overBytes <= 0) return
  // Wait proportionally to the overrun, then start a fresh window. The wait
  // covers this chunk's excess so a stream of chunks converges to the limit.
  const delayMs = Math.min(
    MAX_BANDWIDTH_DELAY_MS,
    Math.ceil((overBytes / limitBytes) * BANDWIDTH_WINDOW_MS)
  )
  if (delayMs > 0) {
    await delayAbortable(delayMs, signal)
    bandwidthWindow.startedAt = Date.now()
    bandwidthWindow.bytes = 0
  }
}

/**
 * Updates the process-wide download budget. Limits apply immediately: queued
 * waiters re-check the new concurrency, and bandwidth reservations re-read the
 * new rate before delaying.
 */
export function configureDownloadBudget(config: DownloadBudgetConfig): void {
  if (config.concurrency !== undefined) {
    const concurrency = config.concurrency
    if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > MAX_CONCURRENCY) {
      throw businessError('INVALID_INPUT', { context: { field: 'concurrency' } })
    }
    budget.concurrency = concurrency
  }
  if (config.bandwidthKiB !== undefined) {
    const bandwidthKiB = config.bandwidthKiB
    if (!Number.isInteger(bandwidthKiB) || bandwidthKiB < 0 || bandwidthKiB > MAX_BANDWIDTH_KIB) {
      throw businessError('INVALID_INPUT', { context: { field: 'bandwidthKiB' } })
    }
    budget.bandwidthKiB = bandwidthKiB
    if (bandwidthKiB === 0) {
      bandwidthWindow.startedAt = undefined
      bandwidthWindow.bytes = 0
    }
  }
  pumpSlotWaiters()
}

/** Restores the unlimited defaults. Intended for tests and session resets. */
export function resetDownloadBudget(): void {
  budget.concurrency = DEFAULT_CONCURRENCY
  budget.bandwidthKiB = DEFAULT_BANDWIDTH_KIB
  bandwidthWindow.startedAt = undefined
  bandwidthWindow.bytes = 0
  bandwidthChain = Promise.resolve()
  pumpSlotWaiters()
}

export function getDownloadBudgetSnapshot(): DownloadBudgetSnapshot {
  return {
    concurrency: budget.concurrency,
    bandwidthKiB: budget.bandwidthKiB,
    active: budget.active,
    queued: budget.waiters.length
  }
}

/**
 * Runs `action` while holding one global transfer slot. Waiters are served in
 * FIFO order and an aborted waiter is removed and rejected without consuming a
 * slot. The slot is always released exactly once, even when `action` throws.
 */
export async function withDownloadSlot<T>(
  action: () => Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  await acquireSlot(signal)
  try {
    if (signal?.aborted) throw businessError('DOWNLOAD_CANCELLED')
    return await action()
  } finally {
    releaseSlot()
  }
}

/**
 * Accounts network bytes against the shared bandwidth window, resolving after
 * any required delay. Non-positive or non-finite byte counts are ignored and
 * unlimited bandwidth resolves immediately without queueing.
 */
export function consumeBandwidth(bytes: number, signal?: AbortSignal): Promise<void> {
  if (!Number.isFinite(bytes) || bytes <= 0) return Promise.resolve()
  if (signal?.aborted) return Promise.reject(businessError('DOWNLOAD_CANCELLED'))
  if (budget.bandwidthKiB <= 0) return Promise.resolve()
  const reservation = bandwidthChain.then(() => reserveBandwidth(bytes, signal))
  bandwidthChain = reservation.catch(() => undefined)
  return reservation
}
