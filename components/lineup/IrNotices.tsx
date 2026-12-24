import { describeIrNotice, type IrNotice } from '@/lib/lineup/ir-notices'
import styles from './IrNotices.module.css'

export function IrNotices({ notices }: { notices: IrNotice[] }) {
    if (notices.length === 0) return null
    return <div className={styles.card} aria-label="Auto lineup roster notices">
        <span className={styles.heading}>Roster needs your call</span>
        {notices.map((notice) => {
            const { reason, action } = describeIrNotice(notice)
            return <div key={`${notice.playerId}:${notice.reason}`} className={styles.row}>
                <span className={styles.player}>{notice.playerName}</span>
                <span className={styles.reason}>{reason}</span>
                <span className={styles.action}>{action}</span>
            </div>
        })}
    </div>
}
