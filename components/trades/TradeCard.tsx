import { orderTradeAssets } from '@/lib/trade-assets'
import { useLeagueTimezone } from '@/hooks/use-league-timezone'
import { formatLeagueDateTime } from '@/lib/timezone'
import { PendingMutationBadge } from '@/components/PendingMutationBadge'
import { Badge } from '@/components/ui/Badge'
import { TradePickLabel } from '@/components/trades/TradePickLabel'
import { tradePickContext, tradePickSpokenLabel, type TradePickContext } from '@/lib/trade-pick-label'
import { TradePlayerLink } from '@/components/trades/TradePlayerLink'
import { SavedTradeEstimate } from '@/components/trades/SavedTradeEstimate'
import { useRouter } from '@/lib/navigation'
import { TRADE_STATUS_COLORS } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import type { Trade, TradeItem, TradeRosterPlan } from '@/lib/trades'
import { PressButton } from '@/components/Motion'

import { playerEligiblePositions, playerSeasonContextText } from '@/lib/player-context'

import { MultiTeamTradeOverview, type TradeFlowItem } from '@/components/trades/MultiTeamTradeOverview'
import { canUndoAcceptance, tradeDisplayPerspective } from '@/lib/trade-perspective'
import { offerSection } from '@/lib/trade-offers'
import type { TradeVetoMode } from '@/types/app'
import type { TradeTabKey } from '@/lib/trade-ui-model'
import styles from './TradeCard.module.css'

const STATUS_LABELS: Record<string, string> = {
    pending: 'Pending',
    accepted: 'Accepted',
    rejected: 'Rejected',
    withdrawn: 'Withdrawn',
    completed: 'Completed',
    expired: 'Expired',
    vetoed: 'Vetoed',
    countered: 'Countered',
    edited: 'Edited',
}

export type TradeCardActions = {
    acting: boolean
    acceptDisabled?: boolean
    reviewBeforeAccept?: boolean
    onAccept: () => void
    onRosterPlan?: (plan: TradeRosterPlan) => void
    onTaxiDestination?: (playerId: string, value: boolean) => void
    onReject: () => void
    onVeto: () => void | ((reviewed: Trade) => void)
    onWithdraw: () => void
    onUndoAcceptance?: () => void
}

export type TradeCardContext = {
    timezone?: string
    trade: Trade
    myMemberId: string
    tab: TradeTabKey
    holdReady?: boolean
    reviewMode?: 'propose' | 'accept'
    tradeVetoMode?: TradeVetoMode
    isCommissioner?: boolean
}

export function tradeCardModel({ trade, myMemberId, tab, holdReady = false, tradeVetoMode, isCommissioner = false, timezone }: TradeCardContext) {
    const isProposer = trade.proposerMemberId === myMemberId
    const isRecipient = trade.recipientMemberId === myMemberId
    const participants = trade.participants
    const opponentName = trade.isMultiTeam && participants.length > 0
        ? `${participants.length}-team trade`
        : isProposer
            ? trade.recipientTeamName
            : isRecipient
                ? trade.proposerTeamName
                : `${trade.proposerTeamName} vs ${trade.recipientTeamName}`
    const perspective = tradeDisplayPerspective(trade, myMemberId)
    const section = tab === 'offers' ? offerSection(trade, myMemberId, { tradeVetoMode, isCommissioner }) : null
    const canVeto = section === 'vetoableTrades'
    const alreadyVetoed = section === 'reviewTrades' && trade.myVetoed
    const canRespond = section === 'incomingTrades'
    const canUndo = holdReady && section === 'outgoingTrades' && canUndoAcceptance(trade, myMemberId)
    const canReject = canRespond && (!trade.isMultiTeam || !isProposer)
    const canEdit = isProposer && (canRespond || section === 'outgoingTrades')
    const fix = trade.rosterFix
    const meta = [
        section === 'fixTrades' && fix ? (fix.rule === 'active_slots' && fix.count && fix.limit
            ? `${fix.count} over roster limit (${fix.limit + fix.count}/${fix.limit})` : fix.message) : null,
        trade.status === 'accepted' && trade.vetoWindowExpiresAt && section !== 'fixTrades'
            ? `Veto window closes ${formatLeagueDateTime(trade.vetoWindowExpiresAt, timezone)}`
            : null,
        trade.status === 'pending' && trade.expiresAt
            ? `Expires ${formatLeagueDateTime(trade.expiresAt, timezone)}`
            : null,
        trade.isMultiTeam
            ? `${participants.filter((participant) => participant.acceptedAt != null).length}/${participants.length} teams accepted`
            : null,
        trade.version > 1 ? `Version ${trade.version}` : null,
        alreadyVetoed ? 'Your vote is recorded' : null,
    ].filter((part): part is string => part != null)
    return {
        opponentName,
        receives: perspective.receives,
        gives: perspective.gives,
        receiveLabel: perspective.receiveLabel.replace(/:\s*$/, ''),
        giveLabel: perspective.giveLabel.replace(/:\s*$/, ''),
        status: STATUS_LABELS[trade.status] ?? trade.status,
        statusColors: TRADE_STATUS_COLORS[trade.status] ?? TRADE_STATUS_COLORS.pending,
        meta,
        canRespond,
        canUndoAcceptance: canUndo,
        canReject,
        canEdit,
        canVeto,
        vetoLabel: isCommissioner ? 'Veto now' : 'Vote to veto',
        isProposer,
    }
}

