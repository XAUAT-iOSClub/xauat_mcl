import { useCallback, useEffect, useRef, useState } from 'react'
import type { TaskSnapshot } from '../../../shared/dto'
import { errorMessage, unwrap } from './result'

export interface TaskFeed {
  tasks: TaskSnapshot[] | null
  loading: boolean
  error: string | null
  reload(): void
}

function sortTasks(tasks: TaskSnapshot[]): TaskSnapshot[] {
  return tasks.sort((left, right) => right.createdAt.localeCompare(left.createdAt))
}

function mergeSnapshot(list: TaskSnapshot[], snapshot: TaskSnapshot): TaskSnapshot[] {
  const next = [...list]
  const index = next.findIndex((task) => task.id === snapshot.id)
  if (index >= 0) next[index] = snapshot
  else next.unshift(snapshot)
  return sortTasks(next)
}

export function useTaskFeed(): TaskFeed {
  const [tasks, setTasks] = useState<TaskSnapshot[] | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [nonce, setNonce] = useState(0)
  const revision = useRef(new Map<string, number>())

  useEffect(() => {
    let active = true
    let ready = false
    const pending: TaskSnapshot[] = []
    revision.current = new Map()

    const upsert = (snapshot: TaskSnapshot): void => {
      const known = revision.current.get(snapshot.id)
      if (known !== undefined && snapshot.revision <= known) return
      revision.current.set(snapshot.id, snapshot.revision)
      setTasks((current) => mergeSnapshot(current ?? [], snapshot))
    }

    const unsubscribe = window.api.tasks.subscribe((snapshot) => {
      if (!active) return
      if (!ready) {
        pending.push(snapshot)
        return
      }
      upsert(snapshot)
    })

    void (async () => {
      try {
        const list = unwrap(await window.api.tasks.list())
        if (!active) return
        const merged = new Map<string, TaskSnapshot>()
        for (const task of list) merged.set(task.id, task)
        for (const event of pending) {
          const known = merged.get(event.id)
          if (!known || event.revision > known.revision) merged.set(event.id, event)
        }
        for (const task of merged.values()) {
          const known = revision.current.get(task.id)
          if (known === undefined || task.revision > known)
            revision.current.set(task.id, task.revision)
        }
        ready = true
        setTasks(sortTasks([...merged.values()]))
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
  return { tasks, loading, error, reload }
}
