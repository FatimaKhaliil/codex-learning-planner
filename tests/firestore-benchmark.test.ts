import assert from 'node:assert/strict'
import test from 'node:test'
import {
  baselineTasks, BenchmarkError, buildPlan, OPERATIONS, REPETITIONS,
  runBenchmark, safeBenchmarkCode, SIZES, summarize,
} from '../scripts/firestore-benchmark-core.ts'
import type {
  BenchmarkEvent, BenchmarkRecord, BenchmarkSession,
} from '../scripts/firestore-benchmark-core.ts'
import type { Task } from '../src/tasks/model.ts'
import type { TaskPage, TaskRepository } from '../src/tasks/repository.ts'

// Every repository and clock below is an isolated in-memory test double. No
// Firebase instance, account, emulator connection or scientific raw data exists.
function fixture() {
  const state = {
    clock: 0, clockReads: 0, measuring: false, stop: false,
    active: 0, maximumActive: 0, closed: [] as number[], baselineAtClose: [] as number[],
    event: null as BenchmarkEvent | null,
    calls: [] as { size: number; method: string; measured: boolean; count: number }[],
    before: null as null | ((method: string, documents: Map<string, Task>, measured: boolean) => void),
    after: null as null | ((method: string, documents: Map<string, Task>, measured: boolean, value: unknown) => void),
    safe: null as null | (() => void),
  }
  const createSession = async (size: number): Promise<BenchmarkSession> => {
    const documents = new Map<string, Task>()
    const call = async <T>(method: string, cost: number, action: () => T): Promise<T> => {
      state.active++; state.maximumActive = Math.max(state.maximumActive, state.active)
      const measured = state.measuring
      state.calls.push({ size, method, measured, count: documents.size })
      try {
        await Promise.resolve()
        state.before?.(method, documents, measured)
        state.clock += cost
        const value = action()
        state.after?.(method, documents, measured, value)
        return value
      } finally { state.active-- }
    }
    const repository: TaskRepository = {
      newId: () => 'unused-repository-generated-id',
      create: async (value, id) => call('create', 3, () => {
        assert.equal(documents.has(id), false, 'every measured CREATE needs a fresh target')
        documents.set(id, { ...value, id })
      }),
      update: async (id, value) => call('update', 5, () => {
        assert.equal(documents.has(id), true)
        documents.set(id, { ...value, id })
      }),
      remove: async id => call('remove', 7, () => { documents.delete(id) }),
      setStatus: async (id, status) => { documents.get(id)!.status = status },
      list: async cursor => call('list', 11, () => {
        const sorted = [...documents.values()].sort((left, right) =>
          left.dueDate.localeCompare(right.dueDate) || left.id.localeCompare(right.id))
        const offset = cursor ? sorted.findIndex(task => task.id === cursor.id) + 1 : 0
        const tasks = sorted.slice(offset, offset + 50).map(task => ({ ...task }))
        return { tasks, cursor: tasks.length ? { id: tasks.at(-1)!.id } as TaskPage['cursor'] : null,
          hasMore: tasks.length === 50 }
      }),
    }
    return {
      repository,
      assertSafe: async () => { assert.equal(state.measuring, false); state.clock += 1000; state.safe?.() },
      close: async () => {
        assert.equal(state.active, 0, 'cleanup cannot overlap a pending repository operation')
        assert.equal(state.measuring, false)
        state.baselineAtClose.push(documents.size); state.closed.push(size)
        documents.clear(); state.clock += 9000
      },
    }
  }
  const now = () => {
    state.clockReads++; state.measuring = !state.measuring
    return state.clock
  }
  const onEvent = (event: BenchmarkEvent) => { state.event = event; state.clock += 17 }
  return { state, createSession, now, onEvent, shouldStop: () => state.stop }
}

