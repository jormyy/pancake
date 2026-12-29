import { isMultiTeamTradeItemPayload } from '@/lib/multi-team-trade-state'
import { onSessionCachesCleared } from '@/lib/session-cache-registry'
import type { MultiTeamTradeItemPayload, TradeRosterPlan } from '@/lib/trades'

type TradeComposerDraft = {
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
        return { ...draft, rosterPlan: plan } as TradeComposerDraft
    } catch {
        return null
    }
}

export function saveTradeComposerDraft(serialized: string): boolean {
    try {
        const storage = draftStorage()
        if (!storage) return false
        storage.setItem(DRAFT_KEY, serialized)
        return true
    } catch {

        return false
    }
}

export function clearTradeComposerDraft(): void {
    try {
        draftStorage()?.removeItem(DRAFT_KEY)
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
    let raw: string | null | undefined
    try {
        raw = draftStorage()?.getItem(DRAFT_KEY)
    } catch {
        return null
    }
    if (!raw) return null
    const draft = parseDraft(raw)
    // Earlier versions saved no visit. Accept theirs so the reload that installs this version keeps an open trade.
    if (draft?.ownerIdentity === ownerIdentity && (draft.visit ?? visit) === visit && draft.mode === mode && draft.sourceTradeId === sourceTradeId &&
        (!seasonId || draft.seasonId === seasonId)) return draft
    clearTradeComposerDraft()
    return null
}

onSessionCachesCleared(clearTradeComposerDraft)
