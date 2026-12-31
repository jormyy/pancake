// @vitest-environment happy-dom
import { boundary } from '../../helpers/screen-view-boundary'
import { expect, it } from 'vitest'
import { cachedScreenView, readScreenView, saveScreenView, subscribeScreenView } from '@/lib/cache/screen-cache'
import { screenScope } from '@/lib/cache/screen-scope'

// A team rename must not leave the former name saved as current on another manager's screen.
it.each(['player', 'players', 'lineup', 'trade-analysis'] as const)('refreshes the team label in %s after a membership change', async screen => {
    const params = screen === 'player' ? { playerId: 'guard' } : screen === 'trade-analysis' ? { tradeId: 'offer' } : {}
    const scope = screenScope(screen, 'league', 'viewer', params)
    const other = screenScope(screen, 'away', 'visitor', params)
    const view = (team: string, version: string) => ({ context: { version, member: { team_name: team } } })
    saveScreenView(scope, view('Blue', '1'), '1')
    saveScreenView(other, view('Red', '1'), '1')
    const stop = subscribeScreenView(scope, () => {})
    try {
        boundary.version = '2'
        boundary.changes = [{ version: '2', topic: 'member', scope: { topics: ['member'], tables: ['league_members'] }, created_at: new Date().toISOString() }]
        for (const notify of boundary.listeners.get('league') ?? []) notify({ version: '2', changes: boundary.changes })
        expect(cachedScreenView(scope)?.dirty).toBe(true)
        boundary.read.mockResolvedValue(view('Gold', '2'))
        const current = await readScreenView<ReturnType<typeof view>>(scope, { checkVersion: false })
        expect(current.context.member.team_name).toBe('Gold')
        expect(cachedScreenView(scope)).toMatchObject({ version: '2', dirty: false, value: view('Gold', '2') })
        expect(cachedScreenView(other)).toMatchObject({ version: '1', dirty: false, value: view('Red', '1') })
    } finally { stop() }
})
