import { performance } from 'node:perf_hooks'
import type { Task, TaskInput } from '../src/tasks/model.ts'
import type { TaskPage, TaskRepository } from '../src/tasks/repository.ts'

export const SIZES = [10, 100, 500] as const
export const OPERATIONS = ['CREATE', 'READ_FIRST_PAGE', 'UPDATE', 'DELETE', 'READ_ALL'] as const
export const REPETITIONS = 10
const PAGE_SIZE = 50
const fields = ['title', 'dueDate', 'description', 'subject', 'status'] as const
const createdId = 'benchmark-created'

export type BenchmarkOperation = typeof OPERATIONS[number]
export type FailureStage = 'preparation' | 'operation' | 'verification' | 'restoration'
export interface BenchmarkPlanItem { size: number; operation: BenchmarkOperation; repetition: number }
export interface BenchmarkRecord extends BenchmarkPlanItem {
  status: 'success' | 'error' | 'not_run'
  attempted: boolean
  durationMs: number | null
  documentsRead: number | null
  pageRequests: number | null
  failureStage: FailureStage | null
  errorCode: string | null
}
export interface BenchmarkSummary {
  size: number; operation: BenchmarkOperation; planned: number; attempted: number
  successful: number; failed: number; notRun: number; successRate: number
  attemptedSuccessRate: number | null
  minimumMs: number | null; maximumMs: number | null; medianMs: number | null
  meanMs: number | null; standardDeviationSampleMs: number | null
}
export interface BenchmarkSession {
  repository: TaskRepository
  assertSafe: () => Promise<void>
  close: () => Promise<void>
}
export interface BenchmarkRunError { size: number | null; stage: string; errorCode: string }
export interface BenchmarkWarmup {
  size: number; operation: BenchmarkOperation; status: 'success' | 'error'
  failureStage: FailureStage | null; errorCode: string | null
}
export interface BenchmarkEvent {
  phase: 'session' | 'warmup' | 'measurement' | 'cleanup'
  size: number; operation?: BenchmarkOperation; repetition?: number
}
export interface BenchmarkOptions {
  createSession: (size: number) => Promise<BenchmarkSession>
  onRecord?: (record: BenchmarkRecord) => void | Promise<void>
  onEvent?: (event: BenchmarkEvent) => void | Promise<void>
  shouldStop?: () => boolean
  now?: () => number
}

const benchmarkCodes = new Set([
  'benchmark/cancelled', 'benchmark/unsafe-environment', 'benchmark/namespace-mismatch',
  'benchmark/cleanup-failed', 'benchmark/preflight-failed', 'benchmark/invalid-session',
  'benchmark/baseline-mismatch', 'benchmark/duplicate-document', 'benchmark/pagination-limit',
  'benchmark/invalid-page', 'benchmark/correctness-failed', 'benchmark/invalid-clock',
  'benchmark/output-failed', 'benchmark/session-setup-failed', 'benchmark/operation-failed',
])
const firebaseCodes = new Set([
  'permission-denied', 'unavailable', 'deadline-exceeded', 'not-found', 'already-exists',
  'aborted', 'failed-precondition', 'resource-exhausted', 'unauthenticated', 'cancelled',
  'invalid-argument', 'internal', 'unknown', 'auth/network-request-failed',
  'auth/invalid-credential', 'auth/user-not-found', 'auth/email-already-in-use',
])

export class BenchmarkError extends Error {
  code: string
  constructor(code: string) {
    const safe = benchmarkCodes.has(code) ? code : 'benchmark/operation-failed'
    super(safe)
    this.name = 'BenchmarkError'
    this.code = safe
  }
}

/** No exception messages, causes, account identifiers or request payloads escape. */
export function safeBenchmarkCode(error: unknown): string {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : null
  if (typeof code === 'string' && benchmarkCodes.has(code)) return code
  if (typeof code === 'string' && firebaseCodes.has(code)) return `firebase/${code}`
  return 'benchmark/operation-failed'
}

function requireCondition(condition: unknown, code: string): asserts condition {
  if (!condition) throw new BenchmarkError(code)
}

export function buildPlan(): BenchmarkPlanItem[] {
  return SIZES.flatMap(size => OPERATIONS.flatMap(operation =>
    Array.from({ length: REPETITIONS }, (_, index) => ({ size, operation, repetition: index + 1 }))))
}

