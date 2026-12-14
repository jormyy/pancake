import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { parseArgs, release, runSteps, STEP_ORDER } from '../scripts/release/release.mjs'
import { changedFunctions, configuredFunctions } from '../scripts/release/steps/changed-functions.mjs'
import { validateReplay } from '../scripts/release/steps/preflight.mjs'
import { checkedFetch, cliEnvironment, command, guardedCommand, marker, sha256, validateConfig } from '../scripts/release/steps/runtime.mjs'
import { backup, databasePlan, databasePush, edgeDeploy, merge, rollback, smoke, validatePullRequest, verifyProgress } from '../scripts/release/steps/rollout.mjs'

const candidate = 'a'.repeat(40)
const main = 'b'.repeat(40)
const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })

const temporary = async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'release-script-'))
  roots.push(root)
  return root
}
const config = () => ({
  frontendUrl: 'http://127.0.0.1:59480', edgeUrl: 'http://127.0.0.1:59421/functions/v1/api',
  expectedMain: main, replayReceipt: 'replay.json', checksReceipt: 'checks.json', releaseNotes: 'notes.md',
  recoverySql: 'recovery.sql', stackRoot: 'stack', pullRequestReceipt: 'pr.json',
})
const passingReplay = () => ({ candidate, passed: true, complete: true, invariantFailures: 0, lateStart: { passed: true, gaps: new Array<string>() } })
const pr = () => ({ headRefOid: candidate, baseRefOid: main, baseRefName: 'main', state: 'OPEN' })

type PipelineState = { completed: Record<string, unknown>; active?: string | null; failure?: { step: string } }
const state = (): PipelineState => ({ completed: {} })
const pipeline = (calls: string[]) => Object.fromEntries(STEP_ORDER.map(name => [name, async () => { calls.push(name); return { checked: true } }]))

it('runs every step in release order and persists intent before each step', async () => {
  const calls: string[] = []
  const snapshots: PipelineState[] = []
  await runSteps(state(), pipeline(calls), async (value: PipelineState) => { snapshots.push(structuredClone(value)) })
  expect(calls).toEqual(['preflight', 'backup', 'edge-deploy', 'db-dry-run', 'db-push', 'merge', 'wait-vercel', 'verify-provenance', 'edge-restamp', 'smoke', 'receipt'])
  for (const [index, name] of calls.entries()) {
    expect(snapshots[index * 2].active).toBe(name)
    expect(snapshots[index * 2].completed[name]).toBeUndefined()
    expect(snapshots[index * 2 + 1].completed[name]).toEqual({ checked: true })
  }
})

it.each(STEP_ORDER)('resumes a failure at %s without repeating earlier writes', async failed => {
  const current = state()
  const calls: string[] = []
  const steps = pipeline(calls)
  steps[failed] = async () => { throw new Error('injected failure') }
  const persist = vi.fn(async () => {})
  await expect(runSteps(current, steps, persist)).rejects.toThrow('injected failure')
  expect(current.failure?.step).toBe(failed)
  expect(current.completed[failed]).toBeUndefined()
  const resumed: string[] = []
  const verified: string[] = []
  await runSteps(current, pipeline(resumed), persist, async (name: string) => { verified.push(name) })
  expect(verified).toEqual(STEP_ORDER.slice(0, STEP_ORDER.indexOf(failed)))
  expect(resumed).toEqual(STEP_ORDER.slice(STEP_ORDER.indexOf(failed)))
  expect(current.failure).toBeUndefined()
})

it('rejects gaps in saved progress before any step runs', async () => {
  const calls: string[] = []
  await expect(runSteps({ completed: { backup: {} } }, pipeline(calls), async () => {})).rejects.toThrow('out-of-order')
  expect(calls).toEqual([])
})

const sourceFixture = {
  'supabase/functions/api/index.ts': "export * from './router.ts'",
  'supabase/functions/api/router.ts': "import '../_shared/indirect.ts'",
  'supabase/functions/worker/index.ts': "const helper = import('../_shared/common.ts')",
  'supabase/functions/untouched/index.ts': "import '../_shared/other.ts'",
  'supabase/functions/_shared/indirect.ts': "export * from './common.ts'",
  'supabase/functions/_shared/common.ts': "import './indirect.ts'; export const shared = 1",
  'supabase/functions/_shared/other.ts': 'export const other = 1',
}
const names = ['api', 'worker', 'untouched']
it('finds direct, transitive, reexported and dynamic shared importers with cycles', () => {
  expect(changedFunctions(['supabase/functions/_shared/common.ts'], sourceFixture, names)).toEqual(['api', 'worker'])
})
it('keeps direct function changes and ignores unrelated shared files', () => {
  expect(changedFunctions(['supabase/functions/worker/removed.ts', 'supabase/functions/_shared/unused.ts'], sourceFixture, names)).toEqual(['worker'])
})
it('includes importers of a removed shared file', () => {
  const removed = { ...sourceFixture }
  Reflect.deleteProperty(removed, 'supabase/functions/_shared/common.ts')
  expect(changedFunctions(['supabase/functions/_shared/common.ts'], removed, names)).toEqual(['api', 'worker'])
})
it('returns no functions for an empty diff and never deploys _shared', () => {
  expect(changedFunctions([], sourceFixture, names)).toEqual([])
  expect(configuredFunctions('[functions.api]\nverify_jwt = false\n[functions.worker]\n')).toEqual(['api', 'worker'])
})
it('refuses removed or unconfigured deployable functions', () => {
  expect(() => changedFunctions(['supabase/functions/deleted/index.ts'], sourceFixture, names)).toThrow('removed or unconfigured')
  expect(() => changedFunctions([], {}, ['api'])).toThrow('Missing function entry')
})

it.each(['https://production.supabase.co', 'https://app.vercel.app', 'http://localhost:59480', 'http://127.0.0.1@production.example'])('rejects non-loopback dry-run targets: %s', url => {
  expect(() => validateConfig({ ...config(), edgeUrl: url }, true)).toThrow()
})
it('rejects redirects before a dry-run request can leave loopback', async () => {
  const fetch = vi.fn(async (_url: URL, _options?: RequestInit) => new Response('{}'))
  await checkedFetch({ dryRun: true, fetch }, 'http://127.0.0.1:59480/release-provenance.json')
  expect(fetch.mock.calls[0][1]).toMatchObject({ redirect: 'error' })
  await expect(checkedFetch({ dryRun: true, fetch }, 'https://project.supabase.co')).rejects.toThrow('loopback')
  expect(fetch).toHaveBeenCalledTimes(1)
})
it.each(['candidate', 'passed', 'complete', 'invariantFailures', 'gaps'])('refuses replay evidence with invalid %s', field => {
  const receipt = passingReplay()
  if (field === 'candidate') receipt.candidate = main
  if (field === 'passed') receipt.passed = false
  if (field === 'complete') receipt.complete = false
  if (field === 'invariantFailures') receipt.invariantFailures = 1
  if (field === 'gaps') receipt.lateStart.gaps = ['missing']
  expect(() => validateReplay(receipt, candidate)).toThrow()
})
it('accepts complete passing candidate-bound replay evidence', () => { expect(() => validateReplay(passingReplay(), candidate)).not.toThrow() })
it('validates the PR head and main before a merge', () => {
  expect(() => validatePullRequest(pr(), candidate, main)).not.toThrow()
  expect(() => validatePullRequest({ ...pr(), headRefOid: main }, candidate, main)).toThrow()
  expect(() => validatePullRequest({ ...pr(), baseRefOid: candidate }, candidate, main)).toThrow()
})
it('requires explicit SHA arguments and rejects unknown switches', () => {
  expect(parseArgs(['--dry-run', '--candidate', candidate])).toMatchObject({ dryRun: true, candidate })
  expect(() => parseArgs(['--candidate', 'HEAD'])).toThrow()
  expect(() => parseArgs(['--candidate', candidate, '--unsafe'])).toThrow()
})

const migration = '20261029000100_example.sql'
async function databaseFixture() {
  const root = await temporary()
  await mkdir(path.join(root, 'supabase/migrations'), { recursive: true })
  await writeFile(path.join(root, 'supabase/migrations', migration), 'select 1;')
  const backupEdge = { commitSha: candidate, edgeArtifactDigest: 'd'.repeat(64) }
  await writeFile(path.join(root, 'edge-before.json'), JSON.stringify(backupEdge))
  await mkdir(path.join(root, 'previous-edge/supabase'), { recursive: true })
  await writeFile(path.join(root, 'previous-edge/supabase/config.toml'), '[functions.api]\nverify_jwt = false\n')
  const backupFiles = {
    'edge-before.json': sha256(await readFile(path.join(root, 'edge-before.json'))),
    'previous-edge/supabase/config.toml': sha256(await readFile(path.join(root, 'previous-edge/supabase/config.toml'))),
  }
  const run = vi.fn(async (bin: string, args: string[]) => ({ stdout: bin === 'git' ? (args[0] === 'rev-parse' ? (args[1] === 'HEAD' ? candidate : main) : args[0] === 'merge-base' ? main : '') : args[1] === 'query' ? '[]' : '', stderr: args[1] === 'push' ? `Would push these migrations:\n • ${migration}\n` : '' }))
  return {
    root, directory: root, databaseRoot: root, dryRun: true, candidate, config: config(), run,
    state: { completed: { backup: { edge: backupEdge, previousFunctions: [], files: backupFiles }, 'db-dry-run': { pending: [migration], versions: [migration.split('_')[0]] } } },
  }
}
it('runs a real local DB dry-run twice and never applies migrations in dry-run mode', async () => {
  const ctx = await databaseFixture()
  expect((await databasePlan(ctx)).pending).toEqual([migration])
  expect(await databasePush(ctx)).toMatchObject({ applied: false, versions: [] })
  expect(ctx.run.mock.calls.filter(([bin]) => bin === 'supabase').every(([_bin, args]) => args.includes('--local') && (args[1] !== 'push' || args.includes('--dry-run')))).toBe(true)
})
it('rejects a DB dry-run with missing or extra planned migrations', async () => {
  const ctx = await databaseFixture()
  const original = ctx.run.getMockImplementation()!
  ctx.run.mockImplementation(async (bin, args) => bin === 'git' ? original(bin, args) : { stdout: '[]', stderr: '' })
  await expect(databasePlan(ctx)).rejects.toThrow('differs from the expected plan')
})
it('simulates the merge from a checked local PR receipt without calling gh', async () => {
  const root = await temporary()
  await writeFile(path.join(root, 'pr.json'), JSON.stringify(pr()))
  await writeFile(path.join(root, 'notes.md'), 'Release notes')
  const run = vi.fn(async (_bin: string, args: string[]) => ({ stdout: args[0] === 'rev-parse' ? (args[1] === 'HEAD' ? candidate : main) : args[0] === 'branch' ? 'candidate-branch' : args[0] === 'merge-base' ? main : '', stderr: '' }))
  const result = await merge({ root, dryRun: true, candidate, config: { ...config(), pullRequestReceipt: path.join(root, 'pr.json'), releaseNotes: path.join(root, 'notes.md') }, run })
  expect(result).toMatchObject({ simulated: true, squashSha: candidate })
  expect(run.mock.calls.every(([bin]) => bin === 'git')).toBe(true)
})
it.each(['bad health', 'cached chunk', 'edge errors'])('smoke checks reject %s', async failure => {
  const identity = { commitSha: candidate, bundleDigest: 'c'.repeat(64), edgeArtifactDigest: 'd'.repeat(64) }
  const fetch = vi.fn(async (url: URL) => {
    if (url.pathname.endsWith('release-provenance.json')) return new Response(JSON.stringify(identity))
    if (url.pathname.endsWith('/health')) return new Response(JSON.stringify({ ...identity, ok: failure !== 'bad health' }))
    return new Response('missing', { status: 404, headers: { 'cache-control': failure === 'cached chunk' ? 'public' : 'no-store' } })
  })
  const ctx = { dryRun: true, candidate, config: config(), fetch, run: async () => ({ stdout: JSON.stringify([{ errors: failure === 'edge errors' ? 1 : 0 }]) }), state: { completed: { 'wait-vercel': identity, 'edge-restamp': identity } } }
  await expect(smoke(ctx)).rejects.toThrow()
})
it('rejects changed resume inputs and releases the exclusive lock', async () => {
  const root = await temporary()
  const cfg = config()
  for (const file of [cfg.replayReceipt, cfg.checksReceipt, cfg.releaseNotes, cfg.recoverySql, cfg.pullRequestReceipt]) await writeFile(path.join(root, file), '{}')
  await writeFile(path.join(root, 'inputs.json'), JSON.stringify(cfg))
  const file = path.join(root, 'evidence/state.json')
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, JSON.stringify({ version: 1, fingerprint: 'different', completed: {} }))
  await expect(release({ root, dryRun: true, candidate, configFile: 'inputs.json', stateFile: file })).rejects.toThrow('different release inputs')
  await expect(stat(`${file}.lock`)).rejects.toThrow()
  expect(sha256('x')).toHaveLength(64)
})

