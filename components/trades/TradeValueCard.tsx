import MaterialIcons from '@/components/ui/MaterialIcons'
import type { DynastyTradeAnalysis } from '@/core/src/dynasty/decisionEngine'
import { Card } from '@/components/ui/Card'
import { SectionBand } from '@/components/ui/SectionBand'
import { formatTradeValue, tradeComparison } from '@/lib/trade-estimates'
import type { RosterPlayer } from '@/lib/roster'
import type { RoutedTradeItem, TradeRosterPlan, TradeRosterPreview } from '@/lib/trades'
import { colors, controlSize, spacing } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import styles from './TradeValueCard.module.css'

type TeamValue = { memberId: string; total: number; net: number }

type Proposal = {
    plan: TradeRosterPlan | null
    roster: RosterPlayer[]
    incoming: RoutedTradeItem[]
    preview?: TradeRosterPreview
    checking?: boolean
}

function possessive(name: string) {
    return name.endsWith('s') ? `${name}’` : `${name}’s`
}

function estimateHeading(leader: TeamValue | undefined, myMemberId: string, participantName: (id: string) => string, proposal: boolean) {
    const margin = leader && Math.round(Math.abs(leader.net))
    if (!leader || !margin) return <span className={styles.verdict}>{proposal ? 'About even' : 'Even trade'}</span>
    const mine = leader.memberId === myMemberId
    if (!proposal) return <span className={styles.verdict}>{mine ? `You win by ${margin}` : `${participantName(leader.memberId)} wins by ${margin}`}</span>
    return <div className={styles.headline}>
        <span className={styles.label}>{mine ? 'Your' : possessive(participantName(leader.memberId))} estimated net</span>
        <span className={styles.margin}>{leader.net < 0 ? '−' : '+'}{margin}</span>
    </div>
}

function cutAdjustment(analysis: DynastyTradeAnalysis, myMemberId: string, participantName: (id: string) => string) {
    const cuts = analysis.teams.filter(team => team.rosterSlotEffect < 0)
    if (!cuts.length) return null
    const amounts = cuts.map(team => {
        const total = team.memberId === myMemberId ? 'Your' : possessive(participantName(team.memberId))
        const amount = formatTradeValue(-team.rosterSlotEffect)
        return `${total} total includes ${amount === '0' ? 'a deduction under 0.01' : `−${amount}`} for possible cuts.`
    })
    return <span className={styles.note}>{amounts.join(' ')} Your plan doesn’t change the estimate.</span>
}

const locations = { active: 'Regular', ir: 'IR', taxi: 'Taxi' }
const spaceRules = new Set(['roster_size', 'active_slots', 'ir_limit', 'taxi_limit', 'reserved_capacity'])

function completionPlan({ plan, roster, incoming, preview }: Proposal, memberId: string, pinned: boolean) {
    if (!plan) return []
    // The check can suggest players or return other managers’ plans. Only the editor owns selections.
    const own = preview?.memberId === memberId ? preview : undefined
    const choices: string[] = []
    let pending = false
    const add = (id: string, name: string | undefined, destination: keyof typeof locations | 'drop') => {
        const unavailable = own?.unavailableMoves?.[id] ||
            ((destination === 'ir' || destination === 'taxi') && own?.unavailableDestinations?.[id]?.[destination])
        // A reservation blocks a known choice. A missing or offered player is no longer a choice.
        if (!unavailable && own?.reasons?.some(reason => reason.rule === 'planned_move' && reason.playerId === id)) return
        if (!name?.trim()) { pending = true; return }
        const action = destination === 'drop' ? `Drop ${name}` : `Move ${name} to ${locations[destination]}`
        choices.push(unavailable ? `${action} (unavailable)` : action)
    }
    const names = new Map(roster.map(row => [row.players.id, row.players.display_name]))
    // Keep the latest drop in view even when the pinned list needs to scroll.
    const drops = pinned ? [...plan.dropPlayerIds].reverse() : plan.dropPlayerIds
    for (const id of drops) add(id, names.get(id), 'drop')
    for (const move of plan.rosterMoves ?? []) add(move.playerId, names.get(move.playerId), move.destination)
    for (const id of new Set([...plan.irPlayerIds, ...plan.taxiPlayerIds])) {
        const player = incoming.find(item => item.kind === 'player' && item.playerId === id && item.toMemberId === memberId)
        if (player?.kind !== 'player') { pending = true; continue }
        if (player.fromTaxi) continue
        const ir = plan.irPlayerIds.includes(id)
        if (ir && plan.taxiPlayerIds.includes(id)) { pending = true; continue }
        add(id, player.playerName, ir ? 'ir' : 'taxi')
    }
    if (pending) choices.push('Pending')
    if (choices.length) return choices
    if (!own || own.reasons?.some(reason => reason.rule === 'destination_slot')) return ['Pending']
    if (own.reasons?.some(reason => spaceRules.has(reason.rule))) return ['No move chosen yet']
    return []
}

export function ProposalPlan({ proposal, myMemberId, pinned = false }: { proposal: Proposal; myMemberId: string; pinned?: boolean }) {
    const moves = completionPlan(proposal, myMemberId, pinned)
    const layout = pinned ? styles.pinnedPlan : styles.plan
    return <div aria-live="polite" aria-atomic="true" aria-busy={proposal.checking && moves[0] === 'Pending'}
        className={moves.length ? layout : undefined}>
        {moves.length > 0 && <>
            <span className={styles.note}>Your plan at completion</span>
            <div className={styles.moves}>
                {moves.map((move, index) => <span key={index} className={styles.label}>{move}</span>)}
            </div>
        </>}
    </div>
}

