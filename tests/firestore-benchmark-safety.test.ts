import assert from 'node:assert/strict'
import test from 'node:test'
import { benchmarkIdentity, assertBenchmarkProxySafety, assertBenchmarkPreflight, collectBenchmarkCleanup,
  cleanupBenchmarkDocuments, createBenchmarkPreflight, BENCHMARK_PREFLIGHT_POLICY } from '../scripts/firestore-benchmark-safety.ts'
import { baselineTasks, BenchmarkError, describeBenchmarkFailure } from '../scripts/firestore-benchmark-core.ts'
import type { TaskPage } from '../src/tasks/repository.ts'

test('benchmark identities require a fresh UUID namespace and one of the three fixed sizes', () => {
  const uuid = '26aee51a-d021-4ab3-833c-d67b6f979d03'
  for (const size of [10, 100, 500]) {
    const identity = benchmarkIdentity(uuid, size)
    assert.equal(identity.uid, `e07-perf-${uuid}-n${size}`)
    assert.equal(identity.email, `${identity.uid}@example.test`)
    assert.notEqual(identity.uid, 'eval07-d0')
  }
  for (const [id, size] of [['eval07-d0', 10], [uuid, 50], ['../other', 10], [uuid, 1000]] as const) {
    assert.throws(() => benchmarkIdentity(id, size), { code: 'benchmark/unsafe-environment' })
  }
})

test('proxy guard requires the exact grpc-js loopback bypass and never echoes proxy values', () => {
  assert.doesNotThrow(() => assertBenchmarkProxySafety({}))
  const proxy = 'http://synthetic-user:synthetic-secret@example.invalid:8080'
  assert.doesNotThrow(() => assertBenchmarkProxySafety({ http_proxy: proxy, no_proxy: '127.0.0.1,localhost' }))
  assert.doesNotThrow(() => assertBenchmarkProxySafety({ http_proxy: proxy, no_grpc_proxy: '127.0.0.1', NO_PROXY: '127.0.0.1' }))
  assert.doesNotThrow(() => assertBenchmarkProxySafety({ http_proxy: proxy, no_grpc_proxy: '', no_proxy: '127.0.0.1' }))
  for (const env of [
    { http_proxy: proxy },
    { http_proxy: proxy, NO_PROXY: '127.0.0.1' },
    { http_proxy: proxy, no_proxy: '*' },
    { http_proxy: proxy, no_proxy: '127.0.0.1:8081' },
    { http_proxy: proxy, no_proxy: 'localhost, 127.0.0.1' },
    { http_proxy: proxy, no_proxy: '127.0.0.1', no_grpc_proxy: 'localhost' },
    { http_proxy: proxy, no_proxy: '127.0.0.1', NO_PROXY: 'localhost' },
  ]) assert.throws(() => assertBenchmarkProxySafety(env), error => {
    assert.equal((error as { code: string }).code, 'benchmark/unsafe-environment')
    assert.equal(String(error).includes(proxy), false)
    assert.equal(String(error).includes('synthetic-secret'), false)
    return true
  })
})

const coverageEndpoint = 'http://127.0.0.1:8081/emulator/v1/projects/demo-learning-planner:ruleCoverage'
const coverageFailure = (code = 'evaluation/emulator-timeout') => ({
  code, message: 'do not expose synthetic-secret',
  diagnostic: { step: 'firestore-coverage', endpoint: coverageEndpoint,
    phase: 'waiting-headers', timeoutMs: 10000, elapsedMs: 10001, networkCode: 'ECONNREFUSED' },
})

test('preflight preserves timeout, HTTP, identity and network errors without logging raw messages', async () => {
  for (const code of ['evaluation/emulator-timeout', 'evaluation/emulator-http-error',
    'evaluation/invalid-emulator-response', 'evaluation/emulator-unavailable',
    'evaluation/emulator-registry-mismatch']) {
    await assert.rejects(assertBenchmarkPreflight(async () => { throw coverageFailure(code) }, {}), error => {
      assert.deepEqual(describeBenchmarkFailure(error), {
        errorCode: 'benchmark/preflight-failed', originalErrorCode: code,
        diagnosticStep: 'firestore-coverage', diagnosticEndpoint: coverageEndpoint,
        diagnosticPhase: 'waiting-headers', diagnosticTimeoutMs: 10000,
        diagnosticElapsedMs: 10001, diagnosticNetworkCode: 'ECONNREFUSED',
      })
      assert.equal(JSON.stringify(error).includes('synthetic-secret'), false)
      return true
    })
  }
})