/** Equal-length IDs and one due date exercise the repository's ID tie-breaker. */
export function baselineTasks(size: number): Task[] {
  requireCondition(SIZES.some(value => value === size), 'benchmark/baseline-mismatch')
  return Array.from({ length: size }, (_, index) => ({
    id: `benchmark-base-${String(index + 1).padStart(4, '0')}`,
    title: `Benchmark-Aufgabe ${String(index + 1).padStart(4, '0')}`,
    dueDate: '2030-01-15', description: 'Synthetische lokale Messdaten.',
    subject: 'Benchmark', status: 'open',
  }))
}

function input(task: Task): TaskInput {
  return { title: task.title, dueDate: task.dueDate, description: task.description,
    subject: task.subject, status: task.status }
}

function sameTask(actual: Task, expected: Task): boolean {
  return actual.id === expected.id && fields.every(field => actual[field] === expected[field])
}

function uniqueTasks(tasks: Task[]): void {
  requireCondition(new Set(tasks.map(task => task.id)).size === tasks.length, 'benchmark/duplicate-document')
}

function assertTasks(actual: Task[], expected: Task[]): void {
  uniqueTasks(actual)
  requireCondition(actual.length === expected.length, 'benchmark/correctness-failed')
  const byId = new Map(actual.map(task => [task.id, task]))
  requireCondition(expected.every(task => {
    const value = byId.get(task.id)
    return value !== undefined && sameTask(value, task)
  }), 'benchmark/correctness-failed')
}

interface ReadTrace { pages: TaskPage[]; pageRequests: number }
function validatePages(trace: ReadTrace): Task[] {
  const tasks: Task[] = []
  for (const page of trace.pages) {
    requireCondition(Array.isArray(page.tasks) && page.tasks.length <= PAGE_SIZE &&
      page.hasMore === (page.tasks.length === PAGE_SIZE) &&
      (page.tasks.length === 0 ? page.cursor === null : page.cursor?.id === page.tasks.at(-1)?.id),
    'benchmark/invalid-page')
    tasks.push(...page.tasks)
  }
  uniqueTasks(tasks)
  return tasks
}

async function readAll(repository: TaskRepository, trace: ReadTrace, maxPages = 100): Promise<void> {
  let cursor: TaskPage['cursor'] = null
  for (;;) {
    // Bounded pagination control prevents a broken cursor from looping forever;
    // document completeness, duplication, data and page shape are checked later.
    requireCondition(trace.pageRequests < maxPages, 'benchmark/pagination-limit')
    trace.pageRequests++
    const page = await repository.list(cursor)
    trace.pages.push(page)
    if (!page.hasMore) return
    requireCondition(page.cursor !== null, 'benchmark/invalid-page')
    cursor = page.cursor
  }
}

async function currentTasks(repository: TaskRepository): Promise<Task[]> {
  const trace: ReadTrace = { pages: [], pageRequests: 0 }
  await readAll(repository, trace)
  return validatePages(trace)
}

function stopped(shouldStop: () => boolean): void {
  if (shouldStop()) throw new BenchmarkError('benchmark/cancelled')
}

async function ensureBaseline(repository: TaskRepository, baseline: Task[], shouldStop: () => boolean): Promise<void> {
  const current = await currentTasks(repository)
  const expected = new Map(baseline.map(task => [task.id, task]))
  const existing = new Map(current.map(task => [task.id, task]))
  let changed = false
  for (const task of current) {
    stopped(shouldStop)
    if (!expected.has(task.id)) { await repository.remove(task.id); changed = true }
  }
  for (const task of baseline) {
    stopped(shouldStop)
    const previous = existing.get(task.id)
    if (!previous) { await repository.create(input(task), task.id); changed = true }
    else if (!sameTask(previous, task)) { await repository.update(task.id, input(task)); changed = true }
  }
  assertTasks(changed ? await currentTasks(repository) : current, baseline)
}

interface TrialResult {
  status: 'success' | 'error'; attempted: boolean; durationMs: number | null
  documentsRead: number | null; pageRequests: number | null
  failureStage: FailureStage | null; errorCode: string | null; fatal: boolean
  restorationFailure: string | null
}

