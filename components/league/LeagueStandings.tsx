import { Badge } from '@/components/ui/Badge'
import { ListHeader } from '@/components/ui/ListHeader'
import { ScreenStatusScrollView as ScrollView } from '@/components/ui/ScreenStatusOverlay'
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react'
import { compareStandingsRows, type StandingRow } from '@/lib/scoring'
import { colors, controlSize, layout, spacing } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import { countLabel, formatPoints } from '@/lib/format'
import { ItemSeparator } from '@/components/ItemSeparator'
import { StatusEmptyState } from '@/components/EmptyState'
import tableStyles from '@/components/league/leagueTable.module.css'
import styles from './LeagueStandings.module.css'
import { usePageMetrics } from '@/components/ui'
import { Card } from '@/components/ui/Card'
import { SectionBand } from '@/components/ui/SectionBand'
import { Avatar } from '@/components/Avatar'
import type { LeagueStatus } from '@/types/database'
import type { StandingsSortKey, StandingsVisit } from '@/hooks/use-standings-visit'

const STANDINGS_LIST_ID = 'league-standings-results'

const SCROLL = { flex: 1 }
const CONTENT = { paddingTop: spacing.md, paddingBottom: spacing.md }
const TABLE_COLUMN = { width: '100%', maxWidth: layout.formMaxWidth + 2 * layout.pagePadX.regular, alignSelf: 'center', overflow: 'hidden' } as const
const HEADER = { gap: spacing.sm, paddingInline: spacing.lg }

const STANDINGS_SORT_LABELS: Record<StandingsSortKey, string> = {
    wins: 'wins',
    pf: 'points for',
    maxPf: 'maximum possible points for',
    pa: 'points against',
}

function sortDirectionLabel(direction: 'asc' | 'desc') {
    return direction === 'asc' ? 'ascending' : 'descending'
}

function defaultSortDirection(key: StandingsSortKey): 'asc' | 'desc' {
    return key === 'pa' ? 'asc' : 'desc'
}

function standingsSortAccessibilityLabel(key: StandingsSortKey, sortBy: StandingsSortKey, sortDir: 'asc' | 'desc') {
    const label = STANDINGS_SORT_LABELS[key]
    if (sortBy === key) {
        const nextDir = sortDir === 'asc' ? 'desc' : 'asc'
        return `Sort standings by ${label}. Currently sorted ${sortDirectionLabel(sortDir)}. Activate to sort ${sortDirectionLabel(nextDir)}.`
    }
    return `Sort standings by ${label}. Activates ${sortDirectionLabel(defaultSortDirection(key))} order.`
}

function standingsSortControlsAccessibilityLabel(sortBy: StandingsSortKey, sortDir: 'asc' | 'desc') {
    return `Standings sort controls, sorted by ${STANDINGS_SORT_LABELS[sortBy]} ${sortDirectionLabel(sortDir)}`
}

function standingsRowAccessibilityLabel(item: StandingRow, index: number, isMe: boolean, showMaxPf: boolean, showPa: boolean) {
    const parts = [
        `Rank ${index + 1}`,
        `${item.teamName}${isMe ? ', your team' : ''}`,
        `record ${countLabel(item.wins, 'win')}, ${item.losses} ${item.losses === 1 ? 'loss' : 'losses'}, ${countLabel(item.ties, 'tie')}`,
        `${formatPoints(item.pointsFor)} points for`,
    ]
    if (showMaxPf) parts.push(`${formatPoints(item.maxPointsFor)} maximum possible points for`)
    if (showPa) parts.push(`${formatPoints(item.pointsAgainst)} points against`)
    parts.push('Open roster')
    return parts.join(', ')
}

function standingsListAccessibilityLabel(status: LeagueStatus | undefined, count: number, sortBy: StandingsSortKey, sortDir: 'asc' | 'desc') {
    const phase =
        status === 'setup'
            ? 'Pre-draft standings'
            : status === 'drafting'
              ? 'Drafting standings'
              : status === 'playoffs'
                ? 'Playoff standings'
                : status === 'offseason'
                  ? 'Offseason standings'
                  : status === 'archived'
                    ? 'Final standings'
                    : 'Regular season standings'
    return `${phase}, ${countLabel(count, 'team')}, sorted by ${STANDINGS_SORT_LABELS[sortBy]} ${sortDirectionLabel(sortDir)}`
}

function standingsRecordLabel(item: StandingRow, showTies: boolean) {
    return showTies ? `${item.wins}-${item.losses}-${item.ties}` : `${item.wins}-${item.losses}`
}

