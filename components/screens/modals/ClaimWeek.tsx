import { useEffect, useId, useMemo, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import MaterialIcons from '@/components/ui/MaterialIcons'
import { colors, controlSize } from '@/constants/tokens'
import { loadClaimWeek, serverTime } from '@/lib/claim-week/load'
import type { ClaimScope, Preview } from '@/lib/claim-week/preview'
import type { WeekComparison } from '@/lib/claim-week/lineup'
import { dateFormatter } from '@/lib/date-format'
import { useScope } from '@/hooks/use-scope'
import { subscribeLeagueVersion } from '@/lib/league-version'
import { listenForMemberClaimsChanges } from '@/lib/claim-updates'
import { onLifecycle } from '@/lib/lifecycle'
import styles from './ClaimWeek.module.css'

type Props = ClaimScope & {
    ready: boolean
    epoch: number
    bid: string
    returnTarget: RefObject<HTMLDivElement | null>
}
const positions: Record<string, string> = { PG: 'point guard', SG: 'shooting guard', SF: 'small forward', PF: 'power forward', C: 'center', G: 'guard', F: 'forward', UTIL: 'utility', BE: 'bench' }

function dateText(date: string, spoken = false) {
    const style = spoken ? 'long' : 'short'
    return dateFormatter('en-US', { timeZone: 'UTC', weekday: style, month: style, day: 'numeric' }).format(new Date(`${date}T12:00:00Z`))
}

function gameText({ result }: WeekComparison['games'][number], spoken = false) {
    if (typeof result === 'string') return result
    const slot = (name: string) => spoken ? positions[name] : name
    const label = result.replaces ? `Replaces ${result.replaces} at ${slot(result.slot)}` : `Open at ${slot(result.slot)}`
    return [label, ...result.moves.map(move => `Move ${move.name} from ${slot(move.from)} to ${slot(move.to)}`)].join('. ')
}

function lossText({ date, slot, pin }: WeekComparison['losses'][number], spoken = false) {
    const preference = pin === 'start' ? 'pinned' : pin === 'bench' ? 'Bench fallback' : 'Auto'
    return `${dateText(date, spoken)} at ${spoken ? positions[slot] : slot} (${preference})`
}

function details(preview: Preview, bid: string) {
    const { comparison, drop, injury, balance } = preview
    if (balance != null && Number(bid) > balance) return { summary: 'Bid exceeds available FAAB' }
    if (!comparison) return { summary: preview.summary, message: preview.message }
    const { games, losses, fits, uncertain } = comparison
    const summary = uncertain ? 'Unconfirmed' : games.length ? `${fits} of ${games.length} ${games.length === 1 ? 'game fits' : 'games fit'}` : 'No games left'
    const risk = !drop ? null : uncertain ? `Starts at risk for ${drop}: unconfirmed`
        : `${losses.length || 'No'} ${losses.length === 1 ? 'start' : 'starts'} at risk for ${drop}`
    const message = [injury && `Injury status: ${injury}.`, 'If you win, these are openings, not guaranteed starts.'].filter(Boolean).join(' ')
    return { summary, risk, games, losses, message }
}

export function ClaimWeek({ accountId, leagueId, memberId, seasonId, playerId, claimId, destination, dropId, bid, ready, epoch, returnTarget }: Props) {
    const [expanded, setExpanded] = useState(false)
    const [revision, setRevision] = useState(0)
    const [away, setAway] = useState(false)
    const button = useRef<HTMLButtonElement>(null)
    const id = useId()
    const request = useMemo(() => ({ accountId, leagueId, memberId, seasonId, playerId, claimId, destination, dropId, epoch, ready, expanded }),
        [accountId, leagueId, memberId, seasonId, playerId, claimId, destination, dropId, epoch, ready, expanded])
    const scope = useScope(request, revision)
    const [reply, setReply] = useState<{ request: typeof request; preview: Preview | null } | null>(null)
    useEffect(() => {
        if (!expanded || !button.current || typeof IntersectionObserver === 'undefined') return
        const observer = new IntersectionObserver(([entry]) => setAway(!entry.isIntersecting))
        observer.observe(button.current)
        return () => observer.disconnect()
    }, [expanded])
    useEffect(() => {
        if (!request.expanded || !request.ready) return
        const ticket = scope.latest()
        let timer: ReturnType<typeof setTimeout>
        const refresh = () => ticket.commit(() => { scope.supersede(); setRevision(n => n + 1) })
        const stopChanges = subscribeLeagueVersion(request.leagueId, refresh)
        const stopClaims = listenForMemberClaimsChanges(request.memberId, refresh)
        // Returning to the page fires both focus and visible; the read already out answers the second.
        let reading = true
        const stopFocus = onLifecycle(['focus', 'rejoin', 'visible'], event => { if (event === 'rejoin' || !reading) refresh() })
        void loadClaimWeek(request, ticket.live).finally(() => { reading = false }).then(preview => ticket.commit(() => {
            const remaining = preview.refreshAt - serverTime()
            if (remaining <= 0) return refresh()
            timer = setTimeout(refresh, remaining)
            setReply({ request, preview })
        })).catch(() => ticket.commit(() => setReply({ request, preview: null })))
        return () => { scope.supersede(); clearTimeout(timer); stopChanges(); stopClaims(); stopFocus() }
    }, [request, scope])
    // A focus notification changes the read, not the claim. Never carry an expired game day or different terms.
    const current = reply?.request === request ? reply.preview : undefined
    const preview = !ready ? null : current && current.refreshAt <= serverTime() ? undefined : current
    const result = preview && details(preview, bid)
    const summary = result?.summary ?? (preview === undefined ? 'Checking…' : 'Unconfirmed')
    const announcement = result && [summary, result.risk, ...result.losses?.map(loss => lossText(loss, true)) ?? [],
        ...result.games?.filter(game => typeof game.result !== 'string' && game.result.replaces)
            .map(game => `${dateText(game.date, true)}. ${gameText(game, true)}`) ?? []].filter(Boolean).join('. ')
    function returnToPreview() {
        setAway(false)
        button.current?.focus({ preventScroll: true })
        button.current?.scrollIntoView({ block: 'start' })
    }
    return <div className={styles.week}>
        <button ref={button} type="button" aria-expanded={expanded} aria-controls={id} className={styles.toggle}
            onClick={() => { setAway(false); setExpanded(value => !value) }}>
            <span className={styles.heading}>This week</span>
            <span className={styles.outcome}>
                {expanded && <span className={styles.summary}>{summary}</span>}
                <MaterialIcons name={expanded ? 'expand-less' : 'expand-more'} size={controlSize.icon.md} color={colors.primaryDark} aria-hidden />
            </span>
        </button>
        <div id={id} hidden={!expanded}>
            {expanded && <div className={styles.results}>
                {result?.games?.map(game => <div className={styles.day} key={game.date}>
                    <span className={styles.spoken}>{dateText(game.date, true)}. {gameText(game, true)}</span>
                    <span aria-hidden="true">{dateText(game.date)}</span>
                    <span aria-hidden="true" className={typeof game.result === 'string' ? styles.reason : styles.fit}>{gameText(game)}</span>
                </div>)}
                {result?.risk && <div className={styles.risk}>
                    <span className={result.losses?.length ? styles.cost : styles.reason}>{result.risk}</span>
                    {result.losses?.map(loss => <div key={loss.date}>
                        <span className={styles.spoken}>{lossText(loss, true)}</span>
                        <span aria-hidden="true">{lossText(loss)}</span>
                    </div>)}
                </div>}
                {result?.message && <span className={styles.note}>{result.message}</span>}
                {preview === null && <button type="button" className={styles.link} onClick={() => { button.current?.focus(); setReply(null); setRevision(n => n + 1) }}>Retry preview</button>}
            </div>}
        </div>
        <span role="status" aria-atomic="true" className={styles.spoken}>{expanded ? announcement ?? summary : ''}</span>
        {expanded && away && returnTarget.current && createPortal(
            <button type="button" className={styles.link} onClick={returnToPreview}>Back to This week</button>, returnTarget.current)}
    </div>
}
