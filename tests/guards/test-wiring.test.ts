import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'

const ROOT = path.resolve(__dirname, '../..')

const TEST_FILE = /(?:^|\/)(?:[^/]*\.test\.(?:mjs|js|ts|tsx)|[^/]*\.spec\.(?:ts|mjs)|test_[^/]*\.py)$/

const EXCLUSIONS: Record<string, string> = {
    'supabase/functions/_shared/apiRuntime.errors.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/apiRuntime.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/backfillJobs.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/bbref.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/cdnBatch.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/cdnGameFetch.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/compression.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/databaseRetry.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/finalizationWrite.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/gameProgress.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/leaseHeartbeat.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/liveGameTeamHistory.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/liveScoreFinalization.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/nbaCdnDegraded.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/nbaLiveTimestamp.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/notificationDelivery.notif.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/notificationDraft.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/notificationDraftRequest.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/notificationWebPush.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/notifications-no-device.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/notifications.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/octoberGap.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/playerResolver.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/playerSource.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/responses.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/retry.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/scoreLineupsBatch.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/scoringCalendar.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/seasonBoundary.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/seasonBoundaryCalendar.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/seasonBoundaryCorrectionWindow.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/seasonBoundaryFailures.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/seasonBoundaryRookieDeadline.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/seasonBoundaryRoundTiming.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/seasonBoundaryStaleScores.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/statsSyncJob.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/syncScoresFanout.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/syncStats.certification.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/syncStats.concurrency.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/syncStats.contention.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/syncStats.finalScore.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/syncStats.inactive.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/syncStats.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/tradeEstimate.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/webPush.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/workContext.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/_shared/workLease.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/api/beacons/beacons.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/api/draft-timer.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/api/draft.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/api/matchups.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/api/pickPredictionWork.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/api/pickSlotProjectionWork.test.ts': 'Deno route test; npm run check:edge-functions runs every Edge test file, which this guard does not read.',
    'supabase/functions/api/profile.test.ts': 'Deno route test; run with deno test supabase/functions/api/profile.test.ts. No Deno test runs on the CI gate.',
    'supabase/functions/api/public/handler.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/api/public/reader.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/api/router.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/api/tradeActivation.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/api/tradeEstimateWork.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/api/version/index.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/api/version/realtime.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/api/views.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/api/waivers.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/dispatcher/context.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/dispatcher/postgres.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/dispatcher/worker.db.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/lineup-optimizer/assignments.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/lineup-optimizer/daily.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/lineup-optimizer/dateAssignments.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/lineup-optimizer/flexibility.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/lineup-optimizer/ir.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/lineup-optimizer/irHttpRetry.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/lineup-optimizer/keepStarters.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/lineup-optimizer/lineupPins.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/lineup-optimizer/manual.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/lineup-optimizer/preTipoff.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/lineup-optimizer/preTipoffTransient.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/lineup-optimizer/projections.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/lineup-optimizer/refill.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/live-poll/cadence.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/live-poll/checkpoint.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/live-poll/contention.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/live-poll/espn.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/live-poll/fallback.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/live-poll/lease-recovery-runtime.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/live-poll/lease-renewal.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/live-poll/lease.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/live-poll/policy.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/live-poll/runner.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/live-poll/scoreSync.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/live-poll/scoreboard.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/matchup-forecast/compute.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/matchup-forecast/context.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/matchup-forecast/work.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/process-trades/outbox.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/process-trades/receipts.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/process-trades/results.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/process-waivers/drain.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/process-waivers/index.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/refresh-views/scheduled.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/refresh-views/trades.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/refresh-views/work.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/sync-draft-order/degraded.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/sync-player-injuries/index.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/sync-players/ambiguousImports.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/sync-players/backup.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/sync-players/birthdates.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/sync-players/career.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/sync-players/concurrentStats.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/sync-players/imports.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/sync-players/index.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/sync-players/listedDetails.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/sync-players/nba-resume.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/sync-players/nbaCareer.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/sync-players/nbaIds.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/sync-players/player-details.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/sync-players/players.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/sync-players/release.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/sync-players/rosterIdentity.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/sync-players/sleeperDeferral.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/sync-projections/match.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/sync-projections/parser.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/sync-rankings/form.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/sync-rankings/match.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/sync-rankings/parser.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/sync-rankings/views.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/sync-schedule/index.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/sync-sleeper-projections/match.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/sync-sleeper-projections/parser.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/sync-sleeper-projections/sync.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/sync-sleeper-projections/week.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/verify/database.test.ts': 'not run on base d635efe5; outside this change.',
    'supabase/functions/process-trades/activation.test.ts': 'database test; run by npm run test:db:server-trade-activation against the local stack',
    'supabase/functions/sync-players/coverage.db.test.ts': 'database test; run by npm run test:db:player-data against the local stack',
    'supabase/functions/sync-players/database.db.test.ts': 'database test; run by npm run test:db:player-data against the local stack',
    'supabase/functions/sync-players/listedDetails.db.test.ts': 'database test; run by npm run test:db:player-data against the local stack',
    'supabase/functions/sync-sleeper-projections/dbFixture.test.ts': 'database test; run by npm run test:db:sleeper-fixture against the local stack',
    'supabase/functions/sync-sleeper-projections/retentionConcurrency.test.ts': 'database test; run by npm run test:db:retention-concurrency against the local stack',
    'supabase/functions/sync-sleeper-projections/retentionIndexes.test.ts': 'database test; run by npm run test:db:retention-indexes against the local stack',
}