function StandingsRow({
    ref,
    item,
    index,
    isMe,
    onClick,
    showMaxPf,
    showPa,
    showTies,
    narrow,
}: {
    ref?: Ref<HTMLButtonElement>
    item: StandingRow
    index: number
    isMe: boolean
    onClick: () => void
    showMaxPf: boolean
    showPa: boolean
    showTies: boolean
    narrow: boolean
}) {
    const label = standingsRowAccessibilityLabel(item, index, isMe, showMaxPf, showPa)
    const cell = cx(isMe ? styles.cellMe : styles.cell, narrow && styles.colNarrow)

    return (
        <button ref={ref} type="button" className={cx(styles.row, isMe ? tableStyles.rowMe : styles.rowHoverable)} onClick={onClick} aria-label={label}>
            <span className={isMe ? styles.rankMe : styles.rank}>{index + 1}</span>
            <div className={styles.fixed} aria-hidden>
                <Avatar name={item.teamName} size={controlSize.avatar.sm} />
            </div>
            <div className={styles.teamWrap}>
                <span className={isMe ? styles.teamNameMe : styles.teamName}>{item.teamName}</span>
                {isMe ? (
                    <div className={styles.fixed} aria-hidden>
                        <Badge size="small" variant="solid" color={colors.primary} label="You" />
                    </div>
                ) : null}
            </div>
            <span className={cell}>{standingsRecordLabel(item, showTies)}</span>
            <span className={cell}>{formatPoints(item.pointsFor)}</span>
            {showMaxPf ? <span className={cell}>{formatPoints(item.maxPointsFor)}</span> : null}
            {showPa ? <span className={cell}>{formatPoints(item.pointsAgainst)}</span> : null}
        </button>
    )
}

function SortHeader({
    sortKey,
    label,
    sortBy,
    sortDir,
    onSort,
    narrow,
}: {
    sortKey: StandingsSortKey
    label: string
    sortBy: StandingsSortKey
    sortDir: 'asc' | 'desc'
    onSort: (key: StandingsSortKey) => void
    narrow: boolean
}) {
    const active = sortBy === sortKey
    return (
        <button
            type="button"
            className={cx(styles.headerCell, narrow && styles.colNarrow)}
            onClick={() => onSort(sortKey)}
            aria-label={standingsSortAccessibilityLabel(sortKey, sortBy, sortDir)}
            aria-controls={STANDINGS_LIST_ID}
            aria-pressed={active}
        >
            <span className={active ? styles.headerTextActive : styles.headerText}>
                {label}{active ? (sortDir === 'asc' ? ' ▲' : ' ▼') : ''}
            </span>
        </button>
    )
}

function StandingsHeader({
    sortBy,
    sortDir,
    onSort,
    showMaxPf,
    showPa,
    narrow,
}: {
    sortBy: StandingsSortKey
    sortDir: 'asc' | 'desc'
    onSort: (key: StandingsSortKey) => void
    showMaxPf: boolean
    showPa: boolean
    narrow: boolean
}) {
    const sortControlsLabel = standingsSortControlsAccessibilityLabel(sortBy, sortDir)
    const sortProps = { sortBy, sortDir, onSort, narrow }
    return (
        <Fragment>
            <div className={styles.srOnly} role="status" aria-label={sortControlsLabel} aria-live="polite">
                <span className={styles.text}>{sortControlsLabel}</span>
            </div>
            <ListHeader interactive style={HEADER} role="toolbar" aria-label={sortControlsLabel}>
                <span className={styles.rankHeader} aria-label="Rank">#</span>
                <span className={styles.teamHeader} aria-label="Team name">Team</span>
                <SortHeader sortKey="wins" label="W-L" {...sortProps} />
                <SortHeader sortKey="pf" label="PF" {...sortProps} />
                {showMaxPf ? <SortHeader sortKey="maxPf" label="Max PF" {...sortProps} /> : null}
                {showPa ? <SortHeader sortKey="pa" label="PA" {...sortProps} /> : null}
            </ListHeader>
        </Fragment>
    )
}

function playoffTeamCount(teamCount: number) {
    return teamCount >= 10 ? 6 : 4
}

function PlayoffCutLine({ teamCount }: { teamCount: number }) {
    return (
        <div className={styles.playoffCutRow} role="separator" aria-label={`Playoff line: the top ${teamCount} teams qualify for the playoffs`}>
            <div className={styles.playoffCutRule} />
            <span className={styles.playoffCutLabel}>Playoff line</span>
            <div className={styles.playoffCutRule} />
        </div>
    )
}

