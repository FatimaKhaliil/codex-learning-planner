import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import {
  existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  renameSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { syncBuiltinESMExports } from 'node:module'
import { join, resolve, sep } from 'node:path'
import test from 'node:test'
import { createBenchmarkOutput } from '../scripts/firestore-benchmark-output.ts'
import type { BenchmarkRecord, BenchmarkSummary } from '../scripts/firestore-benchmark-core.ts'

const runId = '20261208T200000Z-11111111-1111-4111-8111-111111111111'

function git(root: string, args: string[]): void {
  const command = spawnSync('git', args, { cwd: root, stdio: 'ignore' })
  assert.equal(command.error, undefined)
  assert.equal(command.status, 0)
}

function repo(ignored = true): string {
  const root = mkdtempSync(join(tmpdir(), 'benchmark-output-test-'))
  git(root, ['init', '--quiet'])
  writeFileSync(join(root, '.gitignore'), ignored ? '.evaluation/\n' : '')
  return root
}

function record(overrides: Partial<BenchmarkRecord> = {}): BenchmarkRecord {
  return { size: 10, operation: 'CREATE', repetition: 1, durationMs: 0.123456789,
    status: 'success', attempted: true, documentsRead: null, pageRequests: null,
    failureStage: null, errorCode: null, ...overrides }
}

function summary(): BenchmarkSummary {
  return { size: 10, operation: 'CREATE', planned: 10, attempted: 2, successful: 1,
    failed: 1, notRun: 8, successRate: 0.1, attemptedSuccessRate: 0.5,
    minimumMs: 0.123456789, maximumMs: 0.123456789, medianMs: 0.123456789,
    meanMs: 0.123456789, standardDeviationSampleMs: null }
}

const outputError = { code: 'benchmark/output-failed' }
const absentDiagnostics = {
  originalErrorCode: null, diagnosticStep: null, diagnosticEndpoint: null,
  diagnosticPhase: null, diagnosticTimeoutMs: null, diagnosticElapsedMs: null,
  diagnosticNetworkCode: null, diagnosticStatus: null, diagnosticReceivedBytes: null,
}

test('output creates a separate ignored run and preserves D0 and existing run files', () => {
  const root = repo()
  try {
    mkdirSync(join(root, '.evaluation'))
    writeFileSync(join(root, '.evaluation', 'account.json'), '{"publicSentinel":"D0-account-keep"}')
    writeFileSync(join(root, '.evaluation', 'baseline.json'), '{"publicSentinel":"D0-baseline-keep"}')
    const output = createBenchmarkOutput(root, runId, { projectId: 'demo-learning-planner', plannedMeasurements: 150 })
    assert.equal(output.directory, join(root, '.evaluation', 'firestore-benchmark', runId))
    assert.deepEqual(readdirSync(output.directory).sort(), ['raw.csv', 'raw.json', 'run.json', 'summary.csv', 'summary.json'])
    assert.deepEqual(JSON.parse(readFileSync(join(output.directory, 'raw.json'), 'utf8')), [])
    const before = readFileSync(join(output.directory, 'run.json'), 'utf8')
    assert.throws(() => createBenchmarkOutput(root, runId, {}), outputError)
    assert.equal(readFileSync(join(output.directory, 'run.json'), 'utf8'), before)
    assert.equal(readFileSync(join(root, '.evaluation', 'account.json'), 'utf8'), '{"publicSentinel":"D0-account-keep"}')
    assert.equal(readFileSync(join(root, '.evaluation', 'baseline.json'), 'utf8'), '{"publicSentinel":"D0-baseline-keep"}')
    if (process.platform !== 'win32') {
      assert.equal(statSync(output.directory).mode & 0o777, 0o700)
      for (const name of readdirSync(output.directory)) assert.equal(statSync(join(output.directory, name)).mode & 0o777, 0o600)
    }
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('raw CSV and JSON retain successes, failures, not_run and full precision without fabricated zeroes', () => {
  const root = repo()
  try {
    const output = createBenchmarkOutput(root, runId, { projectId: 'demo-learning-planner' })
    const records = [record(), record({ repetition: 2, status: 'error', durationMs: 12.987654321,
      failureStage: 'verification', errorCode: 'benchmark/correctness-failed' }),
    record({ repetition: 3, status: 'not_run', attempted: false, durationMs: null,
      failureStage: 'preparation', errorCode: 'benchmark/cancelled' })]
    output.checkpoint(records, [summary()], { warmups: [{ status: 'success' }], runStatus: 'partial' })
    const raw = JSON.parse(readFileSync(join(output.directory, 'raw.json'), 'utf8'))
    assert.deepEqual(raw, records.map(value => ({ ...value, ...absentDiagnostics })))
    const bytes = readFileSync(join(output.directory, 'raw.csv'))
    assert.deepEqual([...bytes.subarray(0, 3)], [239, 187, 191])
    const text = bytes.toString('utf8')
    assert.match(text, /0\.123456789/)
    assert.match(text, /12\.987654321/)
    assert.match(text, /10;CREATE;3;;not_run;false;;;preparation;benchmark\/cancelled;;;;;;;;;\r\n/)
    assert.equal(text.includes('\n') && !text.replaceAll('\r\n', '').includes('\n'), true)
    assert.deepEqual(JSON.parse(readFileSync(join(output.directory, 'summary.json'), 'utf8')), [summary()])
    const manifest = JSON.parse(readFileSync(join(output.directory, 'run.json'), 'utf8'))
    assert.equal(manifest.recordsWritten, 3)
    assert.equal(manifest.schemaVersion, 2)
    assert.equal(manifest.metadata.projectId, 'demo-learning-planner')
    assert.equal(manifest.state.runStatus, 'partial')
    assert.deepEqual(manifest.state.warmups, [{ status: 'success' }])
    // Warmup metadata never becomes an extra raw measurement row.
    assert.equal(raw.length, 3)
    assert.deepEqual(readdirSync(output.directory).sort(), ['raw.csv', 'raw.json', 'run.json', 'summary.csv', 'summary.json'])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('schema 2 persists flat safe diagnostics in CSV, JSON and cleanup state without raw exception data', () => {
  const root = repo()
  try {
    const output = createBenchmarkOutput(root, runId, { schemaVersion: 2, projectId: 'demo-learning-planner' })
    const details = {
      originalErrorCode: 'evaluation/emulator-unavailable', diagnosticStep: 'firestore-coverage',
      diagnosticEndpoint: 'http://127.0.0.1:8081/emulator/v1/projects/demo-learning-planner:ruleCoverage',
      diagnosticPhase: 'connecting', diagnosticTimeoutMs: 3000, diagnosticElapsedMs: 12.123456,
      diagnosticNetworkCode: 'ECONNREFUSED', diagnosticStatus: null, diagnosticReceivedBytes: 0,
    }
    const rawExceptionSentinel = 'synthetic-raw-exception-must-not-be-exported'
    const measured = record({ attempted: false, status: 'error', durationMs: null,
      failureStage: 'preparation', errorCode: 'benchmark/preflight-failed', ...details })
    const extraFields = { ...measured, message: rawExceptionSentinel,
      cause: { message: rawExceptionSentinel }, stack: rawExceptionSentinel }
    const bodyTimeout = record({ repetition: 2, attempted: false, status: 'error', durationMs: null,
      failureStage: 'preparation', errorCode: 'benchmark/preflight-failed',
      ...details, originalErrorCode: 'evaluation/emulator-timeout', diagnosticPhase: 'reading-response',
      diagnosticElapsedMs: 3005.123456, diagnosticNetworkCode: null, diagnosticStatus: 200, diagnosticReceivedBytes: 6 })
    output.checkpoint([extraFields, bodyTimeout], [], { cleanupErrors: [{ errorCode: 'benchmark/cleanup-failed', ...details }] })
    const rawJson = readFileSync(join(output.directory, 'raw.json'), 'utf8')
    assert.deepEqual(JSON.parse(rawJson), [measured, bodyTimeout])
    assert.equal(rawJson.includes(rawExceptionSentinel), false)
    const rawCsv = readFileSync(join(output.directory, 'raw.csv'), 'utf8')
    assert.match(rawCsv.split('\r\n')[0], /errorCode;originalErrorCode;diagnosticStep;diagnosticEndpoint;diagnosticPhase;diagnosticTimeoutMs;diagnosticElapsedMs;diagnosticNetworkCode;diagnosticStatus;diagnosticReceivedBytes$/)
    assert.match(rawCsv, /evaluation\/emulator-unavailable;firestore-coverage;http:\/\/127\.0\.0\.1:8081\/emulator\/v1\/projects\/demo-learning-planner:ruleCoverage;connecting;3000;12\.123456;ECONNREFUSED;;0/)
    assert.match(rawCsv, /evaluation\/emulator-timeout;firestore-coverage;http:\/\/127\.0\.0\.1:8081\/emulator\/v1\/projects\/demo-learning-planner:ruleCoverage;reading-response;3000;3005\.123456;;200;6/)
    assert.equal(rawCsv.includes(rawExceptionSentinel), false)
    const manifest = JSON.parse(readFileSync(join(output.directory, 'run.json'), 'utf8'))
    assert.equal(manifest.schemaVersion, 2)
    assert.equal(manifest.metadata.schemaVersion, 2)
    assert.deepEqual(manifest.state.cleanupErrors, [{ errorCode: 'benchmark/cleanup-failed', ...details }])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('absent and undefined optional diagnostics become null while credential-shaped cleanup details are rejected', () => {
  const root = repo()
  try {
    const output = createBenchmarkOutput(root, runId, {})
    output.checkpoint([record(), record({ repetition: 2, originalErrorCode: undefined,
      diagnosticStep: undefined, diagnosticEndpoint: undefined, diagnosticPhase: undefined,
      diagnosticTimeoutMs: undefined, diagnosticElapsedMs: undefined, diagnosticNetworkCode: undefined,
      diagnosticStatus: undefined, diagnosticReceivedBytes: undefined })], [])
    const written = readFileSync(join(output.directory, 'raw.json'), 'utf8')
    assert.deepEqual(JSON.parse(written), [
      { ...record(), ...absentDiagnostics }, { ...record({ repetition: 2 }), ...absentDiagnostics },
    ])
    assert.throws(() => output.checkpoint([], [], {
      cleanupErrors: [{ nested: { password: 'synthetic-credential-sentinel' } }],
    }), outputError)
    assert.equal(readFileSync(join(output.directory, 'raw.json'), 'utf8'), written)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('a new schema 2 run never reads or changes a separate synthetic schema 1 run with 50 successes and 100 not_run', () => {
  const root = repo()
  const oldDirectory = join(root, '.evaluation', 'firestore-benchmark', runId)
  const newRunId = '20261208T210000Z-22222222-2222-4222-8222-222222222222'
  // This old-run fixture exists only in this test's newly-created temporary
  // repository. No actual evaluation run or existing user result is inspected.
  const oldRecords = [10, 100, 500].flatMap(size =>
    (['CREATE', 'READ_FIRST_PAGE', 'UPDATE', 'DELETE', 'READ_ALL'] as const).flatMap(operation =>
      Array.from({ length: 10 }, (_, index) => record({ size, operation, repetition: index + 1,
        status: size === 10 ? 'success' : 'not_run', attempted: size === 10,
        durationMs: size === 10 ? 1 : null,
        failureStage: size === 10 ? null : 'preparation',
        errorCode: size === 10 ? null : 'benchmark/preflight-failed' }))))
  const originals = new Map<string, Buffer>([
    ['raw.json', Buffer.from(JSON.stringify(oldRecords) + '\n')],
    ['raw.csv', Buffer.from('\uFEFFsize;operation;repetition;durationMs;status;attempted;documentsRead;pageRequests;failureStage;errorCode\r\n' +
      oldRecords.map(row => [row.size, row.operation, row.repetition, row.durationMs, row.status,
        row.attempted, row.documentsRead, row.pageRequests, row.failureStage, row.errorCode].map(value => value ?? '').join(';')).join('\r\n') + '\r\n')],
    ['summary.json', Buffer.from('[{"syntheticSchema1Sentinel":true}]\n')],
    ['summary.csv', Buffer.from('\uFEFFsyntheticSchema1Sentinel\r\ntrue\r\n')],
    ['run.json', Buffer.from('{"schemaVersion":1,"source":"synthetic-test-fixture"}\n')],
  ])
  const originalRead = fs.readFileSync
  let oldRunReadAttempts = 0
  try {
    mkdirSync(oldDirectory, { recursive: true })
    for (const [name, content] of originals) writeFileSync(join(oldDirectory, name), content)
    assert.equal(oldRecords.filter(row => row.status === 'success').length, 50)
    assert.equal(oldRecords.filter(row => row.status === 'not_run').length, 100)
    fs.readFileSync = ((path: unknown, ...args: unknown[]) => {
      if (typeof path === 'string' && resolve(path).startsWith(oldDirectory + sep)) {
        oldRunReadAttempts++
        throw new Error('The previous run must not be read.')
      }
      return Reflect.apply(originalRead, fs, [path, ...args])
    }) as typeof fs.readFileSync
    syncBuiltinESMExports()
    assert.throws(() => createBenchmarkOutput(root, runId, {}), outputError)
    const output = createBenchmarkOutput(root, newRunId, { schemaVersion: 2 })
    output.checkpoint([record()], [summary()], { runStatus: 'partial' })
    assert.equal(oldRunReadAttempts, 0)
    // Readback below uses the saved original function only for this test's own
    // synthetic fixture, outside the writer under test.
    for (const [name, content] of originals) assert.deepEqual(originalRead(join(oldDirectory, name)), content)
    assert.equal(JSON.parse(originalRead(join(output.directory, 'run.json'), 'utf8')).schemaVersion, 2)
  } finally {
    fs.readFileSync = originalRead
    syncBuiltinESMExports()
    rmSync(root, { recursive: true, force: true })
  }
})

test('subsequent checkpoints update only this run and refuse changes to ignore policy', () => {
  const root = repo()
  try {
    const output = createBenchmarkOutput(root, runId, {})
    output.checkpoint([record()], [summary()])
    output.checkpoint([record(), record({ repetition: 2 })], [summary()])
    assert.equal(JSON.parse(readFileSync(join(output.directory, 'raw.json'), 'utf8')).length, 2)
    const before = readFileSync(join(output.directory, 'raw.json'), 'utf8')
    writeFileSync(join(root, '.gitignore'), '')
    assert.throws(() => output.checkpoint([], []), outputError)
    assert.equal(readFileSync(join(output.directory, 'raw.json'), 'utf8'), before)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('unsafe run names or missing Git ignore abort before creating any evaluation directory', () => {
  const root = repo(false)
  try {
    for (const invalid of ['../outside', '.evaluation', '2026-12-08T20:00:00Z', runId + '/child']) {
      assert.throws(() => createBenchmarkOutput(root, invalid, {}), outputError)
    }
    assert.throws(() => createBenchmarkOutput(root, runId, {}), outputError)
    assert.equal(existsSync(join(root, '.evaluation')), false)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('tracked files under the planned run prevent re-creation even when absent from the filesystem', () => {
  const root = repo()
  try {
    const directory = join(root, '.evaluation', 'firestore-benchmark', runId)
    mkdirSync(directory, { recursive: true })
    writeFileSync(join(directory, 'other.json'), 'synthetic tracked sentinel')
    git(root, ['add', '-f', '--', '.evaluation/firestore-benchmark/' + runId + '/other.json'])
    rmSync(directory, { recursive: true })
    assert.throws(() => createBenchmarkOutput(root, runId, {}), outputError)
    assert.equal(existsSync(directory), false)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('metadata containing credential-shaped fields and non-finite durations are rejected without output changes', () => {
  const root = repo()
  try {
    assert.throws(() => createBenchmarkOutput(root, runId, { nested: { password: 'synthetic-not-a-credential' } }), outputError)
    assert.equal(existsSync(join(root, '.evaluation')), false)
    const output = createBenchmarkOutput(root, runId, {})
    const before = readFileSync(join(output.directory, 'raw.json'), 'utf8')
    assert.throws(() => output.checkpoint([record()], [], { nested: { idToken: 'synthetic-sentinel' } }), outputError)
    assert.throws(() => output.checkpoint([record({ durationMs: Infinity })], []), outputError)
    assert.equal(readFileSync(join(output.directory, 'raw.json'), 'utf8'), before)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('CSV formula prefixes are inert while JSON preserves the literal diagnostic string', () => {
  const root = repo()
  try {
    const output = createBenchmarkOutput(root, runId, {})
    const value = '=SYNTHETIC("a;b")'
    output.checkpoint([record({ status: 'error', errorCode: value })], [])
    assert.match(readFileSync(join(output.directory, 'raw.csv'), 'utf8'), /"'=SYNTHETIC\(""a;b""\)"/)
    assert.equal(JSON.parse(readFileSync(join(output.directory, 'raw.json'), 'utf8'))[0].errorCode, value)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('symlinked output parents never redirect writes outside the ignored directory', { skip: process.platform === 'win32' }, () => {
  const root = repo()
  const outside = mkdtempSync(join(tmpdir(), 'benchmark-output-outside-'))
  try {
    symlinkSync(outside, join(root, '.evaluation'), 'dir')
    assert.throws(() => createBenchmarkOutput(root, runId, {}), outputError)
    assert.deepEqual(readdirSync(outside), [])
    unlinkSync(join(root, '.evaluation'))
    mkdirSync(join(root, '.evaluation'))
    symlinkSync(outside, join(root, '.evaluation', 'firestore-benchmark'), 'dir')
    assert.throws(() => createBenchmarkOutput(root, runId, {}), outputError)
    assert.deepEqual(readdirSync(outside), [])
  } finally { rmSync(root, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }) }
})

test('replaced, symlinked or hardlinked run files abort before overwriting unrelated content', { skip: process.platform === 'win32' }, () => {
  for (const variation of ['symlink', 'hardlink', 'replacement']) {
    const root = repo()
    try {
      const output = createBenchmarkOutput(root, runId, {})
      const target = join(output.directory, 'raw.json')
      const outside = join(root, 'outside-public-sentinel')
      writeFileSync(outside, 'unchanged public sentinel')
      unlinkSync(target)
      if (variation === 'symlink') symlinkSync(outside, target)
      else if (variation === 'hardlink') linkSync(outside, target)
      else writeFileSync(target, 'replacement must remain unchanged')
      assert.throws(() => output.checkpoint([record()], []), outputError)
      assert.equal(readFileSync(outside, 'utf8'), 'unchanged public sentinel')
      if (variation === 'replacement') assert.equal(readFileSync(target, 'utf8'), 'replacement must remain unchanged')
    } finally { rmSync(root, { recursive: true, force: true }) }
  }
})

test('replacing the run directory is detected without reading or changing the replacement', () => {
  const root = repo()
  try {
    const output = createBenchmarkOutput(root, runId, {})
    const original = output.directory + '-preserved'
    renameSync(output.directory, original)
    mkdirSync(output.directory)
    writeFileSync(join(output.directory, 'sentinel'), 'new owner')
    assert.throws(() => output.checkpoint([], []), outputError)
    assert.equal(readFileSync(join(output.directory, 'sentinel'), 'utf8'), 'new owner')
    assert.deepEqual(JSON.parse(readFileSync(join(original, 'raw.json'), 'utf8')), [])
  } finally { rmSync(root, { recursive: true, force: true }) }
})
