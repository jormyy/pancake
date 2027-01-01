import { SectionBand } from '@/components/ui/SectionBand'
import { pickLabel, pickSlot, pickSpokenLabel } from '@/lib/picks'
import { pickSlotText } from '@/components/PickSlotText'
import { TradePlayerLink } from '@/components/trades/TradePlayerLink'
import { memo, useContext, useState, type ReactNode } from 'react'
import { ReturningAcceptance } from '@/hooks/use-trade-player-return'
import { tradeRosterPlanKey } from '@/lib/trade-roster-preview'
import { PendingTradeRosterPlan } from './PendingTradeRosterPlan'
import { useRouter } from '@/lib/navigation'


import { TradeCard } from '@/components/trades/TradeCard'
import { TradeBlockNoteButton, TradeBlockNoteEditor } from '@/components/trades/TradeBlockNoteEditor'
import { useTradeBlockNote } from '@/components/trades/TradeBlockNotes'
import type { TradeTabKey } from '@/lib/trade-ui-model'
import { cx } from '@/lib/cx'
import { playerEligiblePositions, playerSeasonContextText } from '@/lib/player-context'
import type { RosterPlayer } from '@/lib/roster'
import type { Trade, TradeBlockItem, TradePickItem } from '@/lib/trades'
import type { TradeListItem } from '@/lib/trades-screen-model'
import type { TradeVetoMode } from '@/lib/league'
import { rosterLocation } from '@/lib/roster-capacity'
import styles from './TradeListRow.module.css'

/** A standalone section band sits in its own bordered card, so it drops its bottom rule. */
const BOTTOMLESS_BAND = { borderBottomWidth: 0 }

type ItemOf<Type extends TradeListItem['_type']> = Extract<TradeListItem, { _type: Type }>

export const TradeSectionRow = memo(function TradeSectionRow({ item, standalone = false }: { item: ItemOf<'header'>; standalone?: boolean }) {
    if (!item.label) return null
    if (!standalone) return <SectionBand label={item.label} labelStyle={{ whiteSpace: 'normal', lineHeight: 'normal' }}
        aria-label={item.count == null ? item.label : `${item.label}, ${item.count}`}
        detail={item.count == null ? null : <span className={styles.groupCount}>{item.count}</span>} />
    return <div className={styles.bandCard}><SectionBand label={item.label} style={BOTTOMLESS_BAND} /></div>
})

export const TradeEmptyRow = memo(function TradeEmptyRow({ item }: { item: ItemOf<'empty'> }) {
    return <div className={styles.emptyRow}><span className={styles.emptyText}>{item.message}</span></div>
})

export function TradeCardFrame({ id, first, last, children }: { id?: string; first: boolean; last: boolean; children: ReactNode }) {
    return (
        <div id={id} className={cx(styles.frameOuter, last && styles.cardSpacer)}>
            <div className={cx(styles.cardFrame, first && styles.cardFirst, last && styles.cardLast, !first && !last && styles.rowDivider)}>
                {children}
            </div>
        </div>
    )
}