type TestWiring = {
    nodes: string[]
    pythons: string[]
    vitest?: string[]
    deno?: string[]
    exclusions: Record<string, string>
}

const splitWords = (command: string) => {
    const words: string[] = []
    let word = ''
    let quote = ''
    let substitution = 0
    for (const character of command) {
        if (quote) {
            if (character === quote) quote = ''
            else word += character
            continue
        }
        if (character === "'" || character === '"') {
            quote = character
            continue
        }
        if (character === '(' && word.endsWith('$')) {
            substitution += 1
            word += character
            continue
        }
        if (character === ')' && substitution > 0) {
            substitution -= 1
            word += character
            continue
        }
        if (/\s/.test(character) && substitution === 0) {
            if (word) words.push(word)
            word = ''
            continue
        }
        word += character
    }
    if (word) words.push(word)
    return words
}

const globPattern = (glob: string) => new RegExp(`^${glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\//g, '__GLOBSTAR__').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]').replace(/__GLOBSTAR__/g, '(?:.*/)?')}$`)

const expandFind = (expression: string, files: string[]) => {
    const words = splitWords(expression)
    const start = words.indexOf('find')
    if (start < 0) return []
    const directory = words[start + 1]
    const names: string[] = []
    const excluded: string[] = []
    for (let index = start + 2; index < words.length; index += 1) {
        if (words[index] !== '-name') continue
        const pattern = words[index + 1] ?? ''
        if (words[index - 1] === '!') excluded.push(pattern)
        else names.push(pattern)
    }
    const depthAt = words.indexOf('-maxdepth')
    const depth = depthAt < 0 ? Infinity : Number(words[depthAt + 1])
    return files.filter(file => {
        if (!file.startsWith(`${directory}/`)) return false
        const relative = file.slice(directory.length + 1)
        if (relative.split('/').length > depth) return false
        const name = path.posix.basename(file)
        return names.some(pattern => globPattern(pattern).test(name)) && !excluded.some(pattern => globPattern(pattern).test(name))
    })
}

const expandNode = (command: string, files: string[]) => splitWords(command).flatMap(word => {
    if (word.startsWith('$(') && word.endsWith(')')) return expandFind(word.slice(2, -1), files)
    if (word.includes('*') || word.includes('?')) return files.filter(file => globPattern(word).test(file))
    return [word]
})

const expandPython = (command: string, files: string[]) => {
    const words = splitWords(command)
    const discover = words.indexOf('discover')
    if (discover < 0) return []
    let directory = ''
    let pattern = 'test*.py'
    for (let index = discover + 1; index < words.length; index += 1) {
        if (words[index] === '-s') directory = words[index + 1] ?? ''
        else if (words[index] === '-p') pattern = words[index + 1] ?? ''
    }
    const matcher = globPattern(pattern)
    return files.filter(file => file.startsWith(`${directory}/`) && matcher.test(path.posix.basename(file)))
}

export const unwiredTests = (files: string[], wiring: TestWiring) => {
    const candidates = files.filter(file => TEST_FILE.test(file))
    const covered = new Set([
        ...(wiring.vitest ?? []).flatMap(glob => files.filter(file => globPattern(glob).test(file))),
        ...(wiring.deno ?? []).flatMap(command => expandNode(command, files)),
        ...wiring.nodes.flatMap(command => expandNode(command, files)),
        ...wiring.pythons.flatMap(command => expandPython(command, files)),
    ])
    return {
        unwired: candidates.filter(file => !covered.has(file) && !(file in wiring.exclusions)),
        stale: Object.keys(wiring.exclusions).filter(file => !files.includes(file) || covered.has(file)),
    }
}

