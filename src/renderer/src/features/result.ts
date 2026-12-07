import { NEXT_ACTION_LABELS } from '../../../shared/errors'
import type { BusinessError } from '../../../shared/errors'
import type { IpcResult } from '../../../shared/ipc'

export class ApiError extends Error {
  constructor(readonly detail: BusinessError) {
    super(detail.message)
    this.name = 'ApiError'
  }
}

export function unwrap<T>(result: IpcResult<T>): T {
  if (result.ok) return result.value
  throw new ApiError(result.error)
}

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    const actions =
      error.detail.nextActions.length > 0
        ? `（可尝试：${error.detail.nextActions
            .map((action) => NEXT_ACTION_LABELS[action])
            .join('、')}）`
        : ''
    return `${error.detail.message} [${error.detail.code}]${actions}`
  }
  if (error instanceof Error) return error.message
  return '未知错误'
}