async function rehearsalFixture() {
  const root = await temporary()
  const cfg = config()
  await mkdir(path.join(root, 'stack/supabase/migrations'), { recursive: true })
  await mkdir(path.join(root, 'supabase/functions/api'), { recursive: true })
  await mkdir(path.join(root, 'supabase/migrations'), { recursive: true })
  await mkdir(path.join(root, 'scripts'), { recursive: true })
  await writeFile(path.join(root, 'stack/supabase/config.toml'), 'project_id = "pt4bafablerelease"\n[api]\nport = 59421\n[db]\nport = 59422\n')
  await writeFile(path.join(root, 'supabase/config.toml'), '[functions.api]\nverify_jwt = false\n')
  await writeFile(path.join(root, 'supabase/functions/api/index.ts'), 'export const api = 1')
  await writeFile(path.join(root, 'scripts/stamp-edge-release-provenance.mjs'), `export const stampEdgeReleaseProvenance = async ({ commitSha }) => ({ commitSha, edgeArtifactDigest: '${'d'.repeat(64)}' })`)
  await writeFile(path.join(root, cfg.replayReceipt), JSON.stringify(passingReplay()))
  const logs = ['npm run check:gate', 'npm run check:comprehensive'].map((command, index) => ({ command, exitCode: 0, log: `${index}.log`, sha256: sha256('mocked unit fixture') }))
  for (const row of logs) await writeFile(path.join(root, row.log), 'mocked unit fixture')
  await writeFile(path.join(root, cfg.checksReceipt), JSON.stringify({ candidate, passed: true, commands: logs }))
  await writeFile(path.join(root, cfg.releaseNotes), 'Mock release notes')
  await writeFile(path.join(root, cfg.recoverySql), 'select 1;')
  await writeFile(path.join(root, cfg.pullRequestReceipt), JSON.stringify(pr()))
  await writeFile(path.join(root, 'inputs.json'), JSON.stringify(cfg))
  const run = vi.fn(async (bin: string, args: string[]) => {
    if (bin === 'git') {
      if (args[0] === 'archive') await writeFile(args.find(arg => arg.startsWith('--output='))!.slice('--output='.length), 'mock tar')
      if (args[0] === 'rev-parse') return { stdout: args[1] === 'HEAD' ? candidate : main, stderr: '' }
      if (args[0] === 'merge-base') return { stdout: main, stderr: '' }
      if (args[0] === 'branch') return { stdout: 'candidate', stderr: '' }
      if (args[0] === 'ls-files') return { stdout: args[1] === 'supabase/functions' ? 'supabase/functions/api/index.ts' : '', stderr: '' }
    }
    if (bin === 'tar') {
      const target = args[args.indexOf('-C') + 1]
      await mkdir(path.join(target, 'supabase/functions/api'), { recursive: true })
      await writeFile(path.join(target, 'supabase/functions/api/index.ts'), 'export const api = 1')
      await writeFile(path.join(target, 'supabase/config.toml'), '[functions.api]\n')
    }
    if (bin === 'supabase' && args[1] === 'query') return { stdout: args.at(-1)?.includes('edge_invocations') ? '[{"errors":0}]' : '[]', stderr: '' }
    if (bin === 'supabase' && args[1] === 'dump') await writeFile(args[args.indexOf('--file') + 1], 'mock dump')
    return { stdout: '', stderr: '' }
  })
  const fetch = vi.fn(async (url: URL) => {
    if (url.pathname.endsWith('/health')) return new Response(JSON.stringify({ ok: true, commitSha: candidate, edgeArtifactDigest: 'd'.repeat(64) }))
    if (url.pathname.endsWith('release-provenance.json')) return new Response(JSON.stringify({ commitSha: candidate, bundleDigest: 'c'.repeat(64) }))
    return new Response('missing', { status: 404, headers: { 'cache-control': 'no-store' } })
  })
  const options = { root, candidate, dryRun: true, configFile: 'inputs.json' }
  return { root, cfg, run, fetch, options }
}

it('completes and resumes a mocked dry run with a receipt and no hosted write commands', async () => {
  const fixture = await rehearsalFixture()
  const result = await release(fixture.options, fixture)
  const receipt = JSON.parse(await readFile(result.file, 'utf8'))
  expect(receipt).toMatchObject({ dryRun: true, productionWrites: false, candidate })
  expect(receipt.steps).toEqual(STEP_ORDER.slice(0, -1))
  expect(fixture.run.mock.calls.some(([bin]) => bin === 'gh')).toBe(false)
  expect(fixture.run.mock.calls.filter(([bin]) => bin === 'supabase').every(([_bin, args]) => args.includes('--local') && (args[1] !== 'push' || args.includes('--dry-run')))).toBe(true)
  fixture.run.mockClear()
  expect(await release(fixture.options, fixture)).toEqual(result)
  expect(fixture.run.mock.calls.some(([_bin, args]) => args[1] === 'dump' || args[0] === 'archive')).toBe(false)
})

it('fails the full dry run before backup when replay evidence fails', async () => {
  const fixture = await rehearsalFixture()
  await writeFile(path.join(fixture.root, fixture.cfg.replayReceipt), JSON.stringify({ ...passingReplay(), passed: false }))
  await expect(release(fixture.options, fixture)).rejects.toThrow('not passing')
  expect(fixture.fetch).not.toHaveBeenCalled()
  expect(fixture.run.mock.calls.every(([bin]) => bin === 'git')).toBe(true)
})

it.each([
  ['red', (row: { command: string }) => [row.command === 'npm run check:gate' ? { ...row, exitCode: 1 } : row], 'Local checks contain failures'],
  ['missing', (row: { command: string }) => row.command === 'npm run check:gate' ? [] : [row], 'Missing green check: npm run check:gate'],
])('refuses a candidate whose merge gate is %s before backup', async (_case, edit, error) => {
  const fixture = await rehearsalFixture()
  const file = path.join(fixture.root, fixture.cfg.checksReceipt)
  const receipt = JSON.parse(await readFile(file, 'utf8'))
  await writeFile(file, JSON.stringify({ ...receipt, commands: receipt.commands.flatMap(edit) }))
  await expect(release(fixture.options, fixture)).rejects.toThrow(error)
  expect(fixture.fetch).not.toHaveBeenCalled()
})

it('refuses a changed full-check log before backup', async () => {
  const fixture = await rehearsalFixture()
  await writeFile(path.join(fixture.root, '0.log'), 'changed')
  await expect(release(fixture.options, fixture)).rejects.toThrow('Check log changed')
  expect(fixture.fetch).not.toHaveBeenCalled()
})

it('checks rollback artifacts without a deploy and prints saved recovery SQL', async () => {
  const fixture = await rehearsalFixture()
  await release(fixture.options, fixture)
  fixture.run.mockClear()
  await rm(path.join(fixture.root, 'inputs.json'))
  await rm(path.join(fixture.root, fixture.cfg.replayReceipt))
  const result = await release({ ...fixture.options, rollback: true }, fixture)
  expect(result).toMatchObject({ simulated: true, recoverySql: path.join(fixture.root, `evidence/releases/${candidate}/dry-run/recovery.sql`) })
  expect(fixture.run.mock.calls.every(([bin]) => bin === 'deno')).toBe(true)
  await writeFile(path.join(fixture.root, 'inputs.json'), JSON.stringify(fixture.cfg))
  await writeFile(path.join(fixture.root, fixture.cfg.replayReceipt), JSON.stringify(passingReplay()))
  await expect(release(fixture.options, fixture)).rejects.toThrow('rolled-back')
})

it('refuses a corrupted rollback artifact before running any commands', async () => {
  const fixture = await rehearsalFixture()
  await release(fixture.options, fixture)
  await writeFile(path.join(fixture.root, `evidence/releases/${candidate}/dry-run/previous-edge/supabase/functions/api/index.ts`), 'tampered')
  fixture.run.mockClear()
  await expect(release({ ...fixture.options, rollback: true }, fixture)).rejects.toThrow('Backup changed')
  expect(fixture.run).not.toHaveBeenCalled()
})


const projectRef = 'standinproductionref'
const squash = 'e'.repeat(40)