type TradeCardModel = ReturnType<typeof tradeCardModel>

function tradeItemKey(item: TradeItem, index: number) {
    if (item.kind === 'player') return `player:${item.playerId}:${index}`
    if (item.kind === 'pick') return `pick:${item.pickId}:${index}`
    return `faab:${item.fromMemberId ?? 'from'}:${item.toMemberId ?? 'to'}:${item.amount}:${index}`
}

function TradeItemLine({ item, showContext = true, pickContext, onOpen }: { item: TradeItem; showContext?: boolean; pickContext?: TradePickContext; onOpen?: () => void }) {
    if (item.kind === 'player') {
        const positions = playerEligiblePositions(item)
        return (
            <div className={styles.assetRow}>
                <TradePlayerLink compact name={item.playerName} nbaId={item.nbaId} team={item.nbaTeam} positions={positions}
                    playerId={item.playerId} yearsExp={item.yearsExp} careerGames={item.careerGames} injuryStatus={item.injuryStatus}
                    metadata={item.toTaxi ? <span className={styles.assetMeta}>To taxi</span> : null}
                    stats={showContext ? playerSeasonContextText(item) : undefined} />
            </div>
        )
    }
    const content = item.kind === 'faab' ? <>
        <div className={styles.assetIcon}><span className={styles.assetIconText}>$</span></div>
        <span className={styles.assetName}>${item.amount} FAAB</span>
    </> : <>
        <div className={styles.assetIcon}><span className={styles.assetIconText}>R{item.round}</span></div>
        <div className={styles.assetCopy}>
            <TradePickLabel pick={item} context={pickContext} showDirection={false} />
        </div>
    </>
    if (!onOpen) return <div className={styles.assetRow}>{content}</div>
    return (
        <PressButton onClick={onOpen} className={cx(styles.assetRow, styles.assetLink)}
            aria-label={`Show trade details for ${item.kind === 'pick' ? tradePickSpokenLabel(item, pickContext) : `$${item.amount} FAAB`}`}>
            {content}
        </PressButton>
    )
}

export function AssetList({ items, label, showContext = true, stacked = false, pickContext, onOpen }: { items: TradeItem[]; label: string; showContext?: boolean; stacked?: boolean; pickContext?: TradePickContext; onOpen?: () => void }) {
    return (
        <div className={cx(styles.assetBlock, stacked && styles.stackedAssetBlock)}>
            <span className={styles.assetLabel}>{label}</span>
            {items.length === 0 ? (
                <span className={styles.assetEmpty}>Nothing</span>
            ) : (
                orderTradeAssets(items).map((item, index) => (
                    <TradeItemLine key={tradeItemKey(item, index)} item={item} showContext={showContext} pickContext={pickContext} onOpen={onOpen} />
                ))
            )}
        </div>
    )
}

export function tradeFlowItem(item: TradeItem, index: number): TradeFlowItem | null {
    if (!item.fromMemberId || !item.toMemberId) return null
    if (item.kind === 'player') {
        return {
            key: tradeItemKey(item, index),
            fromMemberId: item.fromMemberId,
            toMemberId: item.toMemberId,
            label: item.playerName,
            tradeValue: item.tradeValue,
            playerId: item.playerId,
            player: { name: item.playerName, nbaId: item.nbaId, team: item.nbaTeam, positions: playerEligiblePositions(item),
                playerId: item.playerId, yearsExp: item.yearsExp, careerGames: item.careerGames, injuryStatus: item.injuryStatus,
                stats: item.avgFantasyPoints === undefined && item.avgMinutesPlayed === undefined ? undefined : playerSeasonContextText(item) },
            detail: item.toTaxi ? 'To taxi' : null,
        }
    }
    if (item.kind === 'pick') {
        return {
            key: tradeItemKey(item, index),
            fromMemberId: item.fromMemberId,
            toMemberId: item.toMemberId,
            label: '',
            pick: item,
        }
    }
    return {
        key: tradeItemKey(item, index),
        fromMemberId: item.fromMemberId,
        toMemberId: item.toMemberId,
        label: `$${item.amount} FAAB`,
    }
}

