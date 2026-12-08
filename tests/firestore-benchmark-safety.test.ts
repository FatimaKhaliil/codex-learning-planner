import assert from 'node:assert/strict'
import test from 'node:test'
import { benchmarkIdentity, assertBenchmarkProxySafety } from '../scripts/firestore-benchmark-safety.ts'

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
