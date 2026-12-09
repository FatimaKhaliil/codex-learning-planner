import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import http from 'node:http'
import test from 'node:test'
import type { TestContext } from 'node:test'
import {
  createEvaluationClient, createLoopbackTransport, EVALUATION_EMAIL, EVALUATION_PORTS,
  EVALUATION_PROJECT, EVALUATION_REQUEST_TIMEOUT_MS, EVALUATION_UID,
  EVALUATION_COVERAGE_TIMEOUT_MAX_MS,
  EVALUATION_IDENTITY_RESPONSE_LIMIT_BYTES, EVALUATION_RESPONSE_LIMIT_BYTES,
  EvaluationSetupError, createBaseline,
} from '../scripts/evaluation-data-core.mjs'

// Deterministic transport doubles and virtual timers only. No sockets, Firebase
// requests, account files or real credentials are used by these regressions.
const authBase = `/identitytoolkit.googleapis.com/v1/projects/${EVALUATION_PROJECT}/accounts`
const database = `projects/${EVALUATION_PROJECT}/databases/(default)`
const collection = `${database}/documents/users/${EVALUATION_UID}/tasks`
const ready = { service: 'auth', method: 'GET', path: '/' } as const

function fixture(t: TestContext, destroyError?: Error) {
  const calls: any[] = []
  const events: any[] = []
  t.mock.timers.enable({ apis: ['setTimeout'] })
  t.after(() => t.mock.timers.reset())
  t.mock.method(http, 'request', (options: any, callback: any) => {
    const outgoing = new EventEmitter() as any
    outgoing.destroyCount = 0
    outgoing.destroy = () => {
      outgoing.destroyCount++
      if (destroyError) outgoing.emit('error', destroyError)
    }
    outgoing.end = (payload: unknown) => { outgoing.payload = payload }
    const call = { options, outgoing, callback }
    calls.push(call)
    return outgoing
  })
  const response = (call = calls.at(-1), status = 200) => {
    const incoming = new EventEmitter() as any
    incoming.statusCode = status
    incoming.complete = false
    incoming.destroy = () => { incoming.emit('close') }
    call.callback(incoming)
    return incoming
  }
  const finish = (value: unknown = {}, call = calls.at(-1), status = 200) => {
    const incoming = response(call, status)
    incoming.emit('data', Buffer.from(JSON.stringify(value)))
    incoming.complete = true
    incoming.emit('end')
    incoming.emit('close')
  }
  return { calls, events, response, finish,
    transport: createLoopbackTransport({ onDiagnostic: (event: unknown) => events.push(event) }) }
}

test('one 3000ms deadline bounds socket assignment, connection, headers and stalled response bodies', async t => {
  assert.equal(EVALUATION_REQUEST_TIMEOUT_MS, 3000)
  for (const phase of ['waiting-socket', 'connecting', 'waiting-headers', 'reading-response']) {
    await t.test(phase, async child => {
      const mock = fixture(child)
      const pending = mock.transport(ready)
      if (phase === 'connecting' || phase === 'waiting-headers') {
        const socket = new EventEmitter() as any
        socket.connecting = phase === 'connecting'
        mock.calls[0].outgoing.emit('socket', socket)
      }
      if (phase === 'reading-response') mock.response()
      const rejected = assert.rejects(pending, (error: any) => {
        assert.ok(error instanceof EvaluationSetupError)
        assert.equal(error.code, 'evaluation/emulator-timeout')
        assert.equal(error.diagnostic.phase, phase)
        assert.equal(error.diagnostic.step, 'auth-ready')
        assert.equal(error.diagnostic.endpoint, 'http://127.0.0.1:9099/')
        assert.equal(error.diagnostic.timeoutMs, 3000)
        assert.equal(error.diagnostic.status, phase === 'reading-response' ? 200 : null)
        return true
      })
      child.mock.timers.tick(2999)
      assert.equal(mock.calls[0].outgoing.destroyCount, 0)
      child.mock.timers.tick(1)
      await rejected
      assert.equal(mock.calls[0].outgoing.destroyCount, 1)
      assert.deepEqual(mock.events.map(event => event.event), ['request-start', 'request-failed'])
    })
  }
})