test('the offline plan has exactly 150 distinct trials and reproducible fresh baseline data', () => {
  const plan = buildPlan()
  assert.equal(plan.length, 150)
  assert.equal(new Set(plan.map(row => `${row.size}/${row.operation}/${row.repetition}`)).size, 150)
  assert.deepEqual(SIZES, [10, 100, 500])
  assert.equal(OPERATIONS.length, 5)
  assert.equal(REPETITIONS, 10)
  for (const size of SIZES) {
    const baseline = baselineTasks(size)
    assert.equal(baseline.length, size)
    assert.equal(new Set(baseline.map(task => task.id)).size, size)
    assert.ok(baseline.every(task => task.dueDate === '2030-01-15' && task.status === 'open'))
    baseline[0].title = 'mutated returned copy'
    assert.notEqual(baselineTasks(size)[0].title, baseline[0].title)
  }
  assert.throws(() => baselineTasks(50), { code: 'benchmark/baseline-mismatch' })
})

test('isolated run restores N before every trial, times only the operation and retains the empty final page', async () => {
  const fixtureRun = fixture()
  const { state } = fixtureRun
  const results = await runBenchmark({ ...fixtureRun, onRecord: record => {
    assert.equal(state.measuring, false)
    state.clock += 55 // serialization/checkpoint overhead must not affect durations
    assert.equal(record.status, 'success')
  } })
  assert.equal(results.records.length, 150)
  assert.equal(results.records.filter(record => record.status === 'success').length, 150)
  assert.equal(results.warmups.length, 15)
  assert.ok(results.warmups.every(row => row.status === 'success' && !('durationMs' in row)))
  assert.equal(state.clockReads, 300, 'warmup, setup, verification and cleanup never read the measurement clock')
  assert.equal(state.maximumActive, 1, 'all repository operations are awaited sequentially')
  assert.deepEqual(state.closed, [10, 100, 500])
  assert.deepEqual(state.baselineAtClose, [10, 100, 500])
  assert.deepEqual(results.runErrors, [])
  for (const row of results.records) {
    const pages = Math.floor(row.size / 50) + 1
    const expected = { CREATE: 3, READ_FIRST_PAGE: 11, UPDATE: 5, DELETE: 7, READ_ALL: pages * 11 }
    assert.equal(row.durationMs, expected[row.operation])
    assert.equal(row.attempted, true)
    if (row.operation === 'READ_ALL') {
      assert.equal(row.documentsRead, row.size)
      assert.equal(row.pageRequests, pages)
    } else if (row.operation === 'READ_FIRST_PAGE') {
      assert.equal(row.documentsRead, Math.min(row.size, 50))
      assert.equal(row.pageRequests, 1)
    } else { assert.equal(row.documentsRead, null); assert.equal(row.pageRequests, null) }
  }
  assert.ok(state.calls.filter(call => call.measured).every(call => call.count === call.size ||
    state.event?.phase === 'cleanup'))
  for (const summary of results.summaries) {
    assert.equal(summary.successRate, 1)
    assert.equal(summary.attemptedSuccessRate, 1)
    assert.equal(summary.standardDeviationSampleMs, 0)
  }
})

test('an acknowledged-late failed CREATE stays a failure and is restored outside timing before the next trial', async () => {
  const run = fixture()
  let measuredCreates = 0
  run.state.after = (method, documents, measured) => {
    if (method === 'create' && measured && ++measuredCreates === 1) {
      assert.equal(documents.size, 11)
      throw Object.assign(new Error('private-password-or-token-must-not-leak'), { code: 'unavailable' })
    }
  }
  let emitted = 0
  const result = await runBenchmark({ ...run, onRecord: () => { if (++emitted === 2) run.state.stop = true } })
  assert.deepEqual(result.records.slice(0, 2).map(row => [row.status, row.durationMs, row.failureStage]),
    [['error', 3, 'operation'], ['success', 3, null]])
  assert.equal(result.records[0].errorCode, 'firebase/unavailable')
  assert.equal(result.records.filter(row => row.status === 'not_run').length, 148)
  assert.ok(result.records.filter(row => row.status === 'not_run').every(row => row.durationMs === null && !row.attempted))
  assert.equal(measuredCreates, 2, 'a measured failure is not automatically retried')
  assert.deepEqual(run.state.baselineAtClose, [10])
  assert.equal(JSON.stringify(result).includes('private-password'), false)
  assert.equal(result.summaries[0].meanMs, 3)
  assert.equal(result.summaries[0].successful, 1)
  assert.equal(result.summaries[0].successRate, 0.1)
  assert.equal(result.summaries[0].attemptedSuccessRate, 0.5)
})

