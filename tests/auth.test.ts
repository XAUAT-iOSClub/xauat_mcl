import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { AuthService, type CredentialStore, type StoredAuthSession } from '../src/core/auth/service'
import { YggdrasilClient, YggdrasilError } from '../src/core/auth/yggdrasil'
import type { BusinessError } from '../src/shared/errors'

const USERNAME = 'user-synthetic'
const PASSWORD = 'PASSWORD-SYNTHETIC-DO-NOT-PERSIST'
const ACCESS_TOKEN = 'ACCESS-TOKEN-SYNTHETIC-123'
const REFRESHED_ACCESS_TOKEN = 'ACCESS-TOKEN-SYNTHETIC-456'
const CLIENT_TOKEN = 'CLIENT-TOKEN-SYNTHETIC-789'

const PROFILE_A = { id: '0123456789abcdef0123456789abcdef', name: 'Steve' }
const PROFILE_B = { id: 'fedcba9876543210fedcba9876543210', name: 'Alex' }
const PROFILE_UNKNOWN = { id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', name: 'Nobody' }

interface RecordedRequest {
  method: string
  path: string
  headers: IncomingHttpHeaders
  body: unknown
}

type Handler = (request: RecordedRequest, response: ServerResponse) => void

interface FixtureServer {
  readonly endpoint: string
  readonly requests: RecordedRequest[]
  respond(handler: Handler): void
  stop(): Promise<void>
}

async function startFixtureServer(): Promise<FixtureServer> {
  const requests: RecordedRequest[] = []
  let handler: Handler = (_request, response) => {
    response.writeHead(404, { 'content-type': 'application/json' })
    response.end('{}')
  }
  const server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      let body: unknown
      try {
        body = raw.length > 0 ? JSON.parse(raw) : undefined
      } catch {
        body = raw
      }
      const recorded: RecordedRequest = {
        method: request.method ?? '',
        path: request.url ?? '',
        headers: request.headers,
        body
      }
      requests.push(recorded)
      handler(recorded, response)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as AddressInfo
  let closed = false
  return {
    endpoint: `http://127.0.0.1:${address.port}`,
    requests,
    respond(next) {
      handler = next
    },
    async stop() {
      if (closed) return
      closed = true
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
        server.closeAllConnections()
      })
    }
  }
}

const runningServers: FixtureServer[] = []

async function startServer(): Promise<FixtureServer> {
  const server = await startFixtureServer()
  runningServers.push(server)
  return server
}

afterEach(async () => {
  while (runningServers.length > 0) {
    const server = runningServers.pop()
    if (server) await server.stop()
  }
})

function sendJson(response: ServerResponse, status: number, payload: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' })
  response.end(JSON.stringify(payload))
}

function sendEmpty(response: ServerResponse, status: number): void {
  response.writeHead(status)
  response.end()
}

function authPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    accessToken: ACCESS_TOKEN,
    clientToken: CLIENT_TOKEN,
    availableProfiles: [PROFILE_A],
    selectedProfile: PROFILE_A
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete payload[key]
    else payload[key] = value
  }
  return payload
}

function storedSession(overrides: Partial<StoredAuthSession> = {}): StoredAuthSession {
  return {
    schemaVersion: 1,
    accessToken: ACCESS_TOKEN,
    clientToken: CLIENT_TOKEN,
    profiles: [PROFILE_A],
    selectedProfileId: PROFILE_A.id,
    ...overrides
  }
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (error) {
    return error
  }
  throw new Error('Expected the promise to reject, but it resolved.')
}

class MemoryCredentialStore implements CredentialStore {
  readonly saved: StoredAuthSession[] = []
  clearCount = 0
  saveAttempts = 0
  loadError: Error | undefined
  saveError: Error | undefined

  constructor(readonly secure = true) {}

  seed(session: StoredAuthSession): void {
    this.saved.push(session)
  }

  async load(): Promise<StoredAuthSession | undefined> {
    if (this.loadError) throw this.loadError
    return this.saved[this.saved.length - 1]
  }

  async save(session: StoredAuthSession): Promise<void> {
    this.saveAttempts += 1
    if (this.saveError) throw this.saveError
    this.saved.push(structuredClone(session))
  }

