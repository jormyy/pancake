// @vitest-environment happy-dom
import { createElement } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { authStorageKey, readStoredAuth } from '@/lib/auth-session'
import { cachedScreenView, latestScreenContext, saveScreenView, screenCacheKey } from '@/lib/cache/screen-cache'
import { configureMutationReplay, mutationSnapshot, replayMutations, type QueuedMutation } from '@/lib/cache/mutation-queue'
import { isClaimDraft } from '@/lib/claim-draft'
import { readEditorDraft, saveEditorDraft } from '@/lib/editor-draft'
import { readPersistentCache, writePersistentCache } from '@/lib/persistent-cache'
import { sessionOwner, setSessionOwner } from '@/lib/session-cache-registry'
import { readTradeComposerDraft } from '@/lib/trade-composer-draft'
import { authSession, fixtureProject, inspectFixtureSession } from '../helpers/auth-session'
import { AuthProvider, useAuth } from '@/hooks/use-auth'

vi.mock('@/lib/supabase', () => ({
    readStoredAuthState: () => readStoredAuth(localStorage, fixtureProject),
    inspectAuthSession: inspectFixtureSession,
    supabaseAuthStorageKey: authStorageKey(fixtureProject),
    localAuthChangeEvent: 'pancake-local-auth-change',
    supabase: { auth: {
        getSession: async () => ({ data: { session: readStoredAuth(localStorage, fixtureProject).session }, error: null }),
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
        startAutoRefresh() {},
    } },
}))

const authKey = authStorageKey(fixtureProject)
async function damagedStart() {
    localStorage.setItem(authKey, '{"user":')
    const users: (string | null)[] = []
    function Probe() {
        users.push(useAuth().user?.id ?? null)
        return null
    }
    await act(async () => { render(createElement(AuthProvider, null, createElement(Probe))) })
    expect(users.length).toBeGreaterThan(0)
    expect(users.every(user => user === null)).toBe(true)
    return users
}

afterEach(() => {
    cleanup()
    setSessionOwner(null)
    localStorage.clear()
    sessionStorage.clear()
})

// Cold startup has no prior in-memory owner to trigger the normal account-change cleanup.
it('removes every saved private view when the initial account record is damaged', async () => {
    expect(sessionOwner()).toBeUndefined()
    const scope = { screen: 'roster', accountId: 'owner', leagueId: 'league', memberId: 'manager' } as const
    saveScreenView(scope, { context: { leagueId: 'league', memberId: 'manager', version: '1' }, roster: [{ displayName: 'Jordan Cole' }] }, '1')
    expect(localStorage.getItem(screenCacheKey(scope))).not.toBeNull()
    const lineup = `pancake:lineup-screen:v1:${encodeURIComponent(fixtureProject + '/auth/v1')}:owner:league:manager:2026-12-31`
    const copies = {
        [`${lineup}:context`]: { seasonId: 'season', weekNumber: 10, today: '2026-12-31' },
        [`${lineup}:season:2026-12-31`]: { date: '2026-12-31', bench: [{ displayName: 'Jordan Cole' }] },
        'pancake:auction-room:v1:owner:manager:auction': { state: { highestBid: 17 } },
        'pancake:rookie-room:v1:owner:manager:league:rookie': { state: { currentPick: 3 } },
        'pancake:league-memberships:v1:owner': [{ id: 'manager', team_name: 'Gold', leagues: { id: 'league' } }],
    }
    for (const [key, value] of Object.entries(copies)) {
        writePersistentCache(key, value)
        expect(readPersistentCache(key)).toEqual(value)
    }
    await damagedStart()
    expect(Object.keys(copies).filter(key => readPersistentCache(key) || localStorage.getItem(key))).toEqual([])
    expect(localStorage.getItem(screenCacheKey(scope))).toBeNull()
    expect(cachedScreenView(scope)).toBeUndefined()
    expect(latestScreenContext('owner', 'league')).toBeUndefined()
})

// An unreadable session cannot vouch for a queued action or an editor's owner.
it.each(['owner', 'other'])('keeps only independently owned work when %s signs in after damage', async account => {
    const id = crypto.randomUUID()
    const job: QueuedMutation = { id, accountId: 'owner', leagueId: 'league', memberId: 'manager', rowIds: ['claim'],
        path: '/waivers/claims/claim/cancel', body: JSON.stringify({ memberId: 'manager', requestId: id }),
        status: 'pending', error: null, createdAt: Date.now() }
    const input = `pancake:offline-mutation:v1:owner:${id}`
    const legacy = 'pancake:offline-mutations:v1'
    localStorage.setItem(input, JSON.stringify(job))
    localStorage.setItem(legacy, JSON.stringify([job, { ...job, accountId: '' }]))
    const owner = JSON.stringify(['owner', 'league', 'season', 'manager', 'player', null])
    const claim = { bid: '17', dropPlayerId: null, toIr: false, toTaxi: true }
    saveEditorDraft('claim', owner, claim)
    saveEditorDraft('lineup:/lineup', '', { selection: null, playerId: null })
    const proposal = { ownerIdentity: 'owner:league:manager', seasonId: 'season', visit: 'visit', mode: 'propose',
        sourceTradeId: null, multiTeamMode: false, participantIds: ['manager', 'rival'], selectedRecipientId: 'rival',
        items: [], notes: 'Would this work before Friday?', expirationDays: '3' }
    sessionStorage.setItem('pancake:trade-composer-draft', JSON.stringify(proposal))
    const users = await damagedStart()
    expect(mutationSnapshot()).toEqual([])
    expect.soft(sessionStorage.getItem('pancake:editor-draft:lineup:/lineup')).toBeNull()
    expect.soft((JSON.parse(localStorage.getItem(legacy) ?? '[]') as QueuedMutation[]).map(item => item.accountId)).toEqual(['owner'])
    const sends: string[] = []
    configureMutationReplay(async action => { sends.push(action.id) })
    expect(sends).toEqual([])
    localStorage.setItem(authKey, JSON.stringify(authSession(account)))
    await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key: authKey })) })
    expect(users.at(-1)).toBe(account)
    expect(readTradeComposerDraft(proposal.ownerIdentity, 'visit', 'propose', null, 'season')?.notes)
        .toBe(account === 'owner' ? proposal.notes : undefined)
    expect(readEditorDraft('claim', owner, isClaimDraft)).toEqual(account === 'owner' ? claim : null)
    if (account === 'other') expect(sessionStorage.getItem('pancake:trade-composer-draft')).toBeNull()
    expect(mutationSnapshot().map(item => item.accountId)).toEqual(account === 'owner' ? ['owner'] : [])
    await replayMutations()
    expect(sends).toEqual(account === 'owner' ? [id] : [])
    expect(localStorage.getItem(input)).toBeNull()
    expect(JSON.parse(localStorage.getItem(legacy) ?? '[]')).toEqual([])
})
