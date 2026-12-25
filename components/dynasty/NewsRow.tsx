import type { ReactNode } from 'react'
import { PlayerRowContent } from '@/components/player/PlayerRowContent'
import { cx } from '@/lib/cx'
import type { DynastyNewsItem } from '@/lib/dynasty'
import styles from './NewsRow.module.css'

export function NewsRow({ item, dateLabel, onYourTeam = false }: { item: DynastyNewsItem; dateLabel: string; onYourTeam?: boolean }) {
    const label = onYourTeam ? `${item.title}. Your team.` : item.title
    const body: ReactNode = <>
        <div className={styles.newsTopLine}>
            <span className={styles.newsDate}>{dateLabel}</span>
            {onYourTeam ? <span className={styles.yourTeamTag} aria-label="Your team">Your team</span> : null}
        </div>
        <span className={styles.newsTitle}>{item.title}</span>
        <span className={styles.newsSummary}>{item.summary}</span>
        {item.playerName ? (
            <div className={styles.newsPlayerRow}>
                <PlayerRowContent name={item.playerName} nbaId={item.playerNbaId} team={item.playerTeam} positions={item.playerPosition ? [item.playerPosition] : []} yearsExp={item.playerYearsExp} careerGames={item.playerCareerGames} injuryStatus={item.playerInjuryStatus} />
            </div>
        ) : null}
    </>
    const className = cx(styles.newsRow, onYourTeam && styles.yourTeam)
    // react-native-web's Linking opened the story in a new tab.
    return item.url
        ? <a href={item.url} target="_blank" rel="noopener noreferrer" className={cx(className, styles.link)} aria-label={label}>{body}</a>
        : <div className={className} aria-label={label}>{body}</div>
}
