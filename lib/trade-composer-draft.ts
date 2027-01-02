import { MAX_TRADE_FAAB_AMOUNT } from '@pancake/core'
import { onSessionCachesCleared, sessionOwner } from '@/lib/session-cache-registry'
import type { MultiTeamTradeItemPayload, TradeRosterPlan } from '@/lib/trades'

export function isMultiTeamTradeItemPayload(value: unknown): value is MultiTeamTradeItemPayload {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
    const item = value as Record<string, unknown>
    if (typeof item.fromMemberId !== 'string' || item.fromMemberId.length === 0 ||
        typeof item.toMemberId !== 'string' || item.toMemberId.length === 0) return false
    if (item.kind === 'player') {
        return typeof item.playerId === 'string' && item.playerId.length > 0 &&
            item.pickId === undefined && item.faabAmount === undefined
    }
    if (item.kind === 'pick') {
        return typeof item.pickId === 'string' && item.pickId.length > 0 &&
            item.playerId === undefined && item.faabAmount === undefined
    }
    if (item.kind === 'faab') {
        return Number.isInteger(item.faabAmount) && (item.faabAmount as number) > 0 &&
            (item.faabAmount as number) <= MAX_TRADE_FAAB_AMOUNT &&
            item.playerId === undefined && item.pickId === undefined
    }
    return false
}

export type TradePicker = { memberId: string; query: string; scrollTop: number }

type TradeComposerDraft = {
    picker?: TradePicker
    ownerIdentity: string
    visit?: string
    seasonId?: string
    mode: string
    sourceTradeId: string | null
    multiTeamMode: boolean
    selectedRecipientId: string | null
    participantIds: string[]
    items: MultiTeamTradeItemPayload[]
    notes: string
    expirationDays: string
    rosterPlan: TradeRosterPlan
    rosterPlans?: Record<string, TradeRosterPlan>
}

const DRAFT_KEY = 'pancake:trade-composer-draft'

function draftStorage(): Storage | null {
    try {
        return globalThis.sessionStorage ?? null
    } catch {
        return null
    }
}

function parseDraft(raw: string): TradeComposerDraft | null {
    try {
        const draft = JSON.parse(raw) as Record<string, unknown>
        const optionalId = (value: unknown) => value === null || typeof value === 'string'
        if (typeof draft.ownerIdentity !== 'string' || (draft.visit !== undefined && typeof draft.visit !== 'string') || (draft.seasonId !== undefined && typeof draft.seasonId !== 'string') || typeof draft.mode !== 'string' ||
            !optionalId(draft.sourceTradeId) || typeof draft.multiTeamMode !== 'boolean' ||
            !optionalId(draft.selectedRecipientId) || typeof draft.notes !== 'string' ||
            typeof draft.expirationDays !== 'string' ||
            !Array.isArray(draft.participantIds) || !draft.participantIds.every((id) => typeof id === 'string') ||
            !Array.isArray(draft.items) || !draft.items.every(isMultiTeamTradeItemPayload)) return null
        const plan = draft.rosterPlan ?? { taxiPlayerIds: [], irPlayerIds: [], dropPlayerIds: [] }
        if (!plan || typeof plan !== 'object' || !['taxiPlayerIds', 'irPlayerIds', 'dropPlayerIds'].every(key => {
            const ids = (plan as Record<string, unknown>)[key]
            return Array.isArray(ids) && ids.every(id => typeof id === 'string')
        })) return null
        const moves = (plan as Record<string, unknown>).rosterMoves
        if (moves !== undefined && (!Array.isArray(moves) || !moves.every(move => move && typeof move === 'object'
            && typeof move.playerId === 'string' && (move.destination === 'active' || move.destination === 'ir' || move.destination === 'taxi')))) return null
        const picker = draft.picker as Partial<TradePicker> | undefined
        if (!picker || typeof picker.memberId !== 'string' || !draft.participantIds.includes(picker.memberId) || typeof picker.query !== 'string' ||
            typeof picker.scrollTop !== 'number' || !Number.isFinite(picker.scrollTop) || picker.scrollTop < 0) delete draft.picker
        return { ...draft, rosterPlan: plan } as TradeComposerDraft
    } catch {
        return null
    }
}

// The original key can hold an open proposal across an update. A new visit must never claim that slot from it.
function visitKey(storage: Storage, visit?: string) {
    if (!visit) return DRAFT_KEY
    const separate = `${DRAFT_KEY}:${visit}`
    if (visit.startsWith('roster:') || storage.getItem(separate) !== null) return separate
    const primary = storage.getItem(DRAFT_KEY)
    const existingVisit = primary && parseDraft(primary)?.visit
    return existingVisit && existingVisit !== visit ? separate : DRAFT_KEY
}

