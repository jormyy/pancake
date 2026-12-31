import { useLayoutEffect, useRef } from 'react'
import type { RookieClassStatus, RookieProspect } from '@/lib/rookieDraft'
import { cx } from '@/lib/cx'
import { colors } from '@/constants/tokens'
import { TextField } from '@/components/ui/TextField'
import { ErrorBanner } from '@/components/ui/ErrorBanner'
import MaterialIcons from '@/components/ui/MaterialIcons'
import { Avatar } from '@/components/Avatar'
import { playerHeadshotUrl } from '@/lib/format'
import { InjuryTag } from '@/components/InjuryTag'
import { Badge } from '@/components/ui/Badge'
import type { Shortlist } from './useRookieShortlist'
import styles from './RookieTargets.module.css'

export function prospectDraftLabel(player: RookieProspect): string | undefined {
    const overall = player.draft_overall_pick ?? player.nba_draft_number
    if (overall == null) return undefined
    return player.draft_round != null ? `NBA draft #${overall} · Rd ${player.draft_round}` : `NBA draft #${overall}`
}

type ClassNotice = { title: string; body: string; empty: string; tone: 'info' | 'warning' }

export type ClassSummary = Pick<RookieClassStatus, 'draftYear' | 'state' | 'officialCount' | 'eligibleCount' | 'availableCount'>

export function rookieClassNotice(status: ClassSummary | null, classYear: number | null): ClassNotice | null {
    if (!status) return null
    const year = classYear ?? status.draftYear
    if (status.state === 'failed') {
        return {
            tone: 'warning',
            title: `The ${year} NBA draft class could not be loaded`,
            body: status.eligibleCount > 0
                ? `The official board did not load, so it cannot be checked. Players with a confirmed ${year} draft selection are still listed.`
                : 'The official board did not load. Prospects appear once the next import succeeds.',
            empty: 'The draft class is not available yet',
        }
    }
    if (status.state === 'not_imported') {
        return status.eligibleCount > 0 ? null : {
            tone: 'info',
            title: `The ${year} NBA draft class is not imported yet`,
            body: `Only players selected in the ${year} NBA draft can be picked. They appear here once the class loads.`,
            empty: 'The draft class is not available yet',
        }
    }
    if (status.state === 'incomplete') {
        return {
            tone: 'warning',
            title: `${status.eligibleCount} of ${status.officialCount} draftees confirmed`,
            body: `Some ${year} NBA draft selections are still being matched to players. Unmatched players cannot be picked yet.`,
            empty: 'Every confirmed draftee has been taken',
        }
    }
    if (status.availableCount === 0 && status.eligibleCount > 0) {
        return {
            tone: 'info',
            title: `Every ${year} draftee has been taken`,
            body: 'No eligible players remain in this class.',
            empty: 'Every draftee has been taken',
        }
    }
    return null
}

export type RookieTab = 'prospects' | 'shortlist' | 'board'

