import { useCallback, useEffect, useRef, useState } from 'react'
import type { GameRunState, GameRunSummary } from '../../../shared/dto'
import { errorMessage, unwrap } from './result'

const STATE_RANK: Record<GameRunState, number> = {
  starting: 0,
  running: 1,
  exited: 2,
  failed: 2
}

export interface GameRunFeed {
  run: GameRunSummary | null
  loading: boolean
  error: string | null
  reload(): void
}

function newerRun(current: GameRunSummary | null, incoming: GameRunSummary): GameRunSummary {
  if (!current) return incoming
  if (current.runId === incoming.runId) {
    return STATE_RANK[incoming.state] >= STATE_RANK[current.state] ? incoming : current
  }
  return incoming.startedAt >= current.startedAt ? incoming : current
}

export function useGameRun(): GameRunFeed {
  const [run, setRun] = useState<GameRunSummary | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)
  const latest = useRef<GameRunSummary | null>(null)

  useEffect(() => {
    let active = true
    latest.current = null

    const apply = (incoming: GameRunSummary): void => {
      const next = newerRun(latest.current, incoming)
      if (next === latest.current) return
      latest.current = next
      setRun(next)
    }

    const unsubscribe = window.api.game.subscribe((summary) => {
      if (active) apply(summary)
    })

    void (async () => {
      try {
        const snapshot = unwrap(await window.api.game.getRun())
        if (active && snapshot) apply(snapshot)
      } catch (failure) {
        if (active) setError(errorMessage(failure))
      } finally {
        if (active) setLoading(false)
      }
    })()

    return () => {
      active = false
      unsubscribe()
    }
  }, [nonce])

  const reload = useCallback(() => {
    setLoading(true)
    setError(null)
    setNonce((current) => current + 1)
  }, [])
  return { run, loading, error, reload }
}