async function trial(session: BenchmarkSession, baseline: Task[], operation: BenchmarkOperation,
  measure: boolean, now: () => number, shouldStop: () => boolean): Promise<TrialResult> {
  const { repository } = session
  const target = baseline[0]
  const created: Task = { ...target, id: createdId, title: 'Benchmark CREATE' }
  const updated: Task = { ...target, title: `${target.title} UPDATE`, description: 'Synthetische aktualisierte Messdaten.' }
  const createdInput = input(created)
  const updatedInput = input(updated)
  const reading = operation === 'READ_FIRST_PAGE' || operation === 'READ_ALL'
  const trace: ReadTrace = { pages: [], pageRequests: 0 }
  const result: TrialResult = { status: 'success', attempted: false, durationMs: null,
    documentsRead: reading ? 0 : null, pageRequests: reading ? 0 : null,
    failureStage: null, errorCode: null, fatal: false, restorationFailure: null }
  let stage: FailureStage = 'preparation'
  let started: number | null = null
  try {
    stopped(shouldStop)
    await session.assertSafe()
    await ensureBaseline(repository, baseline, shouldStop)
    await session.assertSafe()
    stopped(shouldStop)
    stage = 'operation'
    if (measure) {
      started = now()
      requireCondition(Number.isFinite(started), 'benchmark/invalid-clock')
      result.attempted = true
    }
    try {
      switch (operation) {
        case 'CREATE': await repository.create(createdInput, created.id); break
        case 'UPDATE': await repository.update(target.id, updatedInput); break
        case 'DELETE': await repository.remove(target.id); break
        case 'READ_FIRST_PAGE':
          trace.pageRequests++
          trace.pages.push(await repository.list())
          break
        case 'READ_ALL':
          await readAll(repository, trace, Math.floor(baseline.length / PAGE_SIZE) + 1)
          break
      }
    } finally {
      if (started !== null) {
        const ended = now()
        requireCondition(Number.isFinite(ended) && ended >= started, 'benchmark/invalid-clock')
        result.durationMs = ended - started
      }
    }
    stage = 'verification'
    // Every correctness check is after the second clock read. No validation or
    // baseline restoration can be included in a successful duration.
    if (reading) {
      const read = validatePages(trace)
      const expected = operation === 'READ_ALL' ? baseline : baseline.slice(0, PAGE_SIZE)
      assertTasks(read, expected)
      requireCondition(trace.pageRequests === (operation === 'READ_ALL' ? Math.floor(baseline.length / PAGE_SIZE) + 1 : 1),
        'benchmark/invalid-page')
      requireCondition(read.every((task, index) => sameTask(task, expected[index])), 'benchmark/correctness-failed')
    }
    const expected = operation === 'CREATE' ? [...baseline, created]
      : operation === 'DELETE' ? baseline.slice(1)
      : operation === 'UPDATE' ? [updated, ...baseline.slice(1)] : baseline
    assertTasks(await currentTasks(repository), expected)
  } catch (error) {
    result.status = 'error'; result.failureStage = stage; result.errorCode = safeBenchmarkCode(error)
    result.fatal = stage === 'preparation' || [
      'benchmark/cancelled', 'benchmark/invalid-clock', 'benchmark/unsafe-environment',
      'benchmark/namespace-mismatch', 'benchmark/preflight-failed',
    ].includes(result.errorCode)
  }
  // No race/timeout abandons a still-running SDK promise. Restoration starts
  // only after it has settled. Unsafe preparation failures never trigger writes.
  if (!result.fatal) {
    try {
      stage = 'restoration'
      await session.assertSafe()
      await ensureBaseline(repository, baseline, shouldStop)
    } catch (error) {
      result.restorationFailure = safeBenchmarkCode(error)
      // Preserve the original operation/verification failure if recovery also
      // fails; report recovery separately instead of masking the first error.
      if (result.status === 'success') {
        result.status = 'error'; result.failureStage = stage; result.errorCode = result.restorationFailure
      }
      result.fatal = true
    }
  }
  if (reading) {
    result.documentsRead = trace.pages.reduce((sum, page) => sum + page.tasks.length, 0)
    result.pageRequests = trace.pageRequests
  }
  return result
}