test('unsafe proxy fails before preflight can access an endpoint', async () => {
  let called = false
  await assert.rejects(assertBenchmarkPreflight(async () => { called = true }, {
    http_proxy: 'http://proxy.invalid',
  }), { code: 'benchmark/unsafe-environment' })
  assert.equal(called, false)
})

test('failed cleanup preflight forbids document and account writes but releases every local resource', async () => {
  const calls: string[] = []
  const failures = await collectBenchmarkCleanup([
    { stage: 'remote-preflight', run: async () => {
      calls.push('preflight')
      await assertBenchmarkPreflight(async () => { throw coverageFailure() }, {})
    } },
    { stage: 'documents', run: () => { calls.push('documents') } },
    { stage: 'account', run: () => { calls.push('account') } },
  ], [
    { stage: 'local-signout', run: () => { calls.push('signout') } },
    { stage: 'local-firestore-terminate', run: () => { calls.push('terminate') } },
    { stage: 'local-app-delete', run: () => { calls.push('deleteApp') } },
  ], errors => { calls.push('journal'); assert.equal(errors.length, 1) })
  assert.deepEqual(calls, ['preflight', 'signout', 'terminate', 'deleteApp', 'journal'])
  assert.equal(failures[0]?.stage, 'remote-preflight')
  assert.equal(failures[0]?.errorCode, 'benchmark/preflight-failed')
  assert.equal(failures[0]?.originalErrorCode, 'evaluation/emulator-timeout')
  const finalFailure = describeBenchmarkFailure(new BenchmarkError('benchmark/cleanup-failed', failures[0]))
  assert.equal(finalFailure.errorCode, 'benchmark/cleanup-failed')
  assert.equal(finalFailure.originalErrorCode, 'evaluation/emulator-timeout')
  assert.equal(finalFailure.diagnosticEndpoint, coverageEndpoint)
})

test('document cleanup failure forbids account deletion and preserves independent local and journal failures', async () => {
  const calls: string[] = []
  const failures = await collectBenchmarkCleanup([
    { stage: 'remote-preflight', run: () => { calls.push('preflight') } },
    { stage: 'documents', run: () => { calls.push('documents'); throw { code: 'permission-denied' } } },
    { stage: 'account', run: () => { calls.push('account') } },
  ], [
    { stage: 'local-signout', run: () => { calls.push('signout'); throw { code: 'auth/network-request-failed' } } },
    { stage: 'local-firestore-terminate', run: () => { calls.push('terminate') } },
    { stage: 'local-app-delete', run: () => { calls.push('deleteApp'); throw new Error('synthetic-secret') } },
  ], () => { calls.push('journal'); throw new BenchmarkError('benchmark/output-failed') })
  assert.deepEqual(calls, ['preflight', 'documents', 'signout', 'terminate', 'deleteApp', 'journal'])
  assert.deepEqual(failures.map(({ stage, errorCode }) => [stage, errorCode]), [
    ['documents', 'firebase/permission-denied'], ['local-signout', 'firebase/auth/network-request-failed'],
    ['local-app-delete', 'benchmark/operation-failed'], ['journal', 'benchmark/output-failed'],
  ])
  assert.equal(JSON.stringify(failures).includes('synthetic-secret'), false)
})

test('account-delete timeout retains its own endpoint and cleanup stage', async () => {
  const endpoint = 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/projects/demo-learning-planner/accounts:delete'
  const failures = await collectBenchmarkCleanup([
    { stage: 'remote-preflight', run: () => {} },
    { stage: 'documents', run: () => {} },
    { stage: 'account', run: () => { throw new BenchmarkError('benchmark/session-setup-failed', {
      code: 'evaluation/emulator-timeout', diagnostic: {
        step: 'account-delete', endpoint, phase: 'reading-response', timeoutMs: 3000, elapsedMs: 3001,
      },
    }) } },
  ], [], () => {})
  assert.equal(failures.length, 1)
  assert.equal(failures[0]?.stage, 'account')
  assert.equal(failures[0]?.diagnosticEndpoint, endpoint)
  assert.equal(failures[0]?.originalErrorCode, 'evaluation/emulator-timeout')
})

