import { LockedAssetNotice } from '@/components/roster/LockedAssetNotice'
import { readAssetLocks, type AssetLock } from '@/lib/locked-assets'
import { ListHeader } from '@/components/ui/ListHeader'
import { Card } from '@/components/ui/Card'
import { pickSlot, pickSlotNumber, pickSpokenLabel } from '@/lib/picks'
import { pickSlotText } from '@/components/PickSlotText'
import { ScreenStatusScrollView as ScrollView } from '@/components/ui/ScreenStatusOverlay'
import { View, Text, StyleSheet } from 'react-native'
import { Fragment, useEffect, useMemo, useState } from 'react'
import { LeaguePickItem } from '@/lib/rookieDraft'
import { SectionBand } from '@/components/ui/SectionBand'
import { borderWidth, colors, fontWeight, layout, spacing, srOnly, table, textStyles, typeScale } from '@/constants/tokens'
import { countLabel } from '@/lib/format'
import { ItemSeparator } from '@/components/ItemSeparator'
import { EmptyState } from '@/components/EmptyState'
import { SegmentedControl, type SegmentOption } from '@/components/ui/SegmentedControl'
import { tableStyles } from '@/components/league/leagueTableStyles'
import { useWebViewport } from '@/hooks/use-web-viewport'
import { usePageMetrics } from '@/components/ui/Page'

type PickLedgerFilter = 'mine' | 'all' | 'traded'

const PICK_FILTER_OPTIONS: SegmentOption<PickLedgerFilter>[] = [
    { value: 'mine', label: 'Mine' },
    { value: 'all', label: 'All' },
    { value: 'traded', label: 'Traded' },
]
const PICK_FILTER_TAB_ID_BASE = 'draft-pick-filter'
const PICK_FILTER_PANEL_ID = 'draft-pick-results'

function effectivePickFilter(filter: PickLedgerFilter, hasMemberId: boolean): PickLedgerFilter {
    return filter === 'mine' && !hasMemberId ? 'all' : filter
}

function pickFilterOptions(hasMemberId: boolean) {
    return hasMemberId ? PICK_FILTER_OPTIONS : PICK_FILTER_OPTIONS.filter((option) => option.value !== 'mine')
}

function pickFilterGroupAccessibilityLabel(
    filter: PickLedgerFilter,
    totalCount: number,
    mineCount: number,
    tradedCount: number,
    hasMemberId: boolean,
    loading?: boolean,
) {
    const active =
        filter === 'mine' && hasMemberId
            ? loading ? 'my draft picks loading' : `my draft picks, ${countLabel(mineCount, 'pick')}`
            : filter === 'traded'
              ? loading ? 'traded draft picks loading' : `traded draft picks, ${countLabel(tradedCount, 'pick')}`
              : loading ? 'all draft picks loading' : `all draft picks, ${countLabel(totalCount, 'pick')}`
    return `Draft asset filters, showing ${active}`
}

// What sits above an item: the plain line between rows, a heavier rule where the round changes, or a gap where the year does.
type PickDivider = 'row' | 'round' | 'year'

type PicksBankItem =
    | { type: 'yearHeader'; year: number; id: string; divider: PickDivider | null }
    | { type: 'pick'; pick: LeaguePickItem; id: string; divider: PickDivider | null }

function PicksBankYearHeader({ year }: { year: number }) {
    return <SectionBand label={String(year)} decorative />
}

function PicksBankDivider({ kind }: { kind: PickDivider }) {
    if (kind === 'row') return <ItemSeparator />
    return (
        <View
            testID={`pick-${kind}-divider`}
            style={kind === 'year' ? styles.yearDivider : styles.roundDivider}
            aria-hidden
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
        />
    )
}

function pickRowLabel(pick: LeaguePickItem, isMine: boolean) {
    const owner = isMine ? 'You' : pick.currentTeamName
    const tradeState = pick.originalOwnerMemberId !== pick.currentOwnerMemberId ? 'traded pick' : 'original pick'
    return `${pickSpokenLabel(pick)}, from ${pick.originalTeamName}, owner ${owner}, ${tradeState}`
}

