import sheetList from '@/components/ui/sheetList.module.css'
import styles from '@/components/rosterSheets.module.css'
import { PlayerRowContent } from '@/components/player/PlayerRowContent'
import { SectionBand } from '@/components/ui/SectionBand'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { isIREligible } from '@pancake/core'
import { readAssetLocks } from '@/lib/locked-assets'
import type { RosterPlayer } from '@/lib/roster'
import { orderRosterOptions } from '@/lib/player-roster-options'
import { rosterLocation } from '@/lib/roster-capacity'
import { spacing } from '@/constants/tokens'

import { Button } from '@/components/ui/Button'
import { Sheet } from '@/components/ui/Sheet'

type Props = {
    visible: boolean
    ineligibleIR: RosterPlayer[]
    activeRoster: RosterPlayer[]
    rosterSize?: number
    pendingPlayerName: string
    irAvailable?: boolean
    allowIR?: boolean
    irOverLimit?: boolean
    serverMessage?: string | null
    onRefresh?: () => void
    onActivate: (player: RosterPlayer) => Promise<void>
    onDropAndActivate: (dropPlayer: RosterPlayer, activatePlayer: RosterPlayer) => Promise<void>
    onSwapWithInjured?: (healthyIrPlayer: RosterPlayer, injuredPlayer: RosterPlayer) => Promise<void>
    onDrop?: (player: RosterPlayer) => Promise<void>
    onMoveToIR?: (player: RosterPlayer) => Promise<void>
    onCancel: () => void
}

function PlayerLine({ player, message, action }: { player: RosterPlayer; message?: string; action: ReactNode }) {
    const p = player.players
    return <div className={sheetList.rowTight}>
        <PlayerRowContent locks={readAssetLocks(player)} name={p.display_name} nbaId={p.nba_id} team={p.nba_team}
            positions={p.eligible_positions?.length ? p.eligible_positions : p.position ? [p.position] : []}
            birthdate={p.birthdate} yearsExp={p.years_exp} careerGames={p.career_regular_season_games} injuryStatus={p.injury_status} stats={message} />
        <div className={styles.actionsWrap}>{action}</div>
    </div>
}

/** React Native styles for the converted SectionBand, which still takes them. */
const SECTION_GAP = { marginTop: spacing.md }

