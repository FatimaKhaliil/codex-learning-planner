import { BenchmarkError, SIZES, describeBenchmarkFailure } from './firestore-benchmark-core.ts'
import type { BenchmarkFailureDetails } from './firestore-benchmark-core.ts'
import type { TaskRepository } from '../src/tasks/repository.ts'
import { createEvaluationClient, EVALUATION_REQUEST_TIMEOUT_MS,
  EVALUATION_IDENTITY_RESPONSE_LIMIT_BYTES, EVALUATION_RESPONSE_LIMIT_BYTES } from './evaluation-data-core.mjs'

export const BENCHMARK_PREFLIGHT_POLICY = Object.freeze({
  firestoreIdentity: 'bounded-document' as const,
  timeoutMs: EVALUATION_REQUEST_TIMEOUT_MS,
  identityResponseLimitBytes: EVALUATION_IDENTITY_RESPONSE_LIMIT_BYTES,
  defaultResponseLimitBytes: EVALUATION_RESPONSE_LIMIT_BYTES,
  coverageRequests: false,
  retries: 0,
})

interface ProbeRequest { service: string; method: string; path: string; body?: unknown }

/** Fixed benchmark policy shared by startup, every trial and owned cleanup. */
export function createBenchmarkPreflight(options: {
  transport?: (request: ProbeRequest) => Promise<unknown>
  onDiagnostic?: (event: unknown) => void
  env?: Record<string, string | undefined>
} = {}) {
  const checker = createEvaluationClient({ transport: options.transport, onDiagnostic: options.onDiagnostic,
    firestoreIdentity: BENCHMARK_PREFLIGHT_POLICY.firestoreIdentity })
  return () => assertBenchmarkPreflight(() => checker.checkEmulators(), options.env ?? process.env)
}

export async function assertBenchmarkPreflight(checkEmulators: () => Promise<unknown>,
  env: Record<string, string | undefined>): Promise<void> {
  assertBenchmarkProxySafety(env)
  try { await checkEmulators() }
  catch (error) { throw new BenchmarkError('benchmark/preflight-failed', error) }
}

export type BenchmarkCleanupStage = 'remote-preflight' | 'documents' | 'account'
  | 'local-signout' | 'local-firestore-terminate' | 'local-app-delete' | 'journal'
export interface BenchmarkCleanupFailure extends BenchmarkFailureDetails {
  stage: BenchmarkCleanupStage; errorCode: string
}
export interface BenchmarkCleanupAction {
  stage: BenchmarkCleanupStage; run: () => void | Promise<void>
}

/** The caller must provide its privately bound, already verified repository. */
export async function cleanupBenchmarkDocuments(repository: Pick<TaskRepository, 'list' | 'remove'>,
  assertSafe: () => Promise<void>): Promise<void> {
  for (let pages = 0; ; pages++) {
    if (pages >= 100) throw new BenchmarkError('benchmark/unsafe-environment')
    const page = await repository.list()
    if (!page.tasks.length) return
    for (const task of page.tasks) {
      await assertSafe()
      await repository.remove(task.id)
    }
  }
}

/** Fail closed remotely; still release every local resource and save diagnostics. */
export async function collectBenchmarkCleanup(remote: readonly BenchmarkCleanupAction[],
  local: readonly BenchmarkCleanupAction[], journal: (failures: readonly BenchmarkCleanupFailure[]) => void | Promise<void>) {
  const failures: BenchmarkCleanupFailure[] = []
  const capture = (stage: BenchmarkCleanupStage, error: unknown) => {
    failures.push({ stage, ...describeBenchmarkFailure(error) })
  }
  for (const action of remote) {
    try { await action.run() }
    catch (error) { capture(action.stage, error); break }
  }
  for (const action of local) {
    try { await action.run() }
    catch (error) { capture(action.stage, error) }
  }
  try { await journal(failures) }
  catch (error) { capture('journal', error) }
  return failures
}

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
