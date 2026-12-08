import assert from 'node:assert/strict'
import test from 'node:test'
import { benchmarkIdentity, assertBenchmarkProxySafety, assertBenchmarkPreflight, collectBenchmarkCleanup } from '../scripts/firestore-benchmark-safety.ts'
import { BenchmarkError, describeBenchmarkFailure } from '../scripts/firestore-benchmark-core.ts'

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