export function TradeRouteOverview({ trade, myMemberId }: { trade: Trade; myMemberId: string }) {
    return (
        <MultiTeamTradeOverview compact showPickDirection={false} pickContext={tradePickContext(trade, myMemberId)}
            participants={trade.participants.map((participant) => ({
                memberId: participant.memberId,
                label: participant.memberId === myMemberId ? 'You' : participant.teamName,
            }))}
            items={trade.routedItems.flatMap((item, index) => tradeFlowItem(item, index) ?? [])} />
    )
}

export function StatusChip({ model }: { model: Pick<TradeCardModel, 'status' | 'statusColors'> }) {
    return (
        <Badge size="status" variant="solid" label={model.status} color={model.statusColors.bg} textColor={model.statusColors.text} />
    )
}

export function TradeActionButtons({
    trade,
    model,
    actions,
    withTestIds = false,
}: {
    trade: Trade
    model: TradeCardModel
    actions: TradeCardActions
    withTestIds?: boolean
}) {
    const { push } = useRouter()
    const ids = (name: string) => (withTestIds ? { 'data-testid': `trade-${name}-${trade.id}`, id: `trade-${name}-${trade.id}` } : {})
    const opponent = model.opponentName
    const buttons: { key: string; label: string; primary?: boolean; a11y: string; onClick: () => void }[] = []
    if (model.canRespond) {
        buttons.push({ key: 'accept', label: 'Accept', primary: true, a11y: `Accept trade with ${opponent}`, onClick: actions.onAccept })
        if (model.canReject) buttons.push({ key: 'reject', label: 'Reject', a11y: `Reject trade with ${opponent}`, onClick: actions.onReject })
        if (!model.isProposer) {
            buttons.push({
                key: 'counter',
                label: 'Counter',
                a11y: `Counter trade with ${opponent}`,
                onClick: () => push({ pathname: '/(modals)/propose-trade', params: { counterTradeId: trade.id } }),
            })
        }
    }
    if (model.canEdit) {
        buttons.push({
            key: 'edit',
            label: 'Edit',
            primary: true,
            a11y: `Edit trade with ${opponent}`,
            onClick: () => push({ pathname: '/(modals)/propose-trade', params: { editTradeId: trade.id } }),
        })
        buttons.push({ key: 'withdraw', label: 'Withdraw', a11y: `Withdraw trade with ${opponent}`, onClick: actions.onWithdraw })
    }
    if (model.canUndoAcceptance) {
        buttons.push({
            key: 'undo-acceptance',
            label: 'Undo acceptance',
            a11y: `Undo your acceptance of the trade with ${opponent}`,
            onClick: actions.onUndoAcceptance ?? (() => undefined),
        })
    }
    if (model.canVeto) {
        const parties = Object.values(tradePickContext(trade, '').memberNames)
        buttons.push({
            key: 'veto',
            label: model.vetoLabel,
            a11y: `${model.vetoLabel}: trade between ${new Intl.ListFormat('en').format(parties)}`,
            onClick: () => actions.onVeto()?.(trade),
        })
    }
    if (buttons.length === 0) return null
    const shared = buttons.length > 1 && buttons.some((button) => button.key === 'undo-acceptance')
    return (
        <div className={cx(styles.actions, shared && styles.actionsShared)}>
            {buttons.map((button) => {
                const acceptBlocked = button.key === 'accept' && actions.acceptDisabled
                const twoLines = shared && button.key === 'undo-acceptance'
                return (
                    <PressButton
                        key={button.key}
                        className={cx(styles.actionBtn, shared && styles.actionBtnShared, shared && button.key !== 'undo-acceptance' && styles.actionBtnFixed,
                            button.primary ? styles.actionBtnPrimary : styles.actionBtnSecondary, acceptBlocked && styles.actionBtnDisabled)}
                        onClick={button.onClick}
                        disabled={actions.acting || acceptBlocked}
                        aria-label={button.a11y}
                        {...ids(button.key)}
                    >
                        <span className={cx(button.primary ? styles.actionTextPrimary : styles.actionTextSecondary, acceptBlocked && styles.actionTextDisabled,
                            shared && styles.actionTextShared, twoLines ? styles.twoLines : styles.oneLine)}>{button.label}</span>
                    </PressButton>
                )
            })}
        </div>
    )
}