export function RookieTargets({ list, tab, onTab, query, onQuery, prospects, notice, onPick, commissioner, preparing = false }: {
    list: Shortlist
    tab: RookieTab
    onTab: (tab: RookieTab) => void
    query: string
    onQuery: (query: string) => void
    prospects: RookieProspect[]
    notice: ClassNotice | null
    onPick?: (player: RookieProspect) => void
    commissioner?: boolean
    preparing?: boolean
}) {
    const ranked = tab === 'shortlist'
    const count = list.ready && list.readable ? list.visible.length : null
    const rows = ranked ? list.visible : prospects
    const canEdit = list.ready && list.readable
    const buttons = useRef(new Map<string, HTMLButtonElement>())
    const focus = useRef<string | null>(null)
    useLayoutEffect(() => {
        if (!focus.current) return
        buttons.current.get(focus.current)?.focus()
        focus.current = null
    })
    function button(key: string) {
        return (node: HTMLButtonElement | null) => {
            if (node) buttons.current.set(key, node)
            else buttons.current.delete(key)
        }
    }
    function section(value: RookieTab, title: string) {
        const badge = value === 'shortlist' ? count : null
        return <button type="button" ref={button(value)} className={styles.tab} aria-pressed={tab === value}
            aria-label={`Show ${title.toLowerCase()}${badge == null ? '' : `, ${badge} available`}`}
            onClick={() => onTab(value)}>
            {title}{badge != null && <Badge size="count" variant="solid" color={colors.primary} label={badge} />}
        </button>
    }
    return <>
        <div className={styles.tabs}>
            {section('prospects', 'Prospects')}
            {section('shortlist', 'Shortlist')}
            {!preparing && section('board', 'Pick Board')}
        </div>
        <span role="status" className={styles.srOnly}>{list.announcement}</span>
        {tab !== 'board' && <>
            {list.problem && <ErrorBanner message={list.problem === 'save' ? 'Only saved until you leave.'
                : list.problem === 'read' ? 'Could not read your shortlist.' : 'Shortlist changed. Reload it before editing.'} onRetry={list.retry} />}
            {!ranked && <TextField className={styles.search} placeholder="Search prospects…" aria-label="Search prospects"
                value={query} onChange={onQuery} autoCorrect={false} />}
            <div key={tab} className={cx(styles.rows, preparing && styles.preparation)}>
                {notice && list.ready && <div className={cx(styles.notice, notice.tone === 'warning' && styles.warning)}>
                    <strong>{notice.title}</strong> {notice.body}
                </div>}
                {rows.map((player, index) => {
                    const { id, display_name: name } = player
                    const listed = list.ids.includes(id)
                    const draft = player.draft_overall_pick ?? player.nba_draft_number
                    const select = onPick && !(ranked && commissioner)
                    const label = commissioner ? 'Commish Pick' : 'Select'
                    return <div key={id} className={styles.row}>
                        {ranked ? <span className={styles.rank}>{index + 1}<span className={styles.srOnly}> of {rows.length}</span></span>
                            : <div className={styles.portrait}>
                                <Avatar size={32} name={name} uri={!preparing && player.nba_id && /^\d{3,10}$/.test(player.nba_id)
                                    ? playerHeadshotUrl(player.nba_id) : null} />
                                <InjuryTag status={player.injury_status} avatarSize={32} />
                            </div>}
                        <div className={styles.bio}>
                            <span>{name}</span>
                            <span className={styles.meta}>{[player.nba_team, player.position, draft && `NBA #${draft}`, !ranked && player.draft_round && `Rd ${player.draft_round}`].filter(Boolean).join(' · ')}</span>
                        </div>
                        <div className={styles.controls}>
                            {select && <button type="button" className={cx(styles.action, styles.select)} disabled={!list.ready}
                                aria-label={`${label} ${name}`} onClick={() => onPick(player)}>{label}</button>}
                            {!ranked ? <button type="button" className={styles.action} aria-pressed={listed} disabled={!canEdit}
                                aria-label={listed ? `Remove ${name} from shortlist` : `Add ${name} to shortlist`}
                                onClick={() => list.edit(id, listed ? 'remove' : 'add')}>{listed ? 'Listed ✓' : '+ List'}</button>
                                : (['up', 'down', 'remove'] as const).map(action => {
                                    const end = action === 'up' ? !index : action === 'down' && index === rows.length - 1
                                    const remove = action === 'remove'
                                    return <button type="button" key={action} ref={button(action + id)}
                                        className={styles.action} disabled={!canEdit} aria-disabled={end || !canEdit}
                                        aria-label={remove ? `Remove ${name} from shortlist` : `Move ${name} ${action}`}
                                        onClick={() => {
                                            if (end || !list.edit(id, action)) return
                                            const neighbor = rows[index + 1] ?? rows[index - 1]
                                            focus.current = remove ? neighbor ? action + neighbor.id : 'browse' : action + id
                                        }}>
                                        <MaterialIcons aria-hidden color={remove ? colors.textMuted : colors.primaryDark} name={remove ? 'close' : action === 'up' ? 'expand-less' : 'expand-more'} size={22} />
                                    </button>
                                })}
                        </div>
                    </div>
                })}
                {!rows.length && list.ready && (!ranked || list.readable) && <div className={styles.empty}>
                    {ranked ? list.ids.length ? 'None of your targets are available.' : 'Your shortlist is empty.'
                        : query.trim() ? 'No matching prospects' : notice?.empty ?? 'No prospects available'}
                    {ranked && <button type="button" className={styles.action} ref={button('browse')} onClick={() => {
                        onQuery(''); onTab('prospects'); focus.current = 'prospects'
                    }}>Browse prospects</button>}
                </div>}
                {ranked && <div className={styles.privacy}>Private on this device. Clearing site data removes your list.</div>}
            </div>
        </>}
    </>
}
