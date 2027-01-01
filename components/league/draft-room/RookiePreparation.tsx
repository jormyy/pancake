import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useScope } from '@/hooks/use-scope'
import { useLeagueContext } from '@/contexts/league-context'
import { latestScreenContext, readScreenView, subscribeScreenContext } from '@/lib/cache/screen-cache'
import { useSessionOwner } from '@/hooks/use-session-generation'
import { subscribeLeagueVersion } from '@/lib/league-version'
import { isOnline, onLifecycle } from '@/lib/lifecycle'
import { useRouter } from '@/lib/navigation'
import type { RookieProspect } from '@/lib/rookieDraft'
import { ErrorBanner } from '@/components/ui/ErrorBanner'
import { Button } from '@/components/ui/Button'
import { useDraftActivity } from './useDraftActivity'
import { RookieAvailabilityNotice } from './RookieAvailabilityNotice'
import { completeProspects, filterProspects, useRookieShortlist, type RookieOwner } from './useRookieShortlist'
import { rookieClassNotice, RookieTargets, type ClassSummary, type RookieTab } from './RookieTargets'
import styles from '../draftPanel.module.css'

type Preparation = Omit<RookieOwner, 'accountId' | 'draftId'> & {
    seasonYear: number
    prospects: RookieProspect[]
    classStatus: ClassSummary
}
type Response = {
    preparation?: Preparation | null
    draft: { id: string; leagueId: string; leagueSeasonId: string; draftType: string; isMock: boolean; status: string } | null
}

export function RookiePreparationEntry() {
    const { current, currentLeague, membershipValidated } = useLeagueContext()
    const router = useRouter()
    const accountId = useSessionOwner()
    const leagueId = currentLeague?.id
    const seasonId = useSyncExternalStore(subscribeScreenContext, () => accountId && leagueId
        ? latestScreenContext(accountId, leagueId)?.seasonId : null)
    const key = JSON.stringify([accountId, current?.id, leagueId, seasonId])
    const [expanded, setExpanded] = useState<string | null>(null)
    if (!accountId || !leagueId || !current || !membershipValidated) return null
    return <div className={styles.preparationCard}>
        <button type="button" aria-label="Rookie shortlist" className={styles.shortlist} aria-expanded={expanded === key}
            onClick={() => setExpanded(expanded === key ? null : key)}>Rookie shortlist</button>
        {expanded === key && <RookiePreparation key={key} accountId={accountId} memberId={current.id} leagueId={leagueId}
            seasonId={seasonId ?? undefined} onJoin={draftId => router.push({ pathname: '/(modals)/rookie-draft-room', params: { draftId } })} />}
    </div>
}

export function RookiePreparation({ accountId, leagueId, memberId, seasonId, onJoin }: {
    accountId: string; leagueId: string; memberId: string; seasonId?: string; onJoin: (id: string) => void
}) {
    const activity = useDraftActivity(JSON.stringify([accountId, leagueId, memberId, seasonId]))
    const { epoch, canRead, blockActions, isCurrent, markReady, canAct, ready } = activity
    const [data, setData] = useState<Response | null>(null)
    const [failed, setFailed] = useState(false)
    const [query, setQuery] = useState('')
    const [tab, setTab] = useState<RookieTab>()
    const [attempt, retry] = useState(0)
    const scope = useScope(activity.identity, epoch)
    const pending = useRef<Promise<void> | null>(null)
    useEffect(() => {
        if (!canRead()) return
        let active = true
        const current = () => active && isCurrent(epoch)
        const ticket = scope.latest(current)
        const refresh = () => {
            if (!current()) return
            active = false
            blockActions()
            retry(value => value + 1)
        }
        const stop = subscribeLeagueVersion(leagueId, snapshot => {
            const topics = ['season', 'draft', 'roster', 'inventory', 'catchup', 'member']
            if (snapshot.changes.some(change => topics.includes(change.topic)
                || Array.isArray(change.scope?.topics) && change.scope.topics.some(topic => topics.includes(topic)))) refresh()
        })
        const stopRejoin = onLifecycle(['rejoin'], refresh)
        setFailed(false)
        const load = async () => {
            // The shared screen cache coalesces equal pending reads, including forced ones.
            if (pending.current) await pending.current
            if (!current()) return
            try {
                const result = await readScreenView<Response>({ screen: 'draft-room', accountId, leagueId, memberId, seasonId,
                    params: { mode: 'rookiePreparation', seasonId } }, { force: true })
                if (!current()) return
                const { draft, preparation } = result
                const valid = draft ? preparation === null && draft.id && draft.leagueId === leagueId && draft.isMock === false
                    && draft.draftType === 'snake' && draft.leagueSeasonId && (!seasonId || draft.leagueSeasonId === seasonId)
                    : preparation && preparation.leagueId === leagueId && preparation.memberId === memberId && preparation.seasonId
                        && (!seasonId || preparation.seasonId === seasonId) && preparation.classStatus
                        && completeProspects(preparation.prospects, preparation.classStatus.availableCount)
                ticket.commit(() => {
                    if (!valid) { setFailed(true); return }
                    setData(result)
                    markReady(epoch)
                })
            } catch {
                ticket.commit(() => setFailed(true))
            }
        }
        pending.current = load()
        return () => { active = false; stop(); stopRejoin() }
    }, [accountId, leagueId, memberId, seasonId, epoch, canRead, blockActions, isCurrent, markReady, attempt, scope])
    const prep = data?.preparation
    const list = useRookieShortlist(prep ? { accountId, memberId, leagueId, seasonId: prep.seasonId } : null,
        prep?.prospects ?? [], ready, canAct)
    const initial = useRef<RookieTab | null>(null)
    if (list && !initial.current) initial.current = list.ids.length ? 'shortlist' : 'prospects'
    const room = data?.draft
    const checking = !isOnline() ? 'Offline. Reconnect to check availability.' : 'Checking prospects…'
    return <>
        {!ready && (failed ? <ErrorBanner message="Rookie preparation unavailable. Retry." onRetry={() => retry(value => value + 1)} />
            : prep ? <RookieAvailabilityNotice preparing>
                <span className={styles.preparationText}>{checking}</span>
            </RookieAvailabilityNotice> : <span className={styles.meta} role="status">{checking}</span>)}
        {room && ready && <Button title={['completed', 'cancelled'].includes(room.status) ? 'View Rookie Draft Results' : 'Join Rookie Draft'}
            onClick={() => { if (canAct()) onJoin(room.id) }} />}
        {prep && list && <RookieTargets preparing list={list} tab={tab ?? initial.current ?? 'prospects'} onTab={setTab}
            query={query} onQuery={setQuery} prospects={filterProspects(prep.prospects, query)} notice={rookieClassNotice(prep.classStatus, null)} />}
    </>
}