function PicksBankRow({
    pick,
    isMine,
    highlightMine,
    compact,
    landscapeDense,
    padX,
    locks,
}: {
    locks: readonly AssetLock[]
    pick: LeaguePickItem
    isMine: boolean
    highlightMine: boolean
    compact: boolean
    landscapeDense: boolean
    padX: number
}) {
    const mine = isMine && highlightMine
    const label = pickRowLabel(pick, isMine)
    return (
        <View
            style={[
                styles.picksBankRow,
                { paddingHorizontal: padX },
                landscapeDense && styles.picksBankRowLandscapeDense,
                mine && tableStyles.rowMe,
            ]}
            role="listitem"
            aria-label={label}
            accessibilityRole="text"
            accessibilityLabel={label}
        >
            {compact ? (
                // The narrow cell gives the slot a line of its own, so a lock icon beside the year cannot squeeze it out.
                <View style={[styles.picksBankRoundCompact, styles.pickLabelStacked]}>
                    <View style={styles.pickLabel}>
                        <Text style={[styles.picksBankRound, mine && tableStyles.textMe]} numberOfLines={1}>
                            {`${pick.seasonYear} R${pick.round}`}
                        </Text>
                        <LockedAssetNotice locks={locks} />
                    </View>
                    {pickSlot(pick) ? (
                        <Text style={[styles.picksBankRound, mine && tableStyles.textMe]} numberOfLines={1}>{pickSlotText(pick, '')}</Text>
                    ) : null}
                </View>
            ) : (
                <View style={[styles.pickLabel, styles.pickLabelWide]}>
                    <Text style={[styles.picksBankRound, mine && tableStyles.textMe]} numberOfLines={1}>
                        {`R${pick.round}`}
                        {pickSlotText(pick)}
                    </Text>
                    <LockedAssetNotice locks={locks} />
                </View>
            )}
            <View style={styles.picksBankFromWrap}>
                <Text style={[styles.picksBankFrom, mine && tableStyles.textMe]} numberOfLines={1}>
                    {pick.originalTeamName}
                </Text>
            </View>
            <Text style={[styles.picksBankOwner, mine && tableStyles.textMe]} numberOfLines={1}>
                {isMine ? 'You' : pick.currentTeamName}
            </Text>
        </View>
    )
}

function PicksBankColumns({ padX, compact }: { padX: number; compact: boolean }) {
    return (
        <ListHeader style={{ paddingHorizontal: padX }}>
            <Text style={[textStyles.tableHeader, styles.picksBankHeaderRound, compact && styles.picksBankRoundCompact]} numberOfLines={1} accessibilityLabel="Draft round">{compact ? 'Pick' : 'Round'}</Text>
            <Text style={[textStyles.tableHeader, styles.picksBankHeaderFrom]} accessibilityLabel="Original team">From</Text>
            <Text style={[textStyles.tableHeader, styles.picksBankHeaderOwner]} accessibilityLabel="Current owner">Owner</Text>
        </ListHeader>
    )
}

// A pick with no slot yet follows the slotted picks of its round.
function slotOrder(pick: LeaguePickItem): number {
    return pickSlotNumber(pick) ?? Number.MAX_SAFE_INTEGER
}

function comparePicks(a: LeaguePickItem, b: LeaguePickItem): number {
    return (
        a.seasonYear - b.seasonYear ||
        a.round - b.round ||
        slotOrder(a) - slotOrder(b) ||
        a.currentTeamName.localeCompare(b.currentTeamName) ||
        a.originalTeamName.localeCompare(b.originalTeamName) ||
        a.id.localeCompare(b.id)
    )
}

