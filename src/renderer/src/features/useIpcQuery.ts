import { useCallback, useEffect, useState } from 'react'
import type { IpcResult } from '../../../shared/ipc'
import { errorMessage, unwrap } from './result'

export interface IpcQuery<T> {
  value: T | null
  loading: boolean
  error: string | null
  reload(): void
  setValue(value: T | null): void
}

export function useIpcQuery<T>(loader: () => Promise<IpcResult<T>>): IpcQuery<T> {
  const [value, setValueState] = useState<T | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)

  useEffect(() => {
    let active = true
    void (async () => {
      try {
        const next = unwrap(await loader())
        if (active) setValueState(next)
      } catch (failure) {
        if (active) setError(errorMessage(failure))
      } finally {
        if (active) setLoading(false)
      }
    })()
    return () => {
      active = false
    }
  }, [loader, nonce])

  const reload = useCallback(() => {
    setLoading(true)
    setError(null)
    setNonce((current) => current + 1)
  }, [])
  const setValue = useCallback((next: T | null) => setValueState(next), [])
  return { value, loading, error, reload, setValue }
}
