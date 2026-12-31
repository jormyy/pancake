import { formatPoints } from '@/lib/format-points'
import { ListHeader } from '@/components/ui/ListHeader'
import { memo, useEffect, useRef } from 'react'
import { cx } from '@/lib/cx'
import styles from './GameLogTable.module.css'
import type { GameLogEntry } from '@/lib/players'
import { useScrollEdges } from '@/components/ui/useScrollEdges'
import { dateFormatter } from '@/lib/date-format'

type Props = {
    games: GameLogEntry[]
    fantasyPointsMap: Map<string, number> | null
    hasMore: boolean
    loadingMore: boolean
    onLoadMore: () => void
    loading?: boolean
    compact?: boolean
    error?: string | null
    onRetry?: () => void
    loadOnScroll?: boolean
    showHeading?: boolean
    previewCount?: number
    onShowAll?: () => void
    embedded?: boolean
}

const shortMonthDay = dateFormatter('en-US', { month: 'short', day: 'numeric' })

function fmtDate(dateStr: string): string {
    if (!dateStr) return '—'
    const [, month, day] = dateStr.split('-').map(Number)
    const d = new Date(2000, month - 1, day)
    return shortMonthDay.format(d)
}

function fmtStat(val: number | null, dnp: boolean): string {
    if (dnp) return ''
    return val == null ? '—' : String(val)
}

function fmtShot(made: number | null, attempted: number | null, dnp: boolean): string {
    if (dnp) return ''
    if (made == null && attempted == null) return '—'
    if (made == null || attempted == null) return `${made ?? '—'}/${attempted ?? '—'}`
    return `${made}-${attempted}`
}

function fmtPM(val: number | null, dnp: boolean): string {
    if (dnp) return ''
    if (val == null) return '—'
    if (val > 0) return `+${val}`
    return String(val)
}

