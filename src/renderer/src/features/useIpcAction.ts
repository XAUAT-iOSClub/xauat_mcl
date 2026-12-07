import { useCallback, useEffect, useRef, useState } from 'react'
import type { IpcResult } from '../../../shared/ipc'
import { errorMessage, unwrap } from './result'

export interface IpcActionState {
  pending: boolean
  error: string | null
  run<T>(operation: () => Promise<IpcResult<T>>): Promise<T>
  clearError(): void
}

export function useIpcAction(): IpcActionState {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const run = useCallback(async <T>(operation: () => Promise<IpcResult<T>>): Promise<T> => {
    setPending(true)
    setError(null)
    try {
      return unwrap(await operation())
    } catch (failure) {
      if (mounted.current) setError(errorMessage(failure))
      throw failure
    } finally {
      if (mounted.current) setPending(false)
    }
  }, [])

  const clearError = useCallback(() => setError(null), [])

  return { pending, error, run, clearError }
}
