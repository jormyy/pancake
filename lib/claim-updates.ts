import { onSessionCachesCleared } from '@/lib/session-cache-registry'

export type MemberClaimChange = {
    kind: 'created' | 'edited' | 'cancelled' | 'external'
    playerId?: string
}

const revisions = new Map<string, number>()
const localRevisions = new Map<string, number>()
const externalRevisions = new Map<string, number>()
const verifiedExternalRevisions = new Map<string, number>()
const confirmedClaims = new Map<string, Map<string, number>>()
const listeners = new Map<string, Set<() => void>>()
let verifiedViews = new WeakMap<object, { memberId: string; localRevision: number }>()

export function memberClaimsRevision(memberId: string): number {
    return revisions.get(memberId) ?? 0
}

export function memberLocalClaimsRevision(memberId: string): number {
    return localRevisions.get(memberId) ?? 0
}

export function memberExternalClaimsRevision(memberId: string): number {
    return externalRevisions.get(memberId) ?? 0
}

export function hasUncheckedExternalClaims(memberId: string, externalRevision = memberExternalClaimsRevision(memberId)): boolean {
    return externalRevision > (verifiedExternalRevisions.get(memberId) ?? 0)
}

export function markExternalClaimsVerified(memberId: string, externalRevision: number): void {
    const previous = verifiedExternalRevisions.get(memberId) ?? 0
    if (externalRevision > previous) verifiedExternalRevisions.set(memberId, externalRevision)
}

export function hasConfirmedClaim(memberId: string, playerId: string): boolean {
    return confirmedClaims.get(memberId)?.has(playerId) === true
}

export function reconcileConfirmedClaim(memberId: string, playerId: string, readLocalRevision: number): void {
    const memberClaims = confirmedClaims.get(memberId)
    const confirmedRevision = memberClaims?.get(playerId)
    if (!memberClaims || confirmedRevision === undefined || confirmedRevision > readLocalRevision) return
    memberClaims.delete(playerId)
    if (!memberClaims.size) confirmedClaims.delete(memberId)
}

export function markPickupViewFreshForClaims(view: object, memberId: string, localRevision: number): void {
    verifiedViews.set(view, { memberId, localRevision })
}

export function isPickupViewFreshForClaims(view: object, memberId: string, localRevision: number): boolean {
    if (localRevision === 0) return true
    const verified = verifiedViews.get(view)
    return Boolean(verified && verified.memberId === memberId && verified.localRevision >= localRevision)
}

export function notifyMemberClaimsChanged(memberId: string, change?: MemberClaimChange): void {
    revisions.set(memberId, memberClaimsRevision(memberId) + 1)
    const kind = change?.kind ?? 'external'
    if (kind === 'external') {
        externalRevisions.set(memberId, memberExternalClaimsRevision(memberId) + 1)
    } else {
        const nextLocalRevision = memberLocalClaimsRevision(memberId) + 1
        localRevisions.set(memberId, nextLocalRevision)
        if (kind === 'created' && change?.playerId) {
            let memberClaims = confirmedClaims.get(memberId)
            if (!memberClaims) { memberClaims = new Map(); confirmedClaims.set(memberId, memberClaims) }
            memberClaims.set(change.playerId, nextLocalRevision)
        } else if (kind === 'cancelled') {
            if (change?.playerId) {
                const memberClaims = confirmedClaims.get(memberId)
                memberClaims?.delete(change.playerId)
                if (memberClaims && !memberClaims.size) confirmedClaims.delete(memberId)
            } else {
                confirmedClaims.delete(memberId)
            }
        }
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
    localRevisions.clear()
    externalRevisions.clear()
    verifiedExternalRevisions.clear()
    confirmedClaims.clear()
    verifiedViews = new WeakMap()
})