export const GameLogTable = memo(function GameLogTable({
    games,
    fantasyPointsMap,
    hasMore,
    loadingMore,
    onLoadMore,
    loading = false,
    compact = false,
    error,
    onRetry,
    loadOnScroll = true,
    showHeading = true,
    previewCount,
    onShowAll,
    embedded = false,
}: Props) {
    const endRef = useRef<HTMLDivElement>(null)
    const pageKey = games.map(game => game.gameId).join(',')
    const automatic = loadOnScroll && compact && typeof IntersectionObserver !== 'undefined'
    useEffect(() => {
        if (!automatic || !hasMore || loading || loadingMore || error || typeof IntersectionObserver === 'undefined') return
        const sentinel = endRef.current
        if (!sentinel) return
        let root = sentinel.parentElement
        while (root && !/(auto|scroll)/.test(getComputedStyle(root).overflowY)) root = root.parentElement
        let requested = false
        const observer = new IntersectionObserver(entries => {
            if (!entries.some(entry => entry.isIntersecting) || requested) return
            requested = true
            onLoadMore()
        }, { root, rootMargin: '0px 0px 180px 0px' })
        observer.observe(sentinel)
        return () => observer.disconnect()
    }, [automatic, hasMore, loading, loadingMore, error, pageKey, onLoadMore])
    const showFpts = fantasyPointsMap !== null
    const { trackRef, fade, onScroll } = useScrollEdges()

    const ordered = [...games].sort((a, b) => b.gameDate.localeCompare(a.gameDate))
    const previewing = previewCount != null && ordered.length > previewCount
    const rows = previewing ? ordered.slice(0, previewCount) : ordered

    const dateCell = cx(styles.cell, styles.dateCell, compact && styles.compactDateCell)
    const oppCell = cx(styles.cell, styles.oppCell, compact && styles.compactOppCell)
    const fptsCell = cx(styles.cell, styles.fptsCell, compact && styles.compactFptsCell)
    const numCell = cx(styles.cell, compact ? styles.compactNumCell : styles.numCell)
    const shotCell = cx(styles.cell, styles.shotCell)
    const content = (
        <div className={cx(styles.tableInner, compact && styles.compactTableInner)}>
            <ListHeader>
                <span className={cx(dateCell, styles.colHdr)}>DATE</span>
                <span className={cx(oppCell, styles.colHdr)}>OPP</span>
                {showFpts && <span className={cx(fptsCell, styles.colHdr)}>FP</span>}
                <span className={cx(numCell, styles.colHdr)}>MIN</span>
                <span className={cx(numCell, styles.colHdr)}>PTS</span>
                <span className={cx(numCell, styles.colHdr)}>REB</span>
                <span className={cx(numCell, styles.colHdr)}>AST</span>
                <span className={cx(numCell, styles.colHdr)}>STL</span>
                <span className={cx(numCell, styles.colHdr)}>BLK</span>
                <span className={cx(numCell, styles.colHdr)}>3PM</span>
                <span className={cx(numCell, styles.colHdr)}>TO</span>
                {!compact && <>
                    <span className={cx(shotCell, styles.colHdr)}>FG</span>
                    <span className={cx(shotCell, styles.colHdr)}>FT</span>
                    <span className={cx(numCell, styles.colHdr)}>+/-</span>
                </>}
            </ListHeader>

            {rows.map((g, i) => {
                const dnp = g.didNotPlay
                const fpts = dnp ? undefined : fantasyPointsMap?.get(g.gameId)
                return (
                    <div
                        data-testid={`game-log-row-${g.gameId}`}
                        key={'nbaGameId' in g && typeof g.nbaGameId === 'string' ? g.nbaGameId : g.gameId}
                        className={cx(styles.row, i < rows.length - 1 && styles.rowDivider)}
                    >
                        <span className={dateCell}>{fmtDate(g.gameDate)}</span>
                        <span className={cx(oppCell, styles.oneLine)}>
                            {g.opponent || '—'}
                        </span>
                        {showFpts && (
                            <span className={cx(fptsCell, fpts != null && styles.fptsValue, styles.oneLine)}>
                                {dnp ? 'DNP' : formatPoints(fpts ?? 0)}
                            </span>
                        )}
                        <span className={numCell} data-testid={`game-minutes-${g.gameId}`}>
                            {dnp ? 'DNP' : g.minutes == null ? '—' : g.minutes.toFixed(1)}
                        </span>
                        <span className={cx(numCell, dnp && styles.dnpText)}>
                            {dnp ? compact && !showFpts ? 'DNP' : '' : g.points}
                        </span>
                        <span className={numCell}>{fmtStat(g.rebounds, dnp)}</span>
                        <span className={numCell}>{fmtStat(g.assists, dnp)}</span>
                        <span className={numCell}>{fmtStat(g.steals, dnp)}</span>
                        <span className={numCell}>{fmtStat(g.blocks, dnp)}</span>
                        <span className={numCell}>{fmtStat(g.threeMade, dnp)}</span>
                        <span className={numCell}>{fmtStat(g.turnovers, dnp)}</span>
                        {!compact && <>
                            <span className={shotCell}>{fmtShot(g.fgMade, g.fgAttempted, dnp)}</span>
                            <span className={shotCell}>{fmtShot(g.ftMade, g.ftAttempted, dnp)}</span>
                            <span className={numCell}>{fmtPM(g.plusMinus, dnp)}</span>
                        </>}
                    </div>
                )
            })}
            {rows.length === 0 ? <div className={cx(styles.row, styles.emptyRow)}><span className={styles.emptyText}>{loading ? 'Loading recent games…' : error ? 'Recent games unavailable.' : 'No games available.'}</span></div> : null}
        </div>
    )

    return (
        <div className={styles.section} aria-busy={loading}>
            {showHeading ? <span className={styles.heading} role="heading" aria-level={2}>Recent games</span> : null}
            <div ref={trackRef} onScroll={onScroll} style={fade} className={cx(styles.tableFrame, embedded && styles.tableFrameEmbedded)} data-testid="recent-games-table">
                <div className={styles.tableContent}>{content}</div>
            </div>
            {previewing
                ? onShowAll ? <button type="button" className={styles.loadMoreBtn} onClick={onShowAll} aria-label="Show all games">
                    <span className={styles.loadMoreText}>Show all games</span>
                </button> : null
                : <div ref={endRef} data-testid="game-log-end" className={styles.pageStatus}>
                    {error && !loading ? <>
                        <span className={styles.loadMoreText}>Could not load recent games. {error}</span>
                        {onRetry ? <button type="button" aria-label="Retry recent games" onClick={onRetry} className={styles.loadMoreBtn}>
                            <span className={styles.loadMoreText}>Retry</span>
                        </button> : null}
                    </> : loading || loadingMore ? rows.length > 0 ? <span role="status" className={styles.loadMoreText}>Loading recent games…</span> : null
                        : !hasMore && rows.length > 0 ? <span className={styles.loadMoreText}>All games shown.</span> : null}
                </div>}
            {!previewing && hasMore && !automatic && !error && (
                <button
                    type="button"
                    className={styles.loadMoreBtn}
                    onClick={onLoadMore}
                    disabled={loadingMore || loading}
                    aria-label="Load more games"
                    aria-disabled={loadingMore || loading}
                    aria-busy={loadingMore || loading}
                >
                    <span className={styles.loadMoreText}>{loadingMore ? 'Loading…' : 'Load more games'}</span>
                </button>
            )}
        </div>
    )
})