function PicksLedgerHeader({
    filter,
    onFilterChange,
    flatHasRows,
    compactColumns,
    totalCount,
    mineCount,
    tradedCount,
    hasMemberId,
    padX,
    loading,
    summary,
}: {
    summary: string | null
    filter: PickLedgerFilter
    onFilterChange: (filter: PickLedgerFilter) => void
    flatHasRows: boolean
    compactColumns: boolean
    totalCount: number
    mineCount: number
    tradedCount: number
    hasMemberId: boolean
    padX: number
    loading?: boolean
}) {
    const pickCountState = (count: number) => loading ? 'loading' : countLabel(count, 'pick')
    const totalStatLabel = loading ? 'Assets loading' : `${totalCount} total`
    const mineStatLabel = loading || !hasMemberId ? 'Mine loading' : `${mineCount} mine`
    const tradedStatLabel = loading ? 'Traded loading' : `${tradedCount} traded`
    const headerAccessibilityLabel = `Draft assets. ${totalStatLabel}. ${mineStatLabel}. ${tradedStatLabel}.`
    const filterAccessibilityLabel = pickFilterGroupAccessibilityLabel(filter, totalCount, mineCount, tradedCount, hasMemberId, loading)
    const options = pickFilterOptions(hasMemberId).map((option) => {
        const badge =
            option.value === 'mine'
                ? mineCount
                : option.value === 'traded'
                  ? tradedCount
                  : totalCount
        const accessibilityLabel =
            option.value === 'mine'
                ? `Show my draft picks, ${pickCountState(mineCount)}`
                : option.value === 'traded'
                  ? `Show traded draft picks, ${pickCountState(tradedCount)}`
                  : `Show all draft picks, ${pickCountState(totalCount)}`
        return { ...option, badge: loading ? undefined : badge, reserveBadge: true, accessibilityLabel }
    })

    return (
        <>
            <View
                style={[styles.picksLedgerIntro, { paddingHorizontal: padX }]}
                role="group"
                aria-label={headerAccessibilityLabel}
                aria-live="polite"
                aria-busy={loading ? true : undefined}
                accessibilityLabel={headerAccessibilityLabel}
                accessibilityLiveRegion="polite"
                accessibilityState={{ busy: loading }}
            >
                <Text style={srOnly} role="heading" aria-level={2} accessibilityRole="header">Draft assets</Text>
                <SegmentedControl
                    options={options}
                    value={filter}
                    onChange={onFilterChange}
                    accessibilityLabel={filterAccessibilityLabel}
                    idBase={PICK_FILTER_TAB_ID_BASE}
                    controlledPanelId={PICK_FILTER_PANEL_ID}
                    equalWidth
                />
                {summary ? <Text style={styles.pickSummary}>{summary}</Text> : null}
            </View>
            {flatHasRows ? <PicksBankColumns padX={padX} compact={compactColumns} /> : null}
        </>
    )
}

function pickEmptyCopy(filter: PickLedgerFilter, hasAnyPicks: boolean) {
    if (!hasAnyPicks) {
        return {
            message: 'No future draft picks to display.',
            description: 'Rookie pick assets appear here once the league creates them.',
        }
    }
    if (filter === 'mine') {
        return {
            message: 'No picks assigned to you yet.',
            description: 'Switch to All to inspect the full league draft asset ledger.',
        }
    }
    if (filter === 'traded') {
        return {
            message: 'No traded picks yet.',
            description: 'Completed pick trades will appear here with the original team and current owner.',
        }
    }
    return {
        message: 'No future draft picks to display.',
        description: 'Rookie pick assets appear here once the league creates them.',
    }
}

function pickListName(filter: PickLedgerFilter) {
    if (filter === 'mine') return 'My draft picks'
    if (filter === 'traded') return 'Traded draft picks'
    return 'All draft picks'
}

function pickListAccessibilityLabel(filter: PickLedgerFilter, count: number) {
    return `${pickListName(filter)}, ${countLabel(count, 'pick')}`
}

function pickListLoadingAccessibilityLabel(filter: PickLedgerFilter) {
    return `${pickListName(filter)} loading`
}

function pickListRefreshingAccessibilityLabel(filter: PickLedgerFilter, count: number) {
    return `${pickListName(filter)} loading, ${countLabel(count, 'pick')} currently shown`
}

function pickPanelAccessibilityLabel({
    listAccessibilityLabel,
    empty,
    loading,
    hasVisiblePicks,
}: {
    listAccessibilityLabel: string
    empty: { message: string; description: string }
    loading?: boolean
    hasVisiblePicks: boolean
}) {
    if (hasVisiblePicks && loading) return `${listAccessibilityLabel}. ${empty.description}`
    if (hasVisiblePicks) return `${listAccessibilityLabel} results`
    if (loading) return `${listAccessibilityLabel}. ${empty.description}`
    return `${listAccessibilityLabel} results. ${empty.message} ${empty.description}`
}

function pickFilterTabId(filter: PickLedgerFilter) {
    return `${PICK_FILTER_TAB_ID_BASE}-${filter}`
}

