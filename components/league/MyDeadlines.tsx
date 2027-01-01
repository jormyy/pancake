import { useRef } from 'react'
import { Card } from '@/components/ui/Card'
import MaterialIcons from '@/components/ui/MaterialIcons'
import { colors, controlSize } from '@/constants/tokens'
import { useMyDeadlines, type DeadlineSettings } from '@/hooks/use-my-deadlines'
import { cx } from '@/lib/cx'
import type { DeadlineRow } from '@/lib/league/deadlines'
import { Link } from '@/lib/navigation'
import styles from './MyDeadlines.module.css'

export type { DeadlineSettings }

function DeadlineLink({ row, href, destination, className = styles.link, updating = false }: {
    row: DeadlineRow
    href: string
    destination: string
    className?: string
    updating?: boolean
}) {
    const label = [row.title, row.count, row.detail, `Open ${destination}`].filter(Boolean)
        .map(part => part?.replace(/\.$/, '').replace(/\n/g, '. ')).join('. ')
    return <Link href={href} aria-label={label} className={className}>
        <span className={styles.copy}>
            <span className={styles.title}>{row.title}</span>
            {row.detail && <span className={styles.detail}>{row.detail}</span>}
        </span>
        {row.count && <span className={cx(styles.count, updating && styles.countUpdating)}>{row.count}</span>}
        <MaterialIcons aria-hidden name="chevron-right" size={controlSize.icon.md} color={colors.textMuted} />
    </Link>
}

export function MyDeadlines({ settings }: { settings?: DeadlineSettings }) {
    const { data, status, pickups, failed, retry } = useMyDeadlines(settings)
    const rows = useRef<HTMLDivElement>(null)
    const updating = status === 'Updating…'
    const busy = status === 'Checking…' || updating
    return <Card padding="none" elevated="none" style={{ overflow: 'hidden' }}>
        <div className={styles.header}>
            <div className={styles.headerCopy}>
                <span role="heading" aria-level={2} className={styles.heading}>My deadlines</span>
                {status && !busy && <span aria-hidden className={styles.status}>{status}</span>}
            </div>
            {busy && !failed && <span aria-hidden className={styles.statusInline}>{status}</span>}
            {failed && <button type="button" className={styles.retry} aria-label="Retry deadlines" onClick={() => {
                rows.current?.querySelector('a')?.focus()
                retry()
            }}>Retry</button>}
        </div>
        <div role="status" aria-atomic="true" aria-busy={busy} className={styles.srOnly}>
            {status ?? (failed ? 'Some deadlines are unknown.' : 'Deadlines updated.')}
        </div>
        <div ref={rows} className={styles.rows}>
            {pickups && <>
                <DeadlineLink href="/players?section=waivers" destination="Players, Waivers" className={styles.claims} row={data?.claims ?? { title: 'Waivers' }} updating={updating} />
                <DeadlineLink href="/players?section=players" destination="Players, player search" className={styles.adds} row={data?.adds ?? { title: 'Weekly adds' }} updating={updating} />
            </>}
            <DeadlineLink href="/trades?tab=offers" destination="Trades, Offers" className={pickups ? styles.trades : styles.link} row={data?.trades ?? { title: 'Trades' }} updating={updating} />
        </div>
    </Card>
}