// Stands in for Supabase CLI 3 with nobody at the terminal and another project in SUPABASE_PROJECT_ID.
function unattendedHostedCli() {
  const hosted = { applied: new Array<string>(), deployed: new Array<string>(), commands: new Array<string[]>() }
  const supabase = async (args: string[]) => {
    hosted.commands.push(args)
    const valueOf = (flag: string) => args[args.indexOf(flag) + 1]
    const named = args.includes('--project-ref') ? valueOf('--project-ref') : 'anotherprojectinenvs'
    if (args[0] === 'projects') return ''
    if (args[0] === 'db' && !args.includes('--linked')) throw new Error('This command would use the local stack')
    if (named !== projectRef) throw new Error(`Project not found: ${named}`)
    const dryRun = args.includes('--dry-run')
    const writes = (args[0] === 'db' && (args[1] === 'query' || (args[1] === 'push' && !dryRun))) || (args[0] === 'functions' && args[1] === 'deploy')
    if (writes && !args.includes('--yes')) throw new Error('Confirmation required: rerun with --yes')
    if (args[1] === 'dump') await writeFile(valueOf('--file'), 'mock dump')
    if (args[1] === 'query') return args.at(-1)?.includes('edge_invocations') ? '[{"errors":0}]' : JSON.stringify(hosted.applied.map(file => ({ version: file.split('_')[0] })))
    if (args[1] === 'push' && dryRun) return hosted.applied.includes(migration) ? '' : `Would push these migrations:\n • ${migration}\n`
    if (args[1] === 'push') hosted.applied.push(migration)
    if (args[1] === 'deploy') hosted.deployed.push(args[2])
    return ''
  }
  return { hosted, supabase }
}

async function liveFixture() {
  const fixture = await rehearsalFixture()
  const { root, cfg } = fixture
  await writeFile(path.join(root, 'supabase/migrations', migration), 'select 1;')
  await mkdir(path.join(root, 'supabase/.temp'), { recursive: true })
  await writeFile(path.join(root, 'supabase/.temp/project-ref'), projectRef)
  const rehearsal = path.join(root, `evidence/releases/${candidate}/dry-run`)
  await mkdir(rehearsal, { recursive: true })
  await writeFile(path.join(rehearsal, 'state.json'), JSON.stringify({ candidate, completed: { receipt: {} } }))
  const { stackRoot: _stackRoot, pullRequestReceipt: _receipt, ...inputs } = cfg
  await writeFile(path.join(root, 'live.json'), JSON.stringify({ ...inputs, frontendUrl: 'https://app.example', edgeUrl: 'https://edge.example/functions/v1/api', projectRef, pr: 1 }))
  const { hosted, supabase } = unattendedHostedCli()
  let merged = false
  const run = vi.fn(async (bin: string, args: string[], cwd: string) => {
    if (bin === 'supabase') return { stdout: await supabase(args), stderr: '' }
    if (bin === 'gh') {
      if (args[1] === 'merge') merged = true
      if (args[0] === 'api') return { stdout: JSON.stringify({ sha: squash, parents: [{ sha: main }], tree: { sha: main } }), stderr: '' }
      return { stdout: JSON.stringify({ ...pr(), ...(merged ? { state: 'MERGED', mergeCommit: { oid: squash } } : {}) }), stderr: '' }
    }
    if (bin === 'git' && args[0] === 'ls-remote') return { stdout: `${main}\trefs/heads/main`, stderr: '' }
    if (bin !== 'git' && bin !== 'tar') throw new Error(`Unexpected live command: ${bin}`)
    return (fixture.run as (bin: string, args: string[], cwd: string) => Promise<{ stdout: string; stderr: string }>)(bin, args, cwd)
  })
  const edgeCommit = () => hosted.deployed.length === 0 ? main : merged ? squash : candidate
  const fetch = vi.fn(async (url: URL) => {
    if (url.pathname.endsWith('/health')) return new Response(JSON.stringify({ ok: true, commitSha: edgeCommit(), edgeArtifactDigest: 'd'.repeat(64) }))
    if (url.pathname.endsWith('release-provenance.json')) return new Response(JSON.stringify({ commitSha: merged ? squash : main, bundleDigest: 'c'.repeat(64) }))
    return new Response('missing', { status: 404, headers: { 'cache-control': 'no-store' } })
  })
  return { hosted, options: { root, candidate, dryRun: false, configFile: 'live.json' }, dependencies: { run, fetch } }
}

it('finishes an unattended live release when the CLI demands a target and consent', async () => {
  const { hosted, options, dependencies } = await liveFixture()
  const result = await release(options, dependencies)
  expect(JSON.parse(await readFile(result.file, 'utf8'))).toMatchObject({ dryRun: false, productionWrites: true, steps: STEP_ORDER.slice(0, -1) })
  expect(hosted.applied).toEqual([migration])
  expect(hosted.deployed).toEqual(['api', 'api'])
})

it('gives no consent to the live dump or migration dry run, where the CLI would also lift network bans', async () => {
  const { hosted, options, dependencies } = await liveFixture()
  await release(options, dependencies)
  const readOnly = hosted.commands.filter(args => args[1] === 'dump' || args.includes('--dry-run'))
  expect(readOnly.map(args => args[1])).toEqual(['dump', 'dump', 'push', 'push'])
  expect(readOnly.filter(args => args.includes('--yes'))).toEqual([])
})

it.each([
  ['gh', ['pr', 'merge', '1', '--squash']],
  ['vercel', ['deploy', '--prod']],
  ['git', ['ls-remote', 'origin']],
  ['supabase', ['functions', 'deploy', 'api']],
  ['supabase', ['db', 'push', '--linked']],
  ['supabase', ['db', 'push', '--local']],
])('blocks hosted or mutating commands through the dry-run command guard: %s', async (bin, args) => {
  const execute = vi.fn(async () => ({ stdout: '', stderr: '' }))
  await expect(guardedCommand(true, execute)(bin, args, '/fixture')).rejects.toThrow('forbidden')
  expect(execute).not.toHaveBeenCalled()
})


it('uses logged-in CLI accounts instead of inherited token or password overrides', () => {
  expect(cliEnvironment({ PATH: '/tools', GH_TOKEN: 'fixture', GITHUB_TOKEN: 'fixture', SUPABASE_ACCESS_TOKEN: 'fixture', SUPABASE_DB_PASSWORD: 'fixture' })).toEqual({ PATH: '/tools' })
})

it.each(['valid', 'wrong parent', 'wrong tree'])('recovers an interrupted squash merge with %s verification', async variation => {
  const root = await temporary()
  const squash = 'e'.repeat(40)
  const tree = 'f'.repeat(40)
  const merged = { ...pr(), state: 'MERGED', mergeCommit: { oid: squash } }
  const run = vi.fn(async (bin: string, args: string[]) => ({ stdout: bin === 'git' ? tree : JSON.stringify(args[0] === 'pr' ? merged : {
    sha: squash, parents: [{ sha: variation === 'wrong parent' ? candidate : main }], tree: { sha: variation === 'wrong tree' ? candidate : tree },
  }), stderr: '' }))
  const ctx = { root, candidate, dryRun: false, config: { expectedMain: main, pr: 1, releaseNotes: path.join(root, 'notes.md') }, run }
  await writeFile(ctx.config.releaseNotes, 'release notes')
  if (variation === 'valid') expect(await merge(ctx)).toMatchObject({ squashSha: squash, simulated: false })
  else await expect(merge(ctx)).rejects.toThrow('approved base and candidate tree')
  expect(run.mock.calls.some(([bin, args]) => bin === 'gh' && args[0] === 'pr' && args[1] === 'merge')).toBe(false)
})


it('rejects a replay wrapper that contradicts its recorded source', () => {
  expect(() => validateReplay({ ...passingReplay(), source: { application: { commit: main } } }, candidate)).toThrow('another candidate')
})


it('refuses to resume promotion after Edge identity changes', async () => {
  const fixture = await rehearsalFixture()
  await release(fixture.options, fixture)
  const previous = fixture.fetch.getMockImplementation()!
  fixture.fetch.mockImplementation(async url => url.pathname.endsWith('/health')
    ? new Response(JSON.stringify({ ok: true, commitSha: main, edgeArtifactDigest: 'd'.repeat(64) }))
    : previous(url))
  fixture.run.mockClear()
  await expect(release(fixture.options, fixture)).rejects.toThrow('Edge commit does not match')
  expect(fixture.run.mock.calls.every(([bin]) => bin === 'git')).toBe(true)
})

it('refuses saved DB progress when migration history changes', async () => {
  await expect(verifyProgress({ dryRun: true, run: async () => ({ stdout: '[{"version":"unexpected"}]' }) }, 'db-push', { versions: [] })).rejects.toThrow('Database history changed')
})

const unstampedCommit = '__PANCAKE_RELEASE_COMMIT_SHA__'
const unstampedDigest = '__PANCAKE_EDGE_ARTIFACT_DIGEST__'
const edgePlaceholder = `export const RELEASE_COMMIT_SHA = '${unstampedCommit}'\nexport const EDGE_ARTIFACT_DIGEST = '${unstampedDigest}'\n`
const edgeConfig = '[functions.api]\nverify_jwt = false\n[functions.live-poll]\nverify_jwt = false\n'
const apiSource = (version: string) => `export const api = '${version}'\n`
const pollSource = (version: string) => `export const poll = '${version}'\n`
const sharedSource = (version: string) => `export const shared = '${version}'\n`
const previousMetadata = [
  { slug: 'api', name: 'api', status: 'ACTIVE', version: 110, updated_at: 1000, verify_jwt: false, ezbr_sha256: 'a'.repeat(64) },
  { slug: 'live-poll', name: 'live-poll', status: 'ACTIVE', version: 86, updated_at: 900, verify_jwt: true, ezbr_sha256: 'b'.repeat(64) },
]

async function writeRelative(root: string, file: string, content: string) {
  await mkdir(path.dirname(path.join(root, file)), { recursive: true })
  await writeFile(path.join(root, file), content)
}

async function commitAll(root: string, message: string) {
  await command('git', ['add', '-A'], root)
  await command('git', ['commit', '-qm', message], root)
  return (await command('git', ['rev-parse', 'HEAD'], root)).stdout.trim()
}

async function edgeRepository(configToml = edgeConfig) {
  const root = await temporary()
  await command('git', ['init', '-q', '-b', 'main'], root)
  await command('git', ['config', 'user.email', 'release@example.com'], root)
  await command('git', ['config', 'user.name', 'Release Test'], root)
  await writeRelative(root, 'supabase/config.toml', configToml)
  await writeRelative(root, 'deno.lock', '{"version":"5","specifiers":{}}\n')
  await writeRelative(root, 'supabase/functions/_shared/releaseMetadata.ts', edgePlaceholder)
  await writeRelative(root, 'supabase/functions/_shared/common.ts', sharedSource('v1'))
  await writeRelative(root, 'supabase/functions/api/index.ts', apiSource('v1'))
  await writeRelative(root, 'supabase/functions/live-poll/index.ts', pollSource('v1'))
  const oldSha = await commitAll(root, 'old')
  await writeRelative(root, 'supabase/functions/_shared/common.ts', sharedSource('v2'))
  await writeRelative(root, 'supabase/functions/api/index.ts', apiSource('v2'))
  const edgeMain = await commitAll(root, 'main')
  await command('git', ['update-ref', 'refs/remotes/origin/main', edgeMain], root)
  await command('git', ['checkout', '-qb', 'candidate'], root)
  await writeRelative(root, 'supabase/functions/api/index.ts', apiSource('v3'))
  await writeRelative(root, 'supabase/functions/live-poll/index.ts', pollSource('v2'))
  await commitAll(root, 'candidate')
  return { root, oldSha, edgeMain }
}

