/** Explicitly invoked local evaluation only. Never imported by the application. */
import http from 'node:http'
import { randomBytes, randomUUID, createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import { cpus, totalmem, platform, release, arch } from 'node:os'
import { fileURLToPath } from 'node:url'
import { resolve, join } from 'node:path'
import { initializeApp, deleteApp } from 'firebase/app'
import type { FirebaseApp } from 'firebase/app'
import { connectAuthEmulator, getAuth, signInWithEmailAndPassword, signOut } from 'firebase/auth'
import { connectFirestoreEmulator, getFirestore, terminate } from 'firebase/firestore'
import type { Firestore } from 'firebase/firestore'
import { createTaskRepository, TASK_PAGE_SIZE } from '../src/tasks/repository.ts'
import type { TaskRepository } from '../src/tasks/repository.ts'
import { expectedEvaluationEnv, assertEvaluationFirebaseOptions, assertEvaluationAuthBinding } from '../config/evaluation-policy.ts'
import { createEvaluationClient, createLoopbackTransport, EVALUATION_REQUEST_TIMEOUT_MS } from './evaluation-data-core.mjs'
import { BenchmarkError, buildPlan, OPERATIONS, REPETITIONS, SIZES, runBenchmark, safeBenchmarkCode, describeBenchmarkFailure } from './firestore-benchmark-core.ts'
import type { BenchmarkRecord, BenchmarkSession } from './firestore-benchmark-core.ts'
import { createBenchmarkOutput } from './firestore-benchmark-output.ts'
import { assertBenchmarkPreflight, benchmarkIdentity, BENCHMARK_COVERAGE_TIMEOUT_MS, collectBenchmarkCleanup } from './firestore-benchmark-safety.ts'
import type { BenchmarkCleanupFailure } from './firestore-benchmark-safety.ts'

const root = fileURLToPath(new URL('../', import.meta.url))
const PROJECT = 'demo-learning-planner'
const AUTH = 'http://127.0.0.1:9099'
const FIRESTORE = 'http://127.0.0.1:8081'
const preflight = createEvaluationClient({ transport: createLoopbackTransport({ coverageTimeoutMs: BENCHMARK_COVERAGE_TIMEOUT_MS }) })
const authBase = `/identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts`

interface OwnedAccount {
  size: number; uid: string; email: string; password: string
  state: 'reserved' | 'created' | 'active' | 'removed' | 'uncertain' | 'not-created'
  cleanup: 'pending' | 'success' | 'error'
  absenceConfirmed: boolean; createAttempted: boolean
  cleanupErrors: BenchmarkCleanupFailure[]; remoteCleanupVerified: boolean
  app?: FirebaseApp; db?: Firestore; close?: () => Promise<void>
}

function requireSafe(value: unknown): asserts value {
  if (!value) throw new BenchmarkError('benchmark/unsafe-environment')
}

/** Fixed project-scoped Auth admin endpoints. No arbitrary host/path/body input. */
async function admin(account: OwnedAccount, action: 'lookup' | 'create' | 'delete'): Promise<Record<string, unknown>> {
  const expected = benchmarkIdentity(account.uid.split('-n')[0].slice('e07-perf-'.length), account.size)
  requireSafe(account.uid === expected.uid && account.email === expected.email && account.uid !== 'eval07-d0')
  const path = action === 'create' ? authBase : `${authBase}:${action}`
  const body = action === 'lookup' ? { localId: [account.uid], email: [account.email] }
    : action === 'delete' ? { localId: account.uid }
    : { localId: account.uid, email: account.email, password: account.password }
  const payload = JSON.stringify(body)
  const started = performance.now()
  return new Promise((resolveResponse, reject) => {
    let settled = false
    let phase = 'waiting-socket'
    let status: number | null = null
    let bytes = 0
    let outgoing: http.ClientRequest | undefined
    const fail = (code: string, networkCode?: string) => {
      if (settled) return
      settled = true; clearTimeout(timer)
      reject(new BenchmarkError('benchmark/session-setup-failed', { code, diagnostic: {
        step: `account-${action}`, method: 'POST', endpoint: AUTH + path, phase,
        timeoutMs: EVALUATION_REQUEST_TIMEOUT_MS, elapsedMs: Math.round(performance.now() - started),
        status, receivedBytes: bytes, networkCode,
      } }))
      outgoing?.destroy()
    }
    const timer = setTimeout(() => fail('evaluation/emulator-timeout'), EVALUATION_REQUEST_TIMEOUT_MS)
    try {
      outgoing = http.request({ hostname: '127.0.0.1', family: 4, port: 9099,
        path, method: 'POST', agent: false,
        headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
      }, response => {
        response.on('error', error => fail('evaluation/emulator-unavailable', (error as NodeJS.ErrnoException).code))
        if (settled) { response.destroy(); return }
        phase = 'reading-response'; status = response.statusCode ?? null
        const chunks: Buffer[] = []
        response.on('data', (chunk: Buffer) => {
          bytes += chunk.length
          if (bytes > 1024 * 1024) fail('evaluation/response-too-large')
          else if (!settled) chunks.push(chunk)
        })
        response.on('aborted', () => fail('evaluation/emulator-unavailable'))
        response.on('end', () => {
          if (settled) return
          if (response.statusCode !== 200) { fail('evaluation/emulator-http-error'); return }
          try {
            const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
            if (!value || typeof value !== 'object' || Array.isArray(value)) { fail('evaluation/invalid-emulator-response'); return }
            settled = true; clearTimeout(timer); resolveResponse(value as Record<string, unknown>)
          } catch { fail('evaluation/invalid-emulator-response') }
        })
      })
      outgoing.on('socket', socket => {
        if (settled) return
        phase = socket.connecting ? 'connecting' : 'waiting-headers'
        socket.once('connect', () => { if (!settled) phase = 'waiting-headers' })
      })
      outgoing.on('error', error => fail('evaluation/emulator-unavailable', (error as NodeJS.ErrnoException).code))
      outgoing.end(payload)
    } catch { fail('evaluation/emulator-unavailable') }
  })
}

async function accountExists(account: OwnedAccount): Promise<boolean> {
  const result = await admin(account, 'lookup')
  requireSafe(result.kind === 'identitytoolkit#GetAccountInfoResponse')
  const users = result.users ?? []
  requireSafe(Array.isArray(users) && users.length <= 1)
  if (!users.length) return false
  const user = users[0] as Record<string, unknown>
  requireSafe(user.localId === account.uid && user.email === account.email && !user.disabled)
  return true
}

async function assertEnvironment(onDiagnostic?: (event: unknown) => void): Promise<void> {
  // No dotenv is loaded. Proxy settings are inspected without printing or
  // changing their values; an unsafe Node SDK proxy path is rejected.
  const checker = onDiagnostic ? createEvaluationClient({ transport: createLoopbackTransport({
    coverageTimeoutMs: BENCHMARK_COVERAGE_TIMEOUT_MS, onDiagnostic,
  }) }) : preflight
  await assertBenchmarkPreflight(() => checker.checkEmulators(), process.env)
}

function makeSessionFactory(runUuid: string, accounts: OwnedAccount[], journal: () => void) {
  return async (size: number): Promise<BenchmarkSession> => {
    await assertEnvironment()
    const identity = benchmarkIdentity(runUuid, size)
    const account: OwnedAccount = { size, ...identity, password: randomBytes(32).toString('base64url'), state: 'reserved', cleanup: 'pending', absenceConfirmed: false, createAttempted: false, cleanupErrors: [], remoteCleanupVerified: false }
    // Reserve/journal before creation: a lost response may follow a committed
    // emulator write. The reserved UID can never be D0 or an existing account.
    accounts.push(account); journal()
    let auth: ReturnType<typeof getAuth> | undefined
    let repository: TaskRepository | undefined
    let closed = false
    const assertBinding = () => {
      requireSafe(account.app && account.db && auth && account.state === 'active')
      assertEvaluationFirebaseOptions(account.app.options)
      assertEvaluationAuthBinding(auth, account.app)
      requireSafe(account.db.app === account.app && auth.currentUser?.uid === account.uid)
    }
    const assertSafe = async () => {
      await assertEnvironment(); assertBinding()
      const token = await auth!.currentUser!.getIdTokenResult()
      requireSafe(token.claims.aud === PROJECT && token.claims.iss === `https://securetoken.google.com/${PROJECT}` && token.claims.sub === account.uid)
    }
    const close = async () => {
      if (closed) return
      const owned = account.absenceConfirmed && account.createAttempted
      if (!owned) account.state = 'not-created'
      const failures = await collectBenchmarkCleanup(owned ? [
        { stage: 'remote-preflight', run: assertEnvironment },
        { stage: 'documents', run: async () => {
          if (!repository) return
          assertBinding()
          for (let pages = 0; ; pages++) {
            requireSafe(pages < 100)
            const page = await repository.list()
            if (!page.tasks.length) break
            for (const task of page.tasks) { await assertSafe(); await repository.remove(task.id) }
          }
        } },
        { stage: 'account', run: async () => {
          if (await accountExists(account)) {
            await assertEnvironment()
            requireSafe(await accountExists(account))
            const result = await admin(account, 'delete')
            requireSafe(result.kind === 'identitytoolkit#DeleteAccountResponse')
            requireSafe(!await accountExists(account))
            account.state = 'removed'
          } else if (account.state === 'uncertain') {
            throw new BenchmarkError('benchmark/cleanup-failed')
          } else account.state = 'removed'
          account.remoteCleanupVerified = true
        } },
      ] : [], [
        { stage: 'local-signout', run: async () => { if (auth?.currentUser) await signOut(auth) } },
        { stage: 'local-firestore-terminate', run: async () => { if (account.db) await terminate(account.db) } },
        { stage: 'local-app-delete', run: async () => { if (account.app) await deleteApp(account.app) } },
      ], errors => {
        account.password = ''; closed = true
        account.cleanupErrors = [...errors]
        account.cleanup = errors.length ? 'error' : 'success'
        journal()
      })
      // Include a failed journal itself without overwriting the first error.
      account.password = ''; closed = true
      account.cleanupErrors = failures
      account.cleanup = failures.length ? 'error' : 'success'
      if (failures.length) throw new BenchmarkError('benchmark/cleanup-failed', failures[0])
    }
    account.close = close
    try {
      await assertEnvironment()
      requireSafe(!await accountExists(account))
      account.absenceConfirmed = true
      account.createAttempted = true
      account.state = 'uncertain'; journal()
      const created = await admin(account, 'create')
      requireSafe(created.localId === account.uid && created.email === account.email)
      account.state = 'created'; journal()
      account.app = initializeApp({
        apiKey: expectedEvaluationEnv.VITE_FIREBASE_API_KEY,
        authDomain: expectedEvaluationEnv.VITE_FIREBASE_AUTH_DOMAIN,
        projectId: PROJECT, appId: expectedEvaluationEnv.VITE_FIREBASE_APP_ID,
        storageBucket: '', messagingSenderId: '',
      }, `firestore-benchmark-${runUuid}-${size}`)
      assertEvaluationFirebaseOptions(account.app.options)
      auth = getAuth(account.app)
      connectAuthEmulator(auth, AUTH)
      assertEvaluationAuthBinding(auth, account.app)
      // Creation is explicitly project-scoped. A wrong Auth default namespace
      // can fail this login, but cannot create an account in another namespace.
      const credential = await signInWithEmailAndPassword(auth, account.email, account.password)
      requireSafe(credential.user.uid === account.uid)
      const token = await credential.user.getIdTokenResult()
      requireSafe(token.claims.aud === PROJECT && token.claims.iss === `https://securetoken.google.com/${PROJECT}` && token.claims.sub === account.uid)
      account.db = getFirestore(account.app)
      connectFirestoreEmulator(account.db, '127.0.0.1', 8081)
      account.state = 'active'
      const actual = createTaskRepository(account.db, account.uid)
      // These synchronous guards are part of harness overhead; network safety
      // probes and token checks run outside every measured operation.
      repository = {
        list: cursor => { assertBinding(); return actual.list(cursor) },
        newId: () => { assertBinding(); return actual.newId() },
        create: (value, id) => { assertBinding(); return actual.create(value, id) },
        update: (id, value) => { assertBinding(); return actual.update(id, value) },
        setStatus: (id, value) => { assertBinding(); return actual.setStatus(id, value) },
        remove: id => { assertBinding(); return actual.remove(id) },
      }
      await assertSafe(); journal()
      return { repository, assertSafe, close }
    } catch (error) {
      try { await close() } catch { /* Cleanup failure is retained in run.json. */ }
      throw error
    }
  }
}

function metadata() {
  const hash = (path: string) => createHash('sha256').update(readFileSync(join(root, path))).digest('hex')
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')) as { packages: Record<string, { version?: string }> }
  const installedVersion = (name: string) => {
    const installed = JSON.parse(readFileSync(join(root, 'node_modules', name, 'package.json'), 'utf8')) as { version?: string }
    const locked = lock.packages[`node_modules/${name}`]?.version
    requireSafe(typeof installed.version === 'string' && installed.version === locked)
    return installed.version
  }
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  return {
    schemaVersion: 2, startedAtUtc: new Date().toISOString(), projectId: PROJECT,
    endpoints: { auth: AUTH, firestore: FIRESTORE, hub: 'http://127.0.0.1:4400' },
    git: { commit: git('rev-parse', 'HEAD'), branch: git('branch', '--show-current'), dirty: !!git('status', '--porcelain') },
    versions: { node: process.version, firebase: installedVersion('firebase'),
      firestore: installedVersion('@firebase/firestore'), grpc: installedVersion('@grpc/grpc-js'),
      emulatorRuntimeVersion: 'not automatically identified; record startup CLI/Java versions separately' },
    machine: { platform: platform(), release: release(), arch: arch(), logicalCpus: cpus().length, cpuModel: cpus()[0]?.model, totalMemoryBytes: totalmem() },
    sourceSha256: Object.fromEntries(['src/tasks/repository.ts', 'src/tasks/model.ts', 'firestore.rules', 'package-lock.json',
      'scripts/firestore-benchmark.ts', 'scripts/firestore-benchmark-core.ts', 'scripts/firestore-benchmark-output.ts',
      'scripts/firestore-benchmark-safety.ts', 'config/evaluation-policy.ts', 'scripts/evaluation-data-core.mjs'].map(path => [path, hash(path)])),
    design: { sizes: SIZES, operations: OPERATIONS, repetitions: REPETITIONS, planned: buildPlan().length,
      pageSize: TASK_PAGE_SIZE, preflightTimeouts: { coverageMs: BENCHMARK_COVERAGE_TIMEOUT_MS, otherHttpMs: EVALUATION_REQUEST_TIMEOUT_MS, retries: 0 },
      warmupCyclesPerSize: 1, order: 'size ascending; operations in declared order; repetitions ascending',
      clock: 'performance.now()', standardDeviation: 'sample; n-1; successful verified rows only',
      scope: 'Node Firebase SDK repository latency against local emulators; no browser rendering or production capacity claim' },
  }
}

async function main() {
  const args = process.argv.slice(2)
  if (args.length === 0 || (args.length === 1 && args[0] === '--plan')) {
    console.log(JSON.stringify({ mode: 'plan-only-no-network-no-files', sizes: SIZES, operations: OPERATIONS,
      repetitions: REPETITIONS, planned: buildPlan().length,
      expectedReadAllPages: { 10: 1, 100: 3, 500: 11 } }, null, 2))
    return
  }
  if (args.length === 1 && args[0] === '--preflight') {
    await assertEnvironment(event => console.error(JSON.stringify({ scope: 'local-firestore-benchmark-preflight', diagnostic: event })))
    console.log(JSON.stringify({ mode: 'preflight-only-no-accounts-no-results', status: 'success', coverageTimeoutMs: BENCHMARK_COVERAGE_TIMEOUT_MS, otherHttpTimeoutMs: EVALUATION_REQUEST_TIMEOUT_MS }))
    return
  }
  if (args.length !== 1 || args[0] !== '--run') throw new BenchmarkError('benchmark/unsafe-environment')
  const [major, minor] = process.versions.node.split('.').map(Number)
  // Firebase 13's locked Firestore Node package requires >=24.12.0.
  requireSafe(major! > 24 || (major === 24 && minor! >= 12))
  requireSafe(TASK_PAGE_SIZE === 50)
  await assertEnvironment()
  const runUuid = randomUUID()
  const runId = `${new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')}-${runUuid}`
  const output = createBenchmarkOutput(root, runId, metadata())
  const records: BenchmarkRecord[] = []
  const accounts: OwnedAccount[] = []
  const events: unknown[] = []
  let stopping = false
  let result: Awaited<ReturnType<typeof runBenchmark>> | undefined
  const state = () => ({ status: stopping ? 'stopping' : 'running',
    accounts: accounts.map(({ size, uid, state, cleanup, cleanupErrors, remoteCleanupVerified }) => ({ size, uid, state, cleanup, cleanupErrors, remoteCleanupVerified })), events })
  const checkpoint = () => output.checkpoint(records, result?.summaries ?? [], state())
  const stop = () => { stopping = true }
  process.on('SIGINT', stop); process.on('SIGTERM', stop)
  try {
    checkpoint()
    result = await runBenchmark({ createSession: makeSessionFactory(runUuid, accounts, checkpoint),
      shouldStop: () => stopping,
      onRecord: record => { records.push(record); checkpoint() },
      onEvent: event => { events.push(event); checkpoint(); console.error(JSON.stringify({ scope: 'local-firestore-benchmark', ...event })) },
    })
  } finally {
    // Await all active SDK operations in runBenchmark before any cleanup starts.
    for (const account of accounts) if (account.cleanup !== 'success') {
      try { await account.close?.() } catch { /* No credentials/raw exceptions. */ }
    }
    try {
      output.checkpoint(result?.records ?? records, result?.summaries ?? [], {
        ...state(), status: result && result.runErrors.length === 0 && result.records.every(row => row.status === 'success') && accounts.every(item => item.cleanup === 'success') ? 'complete' : 'incomplete',
        warmups: result?.warmups ?? [], runErrors: result?.runErrors ?? [], endedAtUtc: new Date().toISOString(),
      })
    } finally { process.off('SIGINT', stop); process.off('SIGTERM', stop) }
  }
  requireSafe(result)
  const successful = result.records.filter(row => row.status === 'success').length
  if (successful !== 150 || result.runErrors.length || accounts.some(item => item.cleanup !== 'success')) process.exitCode = 1
  console.log(JSON.stringify({ directory: `.evaluation/firestore-benchmark/${runId}`, planned: 150, successful,
    status: process.exitCode ? 'incomplete' : 'complete' }))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(JSON.stringify({ error: safeBenchmarkCode(error), ...describeBenchmarkFailure(error), scope: 'local-firestore-benchmark' }))
    process.exitCode = 1
  })
}
