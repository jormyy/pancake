import { orderTradeAssets, tradeAnalysisAssetOrder } from '@/lib/trade-assets'
import { TradePlayerLink } from '@/components/trades/TradePlayerLink'
import { SectionBand } from '@/components/ui/SectionBand'
import { Spinner } from '@/components/ui/Spinner'
import { cx } from '@/lib/cx'
import type { RosterPlayer } from '@/lib/roster'
import { curveTradeValue, type DynastyTradeAnalysis } from '@pancake/core'
import { curvedAssetValue, tradeComparison, formatTradeValue } from '@/lib/trade-estimates'
import { colors } from '@/constants/tokens'
import { analysedPick, tradeAnalysisPickLabel } from '@/lib/trade-pick-label'
import { pickLabel } from '@/lib/picks'
import { pickSlotText } from '@/components/PickSlotText'
import styles from './TradeAnalysisSummary.module.css'

export function TradeAnalysisSummary({
    analysis,
    players = [],
    participantName,
    loading = false,
    proposal = false,
    updating = false,
    inset = true,
}: {
    analysis: DynastyTradeAnalysis | null
    players?: RosterPlayer[]
    participantName: (memberId: string) => string
    loading?: boolean
    cached?: boolean
    proposal?: boolean
    updating?: boolean
    inset?: boolean
    calculatedAt?: string
    saved?: boolean
}) {
    if (loading) return (
        <div className={cx(styles.pending, inset && styles.inset)} aria-label="Updating trade values" aria-live="polite" aria-busy>
            <Spinner color={colors.primary} />
            <span className={styles.assetValue}>Updating values…</span>
        </div>
    )
    if (!analysis) return null

    const comparison = tradeComparison(analysis.teams)
    const winner = comparison.winnerMemberId ? participantName(comparison.winnerMemberId) : null
    const heading = proposal ? 'Estimate breakdown' : winner ? `${winner} wins` : 'Fair trade'
    const oneLine = !proposal && styles.oneLine
    return (
        <div className={cx(styles.card, inset && styles.inset)} aria-label="Dynasty trade analysis" aria-busy={updating}>
            <SectionBand label={updating ? 'Previous estimate' : heading}
                labelStyle={proposal ? { whiteSpace: 'normal', overflowWrap: 'anywhere' } : undefined}
                detail={<span className={styles.bandDetail}>{formatTradeValue(comparison.gapPercent)}% gap</span>} />
            <div className={styles.body}>
                {analysis.teams.map((team) => {
                    const net = team.netValue ?? team.valuesReceived - team.valuesSent + team.rosterSlotEffect
                    return (
                        <div key={team.memberId} className={styles.teamRow}>
                            <div className={styles.teamHeading}>
                                <span className={cx(styles.teamName, oneLine)}>{participantName(team.memberId)}</span>
                                <span className={styles.value}>{formatTradeValue(team.adjustedValue ?? team.valuesReceived + team.rosterSlotEffect)}</span>
                            </div>
                            <div className={styles.teamHeading}>
                                <span className={cx(styles.detail, oneLine, styles.teamTotals)}>Received {formatTradeValue(team.valuesReceived)} · Sent {formatTradeValue(team.valuesSent)} · {proposal ? 'Est. cuts' : 'Cuts'} {signed(team.rosterSlotEffect, proposal)}</span>
                                <span className={cx(styles.detail, styles.oneLine, styles.fixed, net < 0 && styles.valueNegative)}>Net {signed(net, proposal)}</span>
                            </div>
                        </div>
                    )
                })}
                <span className={styles.detail}>{proposal
                    ? 'For each extra player, Pancake subtracts one of the lowest player values in that roster section.'
                    : 'Curved package totals · required cuts included'}</span>
                <div className={styles.assets}>
                    {orderTradeAssets(analysis.assets, tradeAnalysisAssetOrder).map((asset) => {
                        const player = players.find(item => item.players.id === asset.assetId)?.players
                        const pick = analysedPick(asset)
                        return (
                            <div key={`${asset.kind}:${asset.assetId}`} className={styles.assetRow}>
                                <div className={styles.assetHeading}>
                                    {asset.kind === 'player' ? <TradePlayerLink compact playerId={asset.assetId} name={asset.label} nbaId={player?.nba_id} team={player?.nba_team}
                                        positions={player?.eligible_positions ?? (player?.position ? [player.position] : [])}
                                        injuryStatus={player?.injury_status} yearsExp={player?.years_exp} careerGames={player?.career_regular_season_games}
                                        stats={<span className={cx(styles.assetValue, oneLine)}>{assetValueLine(asset, analysis.strategy)}</span>} /> : <div className={styles.assetCopy}>
                                        <span className={styles.assetName} style={proposal ? undefined : { WebkitLineClamp: 2 }} aria-label={pick ? tradeAnalysisPickLabel(pick, true) : undefined}>
                                            {pick ? <>{pickLabel(pick.seasonYear, pick.round)}{pickSlotText(pick)}{` · ${pick.originalTeamName}`}</> : asset.label}
                                        </span>
                                        <span className={cx(styles.assetValue, oneLine)}>{assetValueLine(asset, analysis.strategy)}</span>
                                    </div>}
                                </div>
                            </div>
                        )
                    })}
                </div>
            </div>
        </div>
    )
}

function assetValueLine(asset: DynastyTradeAnalysis['assets'][number], strategy: DynastyTradeAnalysis['strategy']): string {
    const range = asset.ranges[strategy]
    return `Trade value ${formatTradeValue(curvedAssetValue(asset, strategy))} · Source ${formatTradeValue(asset.values[strategy])}${range ? ` · ${formatTradeValue(curveTradeValue(range.low))}–${formatTradeValue(curveTradeValue(range.high))}` : ''}`
}

function signed(value: number, proposal: boolean): string {
    const text = formatTradeValue(value)
    if (value > 0) return `+${text}`
    return proposal ? text.replace(/^-/, '−') : text
}