test('only an explicitly configured read-only Coverage request gets the bounded longer deadline', async t => {
  const coverage = { service: 'firestore', method: 'GET', path: `/emulator/v1/projects/${EVALUATION_PROJECT}:ruleCoverage` }
  await t.test('explicit legacy Coverage retains its 3000ms transport default', async child => {
    const mock = fixture(child)
    const pending = mock.transport(coverage)
    const rejected = assert.rejects(pending, (error: any) => {
      assert.equal(error.code, 'evaluation/emulator-timeout')
      assert.equal(error.diagnostic.step, 'firestore-coverage')
      assert.equal(error.diagnostic.timeoutMs, 3000)
      return true
    })
    child.mock.timers.tick(3000)
    await rejected
  })
  await t.test('explicit legacy Coverage may use a bounded alternate deadline of 10000ms', async child => {
    const mock = fixture(child)
    assert.equal(EVALUATION_COVERAGE_TIMEOUT_MAX_MS, 10000)
    const transport = createLoopbackTransport({ coverageTimeoutMs: 10000,
      onDiagnostic: (event: unknown) => mock.events.push(event) })
    const slowSuccess = transport(coverage)
    child.mock.timers.tick(4000)
    assert.equal(mock.calls[0].outgoing.destroyCount, 0)
    mock.finish({ report: [] })
    assert.deepEqual(await slowSuccess, { report: [] })
    const stalled = transport(coverage)
    const rejected = assert.rejects(stalled, (error: any) => {
      assert.equal(error.diagnostic.timeoutMs, 10000)
      assert.equal(error.code, 'evaluation/emulator-timeout')
      return true
    })
    child.mock.timers.tick(9999)
    assert.equal(mock.calls[1].outgoing.destroyCount, 0)
    child.mock.timers.tick(1)
    await rejected
    assert.equal(mock.events.filter(event => event.event === 'request-start').every(event => event.timeoutMs === 10000), true)
  })
  await t.test('Auth, Hub, ordinary Firestore reads and identity probes retain 3000ms', async child => {
    const mock = fixture(child)
    const transport = createLoopbackTransport({ coverageTimeoutMs: 10000 })
    for (const request of [ready, { service: 'hub', method: 'GET', path: '/emulators' },
      { service: 'firestore', method: 'GET', path: `/v1/${collection}?pageSize=1000` },
      { service: 'firestore', method: 'GET', path: `/v1/${database}/documents/evaluation-preflight-probes/${'a'.repeat(32)}` }]) {
      const pending = transport(request)
      const rejected = assert.rejects(pending, (error: any) => {
        assert.equal(error.diagnostic.timeoutMs, 3000)
        assert.notEqual(error.diagnostic.step, 'firestore-coverage')
        return true
      })
      child.mock.timers.tick(3000)
      await rejected
    }
    assert.equal(mock.calls.length, 4)
  })
})

test('invalid Coverage budgets are rejected without creating any HTTP request', t => {
  const mock = fixture(t)
  for (const coverageTimeoutMs of [2999, 10001, Infinity, NaN, '10000', null]) {
    assert.throws(() => createLoopbackTransport({ coverageTimeoutMs: coverageTimeoutMs as any }),
      { code: 'evaluation/invalid-timeout-policy' })
  }
  assert.equal(mock.calls.length, 0)
})

test('partial response activity cannot extend the total deadline or produce late success', async t => {
  const mock = fixture(t)
  const pending = mock.transport(ready)
  const incoming = mock.response()
  const rejected = assert.rejects(pending, (error: any) => {
    assert.equal(error.code, 'evaluation/emulator-timeout')
    assert.equal(error.diagnostic.receivedBytes, Buffer.byteLength('{"publicTest":true'))
    assert.equal(error.diagnostic.phase, 'reading-response')
    return true
  })
  incoming.emit('data', Buffer.from('{"publicTest":'))
  t.mock.timers.tick(1700)
  incoming.emit('data', Buffer.from('true'))
  t.mock.timers.tick(1300)
  await rejected
  incoming.emit('data', Buffer.from('}'))
  incoming.complete = true
  incoming.emit('end')
  t.mock.timers.tick(10000)
  assert.deepEqual(mock.events.map(event => event.event), ['request-start', 'request-failed'])
})