test('successful scoped cleanup completes all stages in order; an unowned account has no remote actions', async () => {
  const calls: string[] = []
  assert.deepEqual(await collectBenchmarkCleanup([
    { stage: 'remote-preflight', run: () => { calls.push('preflight') } },
    { stage: 'documents', run: () => { calls.push('documents') } },
    { stage: 'account', run: () => { calls.push('account') } },
  ], [{ stage: 'local-app-delete', run: () => { calls.push('deleteApp') } }], () => { calls.push('journal') }), [])
  assert.deepEqual(calls, ['preflight', 'documents', 'account', 'deleteApp', 'journal'])
  calls.length = 0
  assert.deepEqual(await collectBenchmarkCleanup([], [
    { stage: 'local-app-delete', run: () => { calls.push('deleteApp') } },
  ], () => { calls.push('journal') }), [])
  assert.deepEqual(calls, ['deleteApp', 'journal'])
})

// Isolated protocol responses only. Historical coverage is deliberately never
// requested; no real service, run manifest, D0 or other account is accessed.
function identityFixture() {
  const paths: string[] = []
  const state = { hubReady: true, firestoreReady: true, probes: 0 }
  const transport = async ({ service, method, path }: { service: string; method: string; path: string }) => {
    assert.equal(method, 'GET', 'the entire preflight must remain read-only')
    paths.push(path)
    assert.equal(path.includes('ruleCoverage'), false, 'growing reports are never downloaded by this policy')
    if (service === 'auth' && path === '/') return { authEmulator: { ready: true, apiSpec: '/emulator/openapi.json' } }
    if (service === 'auth' && path.endsWith('/config')) return {
      signIn: { allowDuplicateEmails: false }, emailPrivacyConfig: { enableImprovedEmailPrivacy: false },
    }
    if (service === 'hub') return {
      auth: { name: 'auth', host: '127.0.0.1', port: 9099 },
      firestore: { name: 'firestore', host: '127.0.0.1', port: state.hubReady ? 8081 : 8080 },
    }
    assert.equal(service, 'firestore')
    assert.match(path, /^\/v1\/projects\/demo-learning-planner\/databases\/\(default\)\/documents\/evaluation-preflight-probes\/[a-f0-9]{32}$/)
    state.probes++
    return state.firestoreReady ? { error: { code: 404, status: 'NOT_FOUND', message: `Document (${path.slice(4)}) not found.` } } : {}
  }
  return { paths, state, check: createBenchmarkPreflight({ transport, env: {} }) }
}

test('the actual benchmark policy checks Hub before a fresh bounded probe and never fetches coverage', async () => {
  const fixture = identityFixture()
  for (let index = 0; index < 3; index++) await fixture.check()
  assert.equal(fixture.state.probes, 3)
  assert.equal(new Set(fixture.paths.filter(path => path.includes('evaluation-preflight-probes/'))).size, 3)
  assert.deepEqual(fixture.paths.slice(0, 3), ['/', '/emulator/v1/projects/demo-learning-planner/config', '/emulators'])
  assert.equal(BENCHMARK_PREFLIGHT_POLICY.identityResponseLimitBytes, 65536)
  assert.equal(BENCHMARK_PREFLIGHT_POLICY.defaultResponseLimitBytes, 8388608)
  assert.equal(BENCHMARK_PREFLIGHT_POLICY.timeoutMs, 3000)
  assert.equal(BENCHMARK_PREFLIGHT_POLICY.coverageRequests, false)
  fixture.state.hubReady = false
  await assert.rejects(fixture.check(), error => {
    assert.equal(describeBenchmarkFailure(error).originalErrorCode, 'evaluation/emulator-registry-mismatch')
    return true
  })
  assert.equal(fixture.state.probes, 3, 'a mismatched registry prevents contacting Firestore')
})

