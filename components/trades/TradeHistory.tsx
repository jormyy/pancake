import { useDeferredValue, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { colors, controlSize, spacing } from '@/constants/tokens'
import { Button } from '@/components/ui/Button'
import MaterialIcons from '@/components/ui/MaterialIcons'
import { ScreenStatusScrollView as ScrollView } from '@/components/ui/ScreenStatusOverlay'
import { TextField } from '@/components/ui/TextField'
import { historyStatuses, openingHistory, type HistoryFilters } from '@/lib/trade-history'
import type { TradeListItem } from '@/lib/trades-screen-model'
import { tradeListKey } from '@/lib/trades-screen-model'
import styles from './TradeHistory.module.css'

const title = (status: string) => status[0].toUpperCase() + status.slice(1)

type Props = {
    filters: HistoryFilters
    onChange: (filters: HistoryFilters) => void
    count?: number
    padX: number
    visit: { offset: number }
    loading: boolean
    offline: boolean
    failed: boolean
    rows: TradeListItem[]
    renderItem: (info: { item: TradeListItem; index: number }) => ReactNode
    loadMore?: () => void
    loadingMore: boolean
}

function Results({ padX, visit, renderItem, rows, loadMore, loadingMore, filters }: Props) {
    const scroll = useRef<HTMLDivElement>(null)
    const end = useRef<HTMLDivElement>(null)
    // Mount the first screen immediately. Never mistake the shorter initial layout for the end of a page.
    const complete = useDeferredValue(true, visit.offset > 0)
    useLayoutEffect(() => {
        if (scroll.current) scroll.current.scrollTop = visit.offset
    }, [visit, filters])
    useEffect(() => {
        if (!complete || !loadMore || loadingMore || !end.current || typeof IntersectionObserver === 'undefined') return
        const observer = new IntersectionObserver(entries => {
            if (entries.some(entry => entry.isIntersecting)) loadMore()
        }, { root: scroll.current, rootMargin: '0px 0px 40% 0px' })
        observer.observe(end.current)
        return () => observer.disconnect()
    }, [complete, loadMore, loadingMore])
    return <ScrollView ref={scroll} onScroll={({ offset }) => { visit.offset = offset }}
        contentContainerStyle={{ paddingInline: padX, paddingBottom: spacing['2xl'] }}>
        {(complete ? rows : rows.slice(0, 2)).map((item, index) => <div key={tradeListKey(item, index)} className={styles.row}>
            {renderItem({ item, index })}
        </div>)}
        {complete && loadMore ? <div ref={end} className={styles.more}>
            <Button title="Load more trades" variant="ghost" disabled={loadingMore} loading={loadingMore} onClick={loadMore} />
        </div> : null}
    </ScrollView>
}

export function TradeHistory(props: Props) {
    const { filters, onChange, count, padX, loading, failed, offline } = props
    const [text, setText] = useState(filters.search)
    const [draft, setDraft] = useState<HistoryFilters['statuses'] | null>(null)
    const input = useRef<HTMLInputElement>(null)
    const trigger = useRef<HTMLButtonElement>(null)
    const statuses = draft ?? filters.statuses
    const search = text.trim().replace(/\s+/g, ' ')
    const typing = search !== filters.search
    useEffect(() => {
        if (!typing || draft) return
        const timer = setTimeout(() => onChange({ ...filters, search }), search ? 180 : 0)
        return () => clearTimeout(timer)
    }, [filters, search, typing, draft, onChange])
    const close = () => {
        if (draft && (draft !== filters.statuses || typing)) onChange({ ...filters, search, statuses })
        setDraft(null)
        trigger.current?.focus()
    }
    const reset = () => {
        setText('')
        setDraft(null)
        onChange(openingHistory)
        input.current?.focus()
    }
    const summary = statuses.length === historyStatuses.length ? 'All statuses'
        : statuses.length <= 2 ? statuses.map(title).join(' + ') : `${statuses.length} statuses`
    // The parent keys History by visit and membership. During a lookup the previous results are visible,
    // but not actionable or available as a cursor for the new filters.
    const previous = useRef<Props | null>(null)
    const searching = typing || loading
    useLayoutEffect(() => {
        if (!searching) previous.current = failed ? null : props
    }, [searching, failed, props])
    const shown = searching ? previous.current : props
    const empty = !shown?.rows.some(item => item._type === 'trade')
    return <div className={styles.section} onKeyDown={event => { if (event.key === 'Escape' && draft) close() }}>
        <div className={styles.toolbar} style={{ paddingInline: padX }}>
            <div className={styles.search}>
                <MaterialIcons name="search" size={controlSize.icon.md} color={colors.textMuted} aria-hidden />
                <TextField ref={input} className={styles.input} value={text} placeholder="Player, pick or manager"
                    aria-label="Search by player, pick or manager" autoCapitalize="none" autoCorrect={false} maxLength={90}
                    onChange={value => { setText(value); setDraft(null); if (draft) onChange({ ...filters, statuses }) }} />
                {text ? <button type="button" aria-label="Clear search" className={styles.clear} onClick={() => {
                    setText(''); setDraft(null); onChange({ ...filters, search: '', statuses }); input.current?.focus()
                }}><MaterialIcons name="close" size={controlSize.icon.md} aria-hidden /></button> : null}
            </div>
            <div className={styles.filters}>
                <button type="button" ref={trigger} className={styles.pill} aria-expanded={Boolean(draft)}
                    onClick={() => draft ? close() : setDraft(statuses)}>
                    {summary}<MaterialIcons name="expand-more" size={controlSize.icon.sm} aria-hidden />
                </button>
                <button type="button" className={styles.pill} aria-pressed={filters.mine}
                    onClick={() => { setDraft(null); onChange({ search, statuses, mine: !filters.mine }) }}>
                    {filters.mine ? <MaterialIcons name="check" size={controlSize.icon.sm} aria-hidden /> : null}Mine
                </button>
                <span className={styles.count} aria-live="polite">{searching && !empty ? 'Searching trades…' : !draft && !failed && !offline && count != null
                    ? `${count} ${count === 1 ? 'trade' : 'trades'}` : null}</span>
            </div>
        </div>
        {draft ? <ScrollView contentContainerStyle={{ paddingInline: padX, paddingBottom: spacing.xl }}>
            <div className={styles.menu}>
                <div className={styles.actions}>
                    <Button title="All statuses" variant="ghost" onClick={() => setDraft(historyStatuses)} />
                    <Button title="Reset" variant="ghost" onClick={reset} />
                </div>
                <div className={styles.options}>
                    {historyStatuses.map(status => {
                        const checked = statuses.includes(status)
                        return <button type="button" key={status} className={styles.option} aria-pressed={checked}
                            disabled={checked && statuses.length === 1}
                            onClick={() => setDraft(historyStatuses.filter(item => item === status ? !checked : statuses.includes(item)))}>
                            {checked ? <MaterialIcons name="check" size={controlSize.icon.sm} aria-hidden /> : null}{title(status)}
                        </button>
                    })}
                </div>
                <Button title="Done" onClick={close} />
            </div>
        </ScrollView> : searching && empty ? <span role="status" className={styles.notice}>Searching trades…</span>
            : empty ? failed || offline ? null : <div className={styles.blank}>
                <span role="status" className={styles.notice}>No matching trades</span>
                <Button title="Reset filters" variant="outline" onClick={reset} />
            </div> : shown && <div className={styles.section} inert={searching} aria-busy={searching}>
                <Results {...shown} loadMore={searching ? undefined : shown.loadMore} />
            </div>}
    </div>
}
