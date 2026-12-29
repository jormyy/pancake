import { useRef } from 'react'
import { Card } from '@/components/ui/Card'
import MaterialIcons from '@/components/ui/MaterialIcons'
import { SectionBand } from '@/components/ui/SectionBand'
import { colors, controlSize } from '@/constants/tokens'
import { useMyDeadlines, type DeadlineSettings } from '@/hooks/use-my-deadlines'
import type { DeadlineRow } from '@/lib/league/deadlines'
import { Link } from '@/lib/navigation'
import styles from './MyDeadlines.module.css'

export type { DeadlineSettings }

function DeadlineLink({ row, href, destination }: { row: DeadlineRow; href: string; destination: string }) {
    const label = [row.title, row.count, row.detail, `Open ${destination}`].filter(Boolean)
        .map(part => part?.replace(/\.$/, '').replace(/\n/g, '. ')).join('. ')
    return <Link href={href} aria-label={label} className={styles.link}>
        <span className={styles.copy}>
            <span className={styles.title}>{row.title}</span>
            {row.detail && <span className={styles.detail}>{row.detail}</span>}
        </span>
        {row.count && <span className={styles.count}>{row.count}</span>}
        <MaterialIcons aria-hidden name="chevron-right" size={controlSize.icon.md} color={colors.textMuted} />
    </Link>
}

export function MyDeadlines({ settings }: { settings?: DeadlineSettings }) {
    const { data, status, pickups, failed, retry } = useMyDeadlines(settings)
    const rows = useRef<HTMLDivElement>(null)
    return <Card padding="none" elevated="none" style={{ overflow: 'hidden' }}>
        <SectionBand label="My deadlines" />
        <div role="status" aria-atomic="true" aria-busy={status === 'Checking…'} className={status ? styles.status : styles.srOnly}>
            {status ?? (failed ? 'Some deadlines are unknown.' : 'Deadlines updated.')}
        </div>
        <div ref={rows} className={styles.rows}>
            {pickups && <>
                <DeadlineLink href="/players?section=waivers" destination="Players, Waivers" row={data?.claims ?? { title: 'Waivers' }} />
                <DeadlineLink href="/players?section=players" destination="Players, player search" row={data?.adds ?? { title: 'Weekly adds' }} />
            </>}
            <DeadlineLink href="/trades?tab=offers" destination="Trades, Offers" row={data?.trades ?? { title: 'Trades' }} />
            {failed && <button type="button" className={styles.retry} aria-label="Retry deadlines" onClick={() => {
                rows.current?.querySelector('a')?.focus()
                retry()
            }}>Retry</button>}
        </div>
    </Card>
}