const readScripts = () => JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).scripts as Record<string, string>
export const reachableScriptNames = (scripts: Record<string, string>, roots: string[]) => {
    const reachable = new Set<string>()
    const queue = [...roots]
    while (queue.length > 0) {
        const name = queue.shift()!
        if (reachable.has(name) || typeof scripts[name] !== 'string') continue
        reachable.add(name)
        const command = scripts[name]
        for (const match of command.matchAll(/\bnpm run\s+([A-Za-z0-9:_.-]+)/g)) queue.push(match[1])
        const runner = /(?:^|\s)node\s+scripts\/run-checks\.mjs\s+(.+)$/.exec(command)
        if (runner) {
            for (const step of splitWords(runner[1])) {
                if (step === '--') break
                if (step in scripts) queue.push(step)
            }
        }
    }
    return reachable
}
const readVitestIncludes = () => {
    const source = readFileSync(path.join(ROOT, 'vitest.config.ts'), 'utf8')
    const include = /include:\s*\[([^\]]*)\]/.exec(source)?.[1] ?? ''
    return [...include.matchAll(/['"`]([^'"`]+)['"`]/g)].map(match => match[1])
}
const readGateRoots = () => {
    const workflow = readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8')
    return [...workflow.matchAll(/\bnpm run\s+([A-Za-z0-9:_.-]+)/g)].map(match => match[1])
}

it('runs every tracked offline test on the check path', () => {
    const files = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean)
    const scripts = readScripts()
    const reachable = reachableScriptNames(scripts, readGateRoots())
    const commands = [...reachable].map(name => scripts[name])
    expect(unwiredTests(files, {
        nodes: commands.filter(command => /\bnode\s+--test\b/.test(command)),
        pythons: commands.filter(command => /\bpython3\b[\s\S]*\bunittest\b/.test(command)),
        vitest: reachable.has('test:vitest') ? readVitestIncludes() : [],
        deno: commands.filter(command => /\bdeno\s+test\b/.test(command)),
        exclusions: EXCLUSIONS,
    })).toEqual({ unwired: [], stale: [] })
})

it('ignores an offline suite named only by a manual script and covers it once reachable', () => {
    const scripts: Record<string, string> = {
        'manual:x': 'node --test tests/zz.test.mjs',
        'check:gate': 'node scripts/run-checks.mjs check:suite',
        'check:suite': 'node scripts/run-checks.mjs check:empty',
        'check:empty': 'node -e ""',
        'test:node': 'node --test tests/zz.test.mjs',
    }
    const manual = reachableScriptNames(scripts, ['check:gate'])
    const wiring = (reachable: Set<string>) => ({
        nodes: [...reachable].map(name => scripts[name]).filter(command => /\bnode\s+--test\b/.test(command)),
        pythons: [],
        exclusions: {},
    })
    expect(unwiredTests(['tests/zz.test.mjs'], wiring(manual))).toEqual({ unwired: ['tests/zz.test.mjs'], stale: [] })
    scripts['check:suite'] = 'node scripts/run-checks.mjs test:node'
    expect(unwiredTests(['tests/zz.test.mjs'], wiring(reachableScriptNames(scripts, ['check:gate'])))).toEqual({ unwired: [], stale: [] })
})

it('runs the vitest, node and python suites from test', () => {
    const scripts = readScripts()
    expect(scripts.test).toContain('scripts/run-checks.mjs')
    expect(scripts.test).toContain('test:vitest')
    expect(scripts.test).toContain('test:node')
    expect(scripts.test).toContain('test:python')
})

it('reports a new unrun test and skips an excluded one', () => {
    const files = [
        'tools/verify/run.test.mjs',
        'tests/db/new.test.mjs',
        'tests/db/excluded.test.mjs',
        'scripts/mutation/live/test_old.py',
    ]
    expect(unwiredTests(files, {
        nodes: ['node --test tools/verify/*.test.mjs'],
        pythons: ["python3 -m unittest discover -s scripts/mutation/live -p 'test_*.py'"],
        exclusions: { 'tests/db/excluded.test.mjs': 'not run on base d635efe5; outside this change.' },
    })).toEqual({ unwired: ['tests/db/new.test.mjs'], stale: [] })
})

it('reports a new TypeScript or spec test that no suite runs', () => {
    expect(unwiredTests(['scripts/zz.test.ts', 'tests/zz.spec.ts', 'tests/covered.test.ts'], {
        nodes: [],
        pythons: [],
        vitest: ['tests/**/*.test.ts'],
        exclusions: {},
    })).toEqual({ unwired: ['scripts/zz.test.ts', 'tests/zz.spec.ts'], stale: [] })
})

it('reports a stale exclusion that is missing or already run', () => {
    expect(unwiredTests(['tools/verify/run.test.mjs'], {
        nodes: ['node --test tools/verify/*.test.mjs'],
        pythons: [],
        exclusions: { 'tools/verify/run.test.mjs': 'already run.', 'tests/db/gone.test.mjs': 'missing.' },
    }).stale).toEqual(['tools/verify/run.test.mjs', 'tests/db/gone.test.mjs'])
})
