import type { ComponentProps } from 'react'
import { Avatar } from '@/components/Avatar'
import { playerHeadshotUrl } from '@/lib/format'
import { playerIsBirthdayToday } from '@/lib/player-context'
import { controlSize, spacing } from '@/constants/tokens'
import styles from './PlayerAvatar.module.css'

type Props = Omit<ComponentProps<typeof Avatar>, 'uri'> & { nbaId?: string | null; birthdate?: string | null }

export function PlayerAvatar({ nbaId, birthdate, size, ...props }: Props) {
    const uri = nbaId && /^\d{3,10}$/.test(nbaId) ? playerHeadshotUrl(nbaId) : null
    const birthday = playerIsBirthdayToday(birthdate)
    const resolvedSize = size ?? controlSize.avatar.lg
    const badgeSize = resolvedSize >= controlSize.avatar.lg ? controlSize.badge.height + spacing.xxs : controlSize.badge.height
    return <div className={styles.wrap}>
        <Avatar {...props} size={size} uri={uri} />
        {birthday ? <div aria-label={`${props.name}'s birthday today`} className={styles.badge} style={{ width: badgeSize, height: badgeSize, borderRadius: badgeSize / 2 }}>
            <span className={styles.cake}>🎂</span>
        </div> : null}
    </div>
}