export function PicksBankList({
    picks,
    locks = [],
    myMemberId,
    loading,
}: {
    locks?: readonly AssetLock[]
    picks: LeaguePickItem[]
    myMemberId?: string
    loading?: boolean
}) {
    const [filter, setFilter] = useState<PickLedgerFilter>('mine')
    const { viewportWidth, viewportHeight, compactLandscape } = useWebViewport()
    const { padX } = usePageMetrics()
    const narrowRows = viewportWidth < 440
    const compactHeader = viewportHeight < 500 || narrowRows
    const compactRows = compactHeader || narrowRows
    const landscapeDenseRows = compactLandscape && !narrowRows
    const hasMemberId = Boolean(myMemberId)
    const activeFilter = effectivePickFilter(filter, hasMemberId)

    useEffect(() => {
        if (!hasMemberId && filter === 'mine') setFilter('all')
    }, [filter, hasMemberId])

    const mineCount = useMemo(
        () => myMemberId ? picks.filter((pick) => pick.currentOwnerMemberId === myMemberId).length : 0,
        [myMemberId, picks],
    )
    const tradedCount = useMemo(
        () => picks.filter((pick) => pick.originalOwnerMemberId !== pick.currentOwnerMemberId).length,
        [picks],
    )
    const visiblePicks = useMemo(() => {
        if (activeFilter === 'mine' && myMemberId) {
            return picks.filter((pick) => pick.currentOwnerMemberId === myMemberId)
        }
        if (activeFilter === 'traded') {
            return picks.filter((pick) => pick.originalOwnerMemberId !== pick.currentOwnerMemberId)
        }
        return picks
    }, [activeFilter, myMemberId, picks])

    const flatData = useMemo<PicksBankItem[]>(() => {
        const result: PicksBankItem[] = []
        let previous: LeaguePickItem | null = null
        for (const pick of [...visiblePicks].sort(comparePicks)) {
            const startsYear = previous?.seasonYear !== pick.seasonYear
            // The wide table names each year on a band, which is its year break; a phone row carries its year, so a gap marks the break.
            if (startsYear && !compactRows) {
                result.push({ type: 'yearHeader', year: pick.seasonYear, id: `year-${pick.seasonYear}`, divider: previous ? 'row' : null })
            }
            const yearDivider: PickDivider | null = compactRows ? (previous ? 'year' : null) : 'row'
            const divider = startsYear ? yearDivider : previous && previous.round !== pick.round ? 'round' : 'row'
            result.push({ type: 'pick', pick, id: pick.id, divider })
            previous = pick
        }
        return result
    }, [compactRows, visiblePicks])
    const hasVisiblePicks = visiblePicks.length > 0
    const listAccessibilityLabel = loading
        ? hasVisiblePicks
            ? pickListRefreshingAccessibilityLabel(activeFilter, visiblePicks.length)
            : pickListLoadingAccessibilityLabel(activeFilter)
        : pickListAccessibilityLabel(activeFilter, visiblePicks.length)
    const empty = loading
        ? {
              message: '',
              description: '',
          }
        : pickEmptyCopy(activeFilter, picks.length > 0)
    const panelAccessibilityLabel = pickPanelAccessibilityLabel({
        listAccessibilityLabel,
        empty,
        loading,
        hasVisiblePicks,
    })
    const originalPicks = myMemberId ? picks.filter((pick) => pick.originalOwnerMemberId === myMemberId) : []
    const retainedPicks = originalPicks.filter((pick) => pick.currentOwnerMemberId === myMemberId)
    const years = originalPicks.map((pick) => pick.seasonYear)
    const firstYear = Math.min(...years)
    const lastYear = Math.max(...years)
    const yearRange = firstYear === lastYear ? String(firstYear) : `${firstYear}–${lastYear}`
    const summary = originalPicks.length === 0 || loading ? null
        : retainedPicks.length === originalPicks.length
            ? `You own all your picks, ${yearRange}`
            : `You own ${retainedPicks.length} of your ${originalPicks.length} picks, ${yearRange}`
    const ledgerHeader = (
        <PicksLedgerHeader
            summary={summary}
            filter={activeFilter}
            onFilterChange={setFilter}
            flatHasRows={flatData.length > 0}
            compactColumns={compactRows}
            totalCount={picks.length}
            mineCount={mineCount}
            tradedCount={tradedCount}
            hasMemberId={hasMemberId}
            padX={padX}
            loading={loading}
        />
    )

    return (
        <ScrollView
            style={styles.picksBankScroll}
            contentContainerStyle={[styles.picksBankContent, styles.column, { paddingHorizontal: padX }]}
            removeClippedSubviews={false}
        >
            <Card padding="none" elevated="none" style={styles.tableCard}>
            {ledgerHeader}
            <View
                nativeID={PICK_FILTER_PANEL_ID}
                role="tabpanel"
                aria-live="polite"
                aria-busy={loading ? true : undefined}
                aria-label={panelAccessibilityLabel}
                aria-labelledby={pickFilterTabId(activeFilter)}
                accessibilityLabel={panelAccessibilityLabel}
                accessibilityState={{ busy: loading }}
                accessibilityLiveRegion="polite"
            >
                {flatData.length ? (
                    <View
                        role="list"
                        aria-label={listAccessibilityLabel}
                        accessibilityRole="list"
                        accessibilityLabel={listAccessibilityLabel}
                    >
                        {flatData.map((item) => (
                            <Fragment key={item.id}>
                                {item.divider ? <PicksBankDivider kind={item.divider} /> : null}
                                {item.type === 'yearHeader' ? (
                                    <PicksBankYearHeader year={item.year} />
                                ) : (
                                    <PicksBankRow
                                        pick={item.pick}
                                        locks={[...readAssetLocks(item.pick), ...locks.filter(lock => lock.assetKind === 'pick' && lock.assetId === item.pick.id)]}
                                        isMine={item.pick.currentOwnerMemberId === myMemberId}

                                        highlightMine={activeFilter !== 'mine'}
                                        compact={compactRows}
                                        landscapeDense={landscapeDenseRows}
                                        padX={padX}
                                    />
                                )}
                            </Fragment>
                        ))}
                    </View>
                ) : (
                    <View
                        role="status"
                        aria-live="polite"
                        aria-busy={loading ? true : undefined}
                        aria-label={panelAccessibilityLabel}
                        accessibilityLabel={panelAccessibilityLabel}
                        accessibilityState={{ busy: loading }}
                        accessibilityLiveRegion="polite"
                    >
                        <View style={loading ? { minHeight: 320 } : undefined}>{!loading ? <EmptyState message={empty.message} description={empty.description} fullScreen={false} /> : null}</View>
                    </View>
                )}
            </View>
            </Card>
        </ScrollView>
    )
}