test('completed and failed requests cancel their deadline and emit exactly one terminal event', async t => {
  const mock = fixture(t)
  const successful = mock.transport(ready)
  mock.finish({ publicTest: true })
  assert.deepEqual(await successful, { publicTest: true })
  t.mock.timers.tick(6000)
  assert.equal(mock.calls[0].outgoing.destroyCount, 0)
  const failed = mock.transport(ready)
  const rejected = assert.rejects(failed, (error: any) => {
    assert.equal(error.code, 'evaluation/emulator-unavailable')
    assert.equal(error.diagnostic.networkCode, 'ECONNREFUSED')
    return true
  })
  mock.calls[1].outgoing.emit('error', Object.assign(new Error('not exported'), { code: 'ECONNREFUSED' }))
  await rejected
  t.mock.timers.tick(6000)
  assert.equal(mock.calls[1].outgoing.destroyCount, 1)
  assert.deepEqual(mock.events.map(event => [event.request, event.event]), [
    [1, 'request-start'], [1, 'request-complete'], [2, 'request-start'], [2, 'request-failed'],
  ])
})

test('synchronous destroy errors cannot replace a timeout or cause duplicate failure diagnostics', async t => {
  const mock = fixture(t, Object.assign(new Error('private native error'), { code: 'ECONNRESET' }))
  const pending = mock.transport(ready)
  const rejected = assert.rejects(pending, (error: any) => {
    assert.equal(error.code, 'evaluation/emulator-timeout')
    assert.equal(Object.hasOwn(error.diagnostic, 'networkCode'), false)
    return true
  })
  t.mock.timers.tick(3000)
  await rejected
  assert.equal(mock.calls[0].outgoing.destroyCount, 1)
  assert.equal(mock.events.filter(event => event.event === 'request-failed').length, 1)
})

test('aborted or incomplete response close fails promptly and never leaves a live deadline', async t => {
  for (const event of ['aborted', 'close']) {
    await t.test(event, async child => {
      const mock = fixture(child)
      const pending = mock.transport(ready)
      const incoming = mock.response()
      const rejected = assert.rejects(pending, { code: 'evaluation/emulator-unavailable' })
      incoming.emit('data', Buffer.from('{'))
      incoming.emit(event)
      await rejected
      incoming.emit('error', Object.assign(new Error('not exported'), { code: 'ECONNRESET' }))
      child.mock.timers.tick(10000)
      assert.equal(mock.events.filter(item => item.event === 'request-failed').length, 1)
    })
  }
})

test('diagnostics redact request bodies, task IDs, page tokens, response data and native error text', async t => {
  const mock = fixture(t)
  const secret = 'private-password-token-task-identifier'
  const cases = [
    { service: 'auth', method: 'POST', path: authBase,
      body: { localId: EVALUATION_UID, email: EVALUATION_EMAIL, password: secret } },
    { service: 'firestore', method: 'GET', path: `/v1/${collection}?pageSize=1000&pageToken=${secret}` },
    { service: 'firestore', method: 'DELETE', path: `/v1/${collection}/${secret}` },
  ]
  for (const request of cases) {
    const pending = mock.transport(request)
    const rejected = assert.rejects(pending, (error: any) => {
      const serialized = JSON.stringify({ error, events: mock.events }) + String(error)
      for (const forbidden of [secret, EVALUATION_UID, EVALUATION_EMAIL, 'Authorization', 'passwordHash', 'pageToken']) {
        assert.equal(serialized.includes(forbidden), false, forbidden)
      }
      assert.equal(Object.hasOwn(error.diagnostic, 'networkCode'), false)
      assert.ok(Object.isFrozen(error.diagnostic))
      return true
    })
    const incoming = mock.response(undefined, 500)
    incoming.emit('data', Buffer.from(JSON.stringify({ passwordHash: secret, token: secret })))
    incoming.emit('error', Object.assign(new Error(secret), { code: secret }))
    await rejected
  }
})