async function downloadFixture(root: string, slug: string, files: Record<string, string>) {
  const directory = path.join(root, 'downloads', slug)
  for (const [file, content] of Object.entries(files)) await writeRelative(directory, file, content)
  return directory
}

async function listRelative(root: string, prefix = ''): Promise<string[]> {
  const entries = await readdir(path.join(root, prefix), { withFileTypes: true })
  const files: string[] = []
  for (const entry of entries) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) files.push(...await listRelative(root, relative))
    else files.push(relative)
  }
  return files.sort()
}

function edgeRun() {
  return vi.fn(async (bin: string, args: string[], cwd: string) => {
    if (bin === 'supabase' && args[0] === 'db' && args[1] === 'query') return { stdout: '[]', stderr: '' }
    if (bin === 'supabase' && args[0] === 'db' && args[1] === 'dump') {
      await writeFile(args[args.indexOf('--file') + 1], 'mock dump')
      return { stdout: '', stderr: '' }
    }
    if (bin === 'supabase') return { stdout: '', stderr: '' }
    return command(bin, args, cwd)
  })
}

async function mixedEdgeFixture(configToml = edgeConfig) {
  const { root, oldSha, edgeMain } = await edgeRepository(configToml)
  const apiDownload = await downloadFixture(root, 'api', {
    'supabase/functions/api/index.ts': apiSource('v2'),
    'supabase/functions/_shared/common.ts': sharedSource('v2'),
    'supabase/functions/_shared/releaseMetadata.ts': edgePlaceholder,
  })
  const pollDownload = await downloadFixture(root, 'live-poll', {
    'supabase/functions/live-poll/index.ts': pollSource('v1'),
    'supabase/functions/_shared/common.ts': sharedSource('v1'),
    'supabase/functions/_shared/releaseMetadata.ts': edgePlaceholder,
  })
  const metadataFile = path.join(root, 'previous-functions.json')
  await writeFile(metadataFile, JSON.stringify(previousMetadata))
  await writeFile(path.join(root, 'recovery.sql'), 'select 1;')
  const fetch = vi.fn(async (url: URL) => url.pathname.endsWith('/health')
    ? new Response(JSON.stringify({ ok: true, commitSha: unstampedCommit, edgeArtifactDigest: unstampedDigest }))
    : new Response(JSON.stringify({ commitSha: candidate, bundleDigest: 'c'.repeat(64) })))
  const ctx = {
    root, directory: root, databaseRoot: root, dryRun: true, candidate, fetch, run: edgeRun(),
    config: {
      frontendUrl: 'http://127.0.0.1:59480', edgeUrl: 'http://127.0.0.1:59421/functions/v1/api',
      expectedMain: edgeMain, previousEdgeMetadata: metadataFile,
      previousEdgeDownloads: { api: apiDownload, 'live-poll': pollDownload },
      recoverySql: path.join(root, 'recovery.sql'),
    },
    state: { completed: {} as Record<string, any> },
  }
  return { root, oldSha, edgeMain, ctx }
}

async function preparedMixedBackup(configToml = edgeConfig) {
  const fixture = await mixedEdgeFixture(configToml)
  const result = await backup(fixture.ctx)
  fixture.ctx.state.completed.backup = result
  return { ...fixture, result }
}

const supabasePackageLock = {
  name: 'probe', version: '1.0.0', lockfileVersion: 3,
  packages: {
    '': { name: 'probe', version: '1.0.0' },
    'node_modules/@supabase/supabase-js': {
      version: '2.98.0', integrity: 'sha512-Ohc97CtInLwZyiSASz7tT9/Abm/vqnIbO9REp+PivVUII8UZsuI3bngRQnYgJdFoOIwvaEII1fX1qy8x0CyNiw==',
      dependencies: {
        '@supabase/auth-js': '2.98.0', '@supabase/functions-js': '2.98.0', '@supabase/postgrest-js': '2.98.0',
        '@supabase/realtime-js': '2.98.0', '@supabase/storage-js': '2.98.0',
      },
    },
    'node_modules/@supabase/auth-js': {
      version: '2.98.0', integrity: 'sha512-GBH361T0peHU91AQNzOlIrjUZw9TZbB9YDRiyFgk/3Kvr3/Z1NWUZ2athWTfHhwNNi8IrW00foyFxQD9IO/Trg==',
      dependencies: { tslib: '2.8.1' },
    },
    'node_modules/@supabase/functions-js': {
      version: '2.98.0', integrity: 'sha512-N/xEyiNU5Org+d+PNCpv+TWniAXRzxIURxDYsS/m2I/sfAB/HcM9aM2Dmf5edj5oWb9GxID1OBaZ8NMmPXL+Lg==',
      dependencies: { tslib: '2.8.1' },
    },
    'node_modules/@supabase/postgrest-js': {
      version: '2.98.0', integrity: 'sha512-v6e9WeZuJijzUut8HyXu6gMqWFepIbaeaMIm1uKzei4yLg9bC9OtEW9O14LE/9ezqNbSAnSLO5GtOLFdm7Bpkg==',
      dependencies: { tslib: '2.8.1' },
    },
    'node_modules/@supabase/realtime-js': {
      version: '2.98.0', integrity: 'sha512-rOWt28uGyFipWOSd+n0WVMr9kUXiWaa7J4hvyLCIHjRFqWm1z9CaaKAoYyfYMC1Exn3WT8WePCgiVhlAtWC2yw==',
      dependencies: { '@types/phoenix': '^1.6.6', '@types/ws': '^8.18.1', tslib: '2.8.1', ws: '^8.18.2' },
    },
    'node_modules/@supabase/storage-js': {
      version: '2.98.0', integrity: 'sha512-tzr2mG+v7ILSAZSfZMSL9OPyIH4z1ikgQ8EcQTKfMRz4EwmlFt3UnJaGzSOxyvF5b+fc9So7qdSUWTqGgeLokQ==',
      dependencies: { 'iceberg-js': '^0.8.1', tslib: '2.8.1' },
    },
    'node_modules/iceberg-js': { version: '0.8.1', integrity: 'sha512-1dhVQZXhcHje7798IVM+xoo/1ZdVfzOMIc8/rgVSijRK38EDqOJoGula9N/8ZI5RD8QTxNQtK/Gozpr+qUqRRA==' },
    'node_modules/tslib': { version: '2.8.1', integrity: 'sha512-oJFu94HQb+KVduSUQL7wnpmqnfmLsOA/nAh6b6EH0wCEoK0/mPeXU6c3wKDV83MkOuHPRHtSXKKU99IBazS/2w==' },
    'node_modules/ws': { version: '8.21.3', integrity: 'sha512-201TZ/kPWxoPr/OKWjquZR1SWKXcvxdH+e1xrx89b3YbmzLMFCLfnaG1HFIgWzJOEWZ7MvpK++odZufgYR50Rw==' },
    'node_modules/@types/phoenix': { version: '1.6.7', integrity: 'sha512-oN9ive//QSBkf19rfDv45M7eZPi0eEXylht2OLEXicu5b4KoQ1OzXIw+xDSGWxSxe1JmepRR/ZH283vsu518/Q==' },
    'node_modules/@types/ws': { version: '8.18.1', integrity: 'sha512-ThVF6DCVhA8kUGy+aazFQ4kXQ7E1Ty7A3ypFOe0IcJV8O/M511G99AW24irKrW56Wt44yG9+ij8FaqoBGkuBXg==', dependencies: { '@types/node': '*' } },
    'node_modules/@types/node': { version: '24.13.3', integrity: 'sha512-Dh8vAsV36ig5wa9OX4pXvMc9D3Veibfw2wix0CUwYODLD8nkj9UsLjASr49nPg+2eKzxhBV+v7L8pXvT4e639Q==', dependencies: { 'undici-types': '~7.18.0' } },
    'node_modules/undici-types': { version: '7.18.2', integrity: 'sha512-AsuCzffGHJybSaRrmr5eHr81mwJU3kjw6M+uprWvCXiNeN9SOGwQ3Jn8jb8m3Z6izVgknn1R0FTCEAP2QrLY/w==' },
  },
}
const npmMetadata = [{ slug: 'api', name: 'api', status: 'ACTIVE', version: 111, updated_at: 1000, verify_jwt: false, ezbr_sha256: 'e'.repeat(64) }]
const npmSource = (specifier: string, tag: string) => `import { createClient } from '${specifier}'\nexport const tag = '${tag}'\nexport const client = createClient\n`

async function npmEdgeRepository(specifier: string, pollSpecifier: string | null = null) {
  const root = await temporary()
  await command('git', ['init', '-q', '-b', 'main'], root)
  await command('git', ['config', 'user.email', 'release@example.com'], root)
  await command('git', ['config', 'user.name', 'Release Test'], root)
  await writeRelative(root, 'package.json', '{"name":"probe","version":"1.0.0"}\n')
  await writeRelative(root, 'deno.lock', `{"version":"5","redirects":{},"remote":{},"workspace":{"packageJson":{"dependencies":["${specifier}"]}}}\n`)
  await writeRelative(root, 'package-lock.json', JSON.stringify(supabasePackageLock, null, 2))
  await writeRelative(root, 'supabase/config.toml', pollSpecifier
    ? '[functions.api]\nverify_jwt = false\n\n[functions.live-poll]\nverify_jwt = true\n'
    : '[functions.api]\nverify_jwt = false\n')
  await writeRelative(root, 'supabase/functions/api/index.ts', npmSource(specifier, 'v1'))
  if (pollSpecifier) await writeRelative(root, 'supabase/functions/live-poll/index.ts', npmSource(pollSpecifier, 'v1'))
  const oldSha = await commitAll(root, 'old')
  await writeRelative(root, 'supabase/functions/api/index.ts', npmSource(specifier, 'v2'))
  if (pollSpecifier) await writeRelative(root, 'supabase/functions/live-poll/index.ts', npmSource(pollSpecifier, 'v2'))
  const edgeMain = await commitAll(root, 'main')
  await command('git', ['update-ref', 'refs/remotes/origin/main', edgeMain], root)
  await command('git', ['checkout', '-qb', 'candidate'], root)
  await writeRelative(root, 'supabase/functions/api/index.ts', npmSource(specifier, 'v3'))
  if (pollSpecifier) await writeRelative(root, 'supabase/functions/live-poll/index.ts', npmSource(pollSpecifier, 'v3'))
  await commitAll(root, 'candidate')
  return { root, oldSha, edgeMain }
}

const pollMetadata = { slug: 'live-poll', name: 'live-poll', status: 'ACTIVE', version: 87, updated_at: 900, verify_jwt: true, ezbr_sha256: 'f'.repeat(64) }

