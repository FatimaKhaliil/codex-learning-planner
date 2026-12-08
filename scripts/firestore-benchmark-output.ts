import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import {
  closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, realpathSync,
  renameSync, unlinkSync, writeFileSync,
} from 'node:fs'
import type { Stats } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { BenchmarkError } from './firestore-benchmark-core.ts'
import type { BenchmarkRecord, BenchmarkSummary } from './firestore-benchmark-core.ts'

const diagnosticColumns = [
  'originalErrorCode', 'diagnosticStep', 'diagnosticEndpoint', 'diagnosticPhase',
  'diagnosticTimeoutMs', 'diagnosticElapsedMs', 'diagnosticNetworkCode',
  'diagnosticStatus', 'diagnosticReceivedBytes',
] as const satisfies readonly (keyof BenchmarkRecord)[]
const optionalDiagnosticColumns = new Set<string>(diagnosticColumns)
const rawColumns = [
  'size', 'operation', 'repetition', 'durationMs', 'status', 'attempted',
  'documentsRead', 'pageRequests', 'failureStage', 'errorCode',
  ...diagnosticColumns,
] as const satisfies readonly (keyof BenchmarkRecord)[]
const summaryColumns = [
  'size', 'operation', 'planned', 'attempted', 'successful', 'failed', 'notRun',
  'successRate', 'attemptedSuccessRate', 'minimumMs', 'maximumMs', 'medianMs',
  'meanMs', 'standardDeviationSampleMs',
] as const satisfies readonly (keyof BenchmarkSummary)[]
const filenames = ['raw.csv', 'raw.json', 'summary.csv', 'summary.json', 'run.json'] as const
type Filename = typeof filenames[number]
type Identity = Pick<Stats, 'dev' | 'ino'>

function reject(): never { throw new BenchmarkError('benchmark/output-failed') }

function statIfPresent(path: string): Stats | null {
  try { return lstatSync(path) } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return null
    return reject()
  }
}

function directoryIdentity(path: string): Identity {
  const stat = lstatSync(path)
  if (!stat.isDirectory() || stat.isSymbolicLink() || realpathSync(path) !== path) reject()
  return { dev: stat.dev, ino: stat.ino }
}

function sameIdentity(stat: Identity, expected: Identity): boolean {
  return stat.dev === expected.dev && stat.ino === expected.ino
}

function ensureDirectory(path: string): Identity {
  if (!statIfPresent(path)) mkdirSync(path, { mode: 0o700 })
  return directoryIdentity(path)
}

function requireIgnored(root: string, runDirectory: string): void {
  const runPath = relative(root, runDirectory).split('\\').join('/')
  const ignored = spawnSync('git', ['check-ignore', '-q', '--', `${runPath}/raw.json`],
    { cwd: root, stdio: 'ignore' })
  if (ignored.error || ignored.status !== 0) reject()
  const tracked = spawnSync('git', ['ls-files', '--error-unmatch', '--', runPath],
    { cwd: root, stdio: 'ignore' })
  // An unmatched path exits 1. Any tracked child or failed Git invocation aborts.
  if (tracked.error || tracked.status !== 1) reject()
}

function assertNoCredentials(value: unknown): void {
  if (!value || typeof value !== 'object') return
  for (const [key, item] of Object.entries(value)) {
    if (/^(?:password|passwordHash|idToken|refreshToken|accessToken|privateKey|secret|credentials?)$/iu.test(key)) reject()
    assertNoCredentials(item)
  }
}

function serializable(value: unknown): unknown {
  // Validation before recursion also rejects cyclic/non-JSON metadata safely.
  const copy: unknown = JSON.parse(JSON.stringify(value))
  assertNoCredentials(copy)
  return copy
}

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) reject()
    return String(value)
  }
  if (typeof value === 'boolean') return String(value)
  if (typeof value !== 'string') reject()
  const safe = /^[\u0000-\u0020]*[=+\-@]/u.test(value) ? `'${value}` : value
  return /[;"\r\n]/u.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe
}

function pick<T extends object, K extends keyof T>(rows: readonly T[], columns: readonly K[]): Pick<T, K>[] {
  return rows.map(row => Object.fromEntries(columns.map(key => {
    // Schema 1 records/fixtures omitted diagnostics. New outputs preserve that
    // absence explicitly as null, without loading or rewriting an older run.
    const value = row[key] === undefined && optionalDiagnosticColumns.has(String(key)) ? null : row[key]
    if (typeof value === 'number' && !Number.isFinite(value)) reject()
    if (value !== null && !['string', 'number', 'boolean'].includes(typeof value)) reject()
    return [key, value]
  })) as Pick<T, K>)
}