export function TradeCard({
    trade,
    myMemberId,
    tab,
    tradeVetoMode,
    isCommissioner = false,
    acting,
    decisionsDisabled = false,
    selected = false,
    brief = false,
    embedded = false,
    onAccept,
    onReject,
    onVeto,
    onWithdraw,
    onUndoAcceptance,
    onAnalyze,
    onOpen,
    managerMatch,
    reviewMode,
    holdReady = false,
}: {
    trade: Trade
    myMemberId: string
    tab: TradeTabKey
    holdReady?: boolean
    reviewMode?: 'propose' | 'accept'
    tradeVetoMode?: TradeVetoMode
    isCommissioner?: boolean
    acting: boolean
    decisionsDisabled?: boolean
    selected?: boolean

    brief?: boolean
    embedded?: boolean
    onAccept: () => void
    onReject: () => void
    onVeto: TradeCardActions['onVeto']
    onWithdraw: () => void
    onUndoAcceptance?: () => void

    onAnalyze: () => void

    managerMatch?: string
    onOpen?: () => void
}) {
    const timezone = useLeagueTimezone()
    const model = tradeCardModel({ trade, myMemberId, tab, holdReady, tradeVetoMode, isCommissioner, timezone })
    const pickContext = tradePickContext(trade, myMemberId)
    if (reviewMode === 'propose') model.status = 'Draft'

    const summary = (
        <>
            {model.meta.length > 0 ? <span className={cx(styles.meta, tab !== 'offers' && styles.twoLines)}>{model.meta.join(' · ')}</span> : null}
            {reviewMode === 'propose' || (model.canVeto && trade.isMultiTeam && trade.participants.length > 0) ? <TradeRouteOverview trade={trade} myMemberId={myMemberId} /> : (
                <div className={cx(styles.sides, tab === 'history' && styles.sidesStacked)}>
                    <AssetList onOpen={onOpen} items={model.receives} label={model.receiveLabel} pickContext={pickContext} stacked={tab === 'history'} showContext={tab !== 'history' && !brief && !trade.isMultiTeam} />
                    <AssetList onOpen={onOpen} items={model.gives} label={model.giveLabel} pickContext={pickContext} stacked={tab === 'history'} showContext={tab !== 'history' && !brief && !trade.isMultiTeam} />
                </div>
            )}
        </>
    )
    const note = trade.notes && !brief ? trade.notes : null
    const footer = note || onOpen ? (
        <div className={styles.footer}>
            {note ? <span className={styles.notes}>“{note}”</span> : null}
            {onOpen ? (
                <PressButton
                    className={cx(styles.linkButton, styles.footerLink)}
                    onClick={onOpen}
                    aria-label={`Show details of trade with ${model.opponentName}`}
                    aria-selected={selected}
                    data-testid={`trade-details-${trade.id}`}
                    id={`trade-details-${trade.id}`}
                >
                    <span className={styles.linkButtonText}>Details</span>
                </PressButton>
            ) : null}
        </div>
    ) : null

    return (
        <div className={cx(styles.card, embedded && styles.cardEmbedded, selected && !embedded && styles.cardSelected)} data-testid={reviewMode ? 'trade-review-card' : undefined}>
            <PendingMutationBadge rowId={trade.id} />
            <div className={styles.cardHeader}>
                <span className={styles.cardOpponent}>{model.opponentName}</span>
                <div className={styles.cardHeaderControls}>
                    {!reviewMode ? <PressButton
                        className={styles.linkButton}
                        onClick={onAnalyze}
                        disabled={acting}
                        aria-label={`Revalue trade from ${trade.proposerTeamName} with current inputs`}
                        data-testid={`trade-analyze-${trade.id}`}
                        id={`trade-analyze-${trade.id}`}
                    >
                        <span className={styles.linkButtonText}>Revalue</span>
                    </PressButton> : null}
                    {reviewMode === 'propose' || trade.status !== 'pending' || !model.canRespond || model.isProposer || tab !== 'offers' ? <StatusChip model={model} /> : null}
                </div>
            </div>

            {managerMatch ? <span className={styles.meta}>{managerMatch}</span> : null}
            <div className={styles.summary}>{summary}</div>
            {footer}

            {!reviewMode ? <SavedTradeEstimate trade={trade} myMemberId={myMemberId} /> : null}

            {!reviewMode ? <TradeActionButtons
                trade={trade}
                model={model}
                actions={{ acting: acting || decisionsDisabled, reviewBeforeAccept: Boolean(onOpen), onAccept, onReject, onVeto, onWithdraw, onUndoAcceptance }}
                withTestIds
            /> : null}
        </div>
    )
}