  async clear(): Promise<void> {
    this.clearCount += 1
    this.saved.length = 0
  }
}

describe('YggdrasilClient', () => {
  it('authenticates with the expected request body and parses the session payload', async () => {
    const server = await startServer()
    server.respond((_request, response) => sendJson(response, 200, authPayload()))
    const client = new YggdrasilClient(server.endpoint)

    const payload = await client.authenticate(USERNAME, PASSWORD, CLIENT_TOKEN)

    expect(server.requests).toHaveLength(1)
    const [request] = server.requests
    expect(request.method).toBe('POST')
    expect(request.path).toBe('/authserver/authenticate')
    expect(request.headers['content-type']).toBe('application/json')
    expect(request.body).toEqual({
      username: USERNAME,
      password: PASSWORD,
      clientToken: CLIENT_TOKEN,
      agent: { name: 'Minecraft', version: 1 },
      requestUser: true
    })
    expect(payload).toEqual({
      accessToken: ACCESS_TOKEN,
      clientToken: CLIENT_TOKEN,
      profiles: [PROFILE_A],
      selectedProfileId: PROFILE_A.id
    })
  })

  it('sends selectedProfile on refresh only when provided and keeps the fallback selection', async () => {
    const server = await startServer()
    server.respond((_request, response) =>
      sendJson(
        response,
        200,
        authPayload({ availableProfiles: [PROFILE_A, PROFILE_B], selectedProfile: undefined })
      )
    )
    const client = new YggdrasilClient(server.endpoint)

    const withSelection = await client.refresh(ACCESS_TOKEN, CLIENT_TOKEN, PROFILE_B)
    const withoutSelection = await client.refresh(ACCESS_TOKEN, CLIENT_TOKEN)

    expect(server.requests.map((request) => request.path)).toEqual([
      '/authserver/refresh',
      '/authserver/refresh'
    ])
    expect(server.requests[0].body).toEqual({
      accessToken: ACCESS_TOKEN,
      clientToken: CLIENT_TOKEN,
      requestUser: true,
      selectedProfile: PROFILE_B
    })
    expect(server.requests[1].body).toEqual({
      accessToken: ACCESS_TOKEN,
      clientToken: CLIENT_TOKEN,
      requestUser: true
    })
    expect(withSelection.selectedProfileId).toBe(PROFILE_B.id)
    expect(withSelection.profiles).toEqual([PROFILE_A, PROFILE_B])
    expect(withoutSelection.selectedProfileId).toBeUndefined()
  })

  it('falls back to the supplied clientToken when the response omits it', async () => {
    const server = await startServer()
    server.respond((_request, response) =>
      sendJson(response, 200, authPayload({ clientToken: undefined }))
    )
    const client = new YggdrasilClient(server.endpoint)

    const payload = await client.authenticate(USERNAME, PASSWORD, CLIENT_TOKEN)

    expect(payload.clientToken).toBe(CLIENT_TOKEN)
    expect(payload.accessToken).toBe(ACCESS_TOKEN)
  })

  it('validates and invalidates sessions with empty responses', async () => {
    const server = await startServer()
    server.respond((_request, response) => sendEmpty(response, 204))
    const client = new YggdrasilClient(server.endpoint)

    await expect(client.validate(ACCESS_TOKEN, CLIENT_TOKEN)).resolves.toBe(true)
    await expect(client.invalidate(ACCESS_TOKEN, CLIENT_TOKEN)).resolves.toBeUndefined()

    expect(server.requests.map((request) => request.path)).toEqual([
      '/authserver/validate',
      '/authserver/invalidate'
    ])
    expect(server.requests[0].body).toEqual({
      accessToken: ACCESS_TOKEN,
      clientToken: CLIENT_TOKEN
    })
    expect(server.requests[1].body).toEqual({
      accessToken: ACCESS_TOKEN,
      clientToken: CLIENT_TOKEN
    })
  })

  it('treats rejected validations as invalid sessions but rethrows server failures', async () => {
    const server = await startServer()
    let status = 401
    server.respond((_request, response) => sendJson(response, status, {}))
    const client = new YggdrasilClient(server.endpoint)

    await expect(client.validate(ACCESS_TOKEN, CLIENT_TOKEN)).resolves.toBe(false)
    status = 403
    await expect(client.validate(ACCESS_TOKEN, CLIENT_TOKEN)).resolves.toBe(false)
    status = 500
    const error = await rejectionOf(client.validate(ACCESS_TOKEN, CLIENT_TOKEN))
    expect(error).toBeInstanceOf(YggdrasilError)
    expect(error).toMatchObject({ kind: 'http', status: 500 })
  })

  it('reports HTTP failures as http errors carrying the status', async () => {
    const server = await startServer()
    let status = 400
    server.respond((_request, response) => sendJson(response, status, {}))
    const client = new YggdrasilClient(server.endpoint)

    const bad = await rejectionOf(client.authenticate(USERNAME, PASSWORD, CLIENT_TOKEN))
    expect(bad).toBeInstanceOf(YggdrasilError)
    expect(bad).toMatchObject({ kind: 'http', status: 400, timedOut: false })

    status = 503
    const outage = await rejectionOf(client.authenticate(USERNAME, PASSWORD, CLIENT_TOKEN))
    expect(outage).toMatchObject({ kind: 'http', status: 503 })
  })

  it('rejects malformed contract responses', async () => {
    const server = await startServer()
    let responder: (response: ServerResponse) => void = (response) => {
      response.writeHead(200, { 'content-type': 'text/html' })
      response.end('<html>gateway error</html>')
    }
    server.respond((_request, response) => responder(response))
    const client = new YggdrasilClient(server.endpoint)

    const notJson = await rejectionOf(client.authenticate(USERNAME, PASSWORD, CLIENT_TOKEN))
    expect(notJson).toBeInstanceOf(YggdrasilError)
    expect(notJson).toMatchObject({ kind: 'contract' })

    responder = (response) => sendJson(response, 200, { availableProfiles: [] })
    const noToken = await rejectionOf(client.authenticate(USERNAME, PASSWORD, CLIENT_TOKEN))
    expect(noToken).toMatchObject({ kind: 'contract' })

    responder = (response) =>
      sendJson(response, 200, { accessToken: ACCESS_TOKEN, availableProfiles: 'invalid' })
    const badProfiles = await rejectionOf(client.authenticate(USERNAME, PASSWORD, CLIENT_TOKEN))
    expect(badProfiles).toMatchObject({ kind: 'contract' })

    responder = (response) => sendEmpty(response, 204)
    const empty = await rejectionOf(client.authenticate(USERNAME, PASSWORD, CLIENT_TOKEN))
    expect(empty).toMatchObject({ kind: 'contract', status: 204 })
  })

  it('reports network failures when the endpoint is unreachable', async () => {
    const server = await startServer()
    const endpoint = server.endpoint
    await server.stop()
    const client = new YggdrasilClient(endpoint, undefined, 1000)

    const error = await rejectionOf(client.authenticate(USERNAME, PASSWORD, CLIENT_TOKEN))

    expect(error).toBeInstanceOf(YggdrasilError)
    expect(error).toMatchObject({ kind: 'network', timedOut: false })
  })

  it('honours an injected timeout instead of the 20s default', async () => {
    const server = await startServer()
    server.respond(() => {
      // Deliberately never respond; the client must abort on its own timeout.
    })
    const client = new YggdrasilClient(server.endpoint, undefined, 100)
    const startedAt = Date.now()

    const error = await rejectionOf(client.authenticate(USERNAME, PASSWORD, CLIENT_TOKEN))

    expect(Date.now() - startedAt).toBeLessThan(5000)
    expect(error).toBeInstanceOf(YggdrasilError)
    expect(error).toMatchObject({ kind: 'network', timedOut: true })
  })
})