async function npmEdgeFixture(specifier = 'npm:@supabase/supabase-js@2.98.0', pollSpecifier: string | null = null) {
  const { root, oldSha, edgeMain } = await npmEdgeRepository(specifier, pollSpecifier)
  const download = await downloadFixture(root, 'api', { 'supabase/functions/api/index.ts': npmSource(specifier, 'v1') })
  const pollDownload = pollSpecifier ? await downloadFixture(root, 'live-poll', { 'supabase/functions/live-poll/index.ts': npmSource(pollSpecifier, 'v1') }) : null
  const metadataFile = path.join(root, 'previous-functions.json')
  await writeFile(metadataFile, JSON.stringify(pollSpecifier ? [...npmMetadata, pollMetadata] : npmMetadata))
  await writeFile(path.join(root, 'recovery.sql'), 'select 1;')
  const fetch = vi.fn(async (url: URL) => url.pathname.endsWith('/health')
    ? new Response(JSON.stringify({ ok: true, commitSha: unstampedCommit, edgeArtifactDigest: unstampedDigest }))
    : new Response(JSON.stringify({ commitSha: candidate, bundleDigest: 'c'.repeat(64) })))
  const ctx = {
    root, directory: root, databaseRoot: root, dryRun: true, candidate, fetch, run: edgeRun(),
    config: {
      frontendUrl: 'http://127.0.0.1:59480', edgeUrl: 'http://127.0.0.1:59421/functions/v1/api',
      expectedMain: edgeMain, previousEdgeMetadata: metadataFile,
      previousEdgeDownloads: pollDownload ? { api: download, 'live-poll': pollDownload } : { api: download },
      recoverySql: path.join(root, 'recovery.sql'),
    },
    state: { completed: {} as Record<string, any> },
  }
  return { root, oldSha, edgeMain, ctx }
}

it('captures an unstamped mixed-commit Edge pair with byte-verified archives', async () => {
  const { root, oldSha, edgeMain, result } = await preparedMixedBackup()
  expect(result.edge).toMatchObject({ stamped: false, marker: { commitSha: unstampedCommit, edgeArtifactDigest: unstampedDigest } })
  expect(result.previousFunctions).toEqual(['api', 'live-poll'])
  expect(result.edge.functions.api).toMatchObject({ version: 110, ezbrSha256: 'a'.repeat(64), matchedCommit: edgeMain, root: 'previous-edge/functions/api', downloadedFileCount: 3 })
  expect(result.edge.functions['live-poll']).toMatchObject({ version: 86, ezbrSha256: 'b'.repeat(64), matchedCommit: oldSha, root: 'previous-edge/functions/live-poll', downloadedFileCount: 3 })
  const files = result.files as Record<string, string>
  for (const record of Object.values(result.edge.functions) as any[]) {
    for (const [file, hash] of Object.entries(record.fileHashes)) expect(files[`${record.root}/${file}`]).toBe(hash)
  }
  expect(await readFile(path.join(root, 'previous-edge/functions/api/supabase/functions/_shared/releaseMetadata.ts'), 'utf8')).toBe(edgePlaceholder)
  expect(JSON.parse(await readFile(path.join(root, 'edge-before.json'), 'utf8'))).toEqual(result.edge)
  expect(JSON.parse(await readFile(path.join(root, 'functions-list-metadata.json'), 'utf8'))).toEqual(previousMetadata)
  expect(files['edge-before.json']).toBe(sha256(await readFile(path.join(root, 'edge-before.json'))))
  expect(files['functions-list-metadata.json']).toBe(sha256(await readFile(path.join(root, 'functions-list-metadata.json'))))
})

it('restores each unstamped function from its own archived tree in dry-run mode', async () => {
  const { root, oldSha, edgeMain, ctx } = await preparedMixedBackup()
  const deno: [string, string[]][] = []
  ctx.run = vi.fn(async (bin: string, args: string[], cwd: string) => {
    expect(bin).toBe('deno')
    deno.push([cwd, args])
    return { stdout: '', stderr: '' }
  })
  const result = await rollback(ctx)
  expect(result.restoredFunctions).toEqual([
    expect.objectContaining({ slug: 'api', matchedCommit: edgeMain, root: 'previous-edge/functions/api' }),
    expect.objectContaining({ slug: 'live-poll', matchedCommit: oldSha, root: 'previous-edge/functions/live-poll' }),
  ])
  expect(deno).toEqual([
    [path.join(root, 'previous-edge/deploy/api'), ['bundle', '--no-config', '--frozen', `--lock=${path.join(root, 'previous-edge/deploy/api/deno.lock')}`, '--node-modules-dir=none', '--output', path.join(root, 'previous-edge/bundles/api.bundle.js'), path.join(root, 'previous-edge/deploy/api/supabase/functions/api/index.ts')]],
    [path.join(root, 'previous-edge/deploy/live-poll'), ['bundle', '--no-config', '--frozen', `--lock=${path.join(root, 'previous-edge/deploy/live-poll/deno.lock')}`, '--node-modules-dir=none', '--output', path.join(root, 'previous-edge/bundles/live-poll.bundle.js'), path.join(root, 'previous-edge/deploy/live-poll/supabase/functions/live-poll/index.ts')]],
  ])
})

it('deploys each unstamped function from its own verified root in live rollback', async () => {
  const { root, oldSha, edgeMain, ctx } = await preparedMixedBackup()
  const events: [string, string[], string][] = []
  const liveRun = vi.fn(async (bin: string, args: string[], cwd: string) => {
    if (bin === 'supabase' && args[0] === 'functions' && args[1] === 'list') return { stdout: JSON.stringify(previousMetadata), stderr: '' }
    events.push([bin, args, cwd])
    return { stdout: '', stderr: '' }
  })
  const live = { ...ctx, dryRun: false, config: { ...ctx.config, projectRef: 'a'.repeat(20) }, run: liveRun }
  const result = await rollback(live)
  expect(events.map(([bin]) => bin)).toEqual(['deno', 'deno', 'supabase', 'supabase'])
  expect(events.map(([, args]) => args[0])).toEqual(['bundle', 'bundle', 'functions', 'functions'])
  expect(events.filter(([bin]) => bin === 'supabase').map(([, args, cwd]) => [args, cwd])).toEqual([
    [['functions', 'deploy', 'api', '--project-ref', 'a'.repeat(20), '--use-api', '--yes', '--workdir', path.join(root, 'previous-edge/deploy/api')], path.join(root, 'previous-edge/deploy/api')],
    [['functions', 'deploy', 'live-poll', '--project-ref', 'a'.repeat(20), '--use-api', '--yes', '--workdir', path.join(root, 'previous-edge/deploy/live-poll')], path.join(root, 'previous-edge/deploy/live-poll')],
  ])
  for (const slug of ['api', 'live-poll']) {
    const record = ctx.state.completed.backup.edge.functions[slug]
    expect(await listRelative(path.join(root, 'previous-edge/deploy', slug))).toEqual(['deno.lock', 'supabase/config.toml', ...Object.keys(record.downloadedFiles)].sort())
  }
  expect(await readFile(path.join(root, 'previous-edge/deploy/live-poll/supabase/config.toml'), 'utf8')).toContain('[functions.live-poll]\nverify_jwt = true')
  expect(result.restoredFunctions).toEqual([
    expect.objectContaining({ slug: 'api', matchedCommit: edgeMain, deployRoot: 'previous-edge/deploy/api', verifyJwt: false }),
    expect.objectContaining({ slug: 'live-poll', matchedCommit: oldSha, deployRoot: 'previous-edge/deploy/live-poll', verifyJwt: true }),
  ])
})

it('downloads live unstamped functions into isolated staging workdirs', async () => {
  const { root, oldSha, edgeMain } = await edgeRepository()
  const liveDirectory = path.join(root, 'evidence/releases/candidate/live')
  await mkdir(liveDirectory, { recursive: true })
  await writeFile(path.join(liveDirectory, 'recovery.sql'), 'select 1;')
  const before = await command('git', ['status', '--porcelain', '--', 'supabase'], root)
  expect(before.stdout).toBe('')
  const downloads: string[][] = []
  const contents: Record<string, Record<string, string>> = {
    api: {
      'supabase/functions/api/index.ts': apiSource('v2'),
      'supabase/functions/_shared/common.ts': sharedSource('v2'),
      'supabase/functions/_shared/releaseMetadata.ts': edgePlaceholder,
    },
    'live-poll': {
      'supabase/functions/live-poll/index.ts': pollSource('v1'),
      'supabase/functions/_shared/common.ts': sharedSource('v1'),
      'supabase/functions/_shared/releaseMetadata.ts': edgePlaceholder,
    },
  }
  const discover = async (cwd: string) => {
    let current = cwd
    for (;;) {
      let found = false
      try { await stat(path.join(current, 'supabase/config.toml')); found = true } catch { found = false }
      if (found) return current
      const parent = path.dirname(current)
      if (parent === current) throw new Error('Supabase project was not found')
      current = parent
    }
  }
  const run = vi.fn(async (bin: string, args: string[], cwd: string) => {
    if (bin === 'supabase' && args[0] === 'functions' && args[1] === 'list') return { stdout: JSON.stringify(previousMetadata), stderr: '' }
    if (bin === 'supabase' && args[0] === 'functions' && args[1] === 'download') {
      downloads.push(args)
      const slug = args[2]
      const workdir = args.indexOf('--workdir')
      const destination = workdir === -1 ? await discover(cwd) : args[workdir + 1]
      for (const [file, content] of Object.entries(contents[slug])) await writeRelative(destination, file, content)
      return { stdout: '', stderr: '' }
    }
    if (bin === 'supabase' && args[0] === 'db' && args[1] === 'query') return { stdout: '[]', stderr: '' }
    if (bin === 'supabase' && args[0] === 'db' && args[1] === 'dump') {
      await writeFile(args[args.indexOf('--file') + 1], 'mock dump')
      return { stdout: '', stderr: '' }
    }
    if (bin === 'supabase') return { stdout: '', stderr: '' }
    return command(bin, args, cwd)
  })
  const fetch = vi.fn(async (url: URL) => url.pathname.endsWith('/health')
    ? new Response(JSON.stringify({ ok: true, commitSha: unstampedCommit, edgeArtifactDigest: unstampedDigest }))
    : new Response(JSON.stringify({ commitSha: candidate, bundleDigest: 'c'.repeat(64) })))
  const ctx = {
    root, directory: liveDirectory, databaseRoot: liveDirectory, dryRun: false, candidate, fetch, run,
    config: {
      frontendUrl: 'http://127.0.0.1:59480', edgeUrl: 'http://127.0.0.1:59421/functions/v1/api',
      expectedMain: edgeMain, projectRef: 'a'.repeat(20), recoverySql: path.join(liveDirectory, 'recovery.sql'),
    },
    state: { completed: {} as Record<string, any> },
  }
  const captured = await backup(ctx)
  expect(downloads).toEqual([
    ['functions', 'download', 'api', '--project-ref', 'a'.repeat(20), '--workdir', path.join(liveDirectory, 'previous-edge-downloads/api')],
    ['functions', 'download', 'live-poll', '--project-ref', 'a'.repeat(20), '--workdir', path.join(liveDirectory, 'previous-edge-downloads/live-poll')],
  ])
  expect(captured.edge.functions.api.matchedCommit).toBe(edgeMain)
  expect(captured.edge.functions['live-poll'].matchedCommit).toBe(oldSha)
  expect((await command('git', ['status', '--porcelain', '--', 'supabase'], root)).stdout).toBe('')
})

