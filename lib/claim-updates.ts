import { onSessionCachesCleared, sessionGeneration, sessionOwner } from '@/lib/session-cache-registry'

export type MemberClaimChange = {
    leagueId?: string
    playerId?: string
    kind: 'created' | 'edited' | 'cancelled' | 'external'
}

const revisions = new Map<string, number>()
const changedAt = new Map<string, number>()
const confirmedClaims = new Map<string, number>()
const confirmedByMember = new Map<string, Set<string>>()
const listeners = new Map<string, Set<() => void>>()
let verifiedViews = new WeakMap<object, { memberId: string; revision: number }>()

function confirmedClaimKey(
    generation: number,
    accountId: string | null | undefined,
    leagueId: string,
    memberId: string,
    playerId: string,
): string {
    return JSON.stringify([generation, accountId ?? '', leagueId, memberId, playerId])
}

function clearMemberConfirmedClaims(memberId: string, leagueId?: string): void {
    const keys = confirmedByMember.get(memberId)
    if (!keys) return
    for (const key of [...keys]) {
        if (leagueId) {
            try {
                const parsed = JSON.parse(key) as [number, string, string, string, string]
                if (parsed[2] !== leagueId) continue
            } catch {}
        }
        confirmedClaims.delete(key)
        keys.delete(key)
    }
    if (!keys.size) confirmedByMember.delete(memberId)
}

export function memberClaimsRevision(memberId: string): number {
    return revisions.get(memberId) ?? 0
}

export function memberClaimsChangedAt(memberId: string): number {
    return changedAt.get(memberId) ?? 0
}

export function hasConfirmedClaim(
    memberId: string,
    leagueId: string,
    playerId: string,
    generation = sessionGeneration(),
    accountId = sessionOwner(),
): boolean {
    return confirmedClaims.has(confirmedClaimKey(generation, accountId, leagueId, memberId, playerId))
}

export function reconcileConfirmedClaim(
    memberId: string,
    leagueId: string,
    playerId: string,
    readRevision: number,
    generation = sessionGeneration(),
    accountId = sessionOwner(),
): void {
    const key = confirmedClaimKey(generation, accountId, leagueId, memberId, playerId)
    const confirmedRevision = confirmedClaims.get(key)
    if (confirmedRevision === undefined || confirmedRevision > readRevision) return
    confirmedClaims.delete(key)
    const keys = confirmedByMember.get(memberId)
    if (keys) {
        keys.delete(key)
        if (!keys.size) confirmedByMember.delete(memberId)
    }
}

export function markPickupViewFreshForClaims(view: object, memberId: string, revision: number): void {
    verifiedViews.set(view, { memberId, revision })
}

export function isPickupViewFreshForClaims(view: object, memberId: string, revision: number, savedAt?: number): boolean {
    if (revision === 0) return true
    const verified = verifiedViews.get(view)
    if (verified && verified.memberId === memberId && verified.revision === revision) return true
    return typeof savedAt === 'number' && savedAt > memberClaimsChangedAt(memberId)
}

export function notifyMemberClaimsChanged(memberId: string, change?: MemberClaimChange): void {
    const nextRevision = memberClaimsRevision(memberId) + 1
    revisions.set(memberId, nextRevision)
    changedAt.set(memberId, Math.max(Date.now(), changedAt.get(memberId) ?? 0))
    const kind = change?.kind ?? 'external'
    if (kind === 'created' && change?.leagueId && change.playerId) {
        const key = confirmedClaimKey(sessionGeneration(), sessionOwner(), change.leagueId, memberId, change.playerId)
        confirmedClaims.set(key, nextRevision)
        let keys = confirmedByMember.get(memberId)
        if (!keys) { keys = new Set(); confirmedByMember.set(memberId, keys) }
        keys.add(key)
    } else if (kind === 'cancelled' || kind === 'external') {
        clearMemberConfirmedClaims(memberId, change?.leagueId)
    }
    for (const listener of listeners.get(memberId) ?? []) listener()
}

export function listenForMemberClaimsChanges(memberId: string, listener: () => void): () => void {
    let group = listeners.get(memberId)
    if (!group) { group = new Set(); listeners.set(memberId, group) }
    group.add(listener)
    return () => { group.delete(listener); if (!group.size) listeners.delete(memberId) }
}

onSessionCachesCleared(() => {
    revisions.clear()
    changedAt.clear()
    confirmedClaims.clear()
    confirmedByMember.clear()
    verifiedViews = new WeakMap()
})
