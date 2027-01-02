import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from '@/lib/navigation'
import { preloadDeferredScreenForPathname } from '@/lib/deferred-screens'
import { useDraftActivity } from '@/components/league/draft-room/useDraftActivity'
import type { Draft } from '@/lib/draft'
import { useLeagueContext } from '@/contexts/league-context'
import { useStartsOverOnReturn } from '@/contexts/kept-tab'
import { showAlert } from '@/lib/alert'
import { getErrorMessage } from '@/lib/shared/errors'
import { onSessionCachesCleared, sessionOwner } from '@/lib/session-cache-registry'
import { readPersistentCache, writePersistentCache } from '@/lib/persistent-cache'

const draftLaunchCache = new Map<string, { draft: Draft | null }>()
onSessionCachesCleared(() => draftLaunchCache.clear())

type LaunchResult = 'opened' | 'missing' | 'error' | 'stale' | 'deferred'

const NO_DRAFT_ROUTE = '/draft'

export function useDraftRoomLauncher(
    leagueId: string | undefined,
    options: { notifyOnError?: boolean; renderAuctionInline?: boolean; scopeKey?: string; accountId?: string | null } = {},
) {
    const router = useRouter()
    const { current, membershipValidated } = useLeagueContext()
    const memberId = options.scopeKey ?? (current?.leagues.id === leagueId ? current?.id : undefined)
    const accountId = options.accountId === undefined ? sessionOwner() : options.accountId
    const cacheKey = accountId && leagueId && memberId ? `pancake:draft-launcher:v1:${JSON.stringify([accountId, leagueId, memberId])}` : null
    const activity = useDraftActivity(JSON.stringify([accountId, leagueId ?? null, memberId ?? null]))
    const { identity: resourceKey, epoch, capture, canRead, isCurrent } = activity
    const pendingRef = useRef<{ key: string; fallbackOnMissing: boolean } | null>(null)
    const activeResourceKeyRef = useRef(resourceKey)
    activeResourceKeyRef.current = resourceKey
    const generationRef = useRef(0)
    const inFlightRef = useRef<{ key: string; epoch: number; promise: Promise<LaunchResult>; release: () => void } | null>(null)
    const [request, setRequest] = useState<{
        key: string
        loading: boolean
        error: string | null
        draft: Draft | null
        checked?: boolean
    } | null>(() => {
        const cached = draftLaunchCache.get(resourceKey) ?? (cacheKey ? readPersistentCache<{ draft: Draft | null }>(cacheKey) : null)
        return cached ? { key: resourceKey, ...cached, checked: true, loading: false, error: null } : null
    })

    useStartsOverOnReturn(Boolean(request?.loading))

    // The live banner knows the league phase, not the room type. Warm code only; the tap still checks the draft.
    const live = membershipValidated && current?.leagues.status === 'drafting'
        && current.leagues.id === leagueId && current.id === memberId && accountId === sessionOwner()
    useEffect(() => {
        if (!live || !canRead()) return
        void preloadDeferredScreenForPathname('/draft-room')
        void preloadDeferredScreenForPathname('/rookie-draft-room')
    }, [live, canRead, epoch])

    useEffect(() => () => { generationRef.current += 1 }, [])
    useEffect(() => () => {
        if (inFlightRef.current?.key === resourceKey && inFlightRef.current.epoch === epoch) {
            inFlightRef.current.release()
            inFlightRef.current = null
        }
    }, [resourceKey, epoch])

    const openDraftRoom = useCallback((launchOptions: { fallbackOnMissing?: boolean } = {}) => {
        const fallbackOnMissing = launchOptions.fallbackOnMissing ?? true
        const capturedKey = resourceKey
        if (activeResourceKeyRef.current !== capturedKey) return Promise.resolve<LaunchResult>('stale')
        if (!canRead()) {
            if (typeof navigator !== 'undefined' && navigator.onLine === false) {
                const cached = draftLaunchCache.get(capturedKey) ?? (cacheKey ? readPersistentCache<{ draft: Draft | null }>(cacheKey) : null)
                pendingRef.current = null
                setRequest({ key: capturedKey, draft: cached?.draft ?? null, checked: true, loading: false, error: cached ? null : 'Offline. Open this draft room online first.' })
                if (cached?.draft?.draftType === 'snake') router.push({ pathname: '/(modals)/rookie-draft-room', params: { draftId: cached.draft.id } })
                return Promise.resolve<LaunchResult>(cached ? cached.draft ? 'opened' : 'missing' : 'error')
            }
            pendingRef.current = { key: capturedKey, fallbackOnMissing }
            setRequest(previous => previous?.key === capturedKey
                ? { ...previous, loading: true, error: null }
                : { key: capturedKey, loading: true, error: null, draft: null })
            return Promise.resolve<LaunchResult>('deferred')
        }
        if (!leagueId) {
            pendingRef.current = null
            if (fallbackOnMissing && !options.renderAuctionInline) router.dismissTo(NO_DRAFT_ROUTE)
            return Promise.resolve<LaunchResult>('missing')
        }
        const readEpoch = capture()
        if (inFlightRef.current?.key === capturedKey && inFlightRef.current.epoch === readEpoch) return inFlightRef.current.promise
        inFlightRef.current?.release()
        pendingRef.current = { key: capturedKey, fallbackOnMissing }

        const generation = ++generationRef.current
        setRequest(previous => previous?.key === capturedKey
                ? { ...previous, loading: true, error: null }
                : { key: capturedKey, loading: true, error: null, draft: null })
        const ownsRequest = () => (
            isCurrent(readEpoch) && activeResourceKeyRef.current === capturedKey
            && generationRef.current === generation
        )
        let released = false
        let innerRelease: (() => void) | null = null
        const release = () => {
            released = true
            innerRelease?.()
            innerRelease = null
        }
        const promise = (async (): Promise<LaunchResult> => {
            try {
                const { acquireJoinableDraft } = await import('@/lib/draft')
                if (released || !ownsRequest()) {
                    if (!released && activeResourceKeyRef.current === capturedKey && generationRef.current === generation) pendingRef.current = { key: capturedKey, fallbackOnMissing }
                    return 'stale'
                }
                const read = acquireJoinableDraft(leagueId, { memberId, includeCompletedRookie: true, canRead: ownsRequest })
                innerRelease = read.release
                const draft = await read.promise
                if (!ownsRequest()) {
                    if (activeResourceKeyRef.current === capturedKey && generationRef.current === generation) pendingRef.current = { key: capturedKey, fallbackOnMissing }
                    return 'stale'
                }
                pendingRef.current = null
                draftLaunchCache.set(capturedKey, { draft })
                if (cacheKey) writePersistentCache(cacheKey, { draft })
                setRequest({ key: capturedKey, loading: false, error: null, draft, checked: true })
                if (!draft) {
                    if (fallbackOnMissing && !options.renderAuctionInline) router.dismissTo(NO_DRAFT_ROUTE)
                    return 'missing'
                }
                const pathname = draft.draftType === 'snake'
                    ? '/(modals)/rookie-draft-room'
                    : '/(modals)/draft-room'
                if (!options.renderAuctionInline || draft.draftType === 'snake') router.push({ pathname, params: { draftId: draft.id } })
                return 'opened'
            } catch (error) {
                if (!ownsRequest()) return 'stale'
                pendingRef.current = null
                const message = getErrorMessage(error)
                setRequest(previous => ({ key: capturedKey, loading: false, error: message, draft: previous?.key === capturedKey ? previous.draft : null, checked: true }))
                if (options.notifyOnError) showAlert('Could not open draft room', message)
                return 'error'
            } finally {
                release()
                if (ownsRequest()) {
                    setRequest((current) => current?.key === capturedKey
                        ? { ...current, loading: false }
                        : current)
                }
                if (inFlightRef.current?.key === capturedKey && inFlightRef.current.epoch === readEpoch) inFlightRef.current = null
            }
        })()
        inFlightRef.current = { key: capturedKey, epoch: readEpoch, promise, release }
        return promise
    }, [leagueId, memberId, resourceKey, options.renderAuctionInline, options.notifyOnError, router, canRead, capture, isCurrent, cacheKey])

    useEffect(() => {
        if (pendingRef.current?.key !== resourceKey) { pendingRef.current = null; return }
        if (canRead() && inFlightRef.current?.epoch !== capture()) void openDraftRoom({ fallbackOnMissing: pendingRef.current.fallbackOnMissing })
    }, [resourceKey, epoch, canRead, openDraftRoom, capture])

    const ownsState = request?.key === resourceKey
    return {
        openDraftRoom,
        draft: ownsState ? request.draft : null,
        draftLoading: ownsState ? request.loading : false,
        draftError: ownsState ? request.error : null,
        draftChecked: Boolean(ownsState && (request.checked || !request.loading)),
    }
}
