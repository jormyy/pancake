import sheetList from '@/components/ui/sheetList.module.css'
import styles from '@/components/rosterSheets.module.css'
import { PlayerRowContent } from '@/components/player/PlayerRowContent'
import { SectionBand } from '@/components/ui/SectionBand'
import { spacing } from '@/constants/tokens'
import { assetLockReason, readAssetLocks } from '@/lib/locked-assets'
import { LineupPlayer } from '@/lib/lineup'
import { isIREligible } from '@/lib/roster'


import { Button } from '@/components/ui/Button'
import { Sheet } from '@/components/ui/Sheet'

type ActivationOverflowPending = { rosterPlayerId: string; source: 'ir' | 'taxi'; slotType?: string | null } | null

/** React Native styles for the converted SectionBand and Button, which still take them. */
const SECTION_GAP = { marginTop: spacing.md }
const CANCEL = { marginTop: spacing.md }

export function ActivationOverflowModal({
    pending,
    myLineup,
    saving,
    irSlots,
    rosterSize,
    reserveName,
    allowIR = true,
    onDrop,
    onMoveToIR,
    onCancel,
}: {
    pending: ActivationOverflowPending
    myLineup: { starters: { player?: LineupPlayer | null }[]; bench: LineupPlayer[]; ir: LineupPlayer[]; taxi: LineupPlayer[] } | null
    saving: boolean
    irSlots?: number
    rosterSize?: number
    reserveName?: string
    allowIR?: boolean
    onDrop: (rosterPlayerId: string) => void
    onMoveToIR: (rosterPlayerId: string) => void
    onCancel: () => void
}) {
    const visible = pending !== null
    if (!visible || !myLineup) return null

    const activePlayers = [
        ...myLineup.starters.filter((s): s is { player: LineupPlayer } => !!s.player).map((s) => s.player),
        ...myLineup.bench,
    ]
    const canMoveToIR = allowIR
        && (rosterSize === undefined || activePlayers.length <= rosterSize)
        && (irSlots === undefined || myLineup.ir.length - (pending.source === 'ir' ? 1 : 0) < irSlots)
    const swapCandidates = canMoveToIR ? activePlayers.filter((p) => isIREligible(p.injuryStatus)) : []
    const isIRActivation = pending.source === 'ir'
    const subtitle = swapCandidates.length > 0
        ? (isIRActivation
            ? (reserveName
                ? `Swap ${reserveName} with an injured player, or drop a player to make room.`
                : 'Swap with an injured player, or drop a player to make room.')
            : (reserveName
                ? `Move an injured player to IR or drop a player to activate ${reserveName}.`
                : 'Move an injured player to IR or drop a player to make room.'))
        : (reserveName
            ? `Drop a player to activate ${reserveName}.`
            : 'Drop a player to make room.')

    return (
        <Sheet visible onClose={onCancel} title="Active roster full">
            <span className={styles.sub}>{subtitle}</span>
            {swapCandidates.length > 0 ? (
                <>
                    <SectionBand
                        label={isIRActivation ? 'Swap with an injured player' : 'Move an injured player to IR'}
                        tone="starters"
                    />
                    <div className={sheetList.list}>
                        {swapCandidates.map((p) => {
                            const locks = readAssetLocks(p)
                            const rowDisabled = saving || locks.length > 0
                            return (
                                <div key={`swap-${p.rosterPlayerId}`} className={sheetList.row}>
                                    <PlayerRowContent
                                        locks={locks}
                                        name={p.displayName}
                                        nbaId={p.nbaId}
                                        team={p.nbaTeam}
                                        positions={p.eligiblePositions}
                                        playerId={p.playerId}
                                        yearsExp={p.yearsExp}
                                        careerGames={p.careerGames}
                                        injuryStatus={p.injuryStatus}
                                    />
                                    <div className={styles.actions}>
                                        <Button
                                            title={isIRActivation ? 'Swap to IR' : 'Move to IR'}
                                            size="sm"
                                            variant="outline"
                                            onPress={() => onMoveToIR(p.rosterPlayerId)}
                                            disabled={rowDisabled}
                                            accessibilityLabel={`Move ${p.displayName} to IR`}
                                            accessibilityHint={assetLockReason(locks)}
                                        />
                                    </div>
                                </div>
                            )
                        })}
                    </div>
                    <SectionBand label="Or drop a player" style={SECTION_GAP} />
                </>
            ) : null}
            <div className={sheetList.list}>
                {activePlayers.map((p) => {
                    const locks = readAssetLocks(p)
                    const rowDisabled = saving || locks.length > 0
                    return (
                        <div key={p.rosterPlayerId} className={sheetList.row}>
                            <PlayerRowContent
                                locks={locks}
                                name={p.displayName}
                                nbaId={p.nbaId}
                                team={p.nbaTeam}
                                positions={p.eligiblePositions}
                                playerId={p.playerId}
                                yearsExp={p.yearsExp}
                                careerGames={p.careerGames}
                                injuryStatus={p.injuryStatus}
                            />
                            <div className={styles.actions}>
                                <Button
                                    title="Drop"
                                    size="sm"
                                    variant="outline"
                                    onPress={() => onDrop(p.rosterPlayerId)}
                                    disabled={rowDisabled}
                                    accessibilityLabel={`Drop ${p.displayName}`}
                                    accessibilityHint={assetLockReason(locks)}
                                />
                            </div>
                        </div>
                    )
                })}
            </div>
            <Button title="Cancel" variant="ghost" onPress={onCancel} disabled={saving} fullWidth style={CANCEL} />
        </Sheet>
    )
}