test('unsafe preparation aborts without measured calls and marks all remaining planned trials not run', async () => {
  const run = fixture()
  run.state.safe = () => {
    if (run.state.event?.phase === 'measurement') throw new BenchmarkError('benchmark/unsafe-environment')
  }
  const result = await runBenchmark(run)
  const first = result.records[0]
  assert.equal(first.status, 'error')
  assert.equal(first.failureStage, 'preparation')
  assert.equal(first.attempted, false)
  assert.equal(first.durationMs, null)
  assert.equal(first.errorCode, 'benchmark/unsafe-environment')
  assert.equal(result.records.filter(row => row.status === 'not_run').length, 149)
  assert.equal(run.state.clockReads, 0)
  assert.deepEqual(run.state.closed, [10])
})

test('raw duplicate page entries fail verification after timing rather than being silently deduplicated', async () => {
  const run = fixture()
  run.state.after = (method, _documents, measured, value) => {
    if (method === 'list' && measured && run.state.event?.operation === 'READ_ALL') {
      const page = value as TaskPage
      page.tasks[1] = { ...page.tasks[0] }
    }
  }
  const result = await runBenchmark({ ...run, onRecord: record => { if (record.status === 'error') run.state.stop = true } })
  const failed = result.records.find(record => record.status === 'error')!
  assert.equal(failed.operation, 'READ_ALL')
  assert.equal(failed.failureStage, 'verification')
  assert.equal(failed.errorCode, 'benchmark/duplicate-document')
  assert.equal(failed.durationMs, 11)
  assert.equal(failed.documentsRead, 10)
  assert.equal(result.summaries.find(summary => summary.size === 10 && summary.operation === 'READ_ALL')!.meanMs, null)
})

test('a synchronous namespace guard failure aborts without restoration writes or measured retries', async () => {
  const run = fixture()
  run.state.before = (method, _documents, measured) => {
    if (method === 'create' && measured) throw new BenchmarkError('benchmark/namespace-mismatch')
  }
  const result = await runBenchmark(run)
  assert.equal(result.records[0].failureStage, 'operation')
  assert.equal(result.records[0].errorCode, 'benchmark/namespace-mismatch')
  assert.equal(result.records.filter(record => record.attempted).length, 1)
  assert.equal(result.records.filter(record => record.status === 'not_run').length, 149)
  assert.deepEqual(run.state.closed, [10])
})

test('cancellation never abandons an unresolved SDK operation or starts cleanup in parallel', async () => {
  const run = fixture()
  let release!: () => void
  let entered!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  const operationEntered = new Promise<void>(resolve => { entered = resolve })
  const resultPromise = runBenchmark({ ...run, createSession: async size => {
    const session = await run.createSession(size)
    const create = session.repository.create
    session.repository.create = async (value, id) => {
      if (run.state.measuring) { entered(); await pending }
      await create(value, id)
    }
    return session
  } })
  await operationEntered
  run.state.stop = true
  await Promise.resolve()
  assert.deepEqual(run.state.closed, [])
  release()
  const result = await resultPromise
  assert.equal(result.records.filter(record => record.attempted).length, 1)
  assert.equal(result.records.filter(record => record.status === 'not_run').length, 149)
  assert.deepEqual(run.state.closed, [10])
})

test('a failed baseline restoration invalidates the trial and stops further measurements', async () => {
  const run = fixture()
  run.state.before = (method, _documents, measured) => {
    if (method === 'remove' && !measured && run.state.event?.phase === 'measurement') {
      throw new BenchmarkError('benchmark/cleanup-failed')
    }
  }
  const result = await runBenchmark(run)
  assert.equal(result.records[0].status, 'error')
  assert.equal(result.records[0].failureStage, 'restoration')
  assert.equal(result.records[0].durationMs, 3)
  assert.equal(result.records.filter(row => row.attempted).length, 1)
  assert.equal(result.records.filter(row => row.status === 'not_run').length, 149)
  assert.deepEqual(run.state.closed, [10])
})

