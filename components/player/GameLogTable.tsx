import { formatPoints } from '@/lib/format-points'
import { Sheet } from '@/components/ui/Sheet'
import MaterialIcons from '@/components/ui/MaterialIcons'
import { colors, controlSize } from '@/constants/tokens'
import { memo, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type Ref } from 'react'
import { cx } from '@/lib/cx'
import styles from './GameLogTable.module.css'
import type { GameLogEntry } from '@/lib/players'
import { dateFormatter } from '@/lib/date-format'

type Props = {
    ref?: Ref<HTMLDivElement>
    loadingHeight?: number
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
    return shortMonthDay.format(new Date(2000, month - 1, day))
}

function fmtShot(made: number | null, attempted: number | null): string {
    if (made == null && attempted == null) return '—'
    if (made == null || attempted == null) return `${made ?? '—'}/${attempted ?? '—'}`
    return `${made}-${attempted}`
}

// The stat record can be replaced while a game is open or its row has focus.
function gameKey(game: GameLogEntry) {
    return 'nbaGameId' in game && typeof game.nbaGameId === 'string' ? game.nbaGameId : game.gameId
}

const columns = ['FP', 'MIN', 'PTS', 'REB', 'AST', 'STL', 'BLK', '3PM', 'TO', 'FG', 'FT', '+/−'] as const

function boxScore(game: GameLogEntry, points: Map<string, number> | null) {
    return {
        FP: formatPoints(points?.get(game.gameId)), MIN: game.minutes?.toFixed(1) ?? '—',
        PTS: game.points ?? '—', REB: game.rebounds ?? '—', AST: game.assists ?? '—',
        STL: game.steals ?? '—', BLK: game.blocks ?? '—', '3PM': game.threeMade ?? '—', TO: game.turnovers ?? '—',
        FG: fmtShot(game.fgMade, game.fgAttempted), FT: fmtShot(game.ftMade, game.ftAttempted),
        '+/−': game.plusMinus != null && game.plusMinus > 0 ? `+${game.plusMinus}` : game.plusMinus ?? '—',
    }
}