test('POST framing retains exact UTF-8 byte length and payload while exposing no task contents', async t => {
  const mock = fixture(t)
  const body = { writes: [{ update: { name: `${collection}/A01`,
    fields: { title: { stringValue: 'Übungsblatt 🍀 – keine Diagnoseausgabe' } } }, currentDocument: { exists: false } }] }
  const pending = mock.transport({ service: 'firestore', method: 'POST', path: `/v1/${database}/documents:commit`, body })
  const call = mock.calls[0]
  assert.equal(call.outgoing.payload, JSON.stringify(body))
  assert.equal(call.options.headers['Content-Length'], Buffer.byteLength(call.outgoing.payload))
  assert.ok(Buffer.byteLength(call.outgoing.payload) > call.outgoing.payload.length)
  assert.equal(call.options.headers['Content-Type'], 'application/json')
  mock.finish({ publicCommit: true })
  await pending
  assert.equal(JSON.stringify(mock.events).includes('Übungsblatt'), false)
  assert.equal(mock.events[0].step, 'task-create')
})

test('allowed request types retain fixed IPv4 endpoints and correlate safe operation templates', async t => {
  const mock = fixture(t)
  const requests = [
    { ...ready, step: 'auth-ready' },
    { service: 'auth', method: 'GET', path: `/emulator/v1/projects/${EVALUATION_PROJECT}/config`, step: 'auth-config' },
    { service: 'auth', method: 'POST', path: `${authBase}:lookup`,
      body: { localId: [EVALUATION_UID], email: [EVALUATION_EMAIL] }, step: 'account-lookup' },
    { service: 'auth', method: 'POST', path: `${authBase}:update`,
      body: { localId: EVALUATION_UID, deleteAttribute: ['DISPLAY_NAME'] }, step: 'account-clear-name' },
    { service: 'firestore', method: 'GET', path: `/emulator/v1/projects/${EVALUATION_PROJECT}:ruleCoverage`, step: 'firestore-coverage' },
    { service: 'hub', method: 'GET', path: '/emulators', step: 'emulator-registry' },
  ] as const
  for (const request of requests) {
    const pending = mock.transport(request)
    const options = mock.calls.at(-1).options
    assert.equal(options.hostname, '127.0.0.1')
    assert.equal(options.family, 4)
    assert.equal(options.port, EVALUATION_PORTS[request.service])
    assert.equal(options.agent, false)
    assert.equal(options.path, request.path)
    mock.finish()
    await pending
    const event = mock.events.at(-1)
    assert.equal(event.step, request.step)
    assert.equal(event.request, mock.calls.length)
    assert.equal(event.method, request.method)
    assert.ok(event.endpoint.startsWith(`http://127.0.0.1:${options.port}/`))
  }
  const before = mock.calls.length
  await assert.rejects(mock.transport({ service: 'auth', method: 'GET', path: 'https://private.invalid/token' }),
    { code: 'evaluation/out-of-scope-request' })
  assert.equal(mock.calls.length, before)
  assert.equal(mock.events.length, before * 2)
})

test('a failing diagnostic renderer cannot change success or failure semantics', async t => {
  const mock = fixture(t)
  let renderCalls = 0
  const transport = createLoopbackTransport({ onDiagnostic: () => {
    renderCalls++
    throw new Error('private-renderer-text')
  } })
  const successful = transport(ready)
  mock.finish({ publicTest: true })
  assert.deepEqual(await successful, { publicTest: true })
  const failed = transport(ready)
  const rejected = assert.rejects(failed, (error: any) => {
    assert.equal(error.code, 'evaluation/emulator-timeout')
    assert.equal(String(error).includes('private-renderer-text'), false)
    return true
  })
  t.mock.timers.tick(3000)
  await rejected
  assert.equal(renderCalls, 4)
})

const probeBase = `/v1/${database}/documents/evaluation-preflight-probes/`
const probe = { service: 'firestore', method: 'GET', path: probeBase + 'a'.repeat(32) }
const missingForPath = (path: string) => ({ error: { code: 404, status: 'NOT_FOUND',
  message: `Document (${path.slice(4)}) not found.` } })
const missingProbe = missingForPath(probe.path)

