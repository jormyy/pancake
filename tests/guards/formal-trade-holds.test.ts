import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'

const ROOT = path.resolve(__dirname, '../..')
const DIRECTORY = path.join(ROOT, 'tools/formal/trade-roster-holds')
const HISTORICAL = [
    'every-acceptance-archived-waiver-order',
    'unanimous-only',
    'unanimous-only-archived-waiver-order',
    'unanimous-only-one-offer',
]
const INVARIANT_HASH = '8d257725c190e187aeff74ad1e3f361e50c3c886fea8aee15a6b851415284f23'

it('keeps every historical trade-roster run failing for its recorded invariant', () => {
    const coverage = JSON.parse(readFileSync(path.join(DIRECTORY, 'coverage.json'), 'utf8'))
    const historical = coverage.runs.filter((run: { expect: string }) => run.expect !== 'pass')
    expect(historical.map((run: { config: string }) => run.config).sort()).toEqual(HISTORICAL)
    for (const run of historical) {
        expect(run.expect).not.toBe('pass')
        expect(Boolean(run.through || run.path)).toBe(true)
    }
})

it('keeps the accepted-offers invariant body unchanged', () => {
    const tla = readFileSync(path.join(DIRECTORY, 'TradeRosterHolds.tla'), 'utf8')
    const body = tla.match(/^AcceptedOffersKeepRoom ==\n((?:  .*\n)+)/m)?.[1]
    expect(body).toBeDefined()
    expect(createHash('sha256').update(body ?? '').digest('hex')).toBe(INVARIANT_HASH)
})