export const GameLogTable = memo(function GameLogTable({
    ref, loadingHeight, games, fantasyPointsMap, hasMore, loadingMore, onLoadMore, loading = false, compact = false,
    error, onRetry, loadOnScroll = true, showHeading = true, previewCount, onShowAll, embedded = false,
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

    const [selected, setSelected] = useState<string | null>(null)
    const ordered = [...games].sort((a, b) => b.gameDate.localeCompare(a.gameDate))
    const previewing = previewCount != null && ordered.length > previewCount
    const rows = previewing ? ordered.slice(0, previewCount) : ordered
    const table = useRef<HTMLDivElement>(null)
    const advance = useRef<{ from: HTMLButtonElement; index: number } | null>(null)
    function reveal(event: MouseEvent<HTMLButtonElement>, expand: () => void) {
        advance.current = event.detail === 0 ? { from: event.currentTarget, index: rows.length } : null
        expand()
    }
    // The footer button can disappear after a keyboard request. Don't move focus if the reader went elsewhere.
    useLayoutEffect(() => {
        const request = advance.current
        if (!request || (!error && request.index >= rows.length)) return
        advance.current = null
        if (!error && (document.activeElement === document.body || document.activeElement === request.from)) {
            table.current?.querySelectorAll('button')[request.index]?.focus({ preventScroll: true })
        }
    }, [error, rows.length])
    const details = rows.find(game => gameKey(game) === selected)
    const score = details && !details.didNotPlay ? boxScore(details, fantasyPointsMap) : null
    const all = fantasyPointsMap ? columns : columns.slice(1)
    const visible = compact ? all.slice(0, -3) : all
    const cold = !rows.length && loading
    const frame = cx(styles.table, embedded && styles.embedded, compact && styles.compact, !fantasyPointsMap && styles.noFantasy)
    return (
        <div ref={ref} className={styles.section} aria-busy={loading || loadingMore}
            style={cold && loadingHeight ? { height: loadingHeight, overflow: 'clip' } : undefined}>
            {showHeading ? <span className={styles.heading} role="heading" aria-level={2}>Recent games</span> : null}
            <div ref={table} className={frame} data-testid="recent-games-table">
                <div className={styles.labels} aria-hidden="true">
                    <span className={styles.date}>{compact ? 'GAME' : 'DATE'}</span>
                    {!compact && <span className={styles.opponent}>OPP</span>}
                    {visible.map(label => <span key={label} data-stat={label}>{label}</span>)}
                </div>
                {rows.map(game => {
                    const key = gameKey(game)
                    const date = fmtDate(game.gameDate)
                    const opponent = game.opponent || '—'
                    const stats = game.didNotPlay ? null : boxScore(game, fantasyPointsMap)
                    const spoken = stats ? visible.map(label => `${label} ${stats[label]}`).join(', ') : 'Did not play'
                    return (
                        <button type="button" key={key} className={styles.row} data-testid={`game-log-row-${game.gameId}`}
                            aria-haspopup="dialog" aria-label={`${date} ${opponent}, ${spoken}, full box score`}
                            onClick={event => {
                                // A touch in WebKit does not focus the opener for the sheet's focus return.
                                event.currentTarget.focus({ preventScroll: true })
                                setSelected(key)
                            }}>
                            <span className={styles.date}>{date}</span>
                            <span className={styles.opponent}>
                                <span>{opponent}</span>
                                <MaterialIcons name="chevron-right" aria-hidden size={controlSize.icon.sm} color={colors.textMuted} />
                            </span>
                            {stats ? visible.map(label => (
                                <span key={label} data-stat={label} data-testid={label === 'MIN' ? `game-minutes-${game.gameId}` : undefined}>{stats[label]}</span>
                            )) : <span className={styles.dnp}>DNP</span>}
                        </button>
                    )
                })}
                {!rows.length && <span className={styles.pageStatus} role="status">{cold ? 'Loading recent games…' : error ? 'Recent games unavailable.' : 'No games available.'}</span>}
                {cold && Array.from({ length: (previewCount ?? 10) - 1 }, (_, i) => <div key={i} aria-hidden className={styles.placeholder} />)}
            </div>
            {error && !loading ? <div className={styles.pageStatus}>
                <span>Could not load recent games. {error}</span>
                {onRetry && <button type="button" aria-label="Retry recent games" onClick={onRetry} className={styles.loadMoreBtn}>Retry</button>}
            </div> : null}
            {previewing && onShowAll ? (
                <button type="button" className={styles.loadMoreBtn} onClick={event => reveal(event, onShowAll)} aria-label="Show all games">Show all games</button>
            ) : !previewing && rows.length > 0 && !error ? (
                <div ref={endRef} data-testid="game-log-end" className={styles.pageStatus}>
                    {!hasMore ? <span>All games shown.</span>
                        : loading || loadingMore ? <span role="status">Loading recent games…</span> : null}
                    {hasMore && !automatic && (
                        <button type="button" className={styles.loadMoreBtn} onClick={event => reveal(event, onLoadMore)}
                            disabled={loadingMore || loading} aria-label="Load more games"
                            aria-disabled={loadingMore || loading} aria-busy={loadingMore || loading}>
                            {loadingMore ? 'Loading…' : 'Load more games'}
                        </button>
                    )}
                </div>
            ) : null}
            {details && <Sheet visible onClose={() => setSelected(null)} title={`${fmtDate(details.gameDate)} ${details.opponent || '—'}`}>
                {score ? <div className={styles.boxScore}>
                    {all.map(label => <div key={label} className={styles.stat} data-stat={label}>
                        <span className={cx(styles.statValue, label === 'FP' && styles.highlight)}>{score[label]}</span>
                        <span>{label}</span>
                    </div>)}
                </div> : <span className={styles.dnp}>DNP · Did not play</span>}
            </Sheet>}
        </div>
    )
})