export const TradeBlockListingRow = memo(function TradeBlockListingRow({
    item,
    myMemberId,
    blockBusyId,
    disabled = false,
    tile = false,
    onRemove,
    onSaveNote,
}: {
    item: ItemOf<'blockItem'>
    myMemberId: string
    disabled?: boolean
    blockBusyId: string | null
    tile?: boolean
    onRemove: (item: TradeBlockItem) => void | Promise<void>
    onSaveNote: (item: TradeBlockItem, note: string) => Promise<boolean | undefined>
}) {
    const { push } = useRouter()
    const block = item.item
    const mine = block.memberId === myMemberId
    const slot = block.asset.kind === 'pick' ? pickSlot(block.asset) : null
    const label = block.asset.kind === 'player'
        ? block.asset.playerName
        : `${pickLabel(block.asset.seasonYear, block.asset.round)} pick${slot ? ` (${slot.spoken})` : ''}`
    const positions = block.asset.kind === 'player' ? playerEligiblePositions(block.asset) : []
    const note = block.note?.trim() ?? ''
    const busy = disabled || blockBusyId === block.id
    const editor = useTradeBlockNote(block)
    return <>
        <div className={cx(styles.blockRow, !tile && styles.compactBlockRow, tile && styles.tile)}>
            {block.asset.kind === 'player' ? (
                <TradePlayerLink compact name={label} nbaId={block.asset.nbaId} team={block.asset.nbaTeam} positions={positions}
                    playerId={block.asset.playerId} yearsExp={block.asset.yearsExp} careerGames={block.asset.careerGames} injuryStatus={block.asset.injuryStatus} onTaxi={block.rosterLocation === 'taxi'}
                    metadata={<span className={styles.blockMeta}>{blockListingMeta(block, note)}</span>}
                    stats={playerSeasonContextText(block.asset)} />
            ) : <>
                <div className={styles.pickBadge}><span className={styles.pickBadgeText}>{`R${block.asset.round}`}</span></div>
                <div className={styles.blockInfo}>
                    <span className={styles.blockTitle} style={{ WebkitLineClamp: 2 }} aria-label={label}>
                        {pickLabel(block.asset.seasonYear, block.asset.round)} pick{pickSlotText(block.asset)}
                    </span>
                    <span className={styles.blockMeta}>{blockListingMeta(block, note)}</span>
                </div>
            </>}
            <div className={styles.blockActions}>
                {mine ? <>
                    <TradeBlockNoteButton label={label} disabled={busy} onClick={editor.start} />
                    <button type="button" className={styles.blockAction} onClick={() => onRemove(block)}
                        disabled={busy} aria-label={`Remove ${label} from trade block`}>
                        <span className={styles.blockActionText}>Remove</span>
                    </button>
                </> : (
                    <button type="button" className={styles.blockAction} onClick={() => push({
                        pathname: '/(modals)/propose-trade',
                        params: {
                            recipientMemberId: block.memberId,
                            requestPlayerId: block.asset.kind === 'player' ? block.asset.playerId : undefined,
                            requestPickId: block.asset.kind === 'pick' ? block.asset.pickId : undefined,
                        },
                    })} aria-label={`Offer for ${label}`}>
                        <span className={styles.blockActionText}>Offer</span>
                    </button>
                )}
            </div>
        </div>
        {mine && editor.editing ? (
            <div className={styles.blockEditorRow}>
                <TradeBlockNoteEditor item={block} label={label} disabled={busy} onSave={onSaveNote}
                    edit={editor.edit} onClose={editor.close} />
            </div>
        ) : null}
    </>
})

function blockListingMeta(block: TradeBlockItem, note: string) {
    const location = block.asset.kind === 'player' && block.rosterLocation
        ? block.rosterLocation === 'active' ? 'Active' : block.rosterLocation.toUpperCase()
        : null
    return [block.teamName, location, note ? `\u201c${note}\u201d` : null].filter(Boolean).join(' \u00b7 ')
}

export const TradeBlockPlayerRow = memo(function TradeBlockPlayerRow({
    item,
    listed,
    busy,
    blockAvgMap,
    blockAvgStatsMap,
    tile = false,
    onList,
}: {
    item: ItemOf<'blockPlayer'>
    listed: boolean
    busy: boolean
    tile?: boolean
    blockAvgMap: Map<string, number>
    blockAvgStatsMap: Map<string, { avg_minutes_played: number | null }>
    onList: (player: RosterPlayer) => void | Promise<void>
}) {
    const player = item.player.players
    const location = rosterLocation(item.player)
    const positions = playerEligiblePositions({ position: player.position, eligiblePositions: player.eligible_positions })
    const context = playerSeasonContextText({
        yearsExp: player.years_exp,
        avgFantasyPoints: blockAvgMap.get(player.id) ?? null,
        avgMinutesPlayed: blockAvgStatsMap.get(player.id)?.avg_minutes_played ?? null,
    })
    return (
        <div className={cx(styles.blockRow, !tile && styles.compactBlockRow, tile && styles.tile)}>
            <TradePlayerLink compact playerId={player.id} name={player.display_name} nbaId={player.nba_id} team={player.nba_team} positions={positions}
                birthdate={player.birthdate} yearsExp={player.years_exp} careerGames={player.career_regular_season_games} injuryStatus={player.injury_status} onTaxi={location === 'taxi'}
                metadata={<span className={styles.blockMeta}>{location === 'ir' ? 'IR' : location === 'taxi' ? 'TAXI' : 'Active'}</span>} stats={context} />
            <button type="button" className={cx(styles.blockAction, styles.listAction, (listed || busy) && styles.blockActionDisabled)}
                onClick={() => onList(item.player)} disabled={listed || busy}
                aria-label={`${listed ? 'Listed' : 'List'} ${player.display_name} on trade block`}>
                <span className={styles.blockActionText}>{listed ? 'Listed' : 'List'}</span>
            </button>
        </div>
    )
})