it('refuses a wrong previous version in state before deploying either function', async () => {
  const { ctx } = await preparedMixedBackup()
  ctx.state.completed.backup.edge.functions['live-poll'].version = 999
  const run = vi.fn(async () => ({ stdout: '', stderr: '' }))
  ctx.run = run
  await expect(rollback(ctx)).rejects.toThrow('Edge backup record changed')
  expect(run).not.toHaveBeenCalled()
})

it('refuses a corrupted previousFunctions list before deploying either function', async () => {
  const { ctx } = await preparedMixedBackup()
  ctx.state.completed.backup.previousFunctions = ['api']
  const run = vi.fn(async () => ({ stdout: '', stderr: '' }))
  ctx.run = run
  await expect(rollback(ctx)).rejects.toThrow('Edge backup previousFunctions are invalid')
  expect(run).not.toHaveBeenCalled()
})

it('refuses a wrong previous version in captured metadata before deploying either function', async () => {
  const { root, ctx } = await preparedMixedBackup()
  const file = path.join(root, 'functions-list-metadata.json')
  const metadata = JSON.parse(await readFile(file, 'utf8'))
  metadata[1].version = 999
  await writeFile(file, JSON.stringify(metadata))
  ctx.state.completed.backup.files['functions-list-metadata.json'] = sha256(await readFile(file))
  const run = vi.fn(async () => ({ stdout: '', stderr: '' }))
  ctx.run = run
  await expect(rollback(ctx)).rejects.toThrow('Edge backup metadata differs')
  expect(run).not.toHaveBeenCalled()
})

it('refuses a missing archived function file before deploying either function', async () => {
  const { root, ctx } = await preparedMixedBackup()
  await rm(path.join(root, 'previous-edge/functions/live-poll/supabase/functions/live-poll/index.ts'))
  const run = vi.fn(async () => ({ stdout: '', stderr: '' }))
  ctx.run = run
  await expect(rollback(ctx)).rejects.toThrow('Backup missing')
  expect(run).not.toHaveBeenCalled()
})

it('refuses a changed archived function file before deploying either function', async () => {
  const { root, ctx } = await preparedMixedBackup()
  await writeFile(path.join(root, 'previous-edge/functions/live-poll/supabase/functions/live-poll/index.ts'), 'tampered')
  const run = vi.fn(async () => ({ stdout: '', stderr: '' }))
  ctx.run = run
  await expect(rollback(ctx)).rejects.toThrow('Backup changed')
  expect(run).not.toHaveBeenCalled()
})

async function stampedEdgeFixture(stampDigest: string, configToml = edgeConfig) {
  const { root, edgeMain } = await edgeRepository(configToml)
  await writeRelative(root, 'scripts/stamp-edge-release-provenance.mjs', `import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const directory = path.dirname(fileURLToPath(import.meta.url))
export const stampEdgeReleaseProvenance = async ({ commitSha }) => ({
  commitSha,
  edgeArtifactDigest: JSON.parse(await readFile(path.join(directory, 'stamp-digest.json'), 'utf8')).digest,
})
`)
  await writeFile(path.join(root, 'scripts/stamp-digest.json'), JSON.stringify({ digest: stampDigest }))
  await writeFile(path.join(root, 'recovery.sql'), 'select 1;')
  const fetch = vi.fn(async (url: URL) => url.pathname.endsWith('/health')
    ? new Response(JSON.stringify({ ok: true, commitSha: edgeMain, edgeArtifactDigest: 'd'.repeat(64) }))
    : new Response(JSON.stringify({ commitSha: candidate, bundleDigest: 'c'.repeat(64) })))
  const ctx = {
    root, directory: root, databaseRoot: root, dryRun: true, candidate, fetch, run: edgeRun(),
    config: {
      frontendUrl: 'http://127.0.0.1:59480', edgeUrl: 'http://127.0.0.1:59421/functions/v1/api',
      expectedMain: edgeMain, recoverySql: path.join(root, 'recovery.sql'),
    },
    state: { completed: {} as Record<string, any> },
  }
  return { root, edgeMain, ctx }
}

// Supabase CLI 3 loads the config beside a function before it deploys, and stops at a renamed section.
const deployRefusingInbucket = (deployed: string[]) => vi.fn(async (bin: string, args: string[], _cwd: string) => {
  if (bin !== 'supabase') return { stdout: '', stderr: '' }
  if (args[1] === 'list') return { stdout: JSON.stringify(previousMetadata), stderr: '' }
  const workdir = args[args.indexOf('--workdir') + 1]
  if ((await readFile(path.join(workdir, 'supabase/config.toml'), 'utf8')).includes('[inbucket]')) throw new Error('inbucket in supabase/config.toml is no longer supported')
  deployed.push(await readFile(path.join(workdir, `supabase/functions/${args[2]}/index.ts`), 'utf8'))
  return { stdout: '', stderr: '' }
})
const inbucketConfig = `[inbucket]\nport = 54324\n\n${edgeConfig}`

it('restores a stamped release whose config still says [inbucket], twice, without touching its backup', async () => {
  const { root, ctx } = await stampedEdgeFixture('d'.repeat(64), inbucketConfig)
  ctx.state.completed.backup = await backup(ctx)
  const deployed: string[] = []
  const live = { ...ctx, dryRun: false, config: { ...ctx.config, projectRef }, run: deployRefusingInbucket(deployed) }
  for (let attempt = 0; attempt < 2; attempt++) await rollback(live)
  expect(deployed).toEqual([apiSource('v2'), pollSource('v1'), apiSource('v2'), pollSource('v1')])
  expect(await readFile(path.join(root, 'previous-edge/supabase/config.toml'), 'utf8')).toBe(inbucketConfig)
})

it('restores unstamped functions whose configs still say [inbucket]', async () => {
  const { ctx } = await preparedMixedBackup(inbucketConfig)
  const deployed: string[] = []
  await rollback({ ...ctx, dryRun: false, config: { ...ctx.config, projectRef }, run: deployRefusingInbucket(deployed) })
  expect(deployed).toEqual([apiSource('v2'), pollSource('v1')])
})

it('keeps the strict stamped backup path and archives the deployed commit', async () => {
  const { root, edgeMain, ctx } = await stampedEdgeFixture('d'.repeat(64))
  const result = await backup(ctx)
  expect(result.edge).toMatchObject({ commitSha: edgeMain, edgeArtifactDigest: 'd'.repeat(64) })
  expect(result.edge.stamped).toBeUndefined()
  expect(result.previousFunctions).toEqual(['api', 'live-poll'])
  expect((result.files as Record<string, string>)['previous-edge/supabase/config.toml']).toBe(sha256(await readFile(path.join(root, 'previous-edge/supabase/config.toml'))))
  expect(ctx.run.mock.calls.some(([bin, args]) => bin === 'deno' || (bin === 'supabase' && args[0] === 'functions'))).toBe(false)
})

it('refuses a stamped digest mismatch before deploying any function', async () => {
  const { ctx } = await stampedEdgeFixture('e'.repeat(64))
  await expect(backup(ctx)).rejects.toThrow('Previous Edge source does not reproduce the deployed artifact')
  expect(ctx.run.mock.calls.some(([bin, args]) => bin === 'deno' || (bin === 'supabase' && args[0] === 'functions'))).toBe(false)
})

it('refuses an unstamped backup whose saved mode marker is missing before any install', async () => {
  const { ctx } = await preparedMixedBackup()
  delete ctx.state.completed.backup.edge.stamped
  const run = vi.fn(async () => ({ stdout: '', stderr: '' }))
  const live = { ...ctx, dryRun: false, run }
  await expect(rollback(live)).rejects.toThrow('Edge backup record changed')
  expect(run).not.toHaveBeenCalled()
})

it('refuses a backup whose stored mode marker conflicts with its unstamped layout', async () => {
  const { root, ctx } = await preparedMixedBackup()
  const file = path.join(root, 'edge-before.json')
  const edge = JSON.parse(await readFile(file, 'utf8'))
  delete edge.stamped
  await writeFile(file, JSON.stringify(edge))
  ctx.state.completed.backup.edge = edge
  ctx.state.completed.backup.files['edge-before.json'] = sha256(await readFile(file))
  const run = vi.fn(async () => ({ stdout: '', stderr: '' }))
  const live = { ...ctx, dryRun: false, run }
  await expect(rollback(live)).rejects.toThrow('Edge backup record is not unstamped')
  expect(run).not.toHaveBeenCalled()
})

it('refuses a stamped backup whose archive layout omits a function entrypoint', async () => {
  const { ctx } = await stampedEdgeFixture('d'.repeat(64))
  ctx.state.completed.backup = await backup(ctx)
  delete ctx.state.completed.backup.files['previous-edge/supabase/functions/api/index.ts']
  const run = vi.fn(async () => ({ stdout: '', stderr: '' }))
  const live = { ...ctx, dryRun: false, run }
  await expect(rollback(live)).rejects.toThrow('Edge backup layout is invalid: api')
  expect(run).not.toHaveBeenCalled()
})

it('refuses a capture whose download omits the function entrypoint', async () => {
  const { root, ctx } = await mixedEdgeFixture()
  await rm(path.join(root, 'downloads/api/supabase/functions/api/index.ts'))
  await expect(backup(ctx)).rejects.toThrow('Previous Edge download omits api/index.ts')
})

it('reconciles a captured false verify_jwt over an archived true configuration', async () => {
  const { root, ctx } = await preparedMixedBackup('[functions.api]\nverify_jwt = true\n[functions.live-poll]\nverify_jwt = true\n')
  ctx.run = vi.fn(async () => ({ stdout: '', stderr: '' }))
  await rollback(ctx)
  expect(await readFile(path.join(root, 'previous-edge/deploy/api/supabase/config.toml'), 'utf8')).toContain('[functions.api]\nverify_jwt = false')
  expect(await readFile(path.join(root, 'previous-edge/deploy/live-poll/supabase/config.toml'), 'utf8')).toContain('[functions.live-poll]\nverify_jwt = true')
})

it('refuses rollback when the restored function verify_jwt differs from the capture', async () => {
  const { ctx } = await deployTargetFixture()
  ctx.state.completed.backup = await backup(ctx)
  const base = ctx.fetch
  ctx.fetch = vi.fn(async (url: URL, init: RequestInit = {}) => url.pathname === '/functions'
    ? new Response(JSON.stringify(previousMetadata.map(row => row.slug === 'api' ? { ...row, verify_jwt: true } : row)))
    : base(url, init))
  await expect(rollback(ctx)).rejects.toThrow('Restored function verify_jwt differs: api')
})