export function IRResolutionModal({ visible, ineligibleIR, activeRoster, rosterSize, pendingPlayerName, irAvailable = false, allowIR = true, irOverLimit = false, serverMessage, onRefresh, onActivate, onDropAndActivate, onSwapWithInjured, onDrop, onMoveToIR, onCancel }: Props) {
    const [activatingPlayer, setActivatingPlayer] = useState<RosterPlayer | null>(null)
    const [loadingId, setLoadingId] = useState<string | null>(null)
    const reserveOptions = useMemo(() => orderRosterOptions(ineligibleIR), [ineligibleIR])
    const activeOptions = useMemo(() => orderRosterOptions(activeRoster), [activeRoster])
    const injuredCandidates = useMemo(
        () => activeRoster.filter(player => isIREligible(player.players.injury_status) && !readAssetLocks(player).length),
        [activeRoster],
    )
    const excess = rosterSize == null ? 0 : activeRoster.length - rosterSize
    const canSwapWithInjured = allowIR && !irOverLimit && rosterSize != null && activeRoster.length === rosterSize
        && Boolean(onSwapWithInjured) && injuredCandidates.length > 0
    const activatingCanSwap = activatingPlayer != null && rosterLocation(activatingPlayer) === 'ir' && canSwapWithInjured

    useEffect(() => {
        if (visible) { setActivatingPlayer(null); setLoadingId(null) }
    }, [visible])
    useEffect(() => {
        if (activatingPlayer && !ineligibleIR.some(player => player.id === activatingPlayer.id)) setActivatingPlayer(null)
    }, [activatingPlayer, ineligibleIR])

    async function run(player: RosterPlayer, action: () => Promise<void>) {
        if (loadingId !== null) return
        setLoadingId(player.id)
        try { await action() } finally { setLoadingId(null) }
    }
    function activate(player: RosterPlayer) {
        if (rosterSize == null) return
        if (activeRoster.length >= rosterSize) setActivatingPlayer(player)
        else void run(player, () => onActivate(player))
    }
    function fixes(player: RosterPlayer, reserved: boolean) {
        return <>
            {reserved && rosterSize != null ? <Button title="Activate" size="sm" onPress={() => activate(player)} disabled={loadingId !== null} accessibilityLabel={`Activate ${player.players.display_name}`} /> : null}
            {reserved && rosterLocation(player) === 'ir' && !isIREligible(player.players.injury_status) && canSwapWithInjured ? injuredCandidates.map(injured => <Button key={injured.id}
                title={`Swap with ${injured.players.display_name}`} size="sm" variant="outline"
                onPress={() => run(player, () => onSwapWithInjured!(player, injured))} disabled={loadingId !== null}
                loading={loadingId === player.id}
                accessibilityLabel={`Swap ${player.players.display_name} with ${injured.players.display_name}`} />) : null}
            {allowIR && irAvailable && rosterLocation(player) !== 'ir' && isIREligible(player.players.injury_status) && onMoveToIR ? <Button title="Move to IR" size="sm" variant="outline" onPress={() => run(player, () => onMoveToIR(player))} disabled={loadingId !== null} accessibilityLabel={`Move ${player.players.display_name} to IR`} /> : null}
            {onDrop ? <Button title="Drop" size="sm" variant="outline" onPress={() => run(player, () => onDrop(player))} disabled={loadingId !== null} accessibilityLabel={`Drop ${player.players.display_name}`} /> : null}
        </>
    }
    const sheetTitle = activatingPlayer
        ? (activatingCanSwap ? 'Swap or drop to activate' : 'Drop to activate')
        : 'Resolve roster'
    return <Sheet visible={visible} onClose={() => { if (loadingId === null) onCancel() }} title={sheetTitle}>
        {activatingPlayer ? <>
            {activatingCanSwap ? <>
                <span className={styles.sub}>Swap <span className={styles.playerName}>{activatingPlayer.players.display_name}</span> with an injured player, or drop a player to make room.</span>
                <SectionBand label="Swap with an injured player" tone="starters" />
                <div className={sheetList.list}>{injuredCandidates.map(injured => <PlayerLine key={`swap-${injured.id}`} player={injured} action={<Button title="Swap to IR" size="sm" variant="outline" onPress={() => run(injured, () => onSwapWithInjured!(activatingPlayer, injured))} disabled={loadingId !== null} loading={loadingId === injured.id} accessibilityLabel={`Swap ${activatingPlayer.players.display_name} with ${injured.players.display_name}`} />} />)}</div>
                <SectionBand label="Or drop a player" style={SECTION_GAP} />
            </> : <span className={styles.sub}>Drop a player to activate <span className={styles.playerName}>{activatingPlayer.players.display_name}</span> from {rosterLocation(activatingPlayer) === 'taxi' ? 'taxi' : 'IR'}.</span>}
            <div className={sheetList.list}>{activeOptions.map(player => <PlayerLine key={player.id} player={player} action={<Button title="Drop" size="sm" variant="outline" onPress={() => run(player, () => onDropAndActivate(player, activatingPlayer))} disabled={loadingId !== null} loading={loadingId === player.id} accessibilityLabel={`Drop ${player.players.display_name}`} />} />)}</div>
        </> : <>
            <span className={styles.sub}>Fix your roster before continuing{pendingPlayerName ? ` with ${pendingPlayerName}` : ''}.</span>
            {serverMessage ? <span className={styles.sub}>{serverMessage}</span> : null}
            <div className={sheetList.list}>{reserveOptions.map(player => <PlayerLine key={player.id} player={player} message={`No longer eligible for ${rosterLocation(player) === 'taxi' ? 'taxi' : 'IR'}.`} action={fixes(player, true)} />)}</div>
            {excess > 0 ? <>
                <span className={styles.sub}>Active roster is {excess} over the limit.</span>
                <div className={sheetList.list}>{activeOptions.map(player => <PlayerLine key={player.id} player={player} action={fixes(player, false)} />)}</div>
            </> : null}
            {serverMessage && onRefresh ? <Button title="Refresh roster" variant="outline" onPress={onRefresh} /> : null}
        </>}
    </Sheet>
}