describe('AuthService', () => {
  it('logs in with a single profile, auto-selects it, and persists no secrets', async () => {
    const server = await startServer()
    server.respond((_request, response) => sendJson(response, 200, authPayload()))
    const store = new MemoryCredentialStore()
    const service = new AuthService({ endpoint: server.endpoint, store })

    const summary = await service.login(` ${USERNAME} `, PASSWORD)

    expect(summary).toEqual({
      accountId: PROFILE_A.id,
      accountName: PROFILE_A.name,
      profiles: [PROFILE_A],
      selectedProfileId: PROFILE_A.id,
      valid: true,
      persistence: 'secure'
    })

    const request = server.requests[0]
    expect(request.path).toBe('/authserver/authenticate')
    const body = request.body as Record<string, unknown>
    expect(body.username).toBe(USERNAME)
    expect(body.password).toBe(PASSWORD)
    expect(body.agent).toEqual({ name: 'Minecraft', version: 1 })
    expect(body.requestUser).toBe(true)
    expect(body.clientToken).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
    )

    expect(store.saved).toHaveLength(1)
    expect(store.saved[0]).toEqual(storedSession())
    expect(JSON.stringify(store.saved[0])).not.toContain(PASSWORD)
    expect(Object.keys(store.saved[0])).not.toContain('password')

    expect(summary).not.toHaveProperty('accessToken')
    expect(summary).not.toHaveProperty('clientToken')
    const summaryJson = JSON.stringify(summary)
    expect(summaryJson).not.toContain(ACCESS_TOKEN)
    expect(summaryJson).not.toContain(CLIENT_TOKEN)
  })

  it('reports AUTH_PROFILE_REQUIRED (no-profile) after saving a profile-less session', async () => {
    const server = await startServer()
    server.respond((_request, response) =>
      sendJson(response, 200, authPayload({ availableProfiles: [], selectedProfile: undefined }))
    )
    const store = new MemoryCredentialStore()
    const service = new AuthService({ endpoint: server.endpoint, store })

    const error = (await rejectionOf(service.login(USERNAME, PASSWORD))) as BusinessError

    expect(error).toMatchObject({
      code: 'AUTH_PROFILE_REQUIRED',
      stage: 'auth',
      context: { reason: 'no-profile' }
    })
    expect(store.saved).toHaveLength(1)
    expect(store.saved[0].profiles).toEqual([])
    expect(store.saved[0].selectedProfileId).toBeUndefined()
    expect(service.getSummary()).toEqual({ profiles: [], valid: true, persistence: 'secure' })
  })

  it('reports AUTH_PROFILE_REQUIRED (select-profile) after saving a multi-profile session', async () => {
    const server = await startServer()
    server.respond((_request, response) =>
      sendJson(
        response,
        200,
        authPayload({ availableProfiles: [PROFILE_A, PROFILE_B], selectedProfile: undefined })
      )
    )
    const store = new MemoryCredentialStore()
    const service = new AuthService({ endpoint: server.endpoint, store })

    const error = (await rejectionOf(service.login(USERNAME, PASSWORD))) as BusinessError

    expect(error).toMatchObject({
      code: 'AUTH_PROFILE_REQUIRED',
      context: { reason: 'select-profile', profileCount: 2 }
    })

    expect(store.saved).toHaveLength(1)
    expect(store.saved[0].profiles).toEqual([PROFILE_A, PROFILE_B])
    expect(store.saved[0].selectedProfileId).toBeUndefined()
    const savedSummary = service.getSummary()
    expect(savedSummary.valid).toBe(true)
    expect(savedSummary.persistence).toBe('secure')
    expect(savedSummary.profiles).toEqual([PROFILE_A, PROFILE_B])
    expect(savedSummary.selectedProfileId).toBeUndefined()

    const selected = await service.selectProfile(PROFILE_B.id)
    expect(selected).toEqual({
      accountId: PROFILE_B.id,
      accountName: PROFILE_B.name,
      profiles: [PROFILE_A, PROFILE_B],
      selectedProfileId: PROFILE_B.id,
      valid: true,
      persistence: 'secure'
    })
    expect(store.saved).toHaveLength(2)
    expect(store.saved[1].selectedProfileId).toBe(PROFILE_B.id)
  })

  it('validates selectProfile against the session and the profile list', async () => {
    const server = await startServer()
    server.respond((_request, response) =>
      sendJson(
        response,
        200,
        authPayload({ availableProfiles: [PROFILE_A, PROFILE_B], selectedProfile: undefined })
      )
    )

    const anonymous = new AuthService({ endpoint: server.endpoint })
    const expired = await rejectionOf(anonymous.selectProfile(PROFILE_A.id))
    expect(expired).toMatchObject({ code: 'AUTH_SESSION_EXPIRED' })

    const service = new AuthService({ endpoint: server.endpoint })
    await rejectionOf(service.login(USERNAME, PASSWORD))

    const malformed = await rejectionOf(service.selectProfile('not-a-valid-profile-id'))
    expect(malformed).toMatchObject({ code: 'AUTH_PROFILE_INVALID' })
    const unknown = await rejectionOf(service.selectProfile(PROFILE_UNKNOWN.id))
    expect(unknown).toMatchObject({ code: 'AUTH_PROFILE_INVALID' })

    const selected = await service.selectProfile(PROFILE_A.id.toUpperCase())
    expect(selected.selectedProfileId).toBe(PROFILE_A.id)
    expect(selected.accountName).toBe(PROFILE_A.name)
  })

  it('restores and validates a stored session without refreshing it', async () => {
    const server = await startServer()
    server.respond((request, response) => {
      if (request.path === '/authserver/validate') {
        sendEmpty(response, 204)
        return
      }
      sendJson(response, 500, {})
    })
    const store = new MemoryCredentialStore()
    store.seed(storedSession())
    const service = new AuthService({ endpoint: server.endpoint, store })

    const summary = await service.restore()

    expect(summary).toEqual({
      accountId: PROFILE_A.id,
      accountName: PROFILE_A.name,
      profiles: [PROFILE_A],
      selectedProfileId: PROFILE_A.id,
      valid: true,
      persistence: 'secure'
    })
    expect(server.requests.map((request) => request.path)).toEqual(['/authserver/validate'])
    expect(server.requests[0].body).toEqual({
      accessToken: ACCESS_TOKEN,
      clientToken: CLIENT_TOKEN
    })
    expect(store.saved).toHaveLength(1)
  })

  it('refreshes and persists the stored session when validation is rejected', async () => {
    const server = await startServer()
    server.respond((request, response) => {
      if (request.path === '/authserver/validate') {
        sendJson(response, 401, {})
        return
      }
      if (request.path === '/authserver/refresh') {
        sendJson(response, 200, authPayload({ accessToken: REFRESHED_ACCESS_TOKEN }))
        return
      }
      sendJson(response, 404, {})
    })
    const store = new MemoryCredentialStore()
    store.seed(storedSession())
    const service = new AuthService({ endpoint: server.endpoint, store })

    const summary = await service.restore()

    expect(server.requests.map((request) => request.path)).toEqual([
      '/authserver/validate',
      '/authserver/refresh'
    ])
    expect(server.requests[1].body).toEqual({
      accessToken: ACCESS_TOKEN,
      clientToken: CLIENT_TOKEN,
      requestUser: true,
      selectedProfile: PROFILE_A
    })
    expect(summary.valid).toBe(true)
    expect(summary.selectedProfileId).toBe(PROFILE_A.id)
    expect(store.saved).toHaveLength(2)
    expect(store.saved[1]).toMatchObject({
      accessToken: REFRESHED_ACCESS_TOKEN,
      clientToken: CLIENT_TOKEN,
      selectedProfileId: PROFILE_A.id
    })
  })

  it('clears the session and the store when the stored session cannot be refreshed', async () => {
    const server = await startServer()
    server.respond((request, response) => {
      if (request.path === '/authserver/validate' || request.path === '/authserver/refresh') {
        sendJson(response, 403, {})
        return
      }
      sendJson(response, 404, {})
    })
    const store = new MemoryCredentialStore()
    store.seed(storedSession())
    const service = new AuthService({ endpoint: server.endpoint, store })

    const error = await rejectionOf(service.restore())

    expect(error).toMatchObject({ code: 'AUTH_SESSION_EXPIRED', stage: 'auth' })
    expect(store.clearCount).toBe(1)
    expect(store.saved).toHaveLength(0)
    expect(service.getSummary()).toEqual({ profiles: [], valid: false, persistence: 'none' })

    const second = await service.restore()
    expect(second).toEqual({ profiles: [], valid: false, persistence: 'none' })
    expect(server.requests).toHaveLength(2)
  })

  it('restores an empty summary without touching the server when nothing is stored', async () => {
    const server = await startServer()
    const store = new MemoryCredentialStore()
    const service = new AuthService({ endpoint: server.endpoint, store })

    const summary = await service.restore()

    expect(summary).toEqual({ profiles: [], valid: false, persistence: 'none' })
    expect(server.requests).toHaveLength(0)
  })

  it('downgrades to memory persistence when the credential store fails to load', async () => {
    const server = await startServer()
    server.respond((_request, response) => sendJson(response, 200, authPayload()))
    const store = new MemoryCredentialStore()
    store.loadError = new Error('synthetic keychain failure')
    const service = new AuthService({ endpoint: server.endpoint, store })

    const afterFailedRestore = await service.restore()
    expect(afterFailedRestore).toEqual({ profiles: [], valid: false, persistence: 'none' })

    const summary = await service.login(USERNAME, PASSWORD)
    expect(summary.valid).toBe(true)
    expect(summary.persistence).toBe('memory')
    expect(store.saveAttempts).toBe(0)
    expect(store.saved).toHaveLength(0)
  })

  it('logs out by invalidating the token and clearing the store', async () => {
    const server = await startServer()
    server.respond((request, response) => {
      if (request.path === '/authserver/authenticate') {
        sendJson(response, 200, authPayload())
        return
      }
      if (request.path === '/authserver/invalidate') {
        sendEmpty(response, 204)
        return
      }
      sendJson(response, 404, {})
    })
    const store = new MemoryCredentialStore()
    const service = new AuthService({ endpoint: server.endpoint, store })
    await service.login(USERNAME, PASSWORD)

    const summary = await service.logout()

    expect(summary).toEqual({ profiles: [], valid: false, persistence: 'none' })
    expect(server.requests.map((request) => request.path)).toEqual([
      '/authserver/authenticate',
      '/authserver/invalidate'
    ])
    expect(server.requests[1].body).toEqual({
      accessToken: ACCESS_TOKEN,
      clientToken: CLIENT_TOKEN
    })
    expect(store.clearCount).toBe(1)
    expect(store.saved).toHaveLength(0)

    const again = await service.logout()
    expect(again).toEqual({ profiles: [], valid: false, persistence: 'none' })
    expect(server.requests).toHaveLength(2)
  })

  it('keeps logout local when the auth server is unreachable', async () => {
    const server = await startServer()
    server.respond((_request, response) => sendJson(response, 200, authPayload()))
    const store = new MemoryCredentialStore()
    const service = new AuthService({ endpoint: server.endpoint, store })
    await service.login(USERNAME, PASSWORD)
    await server.stop()

    const summary = await service.logout()

    expect(summary).toEqual({ profiles: [], valid: false, persistence: 'none' })
    expect(store.clearCount).toBe(1)
    expect(store.saved).toHaveLength(0)
  })

  it('reports secure, memory, and none persistence for the store lifecycle', async () => {
    const server = await startServer()
    server.respond((_request, response) => sendJson(response, 200, authPayload()))

    const noStore = new AuthService({ endpoint: server.endpoint, store: null })
    expect(noStore.getSummary()).toEqual({ profiles: [], valid: false, persistence: 'none' })
    const memorySummary = await noStore.login(USERNAME, PASSWORD)
    expect(memorySummary.persistence).toBe('memory')

    const insecureStore = new MemoryCredentialStore(false)
    const insecureService = new AuthService({ endpoint: server.endpoint, store: insecureStore })
    const insecureSummary = await insecureService.login(USERNAME, PASSWORD)
    expect(insecureSummary.persistence).toBe('memory')
    expect(insecureStore.saveAttempts).toBe(0)

    const failingStore = new MemoryCredentialStore(true)
    failingStore.saveError = new Error('synthetic save failure')
    const failingService = new AuthService({ endpoint: server.endpoint, store: failingStore })
    const failedSaveSummary = await failingService.login(USERNAME, PASSWORD)
    expect(failedSaveSummary.valid).toBe(true)
    expect(failedSaveSummary.persistence).toBe('memory')
    expect(failingStore.saveAttempts).toBe(1)
    expect(failingStore.saved).toHaveLength(0)
  })

  it('maps auth server HTTP failures to business errors', async () => {
    const server = await startServer()
    let status = 400
    server.respond((_request, response) => sendJson(response, status, {}))
    const service = new AuthService({ endpoint: server.endpoint })

    for (const code of [400, 401, 403]) {
      status = code
      const error = await rejectionOf(service.login(USERNAME, PASSWORD))
      expect(error).toMatchObject({ code: 'AUTH_INVALID_CREDENTIALS', stage: 'auth' })
    }

    for (const code of [500, 503]) {
      status = code
      const error = await rejectionOf(service.login(USERNAME, PASSWORD))
      expect(error).toMatchObject({
        code: 'AUTH_SERVER_ERROR',
        stage: 'auth',
        context: { phase: 'login', status: code }
      })
    }

    const store = new MemoryCredentialStore()
    store.seed(storedSession())
    status = 500
    const sessionService = new AuthService({ endpoint: server.endpoint, store })
    const sessionError = await rejectionOf(sessionService.restore())
    expect(sessionError).toMatchObject({
      code: 'AUTH_SERVER_ERROR',
      context: { phase: 'session', status: 500 }
    })
  })

  it('maps contract errors, network failures, and timeouts to auth business errors', async () => {
    const contractServer = await startServer()
    contractServer.respond((_request, response) => sendJson(response, 200, {}))
    const contractService = new AuthService({ endpoint: contractServer.endpoint })
    const contractError = await rejectionOf(contractService.login(USERNAME, PASSWORD))
    expect(contractError).toMatchObject({
      code: 'AUTH_SERVER_ERROR',
      context: { phase: 'login', reason: 'contract' }
    })

    const timeoutServer = await startServer()
    timeoutServer.respond(() => {
      // Never respond so the injected timeout fires.
    })
    const timeoutService = new AuthService({ endpoint: timeoutServer.endpoint, timeoutMs: 100 })
    const timeoutError = await rejectionOf(timeoutService.login(USERNAME, PASSWORD))
    expect(timeoutError).toMatchObject({
      code: 'AUTH_NETWORK',
      context: { phase: 'login', timedOut: true }
    })

    const networkServer = await startServer()
    const offlineEndpoint = networkServer.endpoint
    await networkServer.stop()
    const networkService = new AuthService({ endpoint: offlineEndpoint })
    const networkError = await rejectionOf(networkService.login(USERNAME, PASSWORD))
    expect(networkError).toMatchObject({
      code: 'AUTH_NETWORK',
      context: { phase: 'login', timedOut: false }
    })
  })
})