const deployTargetUrl = 'http://127.0.0.1:59422'
const encodedFiles = (files: Record<string, string>) => Object.fromEntries(Object.entries(files).map(([file, content]) => [file, Buffer.from(content).toString('base64')]))

async function deployTargetFixture() {
  const { root, oldSha, edgeMain } = await edgeRepository()
  await writeRelative(root, 'scripts/stamp-edge-release-provenance.mjs', "export const stampEdgeReleaseProvenance = async ({ commitSha }) => ({ commitSha, edgeArtifactDigest: 'f'.repeat(64) })\n")
  const candidateSha = await commitAll(root, 'stamp')
  const work = await temporary()
  await writeFile(path.join(work, 'recovery.sql'), 'select 1;')
  const apiFiles = {
    'supabase/functions/api/index.ts': apiSource('v2'),
    'supabase/functions/_shared/common.ts': sharedSource('v2'),
    'supabase/functions/_shared/releaseMetadata.ts': edgePlaceholder,
  }
  const pollFiles = {
    'supabase/functions/live-poll/index.ts': pollSource('v1'),
    'supabase/functions/_shared/common.ts': sharedSource('v1'),
    'supabase/functions/_shared/releaseMetadata.ts': edgePlaceholder,
  }
  const requests: { method: string; path: string; body?: string }[] = []
  const installed = new Map<string, string>()
  const health = () => [...installed.values()].length > 0 && [...installed.values()].every(value => value.includes('/candidate-edge'))
    ? { ok: true, commitSha: candidateSha, edgeArtifactDigest: 'f'.repeat(64) }
    : { ok: true, commitSha: unstampedCommit, edgeArtifactDigest: unstampedDigest }
  const fetch = vi.fn(async (url: URL, init: RequestInit = {}) => {
    const method = init.method ?? 'GET'
    requests.push({ method, path: url.pathname, body: typeof init.body === 'string' ? init.body : undefined })
    if (url.pathname === '/release-provenance.json') return new Response(JSON.stringify({ commitSha: candidateSha, bundleDigest: 'c'.repeat(64) }))
    if (url.pathname === '/functions/v1/api/health') return new Response(JSON.stringify(health()))
    if (url.pathname === '/functions') return new Response(JSON.stringify(previousMetadata))
    const download = url.pathname.match(/^\/functions\/([^/]+)\/download$/)
    if (download && method === 'GET') {
      const slug = decodeURIComponent(download[1])
      return new Response(JSON.stringify({ files: encodedFiles(slug === 'api' ? apiFiles : slug === 'live-poll' ? pollFiles : {}) }))
    }
    const install = url.pathname.match(/^\/functions\/([^/]+)\/deploy$/)
    if (install && method === 'POST') {
      const body = JSON.parse(String(init.body))
      installed.set(decodeURIComponent(install[1]), body.root)
      return new Response(JSON.stringify({ ok: true }))
    }
    return new Response('not found', { status: 404 })
  })
  const run = vi.fn(async (bin: string, args: string[], cwd: string) => {
    if (bin === 'supabase' && args[0] === 'db' && args[1] === 'query') return { stdout: '[]', stderr: '' }
    if (bin === 'supabase' && args[0] === 'db' && args[1] === 'dump') {
      await writeFile(args[args.indexOf('--file') + 1], 'mock dump')
      return { stdout: '', stderr: '' }
    }
    if (bin === 'deno') return { stdout: '', stderr: '' }
    if (bin === 'supabase') return { stdout: '', stderr: '' }
    return command(bin, args, cwd)
  })
  const ctx = {
    root, directory: work, databaseRoot: work, dryRun: true, candidate: candidateSha, fetch, run,
    config: {
      frontendUrl: 'http://127.0.0.1:59480', edgeUrl: 'http://127.0.0.1:59421/functions/v1/api',
      edgeDeployUrl: deployTargetUrl, expectedMain: edgeMain, recoverySql: path.join(work, 'recovery.sql'),
    },
    state: { completed: {} as Record<string, any> },
  }
  return { root, work, oldSha, edgeMain, candidateSha, requests, ctx }
}

it('captures, installs the candidate, and rolls back both functions through a local deployment target', async () => {
  const { work, oldSha, edgeMain, candidateSha, requests, ctx } = await deployTargetFixture()
  const captured = await backup(ctx)
  ctx.state.completed.backup = captured
  expect(captured.previousFunctions).toEqual(['api', 'live-poll'])
  expect(captured.edge.functions.api.matchedCommit).toBe(edgeMain)
  expect(captured.edge.functions['live-poll'].matchedCommit).toBe(oldSha)

  const identity = await edgeDeploy(ctx)
  expect(identity).toMatchObject({ commitSha: candidateSha, edgeArtifactDigest: 'f'.repeat(64) })
  expect(requests.filter(request => request.path.endsWith('/deploy')).map(request => JSON.parse(request.body!))).toEqual([
    { slug: 'api', root: path.join(work, 'candidate-edge') },
    { slug: 'live-poll', root: path.join(work, 'candidate-edge') },
  ])

  requests.length = 0
  const rolled = await rollback(ctx)
  expect(requests.filter(request => request.path.endsWith('/deploy')).map(request => JSON.parse(request.body!))).toEqual([
    { slug: 'api', root: path.join(work, 'previous-edge/deploy/api') },
    { slug: 'live-poll', root: path.join(work, 'previous-edge/deploy/live-poll') },
  ])
  expect(requests.some(request => request.path === '/functions/v1/api/health')).toBe(true)
  expect(requests.some(request => request.path === '/functions' && request.method === 'GET')).toBe(true)
  expect(rolled.restoredFunctions).toEqual([
    expect.objectContaining({ slug: 'api', matchedCommit: edgeMain, root: 'previous-edge/functions/api' }),
    expect.objectContaining({ slug: 'live-poll', matchedCommit: oldSha, root: 'previous-edge/functions/live-poll' }),
  ])
  expect(rolled.simulated).toBe(false)
})

it.each([['version'], ['ezbr_sha256'], ['verify_jwt']] as const)('refuses capture when a deployed function %s changes during download', async change => {
  const { ctx } = await deployTargetFixture()
  const base = ctx.fetch
  let calls = 0
  ctx.fetch = vi.fn(async (url: URL, init: RequestInit = {}) => {
    if (url.pathname !== '/functions') return base(url, init)
    calls += 1
    const rows = calls === 1 ? previousMetadata : previousMetadata.map(row => row.slug === 'live-poll'
      ? change === 'version' ? { ...row, version: row.version + 1 }
        : change === 'ezbr_sha256' ? { ...row, ezbr_sha256: 'c'.repeat(64) }
          : { ...row, verify_jwt: !row.verify_jwt }
      : row)
    return new Response(JSON.stringify(rows))
  })
  await expect(backup(ctx)).rejects.toThrow('Deployed function changed during capture: live-poll')
})

it.each([
  ['an altered downloaded hash', (files: Record<string, string>) => { files['supabase/functions/_shared/common.ts'] = 'd'.repeat(64) }, 'Edge backup downloaded file differs: live-poll/supabase/functions/_shared/common.ts'],
  ['a missing downloaded entry', (files: Record<string, string>) => { delete files['supabase/functions/live-poll/index.ts'] }, 'Edge backup download count is invalid: live-poll'],
])('refuses a backup with %s before deploying either function', async (_name, mutate, message) => {
  const { root, ctx } = await preparedMixedBackup()
  const file = path.join(root, 'edge-before.json')
  const edge = JSON.parse(await readFile(file, 'utf8'))
  mutate(edge.functions['live-poll'].downloadedFiles)
  await writeFile(file, JSON.stringify(edge))
  ctx.state.completed.backup.edge = edge
  ctx.state.completed.backup.files['edge-before.json'] = sha256(await readFile(file))
  const run = vi.fn(async () => ({ stdout: '', stderr: '' }))
  ctx.run = run
  await expect(rollback(ctx)).rejects.toThrow(message)
  expect(run).not.toHaveBeenCalled()
})

it('checks every function before installing any through a local deployment target', async () => {
  const { requests, ctx } = await deployTargetFixture()
  ctx.state.completed.backup = await backup(ctx)
  ctx.run = vi.fn(async (bin: string, args: string[], cwd: string) => {
    if (bin === 'deno' && args[args.length - 1].includes('live-poll')) throw new Error('deno check failed')
    if (bin === 'deno') return { stdout: '', stderr: '' }
    return command(bin, args, cwd)
  })
  await expect(edgeDeploy(ctx)).rejects.toThrow('deno check failed')
  expect(requests.filter(request => request.path.endsWith('/deploy'))).toEqual([])
})

it('clears stale downloads from a failed capture before retrying and rolling back', async () => {
  const { work, edgeMain, requests, ctx } = await deployTargetFixture()
  await writeRelative(path.join(work, 'previous-edge-downloads/api'), 'supabase/functions/api/legacy.ts', 'export const legacy = true\n')
  const captured = await backup(ctx)
  ctx.state.completed.backup = captured
  expect(captured.edge.functions.api.matchedCommit).toBe(edgeMain)
  expect(Object.keys(captured.edge.functions.api.downloadedFiles)).not.toContain('supabase/functions/api/legacy.ts')
  await rollback(ctx)
  const deployed = await listRelative(path.join(work, 'previous-edge/deploy/api'))
  expect(deployed).toEqual(['deno.lock', 'supabase/config.toml', ...Object.keys(captured.edge.functions.api.downloadedFiles)].sort())
  expect(deployed).not.toContain('supabase/functions/api/legacy.ts')
  expect(requests.filter(request => request.path.endsWith('/deploy')).length).toBe(2)
})

it('refuses a duplicate deployed service entry during capture', async () => {
  const { ctx } = await deployTargetFixture()
  const base = ctx.fetch
  ctx.fetch = vi.fn(async (url: URL, init: RequestInit = {}) => url.pathname === '/functions'
    ? new Response(JSON.stringify([...previousMetadata, previousMetadata[0]]))
    : base(url, init))
  await expect(backup(ctx)).rejects.toThrow('Deployed function list is invalid: api')
})

it('refuses a duplicate saved deployment entry before deploying either function', async () => {
  const { root, ctx } = await preparedMixedBackup()
  const file = path.join(root, 'functions-list-metadata.json')
  const metadata = JSON.parse(await readFile(file, 'utf8'))
  metadata.push({ ...previousMetadata[1] })
  await writeFile(file, JSON.stringify(metadata))
  ctx.state.completed.backup.files['functions-list-metadata.json'] = sha256(await readFile(file))
  const run = vi.fn(async () => ({ stdout: '', stderr: '' }))
  ctx.run = run
  await expect(rollback(ctx)).rejects.toThrow('Deployed function list is invalid: live-poll')
  expect(run).not.toHaveBeenCalled()
})