test('read errors retain actual request counts and are excluded from successful timing statistics', async () => {
  const run = fixture()
  run.state.after = (method, _documents, measured) => {
    if (method === 'list' && measured && run.state.event?.operation === 'READ_FIRST_PAGE') {
      throw Object.assign(new Error('response-with-a-private-token'), { code: 'permission-denied' })
    }
  }
  const result = await runBenchmark({ ...run, onRecord: record => { if (record.status === 'error') run.state.stop = true } })
  const failed = result.records.find(record => record.status === 'error')!
  assert.equal(failed.durationMs, 11)
  assert.equal(failed.pageRequests, 1)
  assert.equal(failed.documentsRead, 0)
  assert.equal(failed.errorCode, 'firebase/permission-denied')
  assert.equal(JSON.stringify(result).includes('private-token'), false)
})

test('a failed recovery is reported separately without hiding the original timed operation failure', async () => {
  const run = fixture()
  run.state.after = (method, _documents, measured) => {
    if (method === 'create' && measured) throw Object.assign(new Error('private-body'), { code: 'unavailable' })
  }
  run.state.before = (method, _documents, measured) => {
    if (method === 'remove' && !measured && run.state.event?.phase === 'measurement') {
      throw new BenchmarkError('benchmark/cleanup-failed')
    }
  }
  const result = await runBenchmark(run)
  assert.equal(result.records[0].failureStage, 'operation')
  assert.equal(result.records[0].errorCode, 'firebase/unavailable')
  assert.equal(result.records[0].durationMs, 3)
  assert.ok(result.runErrors.some(error => error.stage === 'restoration' && error.errorCode === 'benchmark/cleanup-failed'))
  assert.equal(result.records.filter(record => record.status === 'not_run').length, 149)
})

test('statistics use only verified successes, sample standard deviation and explicit planned denominators', () => {
  const rows: BenchmarkRecord[] = Array.from({ length: 10 }, (_, index) => ({
    size: 10, operation: 'CREATE', repetition: index + 1,
    status: index < 4 ? 'success' : index === 4 ? 'error' : 'not_run', attempted: index < 5,
    durationMs: index < 4 ? index + 1 : index === 4 ? 999 : null,
    documentsRead: null, pageRequests: null, failureStage: null, errorCode: null,
  }))
  const summary = summarize(rows)[0]
  assert.equal(summary.minimumMs, 1); assert.equal(summary.maximumMs, 4)
  assert.equal(summary.medianMs, 2.5); assert.equal(summary.meanMs, 2.5)
  assert.equal(summary.standardDeviationSampleMs, Math.sqrt(5 / 3))
  assert.equal(summary.successRate, 0.4); assert.equal(summary.attemptedSuccessRate, 0.8)
  assert.equal(summary.failed, 1); assert.equal(summary.notRun, 5)
  assert.equal(summarize(rows.slice(0, 1))[0].standardDeviationSampleMs, null)
  assert.equal(summarize([])[0].meanMs, null)
  assert.equal(summarize([])[0].attemptedSuccessRate, null)
})

test('session and output failures preserve the plan without exposing messages and always close an acquired session', async () => {
  const failed = await runBenchmark({ createSession: async () => { throw new Error('private-account-identifier') } })
  assert.equal(failed.records.length, 150)
  assert.ok(failed.records.every(record => record.status === 'not_run' && record.durationMs === null))
  assert.equal(JSON.stringify(failed).includes('private-account'), false)
  const run = fixture()
  const result = await runBenchmark({ ...run,
    onRecord: () => { throw new Error('checkpoint-write-failed-private-path') },
    onEvent: event => { run.onEvent(event); if (event.phase === 'cleanup') throw new Error('log-path') },
  })
  assert.equal(result.records.length, 150)
  assert.equal(result.records[0].status, 'success')
  assert.equal(result.records.filter(record => record.status === 'not_run').length, 149)
  assert.deepEqual(run.state.closed, [10])
  assert.equal(safeBenchmarkCode(new Error('secret')), 'benchmark/operation-failed')
  assert.equal(safeBenchmarkCode({ code: 'secret-code' }), 'benchmark/operation-failed')
})
