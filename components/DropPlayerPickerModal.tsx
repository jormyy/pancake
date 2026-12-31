import sheetList from '@/components/ui/sheetList.module.css'
import styles from '@/components/rosterSheets.module.css'
import type { PickupDestination } from '@/lib/pickup'
import { readAssetLocks } from '@/lib/locked-assets'
import { PlayerRowContent } from '@/components/player/PlayerRowContent'
import { useMemo } from 'react'
import type { RosterPlayer } from '@/lib/roster'
import { groupRosterOptions, orderRosterOptions, rosterSlotLabel } from '@/lib/player-roster-options'


import { Button } from '@/components/ui/Button'
import { Sheet } from '@/components/ui/Sheet'
import { RosterHoldWarning } from '@/components/roster/RosterHoldWarning'
import type { RosterHoldConflict } from '@/lib/waivers'
import { rosterLocation } from '@/lib/roster-capacity'

type Props = {
    visible: boolean
    title: string
    roster: RosterPlayer[]
    dropping: string | null
    onDrop: (rp: RosterPlayer, destination?: PickupDestination) => void
    destinations?: (rp: RosterPlayer) => Record<PickupDestination, boolean>
    irMoveCandidates?: RosterPlayer[]
    onMoveToIR?: (rp: RosterPlayer) => void
    onAdd?: () => void
    onAddToTaxi?: () => void
    holdConflicts?: RosterHoldConflict[]
    onUndoHold?: (conflict: RosterHoldConflict) => void
    undoingHoldTradeId?: string | null
    holdNotice?: string | null
    onCancel: () => void
}

export function DropPlayerPickerModal({ visible, title, roster, dropping, onDrop, onCancel, irMoveCandidates = [], onMoveToIR, onAdd, onAddToTaxi, holdConflicts = [], onUndoHold, undoingHoldTradeId = null, holdNotice = null, destinations }: Props) {
    const dropGroups = useMemo(() => groupRosterOptions(orderRosterOptions(roster)), [roster])
    const irOptions = useMemo(() => orderRosterOptions(irMoveCandidates), [irMoveCandidates])
    const close = () => {
        if (dropping === null) onCancel()
    }
    return (
        <Sheet visible={visible} onClose={close} title={title}>
            <span className={styles.sub}>{onAdd ? 'Choose where to add this player.' : 'Roster full'}</span>
            <RosterHoldWarning conflicts={holdConflicts} onUndoAcceptance={onUndoHold} undoingTradeId={undoingHoldTradeId} notice={holdNotice} />
            {onAdd || onAddToTaxi ? <div className={sheetList.row}>
                {onAdd ? <Button title="Add" onClick={onAdd} disabled={dropping !== null || holdConflicts.length > 0} /> : null}
                {onAddToTaxi ? <Button title="Add to taxi" onClick={onAddToTaxi} disabled={dropping !== null || holdConflicts.length > 0} /> : null}
            </div> : null}
            {irMoveCandidates.length > 0 && onMoveToIR ? (
                <div className={sheetList.list}>
                    {irOptions.map(rp => (
                        <div key={rp.id} className={sheetList.row}>
                            <PlayerRowContent locks={readAssetLocks(rp)} name={rp.players.display_name} nbaId={rp.players.nba_id} team={rp.players.nba_team} positions={rp.players.eligible_positions ?? []}
                                birthdate={rp.players.birthdate} yearsExp={rp.players.years_exp} careerGames={rp.players.career_regular_season_games} injuryStatus={rp.players.injury_status} />
                            <Button title="Move to IR" size="sm" onClick={() => onMoveToIR(rp)}
                                disabled={dropping !== null} loading={dropping === rp.id}
                                aria-label={`Move ${rp.players.display_name} to IR and add player`} />
                        </div>
                    ))}
                </div>
            ) : null}
            {dropGroups.map(group => <div key={group.label} className={styles.group}>
                <span role="heading" aria-level={1} className={styles.groupLabel}>{group.label}</span>
                <div className={sheetList.list}>
                {group.players.map((rp) => {
                    const p = rp.players
                    const available = destinations?.(rp)
                    const locks = readAssetLocks(rp)

                    return (
                        <div key={rp.id} className={styles.dropRow}>
                            <PlayerRowContent locks={locks} name={p.display_name} nbaId={p.nba_id} team={p.nba_team}
                                positions={p.eligible_positions?.length ? p.eligible_positions : p.position ? [p.position] : []}
                                birthdate={p.birthdate} yearsExp={p.years_exp} careerGames={p.career_regular_season_games} injuryStatus={p.injury_status} metadata={<span className={styles.meta}>{rosterSlotLabel(rp)}</span>} />
                            <div className={styles.dropActions}>
                                <Button
                                    title="Drop"
                                    size="sm"
                                    variant="outline"
                                    onClick={() => onDrop(rp)}
                                    disabled={dropping !== null || available?.active === false}
                                    loading={dropping === rp.id}
                                    aria-label={`Drop ${p.display_name}`}
                                />
                                {rosterLocation(rp) === 'taxi' && available?.taxi ? <Button title="Replace in Taxi" size="sm" onClick={() => onDrop(rp, 'taxi')}
                                    disabled={dropping !== null} aria-label={`Drop ${p.display_name} and add to Taxi`} /> : null}
                                {rosterLocation(rp) === 'ir' && available?.ir ? <Button title="Replace in IR" size="sm" onClick={() => onDrop(rp, 'ir')}
                                    disabled={dropping !== null} aria-label={`Drop ${p.display_name} and add to IR`} /> : null}
                            </div>
                        </div>
                    )
                })}
                </div>
            </div>)}

        </Sheet>
    )
}