it('refuses a repeated saved rollback membership before deploying either function', async () => {
  const { ctx } = await preparedMixedBackup()
  ctx.state.completed.backup.previousFunctions = ['api', 'api']
  const run = vi.fn(async () => ({ stdout: '', stderr: '' }))
  ctx.run = run
  await expect(rollback(ctx)).rejects.toThrow('Edge backup previousFunctions are invalid')
  expect(run).not.toHaveBeenCalled()
})

it('refuses a tampered captured verify_jwt before deploying either function', async () => {
  const { root, ctx } = await preparedMixedBackup()
  const file = path.join(root, 'functions-list-metadata.json')
  const metadata = JSON.parse(await readFile(file, 'utf8'))
  metadata[1].verify_jwt = false
  await writeFile(file, JSON.stringify(metadata))
  ctx.state.completed.backup.files['functions-list-metadata.json'] = sha256(await readFile(file))
  const run = vi.fn(async () => ({ stdout: '', stderr: '' }))
  ctx.run = run
  await expect(rollback(ctx)).rejects.toThrow('Edge backup verify_jwt differs: live-poll')
  expect(run).not.toHaveBeenCalled()
})

it('refuses rollback when the prepared function cannot be bundled', async () => {
  const { requests, ctx } = await deployTargetFixture()
  ctx.state.completed.backup = await backup(ctx)
  const calls: string[][] = []
  ctx.run = vi.fn(async (bin: string, args: string[], cwd: string) => {
    if (bin !== 'deno') return command(bin, args, cwd)
    calls.push(args)
    if (args[0] === 'bundle' && args[args.length - 1].includes('live-poll')) throw new Error('deno bundle failed: module not found')
    return { stdout: '', stderr: '' }
  })
  await expect(rollback(ctx)).rejects.toThrow('deno bundle failed: module not found')
  expect(calls.map(args => args[0])).toEqual(['bundle', 'bundle'])
  expect(calls[0][calls[0].length - 1]).toContain('previous-edge/deploy/api')
  expect(calls[1][calls[1].length - 1]).toContain('previous-edge/deploy/live-poll')
  expect(requests.filter(request => request.path.endsWith('/deploy'))).toEqual([])
})

it('bundles an unstamped function with a frozen lockfile derived from package-lock.json', async () => {
  const { root, ctx } = await npmEdgeFixture()
  ctx.state.completed.backup = await backup(ctx)
  ctx.run = vi.fn(command)
  const result = await rollback(ctx)
  expect(result.restoredFunctions).toEqual([expect.objectContaining({ slug: 'api', matchedCommit: ctx.state.completed.backup.edge.functions.api.matchedCommit })])
  expect((await stat(path.join(root, 'previous-edge/bundles/api.bundle.js'))).size).toBeGreaterThan(0)
  expect(await listRelative(path.join(root, 'previous-edge/bundles'))).toEqual(['api.bundle.js'])
  const lock = JSON.parse(await readFile(path.join(root, 'previous-edge/deploy/api/deno.lock'), 'utf8'))
  expect(lock.specifiers['npm:@supabase/supabase-js@2.98.0']).toBe('2.98.0')
  expect(Object.keys(lock.npm)).toContain('@supabase/supabase-js@2.98.0')
  expect(await listRelative(path.join(root, 'previous-edge/deploy/api'))).toEqual(['deno.lock', 'supabase/config.toml', 'supabase/functions/api/index.ts'])
})

it('refuses to bundle an unstamped function whose npm import is absent from the frozen lockfile', async () => {
  const { root, ctx } = await npmEdgeFixture('npm:left-pad@1.3.0')
  ctx.state.completed.backup = await backup(ctx)
  ctx.run = vi.fn(command)
  const deployed: string[] = []
  const base = ctx.fetch
  ctx.fetch = vi.fn(async (url: URL) => {
    if (url.pathname.endsWith('/deploy')) deployed.push(url.pathname)
    return base(url)
  })
  const target = { ...ctx, config: { ...ctx.config, edgeDeployUrl: 'http://127.0.0.1:59422' } }
  await expect(rollback(target)).rejects.toThrow(/lockfile/i)
  expect(deployed).toEqual([])
  expect(await listRelative(path.join(root, 'previous-edge/bundles'))).not.toContain('api.bundle.js')
})

it('refuses non-dry rollback before any deploy when a prepared function cannot be frozen-bundled', async () => {
  const { ctx } = await npmEdgeFixture('npm:@supabase/supabase-js@2.98.0', 'npm:left-pad@1.3.0')
  ctx.state.completed.backup = await backup(ctx)
  const deployed: string[][] = []
  const run = vi.fn(async (bin: string, args: string[], cwd: string) => {
    if (bin === 'supabase') {
      if (args[0] === 'functions' && args[1] === 'deploy') deployed.push(args)
      return { stdout: args[0] === 'functions' && args[1] === 'list' ? JSON.stringify([...npmMetadata, pollMetadata]) : '', stderr: '' }
    }
    return command(bin, args, cwd)
  })
  const live = { ...ctx, dryRun: false, config: { ...ctx.config, projectRef: 'a'.repeat(20) }, run }
  await expect(rollback(live)).rejects.toThrow(/lockfile/i)
  expect(deployed).toEqual([])
  expect(await listRelative(path.join(ctx.root, 'previous-edge/bundles'))).toEqual(['api.bundle.js'])
})

it('accepts edgeDeployUrl only as a loopback dry-run target', () => {
  const dry = { ...config(), edgeDeployUrl: deployTargetUrl }
  expect(() => validateConfig(dry, true)).not.toThrow()
  for (const target of ['http://localhost:59422', 'https://127.0.0.1:59422', 'http://127.0.0.1:59422?x=1', 'http://user@127.0.0.1:59422', 'http://127.0.0.1:59422#x']) {
    expect(() => validateConfig({ ...dry, edgeDeployUrl: target }, true)).toThrow('edgeDeployUrl')
  }
  const live = { ...config(), frontendUrl: 'https://app.example', edgeUrl: 'https://project.supabase.co/functions/v1/api', projectRef: 'a'.repeat(20), pr: 1, edgeDeployUrl: deployTargetUrl }
  expect(() => validateConfig(live, false)).toThrow('edgeDeployUrl is only available in dry-run mode')
})

it.each([
  ['a wrong previous version', async (ctx: any) => { ctx.state.completed.backup.edge.functions['live-poll'].version = 999 }],
  ['a missing archived file', async (ctx: any) => { await rm(path.join(ctx.root, 'previous-edge/functions/live-poll/supabase/functions/live-poll/index.ts')) }],
  ['a changed archived file', async (ctx: any) => { await writeFile(path.join(ctx.root, 'previous-edge/functions/live-poll/supabase/functions/live-poll/index.ts'), 'tampered') }],
])('refuses %s through a local deployment target before any install', async (_name, corrupt) => {
  const { ctx } = await preparedMixedBackup()
  Object.assign(ctx.config, { edgeDeployUrl: deployTargetUrl })
  const requests: string[] = []
  ctx.fetch = vi.fn(async (url: URL, init: RequestInit = {}) => {
    requests.push(`${init.method ?? 'GET'} ${url.pathname}`)
    return new Response(JSON.stringify({ ok: true }))
  })
  await corrupt(ctx)
  await expect(rollback(ctx)).rejects.toThrow()
  expect(requests.filter(request => request.startsWith('POST ') && request.endsWith('/deploy'))).toEqual([])
})

it('accepts only a complete unstamped Edge marker when unstamped capture is allowed', async () => {
  const health = (body: unknown) => ({ dryRun: true, fetch: vi.fn(async () => new Response(JSON.stringify(body))) })
  const value = await marker(health({ ok: true, commitSha: unstampedCommit, edgeArtifactDigest: unstampedDigest }), 'http://127.0.0.1:59421/functions/v1/api/health', 'Edge', undefined, undefined, { allowUnstamped: true })
  expect(value).toMatchObject({ commitSha: unstampedCommit, edgeArtifactDigest: unstampedDigest })
  await expect(marker(health({ ok: true, commitSha: unstampedCommit, edgeArtifactDigest: unstampedDigest }), 'http://127.0.0.1:59421/functions/v1/api/health', 'Edge')).rejects.toThrow('Invalid Edge identity')
})

it.each([
  [{ ok: false, commitSha: unstampedCommit, edgeArtifactDigest: unstampedDigest }],
  [{ ok: true, commitSha: unstampedCommit, edgeArtifactDigest: 'd'.repeat(64) }],
  [{ ok: true, commitSha: 'a'.repeat(40), edgeArtifactDigest: unstampedDigest }],
  [{ ok: true, commitSha: 'HEAD', edgeArtifactDigest: 'd'.repeat(64) }],
])('refuses a partial or malformed Edge marker: %j', async body => {
  const ctx = { dryRun: true, fetch: vi.fn(async () => new Response(JSON.stringify(body))) }
  await expect(marker(ctx, 'http://127.0.0.1:59421/functions/v1/api/health', 'Edge', undefined, undefined, { allowUnstamped: true })).rejects.toThrow('Invalid Edge identity')
})

it('accepts unstamped fixture inputs only in dry-run mode', () => {
  const dry = { ...config(), previousEdgeMetadata: 'metadata.json', previousEdgeDownloads: { api: 'downloads/api' } }
  expect(() => validateConfig(dry, true)).not.toThrow()
  const live = { ...config(), frontendUrl: 'https://app.example', edgeUrl: 'https://project.supabase.co/functions/v1/api', projectRef: 'a'.repeat(20), pr: 1 }
  expect(() => validateConfig(live, false)).not.toThrow()
  expect(() => validateConfig({ ...live, previousEdgeMetadata: 'metadata.json' }, false)).toThrow('only available in dry-run mode')
  expect(() => validateConfig({ ...live, previousEdgeDownloads: { api: 'downloads/api' } }, false)).toThrow('only available in dry-run mode')
  expect(() => validateConfig({ ...dry, previousEdgeDownloads: ['downloads/api'] }, true)).toThrow('previousEdgeDownloads')
})

it('allows read-only rev-list and ls-tree through the dry-run command guard', async () => {
  const execute = vi.fn(async () => ({ stdout: '', stderr: '' }))
  await guardedCommand(true, execute)('git', ['rev-list', main, '--', 'supabase/functions'], '/fixture')
  await guardedCommand(true, execute)('git', ['ls-tree', '-r', main, '--', 'supabase/functions'], '/fixture')
  expect(execute).toHaveBeenCalledTimes(2)
})

it('allows deno bundle through the dry-run command guard and blocks deno run', async () => {
  const execute = vi.fn(async () => ({ stdout: '', stderr: '' }))
  await guardedCommand(true, execute)('deno', ['bundle', '--no-lock', '--node-modules-dir=none', '--output', '/tmp/bundle.js', 'index.ts'], '/fixture')
  expect(execute).toHaveBeenCalledTimes(1)
  await expect(guardedCommand(true, execute)('deno', ['run', 'index.ts'], '/fixture')).rejects.toThrow('Command is forbidden in dry-run mode')
})
