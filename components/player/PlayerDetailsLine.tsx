import { memo } from 'react'
import { TeamLogo } from '@/components/TeamLogo'
import { componentTokens } from '@/constants/tokens'
import styles from './PlayerDetailsLine.module.css'

export const PlayerDetailsLine = memo(function PlayerDetailsLine({ team, positions, jersey, age }: { team?: string | null; positions: readonly string[]; jersey?: string | null; age?: string | null }) {
    let details = team ?? ''
    if (positions.length > 0) {
        const pos = positions.length === 1 ? positions[0] : positions.join(', ')
        if (pos) details = details ? `${details} · ${pos}` : pos
    }
    if (jersey) details = details ? `${details} · #${jersey}` : `#${jersey}`
    if (age) details = details ? `${details} · Age: ${age}` : `Age: ${age}`
    return <>
        {team ? <TeamLogo key={team} team={team} size={componentTokens.playerRow.metadata.lineHeight} fallback={false} /> : null}
        {details ? <span className={styles.details}>{details}</span> : null}
    </>
})
