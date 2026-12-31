import { createClient } from '@supabase/supabase-js'
import { describe, expect, it, vi } from 'vitest'
import {
    createScenarioResourceOwner,
    ownScenarioResource,
    releaseScenarioResource,
    runWithScenarioResourceOwner,
} from './e2e/scenario-resource-owner.mjs'
import { createDisposableLeagueFromSeedUsers, disposeDisposableLeague } from './e2e/soak-fixtures.mjs'

describe('scenario resource ownership', () => {
    it('rejects ambient registration when no scenario owner is active', () => {
        expect(() => ownScenarioResource('resource', 'unowned resource', async () => undefined))
            .toThrow('without an active scenario resource owner')
    })

    it('disposes in reverse acquisition order and aggregates every failure', async () => {
        const calls: string[] = []
        const owner = createScenarioResourceOwner('scenario')
        owner.register('first', async () => {
            calls.push('first')
            throw new Error('first failed')
        })
        owner.register('second', async () => {
            calls.push('second')
            throw new Error('second failed')
        })

        await expect(owner.dispose()).rejects.toMatchObject({
            errors: [expect.any(Error), expect.any(Error)],
        })
        expect(calls).toEqual(['second', 'first'])
    })

    it('preserves nested cleanup failures in the owning resource error', async () => {
        const owner = createScenarioResourceOwner('scenario')
        owner.register('fixture', async () => {
            throw new AggregateError([
                new Error('league delete failed'),
                new Error('user delete failed'),
            ], 'fixture cleanup failed')
        })

        await expect(owner.dispose()).rejects.toMatchObject({
            errors: [expect.objectContaining({
                message: 'fixture: fixture cleanup failed: league delete failed: user delete failed',
            })],
        })
    })

    it('rejects disposable fixture creation without an owner before touching the database', async () => {
        const from = vi.fn()
        await expect(createDisposableLeagueFromSeedUsers({
            supabase: { from },
            state: { password: 'password', users: [{ id: 'user' }] },
            season: 1,
            label: 'fixture',
            userCount: 1,
            resourceOwner: undefined,
        })).rejects.toThrow('requires a scenario resource owner')
        expect(from).not.toHaveBeenCalled()
    })

    it('makes the ambient owner the only cleanup executor for registered scenarios', async () => {
        const calls: string[] = []
        await runWithScenarioResourceOwner('browser scenario', async () => {
            ownScenarioResource('browser:session', 'browser session', async () => { calls.push('owned browser close') })
            ownScenarioResource('fixture:1', 'fixture', async () => { calls.push('owned fixture dispose') })
            expect(calls).toEqual([])
            return { status: 'PASS' }
        })

        expect(calls).toEqual(['owned fixture dispose', 'owned browser close'])
    })

    it('reacquires a browser session after an explicit lifecycle close', async () => {
        const calls: string[] = []
        await runWithScenarioResourceOwner('league lifecycle', async () => {
            ownScenarioResource('browser:league', 'commissioner browser', async () => { calls.push('close commissioner') })
            releaseScenarioResource('browser:league')
            ownScenarioResource('browser:league', 'manager browser', async () => { calls.push('close manager') })
            return { status: 'PASS' }
        })

        expect(calls).toEqual(['close manager'])
    })

    it('detaches rookie picks before deleting drafts and retries a transient league delete', async ({ onTestFinished }) => {
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout'], now: new Date('2026-10-13T18:30:00Z') })
        onTestFinished(() => { vi.useRealTimers() })
        const calls: string[] = []
        const pick = { rookie_draft_id: 'draft' }
        let attempts = 0
        const supabase = createClient('http://127.0.0.1:1', 'fixture', {
            auth: { persistSession: false },
            global: { fetch: async (input, init) => {
                const url = new URL(String(input))
                const table = url.pathname.split('/').at(-1)
                const scope = url.searchParams.get(table === 'leagues' ? 'id' : 'league_id')
                if (scope !== 'eq.league-id') return Response.json({ message: 'Wrong league' }, { status: 400 })
                calls.push(`${init?.method} ${table}`)
                if (table === 'draft_picks') Object.assign(pick, JSON.parse(String(init?.body)))
                if (table === 'drafts' && pick.rookie_draft_id != null) {
                    return Response.json({ code: '23503', message: 'draft_picks_rookie_draft_id_fkey' }, { status: 409 })
                }
                if (table === 'leagues' && ++attempts === 1) {
                    return Response.json({ message: 'Invalid response from upstream server' }, { status: 502 })
                }
                return new Response(null, { status: 204 })
            } },
        })
        const disposal = disposeDisposableLeague(supabase, 'league-id', 'fixture')
            .catch((error: unknown) => error instanceof AggregateError ? error.errors : error)
        await vi.runAllTimersAsync()
        expect(await disposal).toBeUndefined()
        expect(calls).toEqual(['PATCH trades', 'PATCH draft_picks', 'DELETE roster_transactions',
            'DELETE drafts', 'DELETE leagues', 'DELETE leagues'])
    })
})