export function TradeValueCard({
    analysis,
    proposal,
    offline = false,
    loading,
    updating = false,
    error,
    empty,
    myMemberId,
    participantIds,
    participantName,
    detailsOpen = false,
    onToggleDetails,
    onRetry,
}: {
    analysis: DynastyTradeAnalysis | null
    proposal?: Proposal
    offline?: boolean
    loading: boolean
    updating?: boolean
    error?: string | null
    empty: boolean
    myMemberId: string
    participantIds: string[]
    participantName: (memberId: string) => string
    detailsOpen?: boolean
    onToggleDetails?: () => void
    onRetry?: () => void
}) {
    const shown = !empty && !offline && !loading && analysis && analysis.teams.length > 0 ? analysis : null
    const name = (memberId: string) => memberId === myMemberId ? 'You' : participantName(memberId)
    const comparison = shown && tradeComparison(shown.teams)
    const teams = comparison?.totals ?? []
    const leader = teams.find(team => team.memberId === comparison?.winnerMemberId)
    const ordered = [
        ...participantIds.flatMap((memberId) => teams.filter((team) => team.memberId === memberId)),
        ...teams.filter((team) => !participantIds.includes(team.memberId)),
    ]
    const detailsButton = shown && onToggleDetails ? (
        <button
            type="button"
            className={styles.detailsButton}
            onClick={onToggleDetails}
            aria-label={detailsOpen ? 'Hide trade value details' : 'Show trade value details'}
            aria-expanded={detailsOpen}
            data-testid="trade-value-details"
            id="trade-value-details"
        >
            <span className={styles.detailsText}>Details</span>
            <MaterialIcons name={detailsOpen ? 'expand-less' : 'expand-more'} size={controlSize.icon.sm} color={colors.primaryDark} />
        </button>
    ) : null

    return (
        <Card padding="none" elevated="none" style={{ overflow: 'hidden' }}>
            <SectionBand label="Trade value" detail={detailsButton} style={detailsButton ? { paddingTop: spacing.none, paddingBottom: spacing.none } : undefined} />
            <div className={styles.body} data-testid="trade-value">
                <div className={cx(styles.estimate, proposal && styles.proposal)} aria-live="polite" aria-busy={updating}>
                    {shown ? (
                        <>
                            {updating ? <span className={styles.verdict}>Updating values…</span>
                                : estimateHeading(leader, myMemberId, participantName, Boolean(proposal))}
                            {ordered.length === 2 ? (
                                <TwoTeamBar left={ordered[0]} right={ordered[1]} leftName={name(ordered[0].memberId)} rightName={name(ordered[1].memberId)} />
                            ) : (
                                <div className={styles.teamList}>
                                    {ordered.map((team) => <TeamNetRow key={team.memberId} team={team} label={name(team.memberId)}
                                        scale={Math.max(1, ...ordered.map((entry) => Math.abs(entry.net)))} />)}
                                </div>
                            )}
                            {proposal && !updating && cutAdjustment(shown, myMemberId, participantName)}
                        </>
                    ) : offline && !empty ? (
                        <div className={styles.placeholderRow}>
                            <span className={styles.placeholder}>Estimate unavailable offline. Reconnect to refresh.</span>
                        </div>
                    ) : error && !empty ? (
                        <button type="button" className={cx(styles.placeholderRow, styles.retry)} onClick={onRetry} disabled={!onRetry}
                            aria-label="Could not value this trade. Tap to retry.">
                            <span className={cx(styles.placeholder, styles.twoLines)}>Could not value this trade. Tap to retry.</span>
                        </button>
                    ) : (
                        <div className={styles.placeholderRow}>
                            <span className={cx(styles.placeholder, styles.oneLine)}>
                                {empty ? 'Add players or picks to see the value.' : 'Updating values…'}
                            </span>
                            <div className={styles.bar}><div className={styles.barEmpty} /></div>
                        </div>
                    )}
                </div>
                {proposal && !empty && <ProposalPlan proposal={proposal} myMemberId={myMemberId} />}
            </div>
        </Card>
    )
}

function TwoTeamBar({ left, right, leftName, rightName }: { left: TeamValue; right: TeamValue; leftName: string; rightName: string }) {
    const leftValue = Math.max(0, left.total)
    const rightValue = Math.max(0, right.total)
    const even = leftValue + rightValue === 0
    return (
        <div className={styles.twoTeam} aria-label={`${leftName} get ${Math.round(left.total)}. ${rightName} get ${Math.round(right.total)}.`}>
            <div className={styles.bar}>
                <div className={styles.barLeft} style={{ flex: even ? 1 : leftValue }} />
                <div className={styles.barRight} style={{ flex: even ? 1 : rightValue }} />
            </div>
            <div className={styles.sides}>
                <span className={cx(styles.sideName, styles.sideLeft)}>{leftName} {Math.round(left.total)}</span>
                <span className={cx(styles.sideName, styles.sideRight)}>{rightName} {Math.round(right.total)}</span>
            </div>
        </div>
    )
}

function TeamNetRow({ team, label, scale }: { team: TeamValue; label: string; scale: number }) {
    const net = Math.round(team.net)
    const share = Math.abs(team.net) / scale
    return (
        <div className={styles.teamRow}>
            <div className={styles.teamLine}>
                <span className={styles.teamName}>{label}</span>
                <span className={cx(styles.teamNet, net < 0 && styles.negative)}>{net > 0 ? `+${net}` : `${net}`}</span>
            </div>
            <div className={styles.bar}>
                <div className={net < 0 ? styles.barNegative : styles.barLeft} style={{ flex: share }} />
                <div className={styles.barSpace} style={{ flex: 1 - share }} />
            </div>
        </div>
    )
}
