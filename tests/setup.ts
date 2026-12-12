if (typeof globalThis.ResizeObserver === 'undefined') {
  class ResizeObserverStub {
    observe = (): void => undefined
    unobserve = (): void => undefined
    disconnect = (): void => undefined
  }
  globalThis.ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver
}