describe('AuthService multi-account', () => {
  const ACCOUNT_B_TOKEN = 'ACCESS-TOKEN-SYNTHETIC-B'

  function multiAccountResponder(
    validate: (token: string) => number = () => 204
  ): (request: RecordedRequest, response: ServerResponse) => void {
    return (request, response) => {
      if (request.path === '/authserver/authenticate') {
        const body = request.body as { username: string; clientToken: string }
        const isB = body.username === 'user-b'
        sendJson(
          response,
          200,
          authPayload({
            accessToken: isB ? ACCOUNT_B_TOKEN : ACCESS_TOKEN,
            clientToken: body.clientToken,
            availableProfiles: [isB ? PROFILE_B : PROFILE_A],
            selectedProfile: isB ? PROFILE_B : PROFILE_A
          })
        )
        return
      }
      if (request.path === '/authserver/validate') {
        const body = request.body as { accessToken: string }
        sendEmpty(response, validate(body.accessToken))
        return
      }
      sendEmpty(response, 204)
    }
  }

  it('keeps the previous account when logging in with another one and persists both', async () => {
    const server = await startServer()
    server.respond(multiAccountResponder())
    const store = new MemoryCredentialStore()
    const service = new AuthService({ endpoint: server.endpoint, store })

    await service.login('user-a', PASSWORD)
    const summary = await service.login('user-b', PASSWORD)

    expect(summary.accountName).toBe(PROFILE_B.name)
    expect(summary.savedAccounts).toEqual([
      { key: PROFILE_A.id, name: PROFILE_A.name, profileCount: 1 }
    ])
    expect(JSON.stringify(summary)).not.toContain(ACCESS_TOKEN)
    const persisted = store.saved[store.saved.length - 1]
    expect(persisted.accessToken).toBe(ACCOUNT_B_TOKEN)
    expect(persisted.savedAccounts).toHaveLength(1)
    expect(persisted.savedAccounts?.[0].accessToken).toBe(ACCESS_TOKEN)
  })

  it('switches to a saved account and keeps the previous one in the list', async () => {
    const server = await startServer()
    server.respond(multiAccountResponder())
    const store = new MemoryCredentialStore()
    const service = new AuthService({ endpoint: server.endpoint, store })
    await service.login('user-a', PASSWORD)
    await service.login('user-b', PASSWORD)

    const switched = await service.switchAccount(PROFILE_A.id)

    expect(switched.accountName).toBe(PROFILE_A.name)
    expect(switched.savedAccounts).toEqual([
      { key: PROFILE_B.id, name: PROFILE_B.name, profileCount: 1 }
    ])
    const persisted = store.saved[store.saved.length - 1]
    expect(persisted.accessToken).toBe(ACCESS_TOKEN)
    expect(persisted.savedAccounts?.[0].accessToken).toBe(ACCOUNT_B_TOKEN)

    const unknown = await rejectionOf(service.switchAccount('f'.repeat(32)))
    expect(unknown).toMatchObject({ code: 'AUTH_PROFILE_INVALID' })
  })

  it('falls back to the previous account when the switch target has expired', async () => {
    const server = await startServer()
    server.respond((request, response) => {
      if (request.path === '/authserver/validate' || request.path === '/authserver/refresh') {
        const body = request.body as { accessToken: string }
        if (body.accessToken === ACCESS_TOKEN) {
          sendJson(response, 403, {})
          return
        }
      }
      multiAccountResponder()(request, response)
    })
    const service = new AuthService({
      endpoint: server.endpoint,
      store: new MemoryCredentialStore()
    })
    await service.login('user-a', PASSWORD)
    await service.login('user-b', PASSWORD)

    const error = await rejectionOf(service.switchAccount(PROFILE_A.id))

    expect(error).toMatchObject({ code: 'AUTH_SESSION_EXPIRED' })
    const summary = service.getSummary()
    expect(summary.accountName).toBe(PROFILE_B.name)
    expect(summary.savedAccounts).toBeUndefined()
  })

  it('removes saved accounts and promotes the next one on logout', async () => {
    const server = await startServer()
    server.respond(multiAccountResponder())
    const store = new MemoryCredentialStore()
    const service = new AuthService({ endpoint: server.endpoint, store })
    await service.login('user-a', PASSWORD)
    await service.login('user-b', PASSWORD)

    const afterLogout = await service.logout()
    expect(afterLogout.accountName).toBe(PROFILE_A.name)
    expect(afterLogout.savedAccounts).toBeUndefined()
    expect(store.clearCount).toBe(0)

    await service.login('user-b', PASSWORD)
    const afterRemove = await service.removeAccount(PROFILE_A.id)
    expect(afterRemove.accountName).toBe(PROFILE_B.name)
    expect(afterRemove.savedAccounts).toBeUndefined()
    expect(await rejectionOf(service.removeAccount(PROFILE_A.id))).toMatchObject({
      code: 'AUTH_PROFILE_INVALID'
    })
  })

  it('restores saved accounts from the credential store', async () => {
    const server = await startServer()
    server.respond(multiAccountResponder())
    const store = new MemoryCredentialStore()
    store.seed(
      storedSession({
        savedAccounts: [
          {
            schemaVersion: 1,
            accessToken: ACCOUNT_B_TOKEN,
            clientToken: 'CLIENT-B',
            profiles: [PROFILE_B],
            selectedProfileId: PROFILE_B.id
          }
        ]
      })
    )
    const service = new AuthService({ endpoint: server.endpoint, store })

    const summary = await service.restore()

    expect(summary.accountName).toBe(PROFILE_A.name)
    expect(summary.savedAccounts).toEqual([
      { key: PROFILE_B.id, name: PROFILE_B.name, profileCount: 1 }
    ])
  })
})