test('ordinary Coverage retains its exact 8MiB cap instead of accepting the reported oversized response', async t => {
  const mock = fixture(t)
  assert.equal(EVALUATION_RESPONSE_LIMIT_BYTES, 8388608)
  const pending = mock.transport({ service: 'firestore', method: 'GET',
    path: `/emulator/v1/projects/${EVALUATION_PROJECT}:ruleCoverage` })
  const rejected = assert.rejects(pending, (error: any) => {
    assert.equal(error.code, 'evaluation/response-too-large')
    assert.equal(error.diagnostic.receivedBytes, 8454093)
    assert.equal(error.diagnostic.responseLimitBytes, 8388608)
    assert.equal(error.diagnostic.step, 'firestore-coverage')
    return true
  })
  const incoming = mock.response()
  incoming.emit('data', Buffer.alloc(8388608, ' '))
  incoming.emit('data', Buffer.alloc(65485, ' '))
  await rejected
  assert.equal(mock.calls[0].outgoing.destroyCount, 1)
})

test('a bounded Firestore probe accepts only a complete 404 NOT_FOUND JSON response within 64KiB', async t => {
  const mock = fixture(t)
  assert.equal(EVALUATION_IDENTITY_RESPONSE_LIMIT_BYTES, 65536)
  const json = Buffer.from(JSON.stringify(missingProbe))
  const pending = mock.transport(probe)
  const incoming = mock.response(undefined, 404)
  incoming.emit('data', json.subarray(0, 7))
  incoming.emit('data', json.subarray(7))
  incoming.emit('data', Buffer.alloc(65536 - json.length, ' '))
  incoming.complete = true; incoming.emit('end'); incoming.emit('close')
  assert.deepEqual(await pending, missingProbe)
  const event = mock.events.at(-1)
  assert.equal(event.event, 'request-complete')
  assert.equal(event.status, 404)
  assert.equal(event.responseLimitBytes, 65536)
  assert.equal(event.timeoutMs, 3000)
  assert.equal(event.receivedBytes, 65536)
  assert.equal(event.step, 'firestore-identity')
  assert.equal(event.endpoint, `http://127.0.0.1:8081${probeBase}{probe}`)
  assert.equal(JSON.stringify(mock.events).includes('a'.repeat(32)), false)
  assert.equal(JSON.stringify(mock.events).includes(missingProbe.error.message), false)
})

test('oversized probes stop at their independent small cap and cannot produce a later successful event', async t => {
  const mock = fixture(t)
  const pending = mock.transport(probe)
  const rejected = assert.rejects(pending, (error: any) => {
    assert.equal(error.code, 'evaluation/response-too-large')
    assert.equal(error.diagnostic.responseLimitBytes, 65536)
    assert.equal(error.diagnostic.receivedBytes, 65537)
    assert.equal(error.diagnostic.step, 'firestore-identity')
    return true
  })
  const incoming = mock.response(undefined, 404)
  incoming.emit('data', Buffer.alloc(65537, ' '))
  await rejected
  incoming.complete = true; incoming.emit('end'); incoming.emit('close')
  t.mock.timers.tick(10000)
  assert.deepEqual(mock.events.map(event => event.event), ['request-start', 'request-failed'])
})

test('invalid probe JSON, wrong error envelopes, redirects and unexpected document success all fail closed', async t => {
  const mock = fixture(t)
  const cases: [number, string, string][] = [
    [404, '<html>not found</html>', 'evaluation/invalid-emulator-response'],
    [404, '', 'evaluation/firestore-emulator-not-identified'],
    ...[null, [], {}, { error: null }, { error: [] },
      { error: { ...missingProbe.error, code: '404' } },
      { error: { ...missingProbe.error, status: 'PERMISSION_DENIED' } },
      { error: { ...missingProbe.error, message: 'Document not found.' } },
      missingForPath(probe.path.replace(EVALUATION_PROJECT, 'wrong-project')),
      missingForPath(probeBase + 'b'.repeat(32)),
      { error: { ...missingProbe.error, message: '' } },
      { error: { ...missingProbe.error, message: 'x'.repeat(2049) } },
      { ...missingProbe, document: { fields: 'private' } },
    ].map(value => [404, JSON.stringify(value), 'evaluation/firestore-emulator-not-identified'] as [number, string, string]),
    [200, JSON.stringify(missingProbe), 'evaluation/emulator-http-error'],
    [200, JSON.stringify({ name: 'private', fields: {} }), 'evaluation/emulator-http-error'],
    [302, '{}', 'evaluation/emulator-http-error'],
    [500, JSON.stringify(missingProbe), 'evaluation/emulator-http-error'],
  ]
  for (const [status, raw, code] of cases) {
    const pending = mock.transport(probe)
    const rejected = assert.rejects(pending, (error: any) => {
      assert.equal(error.code, code)
      if (raw) assert.equal(JSON.stringify(error).includes(raw), false)
      return true
    })
    const incoming = mock.response(undefined, status)
    incoming.emit('data', Buffer.from(raw))
    incoming.complete = true; incoming.emit('end'); incoming.emit('close')
    await rejected
  }
})

