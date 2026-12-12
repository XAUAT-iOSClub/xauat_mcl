import { app, session, type AuthenticationResponseDetails, type AuthInfo } from 'electron'
import type { DownloadProxySettings } from '../../shared/dto'
import { businessError } from '../../shared/errors'

const HOST_PATTERN = /^[A-Za-z0-9.-]{1,253}$/

export interface ProxyCredentials {
  host: string
  port: number
  username: string
  password: string
}

function validateEndpoint(host: string, port: number): void {
  if (!HOST_PATTERN.test(host) || host.startsWith('.') || host.endsWith('..')) {
    throw businessError('INVALID_INPUT', { context: { field: 'proxy.host' } })
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw businessError('INVALID_INPUT', { context: { field: 'proxy.port' } })
  }
}

/**
 * Launcher network traffic uses a dedicated Electron session so the proxy only
 * affects downloads and API calls, never the app window itself. Credentials
 * live in main-process memory; settings only retain mode/host/port and a
 * non-secret reference.
 */
export class NetworkProxyAdapter {
  private readonly networkSession = session.fromPartition('persist:xauatmcl-network')
  private credentials?: ProxyCredentials
  private readonly loginHandler = (
    event: Electron.Event,
    _webContents: Electron.WebContents | null,
    _details: AuthenticationResponseDetails,
    authInfo: AuthInfo,
    callback: (username?: string, password?: string) => void
  ): void => {
    if (!authInfo.isProxy || !this.credentials) return
    if (authInfo.host !== this.credentials.host) return
    event.preventDefault()
    callback(this.credentials.username, this.credentials.password)
  }

  constructor() {
    app.on('login', this.loginHandler)
  }

  get fetchImpl(): typeof fetch {
    return ((input: RequestInfo | URL, init?: RequestInit) =>
      this.networkSession.fetch(input as string, init)) as typeof fetch
  }

  async configure(proxy: DownloadProxySettings, credentials?: ProxyCredentials): Promise<void> {
    if (proxy.mode === 'none') {
      this.credentials = undefined
      await this.networkSession.setProxy({ mode: 'direct' })
      await this.networkSession.closeAllConnections()
      return
    }
    const host = proxy.host ?? ''
    const port = proxy.port ?? 0
    validateEndpoint(host, port)
    if (credentials) {
      if (credentials.host !== host || credentials.port !== port) {
        throw businessError('INVALID_INPUT', { context: { field: 'proxy' } })
      }
      this.credentials = credentials
    } else {
      this.credentials = undefined
    }
    await this.networkSession.setProxy({
      proxyRules: `${host}:${port}`,
      proxyBypassRules: '<-loopback>'
    })
    await this.networkSession.closeAllConnections()
  }

  dispose(): void {
    app.removeListener('login', this.loginHandler)
  }
}