function draftKeys(storage: Storage) {
    const keys = [DRAFT_KEY]
    for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i)
        if (key?.startsWith(`${DRAFT_KEY}:`)) keys.push(key)
    }
    return keys
}

function ownsDraft(ownerIdentity: string): boolean {
    const account = sessionOwner()
    return account === undefined || (account !== null && ownerIdentity.startsWith(`${account}:`))
}

// Replacing the editor with sign-in changes the history key. Keep the original only on that return,
// never in the URL: a fresh push to the same address must start a separate draft.
export function tradeVisitKey({ key, state }: { key: string; state: unknown }): string {
    return state && typeof state === 'object' && 'tradeVisitKey' in state && typeof state.tradeVisitKey === 'string'
        ? state.tradeVisitKey : key
}

export function interruptedTrade(state: unknown, account: string) {
    if (!state || typeof state !== 'object' || !('interruptedTrade' in state)) return null
    const route = state.interruptedTrade
    if (!route || typeof route !== 'object' || !('key' in route) || typeof route.key !== 'string' ||
        !('search' in route) || typeof route.search !== 'string') return null
    const request = new URLSearchParams(route.search).get('rosterVisit')
    const visit = request ? `roster:${request}` : route.key + route.search
    try {
        const storage = draftStorage()
        if (!storage || sessionOwner() !== account) return null
        const raw = storage.getItem(visitKey(storage, visit))
        const draft = raw && parseDraft(raw)
        if (!draft || draft.visit !== visit || !draft.ownerIdentity.startsWith(`${account}:`) || !draft.seasonId) return null
        return { key: route.key, search: route.search, memberId: draft.participantIds[0] }
    } catch {
        return null
    }
}

export function saveTradeComposerDraft(serialized: string): boolean {
    try {
        const storage = draftStorage()
        const { ownerIdentity, visit } = JSON.parse(serialized)
        if (!storage || !ownsDraft(ownerIdentity)) return false
        const key = visitKey(storage, visit)
        storage.setItem(key, serialized)
        return storage.getItem(key) === serialized
    } catch {
        return false
    }
}

// Reserve the complete selection before leaving the roster. A missing copy on Back is never permission to reselect.
export function startRosterPickDraft(account: string, league: string, seasonId: string, viewer: string, owner: string, pickId: string) {
    const rosterVisit = crypto.randomUUID()
    const draft: TradeComposerDraft = {
        ownerIdentity: `${account}:${league}:${viewer}`, visit: `roster:${rosterVisit}`, seasonId,
        mode: 'propose', sourceTradeId: null, multiTeamMode: false, selectedRecipientId: owner,
        participantIds: [viewer, owner], items: [{ kind: 'pick', pickId, fromMemberId: owner, toMemberId: viewer }],
        notes: '', expirationDays: '3', rosterPlan: { taxiPlayerIds: [], irPlayerIds: [], dropPlayerIds: [] },
    }
    return saveTradeComposerDraft(JSON.stringify(draft)) ? rosterVisit : null
}

export function retainTradeDrafts(account: string | null): void {
    try {
        const storage = draftStorage()
        if (!storage) return
        for (const key of draftKeys(storage)) {
            const draft = parseDraft(storage.getItem(key) ?? '')
            const owner = draft?.ownerIdentity.split(':')[0]
            if (!owner || (account !== null && owner !== account)) storage.removeItem(key)
        }
    } catch {}
}

export function clearTradeComposerDraft(visit?: string): void {
    try {
        const storage = draftStorage()
        if (!storage) return
        if (visit) storage.removeItem(visitKey(storage, visit))
        else for (const key of draftKeys(storage)) storage.removeItem(key)
    } catch {
    }
}

export function readTradeComposerDraft(
    ownerIdentity: string,
    visit: string,
    mode: string,
    sourceTradeId: string | null,
    seasonId?: string,
): TradeComposerDraft | null {
    try {
        const storage = draftStorage()
        if (!storage || !ownsDraft(ownerIdentity)) return null
        for (const key of draftKeys(storage)) {
            const raw = storage.getItem(key)
            if (!raw) continue
            const draft = parseDraft(raw)
            if (!draft || draft.ownerIdentity !== ownerIdentity || (seasonId && draft.seasonId !== seasonId)) storage.removeItem(key)
        }
        const raw = storage.getItem(visitKey(storage, visit))
        const draft = raw && parseDraft(raw)
        // Earlier versions saved no visit. Only the original proposal path can inherit those drafts.
        if (draft && (draft.visit ?? visit) === visit && draft.mode === mode && draft.sourceTradeId === sourceTradeId) return draft
    } catch {
        return null
    }
    return null
}

onSessionCachesCleared((_, transition) => {
    if (transition !== 'renewal') clearTradeComposerDraft()
})