test('probe scope rejects foreign projects, users, arbitrary IDs, query strings, request bodies and every mutation', async t => {
  const mock = fixture(t)
  for (const request of [
    { ...probe, path: probe.path.replace(EVALUATION_PROJECT, 'real-project') },
    { ...probe, path: `/v1/${database}/documents/users/${EVALUATION_UID}/tasks/A01` },
    { ...probe, path: probeBase + '../users' },
    { ...probe, path: probeBase + 'short' },
    { ...probe, path: probe.path + '?mask.fieldPaths=secret' },
    { ...probe, path: probe.path + '/nested' },
    { ...probe, method: 'HEAD' }, { ...probe, method: 'DELETE' },
    { ...probe, method: 'POST' }, { ...probe, body: {} },
  ]) await assert.rejects(mock.transport(request), { code: 'evaluation/out-of-scope-request' })
  assert.equal(mock.calls.length, 0)
  assert.equal(mock.events.length, 0)
})

test('the shared default performs a fresh Hub and random read-only probe without Coverage', async () => {
  const requests: { service: string; method: string; path: string }[] = []
  const transport = async (request: { service: string; method: string; path: string }) => {
    requests.push(request)
    if (request.service === 'auth' && request.path === '/') return { authEmulator: { ready: true, apiSpec: '/emulator/openapi.json' } }
    if (request.service === 'auth') return { signIn: { allowDuplicateEmails: false }, emailPrivacyConfig: { enableImprovedEmailPrivacy: true } }
    if (request.service === 'hub') return {
      auth: { name: 'auth', host: '127.0.0.1', port: 9099 },
      firestore: { name: 'firestore', host: '127.0.0.1', port: 8081 },
    }
    assert.ok(new RegExp(`^${probeBase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[a-f0-9]{32}$`).test(request.path))
    return missingForPath(request.path)
  }
  const client = createEvaluationClient({ transport })
  // These are isolated preflight repetitions, not measured Firestore operations.
  for (const _size of [100, 500]) for (let repetition = 0; repetition < 10; repetition++) await client.checkEmulators()
  assert.equal(requests.length, 80)
  assert.equal(requests.some(request => request.path.includes('ruleCoverage')), false)
  assert.equal(requests.some(request => request.method !== 'GET' || request.path.includes('/users/')), false)
  const probes = requests.filter(request => request.service === 'firestore')
  assert.equal(new Set(probes.map(request => request.path)).size, 20)
  for (let index = 0; index < requests.length; index += 4) {
    assert.deepEqual(requests.slice(index, index + 4).map(request => request.service), ['auth', 'auth', 'hub', 'firestore'])
  }
})

test('bounded identity requires positive Hub registration before any Firestore probe and rejects invalid policy values', async () => {
  let firestoreCalls = 0
  const transport = async ({ service, path }: { service: string; path: string }) => {
    if (service === 'auth' && path === '/') return { authEmulator: { ready: true, apiSpec: '/emulator/openapi.json' } }
    if (service === 'auth') return { signIn: { allowDuplicateEmails: false }, emailPrivacyConfig: { enableImprovedEmailPrivacy: true } }
    if (service === 'hub') return { auth: { name: 'auth', host: '127.0.0.1', port: 9099 },
      firestore: { name: 'firestore', host: 'firestore.googleapis.com', port: 443 } }
    firestoreCalls++; return missingProbe
  }
  await assert.rejects(createEvaluationClient({ transport }).checkEmulators(),
    { code: 'evaluation/emulator-registry-mismatch' })
  assert.equal(firestoreCalls, 0)
  for (const policy of ['skip', 'head', '', null, false, {}]) {
    assert.throws(() => createEvaluationClient({ transport, firestoreIdentity: policy as any }), { code: 'evaluation/invalid-identity-policy' })
  }
})