const styles = StyleSheet.create({
    tableCard: { overflow: 'hidden' },
    column: { width: '100%', maxWidth: layout.formMaxWidth + 2 * layout.pagePadX.regular, alignSelf: 'center' },
    picksBankHeaderRound: { width: 120 },
    picksBankHeaderFrom: { flex: 1, marginLeft: spacing.lg },

    picksBankHeaderOwner: { flexShrink: 0, marginLeft: spacing.md, textAlign: 'right' },
    picksBankRow: {
        minHeight: table.rowHeightCompact,
        flexDirection: 'row',
        alignItems: 'center',
        paddingVertical: spacing.sm,
    },
    roundDivider: { height: borderWidth.strong, backgroundColor: colors.border },
    yearDivider: {
        height: spacing.lg,
        backgroundColor: colors.bgSubtle,
        borderTopWidth: borderWidth.thin,
        borderBottomWidth: borderWidth.thin,
        borderColor: colors.border,
    },
    picksBankRowLandscapeDense: {
        minHeight: 28,
        paddingVertical: spacing.xs,
    },
    pickLabel: { flexShrink: 0, flexDirection: 'row', alignItems: 'center', gap: spacing.xxs },
    pickLabelWide: { width: 120 },
    pickLabelStacked: { flexShrink: 0 },
    picksBankRound: { ...typeScale.row, flexShrink: 1, fontWeight: fontWeight.bold, color: colors.textSecondary },
    picksBankRoundCompact: { width: 88 },
    picksBankFromWrap: {
        flex: 1,
        minWidth: 0,
        marginLeft: spacing.lg,
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.sm,
    },
    picksBankFrom: { ...typeScale.small, flex: 1, minWidth: 0, color: colors.textSecondary },
    picksBankOwner: { ...typeScale.small, flexShrink: 1, maxWidth: '45%', marginLeft: spacing.md, textAlign: 'right', fontWeight: fontWeight.semibold, color: colors.textPrimary },
    pickSummary: { ...textStyles.body, marginTop: spacing.md },
    picksLedgerIntro: {
        paddingTop: spacing.md,
        paddingBottom: spacing.md,
    },
    picksBankScroll: { flex: 1 },
    picksBankContent: { paddingTop: spacing.md, paddingBottom: spacing.md },
})