export function summarize(records: BenchmarkRecord[]): BenchmarkSummary[] {
  return SIZES.flatMap(size => OPERATIONS.map(operation => {
    const rows = records.filter(record => record.size === size && record.operation === operation)
    const values = rows.filter(record => record.status === 'success' && record.durationMs !== null)
      .map(record => record.durationMs!).sort((left, right) => left - right)
    const count = values.length
    const attempted = rows.filter(record => record.attempted).length
    const mean = count ? values.reduce((sum, value) => sum + value, 0) / count : null
    return { size, operation, planned: REPETITIONS, attempted,
      successful: count, failed: rows.filter(record => record.status === 'error').length,
      notRun: rows.filter(record => record.status === 'not_run').length,
      successRate: count / REPETITIONS, attemptedSuccessRate: attempted ? count / attempted : null,
      minimumMs: count ? values[0] : null, maximumMs: count ? values[count - 1] : null,
      medianMs: count ? count % 2 ? values[(count - 1) / 2] : (values[count / 2 - 1] + values[count / 2]) / 2 : null,
      meanMs: mean,
      standardDeviationSampleMs: count > 1 && mean !== null
        ? Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (count - 1)) : null,
    }
  }))
}

export async function runBenchmark({ createSession, onRecord, onEvent, shouldStop = () => false,
  now = () => performance.now() }: BenchmarkOptions) {
  const records: BenchmarkRecord[] = []
  const warmups: BenchmarkWarmup[] = []
  const runErrors: BenchmarkRunError[] = []
  let abortCode: string | null = null
  let outputFailed = false
  const emit = async (record: BenchmarkRecord) => {
    records.push(record)
    if (outputFailed) return
    try { await onRecord?.(record) }
    catch {
      outputFailed = true
      throw new BenchmarkError('benchmark/output-failed')
    }
  }
  for (const size of SIZES) {
    if (abortCode) break
    let session: BenchmarkSession | null = null
    try {
      stopped(shouldStop)
      await onEvent?.({ phase: 'session', size })
      session = await createSession(size)
      requireCondition(session?.repository && typeof session.assertSafe === 'function' && typeof session.close === 'function',
        'benchmark/invalid-session')
      const baseline = baselineTasks(size)
      for (const operation of OPERATIONS) {
        await onEvent?.({ phase: 'warmup', size, operation })
        const result = await trial(session, baseline, operation, false, now, shouldStop)
        warmups.push({ size, operation, status: result.status, failureStage: result.failureStage, errorCode: result.errorCode })
        if (result.restorationFailure) runErrors.push({ size, stage: 'restoration', errorCode: result.restorationFailure })
        if (result.status !== 'success') throw new BenchmarkError(result.errorCode ?? 'benchmark/operation-failed')
      }
      for (const operation of OPERATIONS) {
        for (let repetition = 1; repetition <= REPETITIONS; repetition++) {
          stopped(shouldStop)
          await onEvent?.({ phase: 'measurement', size, operation, repetition })
          const result = await trial(session, baseline, operation, true, now, shouldStop)
          const { fatal, restorationFailure, ...record } = result
          if (restorationFailure) runErrors.push({ size, stage: 'restoration', errorCode: restorationFailure })
          await emit({ size, operation, repetition, ...record })
          if (fatal) throw new BenchmarkError(result.errorCode ?? 'benchmark/operation-failed')
        }
      }
    } catch (error) {
      abortCode = safeBenchmarkCode(error)
      runErrors.push({ size, stage: outputFailed ? 'output' : session ? 'scenario' : 'session-setup', errorCode: abortCode })
    } finally {
      if (session) {
        try { await onEvent?.({ phase: 'cleanup', size }) }
        catch {
          abortCode = 'benchmark/output-failed'
          runErrors.push({ size, stage: 'output', errorCode: abortCode })
        }
        try { await session.close() }
        catch (error) {
          abortCode = safeBenchmarkCode(error)
          runErrors.push({ size, stage: 'cleanup', errorCode: abortCode })
        }
      }
    }
  }
  const completed = new Set(records.map(record => `${record.size}/${record.operation}/${record.repetition}`))
  for (const item of buildPlan()) {
    if (completed.has(`${item.size}/${item.operation}/${item.repetition}`)) continue
    try {
      await emit({ ...item, status: 'not_run', attempted: false, durationMs: null,
        documentsRead: null, pageRequests: null, failureStage: null,
        errorCode: abortCode ?? 'benchmark/cancelled' })
    } catch {
      runErrors.push({ size: item.size, stage: 'output', errorCode: 'benchmark/output-failed' })
    }
  }
  return { records, summaries: summarize(records), warmups, runErrors }
}