async function serveD0Verify(mock: ReturnType<typeof fixture>, passwordMatches: boolean) {
  const date = '2026-11-09'
  const password = 'synthetic_test_password_'.repeat(2)
  const account = { schemaVersion: 1, projectId: EVALUATION_PROJECT, uid: EVALUATION_UID,
    email: EVALUATION_EMAIL, password }
  const client = createEvaluationClient({ onDiagnostic: (event: unknown) => mock.events.push(event) })
  const pending = client.verify(date, account)
  // Attach rejection handling before feeding the deliberately incorrect hash.
  const result = pending.then(value => ({ value, error: null }), error => ({ value: null, error }))
  const replies = [
    { authEmulator: { ready: true, apiSpec: '/emulator/openapi.json' } },
    { signIn: { allowDuplicateEmails: false }, emailPrivacyConfig: { enableImprovedEmailPrivacy: false } },
    { auth: { name: 'auth', host: '127.0.0.1', port: 9099 },
      firestore: { name: 'firestore', host: '127.0.0.1', port: 8081 } },
    null,
    { kind: 'identitytoolkit#GetAccountInfoResponse', users: [{ localId: EVALUATION_UID,
      email: EVALUATION_EMAIL, salt: 'synthetic-salt',
      passwordHash: `fakeHash:salt=synthetic-salt:password=${passwordMatches ? password : 'wrong-synthetic-password'}` }] },
    { documents: createBaseline(date).map(({ id, ...task }) => ({ name: `${collection}/${id}`,
      fields: { ...Object.fromEntries(Object.entries(task).map(([key, value]) => [key, { stringValue: value }])),
        createdAt: { timestampValue: '2026-11-09T12:00:00Z' }, updatedAt: { timestampValue: '2026-11-09T12:00:00Z' } } })) },
  ]
  const count = passwordMatches ? 6 : 5
  for (let index = 0; index < count; index++) {
    for (let tick = 0; tick < 30 && mock.calls.length <= index; tick++) await Promise.resolve()
    assert.equal(mock.calls.length, index + 1, 'each expected native request must be reached sequentially')
    const call = mock.calls[index]
    assert.equal(call.options.hostname, '127.0.0.1')
    assert.equal(call.options.family, 4)
    assert.equal(call.options.path.includes('ruleCoverage'), false)
    if (index === 3) {
      assert.match(call.options.path, /^\/v1\/projects\/demo-learning-planner\/databases\/\(default\)\/documents\/evaluation-preflight-probes\/[a-f0-9]{32}$/)
      mock.finish(missingForPath(call.options.path), call, 404)
    } else mock.finish(replies[index], call)
  }
  const outcome = await result
  assert.equal(mock.calls.length, count)
  for (const [index, call] of mock.calls.entries()) {
    assert.equal(call.options.method, index === 4 ? 'POST' : 'GET')
    if (index === 4) {
      assert.equal(call.options.path, `${authBase}:lookup`)
      assert.deepEqual(JSON.parse(call.outgoing.payload), { localId: [EVALUATION_UID], email: [EVALUATION_EMAIL] })
    }
  }
  const diagnostics = JSON.stringify(mock.events)
  assert.equal(diagnostics.includes(password), false)
  assert.equal(diagnostics.includes('fakeHash'), false)
  assert.equal(diagnostics.includes(EVALUATION_EMAIL), false)
  return outcome
}

test('D0 verify with the actual default HTTP adapter reads the complete baseline without Coverage or writes', async t => {
  // http.request is doubled: this composes the real D0 client and transport,
  // but is neither a live socket test nor Firebase emulator integration.
  const result = await serveD0Verify(fixture(t), true)
  assert.equal(result.error, null)
  assert.deepEqual(result.value, { total: 5, open: 3, inProgress: 1, done: 1, notDone: 4 })
})

test('D0 verify still rejects a password-binding mismatch after a successful default identity probe', async t => {
  const result = await serveD0Verify(fixture(t), false)
  assert.equal(result.value, null)
  assert.ok(result.error instanceof EvaluationSetupError)
  assert.equal(result.error.code, 'evaluation/local-account-password-mismatch')
})