export function StandingsTable({
    standings,
    leagueStatus,
    playoffEntrants,
    loading = false,
    myMemberId,
    onSelectTeam,
    visit,
    footer,
}: {
    standings: StandingRow[]
    leagueStatus?: LeagueStatus
    playoffEntrants?: number | null
    loading?: boolean
    myMemberId?: string
    onSelectTeam: (memberId: string, teamName: string) => void
    onOpenBracket?: () => void
    visit?: StandingsVisit
    footer?: ReactNode
}) {
    const [sortBy, setSortBy] = useState<StandingsSortKey>(visit?.sortBy ?? 'wins')
    const [sortDir, setSortDir] = useState<'asc' | 'desc'>(visit?.sortDir ?? 'desc')
    const scroll = useRef<HTMLDivElement>(null)
    const roster = useRef<HTMLButtonElement>(null)
    useLayoutEffect(() => {
        const node = scroll.current
        if (!node || !visit) return
        // DeferredContent mounts this scroller only with loaded rows. The browser clamps to its new range.
        node.scrollTop = visit.offset
        roster.current?.focus({ preventScroll: true })
        visit.roster = undefined
    }, [visit])
    useLayoutEffect(() => {
        if (visit) Object.assign(visit, { sortBy, sortDir })
    }, [visit, sortBy, sortDir])

    const { padX, usableWidth } = usePageMetrics()

    const showMaxPf = usableWidth >= 520
    const narrow = usableWidth < 440
    const showPa = usableWidth >= 340
    const showTies = standings.some((row) => row.ties > 0)

    useEffect(() => {
        if ((sortBy !== 'maxPf' || showMaxPf) && (sortBy !== 'pa' || showPa)) return
        setSortBy('pf')
        setSortDir(defaultSortDirection('pf'))
    }, [showMaxPf, showPa, sortBy])

    const sorted = useMemo(() => {
        return [...standings].sort((a, b) => {
            let cmp = 0
            switch (sortBy) {
                case 'wins': cmp = -compareStandingsRows(a, b); break
                case 'pf': cmp = a.pointsFor - b.pointsFor; break
                case 'maxPf': cmp = a.maxPointsFor - b.maxPointsFor; break
                case 'pa': cmp = a.pointsAgainst - b.pointsAgainst; break
            }
            return sortDir === 'asc' ? cmp : -cmp
        })
    }, [standings, sortBy, sortDir])

    function handleSort(key: StandingsSortKey) {
        if (sortBy === key) {
            setSortDir((d) => d === 'asc' ? 'desc' : 'asc')
        } else {
            setSortBy(key)
            setSortDir(defaultSortDirection(key))
        }
    }
    const listAccessibilityLabel = standingsListAccessibilityLabel(leagueStatus, sorted.length, sortBy, sortDir)

    const cutTeamCount = playoffEntrants ?? playoffTeamCount(sorted.length)
    const playoffCutIndex =
        sortBy === 'wins' && sortDir === 'desc' && sorted.length > cutTeamCount ? cutTeamCount : -1
    const emptyState = loading
        ? {
              message: '',
              description: '',
              'aria-label': 'Loading standings. Fetching teams, records, and point totals.',
          }
        : {
              message: 'No league members yet.',
              description: 'Invite managers to fill the standings table before the draft.',
              'aria-label': 'No league members yet. Invite managers to fill the standings table before the draft.',
          }

    const header = <StandingsHeader sortBy={sortBy} sortDir={sortDir} onSort={handleSort} showMaxPf={showMaxPf} showPa={showPa} narrow={narrow} />

    const tableBody = sorted.length ? (
        <div
            id={STANDINGS_LIST_ID}
            className={styles.list}
            role="list"
            aria-live="polite"
            aria-busy={loading ? true : undefined}
            aria-label={listAccessibilityLabel}
        >
            {sorted.map((item, index) => (
                <Fragment key={item.memberId}>
                    {index === playoffCutIndex ? (
                        <PlayoffCutLine teamCount={cutTeamCount} />
                    ) : index > 0 ? (
                        <ItemSeparator />
                    ) : null}
                    <div className={styles.list} role="listitem">
                        <StandingsRow
                            ref={visit?.roster === item.memberId ? roster : undefined}
                            item={item}
                            index={index}
                            isMe={item.memberId === myMemberId}
                            onClick={() => {
                                if (visit) visit.roster = item.memberId
                                onSelectTeam(item.memberId, item.teamName)
                            }}
                            showMaxPf={showMaxPf}
                            showPa={showPa}
                            showTies={showTies}
                            narrow={narrow}
                        />
                    </div>
                </Fragment>
            ))}
        </div>
    ) : (
        <StatusEmptyState id={STANDINGS_LIST_ID} loading={loading} {...emptyState} />
    )

    return (
        <ScrollView
            ref={scroll}
            style={SCROLL}
            contentContainerStyle={{ ...CONTENT, paddingInline: padX }}
            // At unmount the tools row is already gone, so the browser may have reduced the offset by its height.
            onScroll={({ offset }) => { if (visit) visit.offset = Math.max(0, offset) }}
        >
            <Card padding="none" elevated="none" style={TABLE_COLUMN}>
                <SectionBand
                    label="Standings"
                    detail={<span className={styles.bandDetail}>{countLabel(sorted.length, 'team')}</span>}
                />
                {header}
                {tableBody}
            </Card>
            {footer}
        </ScrollView>
    )
}