test('owned 100- and 500-document cleanup completes with a fresh identity check before every delete', async () => {
  for (const size of [100, 500]) {
    const fixture = identityFixture()
    const documents = new Map(baselineTasks(size).map(task => [task.id, task]))
    const unrelated = Object.freeze({ d0: ['A01', 'A02', 'A03', 'A04', 'A05'], anotherAccount: ['private-task'] })
    let lists = 0
    let deleted = 0
    let accountDeleted = false
    const repository = {
      list: async (): Promise<TaskPage> => {
        lists++
        const tasks = [...documents.values()].slice(0, 50)
        return { tasks, cursor: null, hasMore: tasks.length === 50 }
      },
      remove: async (id: string) => {
        assert.equal(fixture.state.probes, deleted + 2, 'one initial probe plus one new probe per delete')
        assert.equal(documents.delete(id), true)
        deleted++
      },
    }
    const failures = await collectBenchmarkCleanup([
      { stage: 'remote-preflight', run: fixture.check },
      { stage: 'documents', run: () => cleanupBenchmarkDocuments(repository, fixture.check) },
      { stage: 'account', run: async () => {
        assert.equal(documents.size, 0)
        await fixture.check()
        accountDeleted = true
      } },
    ], [], () => {})
    assert.deepEqual(failures, [])
    assert.equal(deleted, size)
    assert.equal(lists, size / 50 + 1, 'cleanup reads an empty last page after exact multiples of 50')
    assert.equal(fixture.state.probes, size + 2)
    assert.equal(accountDeleted, true)
    assert.deepEqual(unrelated, { d0: ['A01', 'A02', 'A03', 'A04', 'A05'], anotherAccount: ['private-task'] })
  }
})

test('a later failed identity check during cleanup prevents that delete and all account deletion', async () => {
  const fixture = identityFixture()
  const documents = new Map(baselineTasks(100).map(task => [task.id, task]))
  let accountDeleted = false
  let released = false
  const failures = await collectBenchmarkCleanup([
    { stage: 'remote-preflight', run: fixture.check },
    { stage: 'documents', run: () => cleanupBenchmarkDocuments({
      list: async () => ({ tasks: [...documents.values()].slice(0, 50), cursor: null, hasMore: true }),
      remove: async id => { documents.delete(id); fixture.state.firestoreReady = false },
    }, fixture.check) },
    { stage: 'account', run: () => { accountDeleted = true } },
  ], [{ stage: 'local-app-delete', run: () => { released = true } }], () => {})
  assert.equal(documents.size, 99)
  assert.equal(accountDeleted, false)
  assert.equal(released, true)
  assert.equal(failures[0]?.stage, 'documents')
  assert.equal(failures[0]?.originalErrorCode, 'evaluation/firestore-emulator-not-identified')
})

test('owned cleanup refuses an endless first page instead of looping without a resource bound', async () => {
  let lists = 0
  const task = baselineTasks(10)[0]!
  await assert.rejects(cleanupBenchmarkDocuments({
    list: async () => { lists++; return { tasks: [task], cursor: null, hasMore: false } },
    remove: async () => {},
  }, async () => {}), { code: 'benchmark/unsafe-environment' })
  assert.equal(lists, 100)
})

test('identity diagnostics retain the static probe template but discard actual random IDs', () => {
  const endpoint = 'http://127.0.0.1:8081/v1/projects/demo-learning-planner/databases/(default)/documents/evaluation-preflight-probes/{probe}'
  const failure = new BenchmarkError('benchmark/preflight-failed', {
    code: 'evaluation/response-too-large', diagnostic: { step: 'firestore-identity', endpoint,
      phase: 'reading-response', status: 404, timeoutMs: 3000, receivedBytes: 65537 },
  })
  assert.equal(describeBenchmarkFailure(failure).diagnosticEndpoint, endpoint)
  assert.equal(describeBenchmarkFailure(failure).originalErrorCode, 'evaluation/response-too-large')
  const raw = new BenchmarkError('benchmark/preflight-failed', {
    code: 'evaluation/emulator-timeout', diagnostic: { step: 'firestore-identity', endpoint: endpoint.replace('{probe}', 'a'.repeat(32)) },
  })
  assert.equal(describeBenchmarkFailure(raw).diagnosticEndpoint, undefined)
  assert.equal(describeBenchmarkFailure({ code: 'evaluation/invalid-identity-policy' }).errorCode, 'evaluation/invalid-identity-policy')
})
