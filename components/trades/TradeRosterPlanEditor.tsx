import { useEffect, useLayoutEffect, useRef } from 'react'
import { useTradePlayerNavigation } from '@/components/trades/TradePlayerLink'
import { LockedAssetNotice } from '@/components/roster/LockedAssetNotice'
import { readAssetLocks } from '@/lib/locked-assets'
import { orderTradeAssets } from '@/lib/trade-assets'
import { isIREligible, isTaxiEligible } from '@pancake/core'
import { RosterPlayerRow, RosterSectionBand } from '@/components/roster/RosterItems'
import type { RosterPlayer } from '@/lib/roster'
import type { TradeItem, TradeRosterPlan, TradeRosterPreview } from '@/lib/trades'
import { cx } from '@/lib/cx'
import { rosterLocation } from '@/lib/roster-capacity'
import styles from './TradeRosterPlanEditor.module.css'

type Destination = 'active' | 'ir' | 'taxi' | 'drop'
type PendingFocus = {
    playerId: string
    destination: Destination
    applied: boolean
    sawDisabled: boolean
    startPreview: TradeRosterPreview | undefined
}

export function TradeRosterPlanEditor({ incoming, roster, value, onChange, preview, disabled = false, allowIR = true, allowTaxi = true, unavailableMoves = {}, unavailableDestinations = {}, avgMap, avgStatsMap }: {
    incoming: TradeItem[]
    avgMap?: ReadonlyMap<string, number>
    avgStatsMap?: ReadonlyMap<string, { avg_minutes_played: number | null }>
    roster: RosterPlayer[]
    value: TradeRosterPlan
    onChange: (value: TradeRosterPlan) => void
    preview?: TradeRosterPreview
    disabled?: boolean
    allowIR?: boolean
    allowTaxi?: boolean
    unavailableMoves?: Record<string, string>
    unavailableDestinations?: Record<string, Partial<Record<'ir' | 'taxi', string>>>
}) {
    const openPlayer = useTradePlayerNavigation()
    const choiceRefs = useRef(new Map<string, HTMLButtonElement>())
    const pendingFocus = useRef<PendingFocus | null>(null)
    useEffect(() => {
        if (typeof document === 'undefined') return
        const clearIfOther = (target: EventTarget | null) => {
            const pending = pendingFocus.current
            if (!pending) return
            const expected = choiceRefs.current.get(`${pending.playerId}:${pending.destination}`)
            if (target instanceof Node && target !== expected && !expected?.contains(target)) pendingFocus.current = null
        }
        const onFocusIn = (event: FocusEvent) => clearIfOther(event.target)
        const onPointerDown = (event: PointerEvent) => clearIfOther(event.target)
        document.addEventListener('focusin', onFocusIn, true)
        document.addEventListener('pointerdown', onPointerDown, true)
        return () => {
            document.removeEventListener('focusin', onFocusIn, true)
            document.removeEventListener('pointerdown', onPointerDown, true)
        }
    }, [])
    const rows = [
        ...roster.map(row => ({ id: row.players.id, name: row.players.display_name, injury: row.players.injury_status,
            player: { name: row.players.display_name, playerId: row.players.id, nbaId: row.players.nba_id, team: row.players.nba_team, positions: row.players.eligible_positions, birthdate: row.players.birthdate, yearsExp: row.players.years_exp, careerGames: row.players.career_regular_season_games, injuryStatus: row.players.injury_status },
            current: rosterLocation(row), incoming: false, fixedTaxi: false })),
        ...orderTradeAssets(incoming).flatMap(item => item.kind === 'player' ? [{ id: item.playerId, name: item.playerName, injury: item.injuryStatus,
            player: { name: item.playerName, playerId: item.playerId, nbaId: item.nbaId, team: item.nbaTeam, positions: item.eligiblePositions ?? (item.position ? [item.position] : []), yearsExp: item.yearsExp, careerGames: item.careerGames, injuryStatus: item.injuryStatus },
            current: 'active' as const, incoming: true, fixedTaxi: Boolean(item.fromTaxi) }] : []),
    ]
    const change = (row: typeof rows[number], destination: 'active' | 'ir' | 'taxi' | 'drop') => {
        if (row.incoming) {
            onChange({ ...value,
                irPlayerIds: [...value.irPlayerIds.filter(id => id !== row.id), ...(destination === 'ir' ? [row.id] : [])],
                taxiPlayerIds: [...value.taxiPlayerIds.filter(id => id !== row.id), ...(destination === 'taxi' ? [row.id] : [])],
            })
        } else {
            onChange({ ...value,
                dropPlayerIds: [...value.dropPlayerIds.filter(id => id !== row.id), ...(destination === 'drop' ? [row.id] : [])],
                rosterMoves: [...(value.rosterMoves ?? []).filter(move => move.playerId !== row.id),
                    ...(destination !== row.current && destination !== 'drop' ? [{ playerId: row.id, destination }] : [])],
            })
        }
    }
    const selectedFor = (row: typeof rows[number]) => row.fixedTaxi ? 'taxi' : value.dropPlayerIds.includes(row.id) ? 'drop'
        : row.incoming ? value.irPlayerIds.includes(row.id) ? 'ir' : value.taxiPlayerIds.includes(row.id) ? 'taxi' : 'active'
            : value.rosterMoves?.find(move => move.playerId === row.id)?.destination ?? row.current
    // Re-focuses the moved radio button across section remounts and any legality-check disable cycle.
    useLayoutEffect(() => {
        const pending = pendingFocus.current
        if (!pending || typeof document === 'undefined') return
        const targetRow = rows.find(row => row.id === pending.playerId)
        if (!targetRow || selectedFor(targetRow) !== pending.destination) {
            if (pending.applied) pendingFocus.current = null
            return
        }
        pending.applied = true
        const target = choiceRefs.current.get(`${pending.playerId}:${pending.destination}`)
        if (!target) return
        if (target.disabled) {
            pending.sawDisabled = true
            return
        }
        const active = document.activeElement
        let frame: number | undefined
        if (!active || active === document.body || active === document.documentElement) {
            target.focus()
            target.scrollIntoView?.({ block: 'nearest' })
            if (typeof requestAnimationFrame === 'function') {
                frame = requestAnimationFrame(() => {
                    if (document.activeElement === target) target.scrollIntoView?.({ block: 'nearest' })
                })
            }
        }
        if (pending.sawDisabled || (preview && preview !== pending.startPreview)) pendingFocus.current = null
        return () => { if (frame !== undefined && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame) }
    })
    return <div className={styles.root}>
        {(['active', 'ir', 'taxi', 'drop'] as const).filter(section => rows.some(row => selectedFor(row) === section)).map(section => <div key={section} className={styles.section}>
            <RosterSectionBand label={section === 'active' ? 'Regular' : section === 'ir' ? 'IR' : section === 'taxi' ? 'Taxi' : 'Planned drops'} />
        {rows.map(row => {
            const selected = selectedFor(row)
            if (selected !== section) return null
            const locks = readAssetLocks(roster.find(item => item.players.id === row.id))
            const item: RosterPlayer = {
                id: row.id, acquired_via: 'trade', is_on_ir: selected === 'ir', is_on_taxi: selected === 'taxi',
                players: { id: row.id, display_name: row.name, nba_team: row.player.team ?? null,
                    nba_id: row.player.nbaId ?? null, position: row.player.positions?.[0] ?? null,
                    eligible_positions: row.player.positions ?? [], injury_status: row.injury ?? null,
                    years_exp: row.player.yearsExp ?? null, nba_draft_number: null,
                    birthdate: 'birthdate' in row.player ? row.player.birthdate : null, career_regular_season_games: row.player.careerGames },
            }
            const incomingStats = incoming.find(item => item.kind === 'player' && item.playerId === row.id)
            return <RosterPlayerRow key={row.id} item={item} stackedActions onClick={() => openPlayer(row.player)}
                avgFpts={avgMap?.get(row.id) ?? (incomingStats?.kind === 'player' ? incomingStats.avgFantasyPoints ?? undefined : undefined)}
                avgMinutes={avgStatsMap?.get(row.id)?.avg_minutes_played ?? (incomingStats?.kind === 'player' ? incomingStats.avgMinutesPlayed : undefined)}
                metadata={row.incoming ? <span className={styles.incoming}>Incoming</span> : undefined}
                actions={<div className={styles.planActions}><LockedAssetNotice locks={locks} /><div className={styles.choices} role="radiogroup" aria-label={`${row.name} roster slot`}>
                    {(['active', 'ir', 'taxi', 'drop'] as const).flatMap(destination => {
                        const unavailable = disabled || row.fixedTaxi && destination !== 'taxi' || row.incoming && destination === 'drop' || Boolean(unavailableMoves[row.id]) ||
                            destination === 'ir' && (!allowIR || !isIREligible(row.injury ?? null) || Boolean(unavailableDestinations[row.id]?.ir)) ||
                            destination === 'taxi' && (!row.incoming || !allowTaxi || !isTaxiEligible(row.player.yearsExp ?? null, row.player.careerGames ?? null) || Boolean(unavailableDestinations[row.id]?.taxi))
                        const checked = destination === selected
                        const label = destination === 'drop' ? `Drop ${row.name} at completion` : `${row.name}: ${destination}`
                        return [<button type="button" key={destination} role="radio" aria-checked={checked}
                            ref={node => {
                                const key = `${row.id}:${destination}`
                                if (node) choiceRefs.current.set(key, node)
                                else {
                                    const current = choiceRefs.current.get(key)
                                    if (current && !current.isConnected) choiceRefs.current.delete(key)
                                }
                            }}
                            aria-label={label} disabled={unavailable}
                            className={cx(styles.choice, checked && styles.selected, unavailable && styles.unavailable)}
                            onClick={event => {
                                if (unavailable || checked) return
                                // Only keyboard activation (detail === 0) relocates focus and scrolls the moved control into view.
                                pendingFocus.current = event.detail === 0
                                    ? { playerId: row.id, destination, applied: false, sawDisabled: false, startPreview: preview }
                                    : null
                                change(row, destination)
                            }}>
                            <span className={cx(styles.choiceText, destination === 'drop' && checked && styles.dropChecked)}>
                                {destination === 'active' ? 'Regular' : destination === 'ir' ? 'IR' : destination === 'taxi' ? 'Taxi' : 'Drop'}
                            </span>
                        </button>]
                    })}
                </div></div>} />
        })}</div>)}
    </div>
}
