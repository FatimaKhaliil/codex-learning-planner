import { BenchmarkError, SIZES } from './firestore-benchmark-core.ts'

export function benchmarkIdentity(uuid: string, size: number) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(uuid) || !SIZES.some(value => value === size)) {
    throw new BenchmarkError('benchmark/unsafe-environment')
  }
  return { uid: `e07-perf-${uuid}-n${size}`, email: `e07-perf-${uuid}-n${size}@example.test` }
}

/** Inspect only; never modify or print inherited proxy variables/credentials. */
export function assertBenchmarkProxySafety(env: Record<string, string | undefined>): void {
  const proxy = env.grpc_proxy || env.https_proxy || env.http_proxy || env.GRPC_PROXY || env.HTTPS_PROXY || env.HTTP_PROXY || env.ALL_PROXY || env.all_proxy
  if (!proxy) return
  // grpc-js 1.9 uses literal, untrimmed host matching: '*' and ':8081'
  // are not equivalent to a bypass for 127.0.0.1. Preserve its || precedence.
  const grpcBypass = env.no_grpc_proxy || env.no_proxy
  const fetchBypasses = [env.no_proxy, env.NO_PROXY].filter(value => value !== undefined)
  if (!grpcBypass?.split(',').includes('127.0.0.1') || !fetchBypasses.length ||
    !fetchBypasses.every(value => value!.split(',').map(item => item.trim()).includes('127.0.0.1'))) {
    throw new BenchmarkError('benchmark/unsafe-environment')
  }
}