export const TradeBlockPickRow = memo(function TradeBlockPickRow({
    item,
    listed,
    busy,
    tile = false,
    myTeamName,
    onList,
}: {
    item: ItemOf<'blockPick'>
    myTeamName: string
    listed: boolean
    busy: boolean
    tile?: boolean
    onList: (pick: TradePickItem) => void | Promise<void>
}) {
    return (
        <div className={cx(styles.blockRow, !tile && styles.compactBlockRow, tile && styles.tile)}>
            <div className={styles.pickBadge}><span className={styles.pickBadgeText}>R{item.pick.round}</span></div>
            <div className={styles.blockInfo}>
                <span className={styles.blockTitle} style={{ WebkitLineClamp: 2 }}>{pickLabel(item.pick.seasonYear, item.pick.round)}{pickSlotText(item.pick)}</span>
                <span className={styles.blockMeta}>
                    {item.pick.originalTeamName === myTeamName ? 'Own pick' : `via ${item.pick.originalTeamName}`}
                </span>
            </div>
            <button type="button" className={cx(styles.blockAction, styles.listAction, (listed || busy) && styles.blockActionDisabled)}
                onClick={() => onList(item.pick)} disabled={listed || busy}
                aria-label={`${listed ? 'Listed' : 'List'} ${pickSpokenLabel(item.pick)} pick on trade block`}>
                <span className={styles.blockActionText}>{listed ? 'Listed' : 'List'}</span>
            </button>
        </div>
    )
})

export const TradeOfferRow = memo(function TradeOfferRow({
    item,
    myMemberId,
    tab,
    tradeVetoMode,
    isCommissioner,
    acting,
    decisionsDisabled,
    onAccept,
    onReject,
    onVeto,
    onWithdraw,
    onUndoAcceptance,
    holdReady = false,
    onAnalyze,
    selected = false,
    brief = false,
    embedded = false,
    onOpen,
    managerMatch,
}: {
    item: ItemOf<'trade'>
    myMemberId: string
    tab: TradeTabKey
    tradeVetoMode?: TradeVetoMode
    isCommissioner: boolean
    acting: boolean
    decisionsDisabled?: boolean
    onAccept: (trade: ItemOf<'trade'>['trade']) => unknown
    onReject: (tradeId: string) => void
    onVeto: (tradeId: string) => void
    onWithdraw: (tradeId: string) => void
    onUndoAcceptance?: (trade: Trade) => void
    holdReady?: boolean
    onAnalyze: (trade: Trade) => void
    selected?: boolean
    brief?: boolean
    embedded?: boolean
    managerMatch?: string
    onOpen?: (trade: Trade) => void
}) {
    const returning = useContext(ReturningAcceptance)
    const ownerKey = `${item.trade.id}:${myMemberId}`
    const [acceptingState, setAcceptingState] = useState<{ key: string; open: boolean }>()
    const accepting = acceptingState?.key === ownerKey ? acceptingState.open : undefined
    const initial = accepting === undefined && returning && returning.tradeKey === tradeRosterPlanKey(item.trade) ? returning : undefined
    return <><TradeCard managerMatch={managerMatch} trade={item.trade} myMemberId={myMemberId}
        tab={tab} tradeVetoMode={tradeVetoMode} isCommissioner={isCommissioner} holdReady={holdReady}
        acting={acting} decisionsDisabled={decisionsDisabled} selected={selected} brief={brief} onAccept={() => setAcceptingState({ key: ownerKey, open: true })}
        embedded={embedded}
        onReject={() => onReject(item.trade.id)} onVeto={() => onVeto(item.trade.id)}
        onWithdraw={() => onWithdraw(item.trade.id)} onUndoAcceptance={onUndoAcceptance ? () => onUndoAcceptance(item.trade) : undefined}
        onAnalyze={() => onAnalyze(item.trade)}
        onOpen={onOpen ? () => onOpen(item.trade) : undefined} />
        {accepting || initial ? <PendingTradeRosterPlan key={ownerKey} initial={initial} trade={item.trade} memberId={myMemberId} disabled={decisionsDisabled || acting}
            onCancel={() => setAcceptingState({ key: ownerKey, open: false })}
            onConfirmed={() => { setAcceptingState({ key: ownerKey, open: false }); return onAccept(item.trade) }} /> : null}</>
})