function csv<T extends object>(rows: readonly T[], columns: readonly (keyof T)[]): string {
  return '\uFEFF' + [columns.join(';'), ...rows.map(row => columns.map(key => csvCell(row[key])).join(';'))].join('\r\n') + '\r\n'
}

export interface BenchmarkOutput {
  directory: string
  checkpoint: (records: readonly BenchmarkRecord[], summaries: readonly BenchmarkSummary[], extra?: Record<string, unknown>) => void
}

/** Creates an exclusive run; never opens existing evaluation results or D0 files. */
export function createBenchmarkOutput(root: string, runId: string, metadata: Record<string, unknown>): BenchmarkOutput {
  try {
    if (!/^\d{8}T\d{6}Z-[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/iu.test(runId)) reject()
    const canonicalRoot = realpathSync(resolve(root))
    const evaluation = join(canonicalRoot, '.evaluation')
    const parent = join(evaluation, 'firestore-benchmark')
    const directory = join(parent, runId)
    const initialMetadata = serializable(metadata)
    // Both checks happen before even creating .evaluation or a run directory.
    requireIgnored(canonicalRoot, directory)
    const protectedDirectories = new Map<string, Identity>([
      [evaluation, ensureDirectory(evaluation)], [parent, ensureDirectory(parent)],
    ])
    if (statIfPresent(directory)) reject()
    mkdirSync(directory, { mode: 0o700 })
    protectedDirectories.set(directory, directoryIdentity(directory))
    const owned = new Map<Filename, Identity>()

    function assertOwned(): void {
      for (const [path, identity] of protectedDirectories) {
        if (!sameIdentity(directoryIdentity(path), identity)) reject()
      }
      for (const [name, identity] of owned) {
        const stat = lstatSync(join(directory, name))
        if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || !sameIdentity(stat, identity)) reject()
      }
    }

    function initialFile(name: Filename, content: string): void {
      assertOwned()
      const path = join(directory, name)
      const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600)
      try {
        const stat = fstatSync(fd)
        if (!stat.isFile() || stat.nlink !== 1) reject()
        writeFileSync(fd, content, 'utf8')
        owned.set(name, { dev: stat.dev, ino: stat.ino })
      } finally { closeSync(fd) }
    }

    function replaceOwned(name: Filename, content: string): void {
      assertOwned()
      const temp = join(directory, `.checkpoint-${randomUUID()}.tmp`)
      let descriptor: number | undefined
      let renamed = false
      try {
        descriptor = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600)
        const stat = fstatSync(descriptor)
        if (!stat.isFile() || stat.nlink !== 1) reject()
        writeFileSync(descriptor, content, 'utf8')
        closeSync(descriptor); descriptor = undefined
        // Validate targets again immediately before replacing only our own file.
        assertOwned()
        const tempStat = lstatSync(temp)
        if (!tempStat.isFile() || tempStat.isSymbolicLink() || tempStat.nlink !== 1 || !sameIdentity(tempStat, stat)) reject()
        renameSync(temp, join(directory, name))
        renamed = true
        owned.set(name, { dev: stat.dev, ino: stat.ino })
      } finally {
        if (descriptor !== undefined) closeSync(descriptor)
        if (!renamed && statIfPresent(temp)) unlinkSync(temp)
      }
    }

    initialFile('raw.csv', csv<BenchmarkRecord>([], rawColumns))
    initialFile('raw.json', '[]\n')
    initialFile('summary.csv', csv<BenchmarkSummary>([], summaryColumns))
    initialFile('summary.json', '[]\n')
    initialFile('run.json', JSON.stringify({ schemaVersion: 2, metadata: initialMetadata, state: {}, recordsWritten: 0 }, null, 2) + '\n')

    return {
      directory,
      checkpoint(records, summaries, extra = {}) {
        try {
          requireIgnored(canonicalRoot, directory)
          const state = serializable(extra)
          const raw = pick(records, rawColumns)
          const summary = pick(summaries, summaryColumns)
          // Each file is replaced atomically. raw.json is the authoritative
          // checkpoint if interruption occurs between separate file replacements.
          replaceOwned('raw.json', JSON.stringify(raw, null, 2) + '\n')
          replaceOwned('raw.csv', csv(raw, rawColumns))
          replaceOwned('summary.json', JSON.stringify(summary, null, 2) + '\n')
          replaceOwned('summary.csv', csv(summary, summaryColumns))
          replaceOwned('run.json', JSON.stringify({ schemaVersion: 2, metadata: initialMetadata, state,
            recordsWritten: raw.length, updatedAtUtc: new Date().toISOString() }, null, 2) + '\n')
        } catch { reject() }
      },
    }
  } catch { return reject() }
}
