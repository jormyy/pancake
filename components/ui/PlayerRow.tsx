import { LineupPinTag } from '@/components/LineupPinTag'
import type { LineupPin } from '@/lib/lineup/pins'
import { LockedAssetNotice } from '@/components/roster/LockedAssetNotice'
import type { AssetLock } from '@/lib/locked-assets'
import { memo, type ReactNode } from 'react'
import { componentTokens } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import { playerHeadshotUrl } from '@/lib/format'
import { useJerseyNumber } from '@/hooks/use-jersey-number'
import { Avatar } from '@/components/Avatar'
import { PlayerDetailsLine } from '@/components/player/PlayerDetailsLine'
import { InjuryTag } from '@/components/InjuryTag'
import { PlayerEligibilityTags } from '@/components/player/PlayerEligibilityTags'
import { isTaxiEligible } from '@pancake/core'
import { usePlayerAge } from '@/hooks/use-player-age'
import { playerAgeDecimal, playerIsBirthdayToday } from '@/lib/player-context'
import styles from './PlayerRow.module.css'

export type PlayerRowProps = {
    lineupPin?: LineupPin
    locks?: readonly AssetLock[]
    playerId?: string | null
    name: string

    jerseyNumber?: string | null
    nbaId?: string | null
    headshotUrl?: string | null
    team?: string | null
    positions?: readonly string[]
    age?: number | null
    birthdate?: string | null
    yearsExp?: number | null
    careerGames?: number | null
    onTaxi?: boolean
    injuryStatus?: string | null
    stats?: ReactNode
    metadata?: ReactNode
    live?: boolean
    compact?: boolean
    variant?: 'compact' | 'standard' | 'table'
    showTags?: boolean
}

const EMPTY_LOCKS: readonly AssetLock[] = []
const EMPTY_POSITIONS: readonly string[] = []

const NBA_ID_RE = /^\d{3,10}$/

function birthdayPlayerName(name: string): string {
    return name.endsWith('s') ? `${name}'` : `${name}'s`
}

function renderPlayerRow(props: PlayerRowProps, resolvedJersey: string | null | undefined) {
    const {
        lineupPin, locks = EMPTY_LOCKS, playerId, name, nbaId, headshotUrl, team,
        positions = EMPTY_POSITIONS, age, birthdate, yearsExp, careerGames, onTaxi,
        injuryStatus, stats, metadata, live = false, variant, showTags = false,
    } = props
    const compact = variant ? variant === 'compact' : (props.compact ?? false)
    const avatarSize = componentTokens.playerRow[compact ? 'compact' : 'standard'].avatarSize
    const avatarUri = headshotUrl ?? (nbaId && NBA_ID_RE.test(nbaId) ? playerHeadshotUrl(nbaId) : null)
    const statsContent = typeof stats === 'string' || typeof stats === 'number'
        ? <span className={cx(styles.statText, live && styles.statLive, !compact && styles.oneLine)}>{stats}</span> : stats
    const experienceTag = !showTags ? null
        : yearsExp === 0 ? <div className={cx(styles.pill, styles.rookie)}><span className={styles.pillText} aria-label="Rookie" data-testid="player-experience-tag">R</span></div>
        : yearsExp != null && yearsExp > 0 ? <div className={cx(styles.pill, styles.year)}><span className={styles.pillText} aria-label={`Year ${yearsExp + 1}`} data-testid="player-experience-tag">{`Yr ${yearsExp + 1}`}</span></div>
        : null
    let detailsNode: ReactNode
    if (showTags) {
        if (birthdate !== undefined || age != null) {
            const decimal = birthdate ? playerAgeDecimal(birthdate) : null
            const ageText = decimal != null ? decimal.toFixed(1) : age != null ? String(age) : null
            detailsNode = <PlayerDetailsLine team={team} positions={positions} jersey={resolvedJersey} age={ageText} />
        } else {
            detailsNode = <DetailsWithFetchedAge team={team} positions={positions} jersey={resolvedJersey} playerId={playerId} nbaId={nbaId} />
        }
    } else {
        detailsNode = <PlayerDetailsLine team={team} positions={positions} jersey={resolvedJersey} />
    }
    const showEligibility = showTags && (Boolean(onTaxi) || isTaxiEligible(yearsExp ?? null, careerGames ?? null))
    const statsClass = variant === 'table' ? styles.tableStats : showTags ? styles.statsWithTags : styles.stats
    return <div className={cx(styles.row, compact && styles.rowCompact)} data-testid="player-row-content">
        <div className={styles.avatar} data-testid="player-row-avatar"><BirthdayAvatar name={name} uri={avatarUri} size={avatarSize} birthdate={birthdate} />{injuryStatus ? <InjuryTag status={injuryStatus} avatarSize={avatarSize} /> : null}</div>
        <div className={cx(styles.copy, compact && styles.copyCompact)}>
            {showTags ? <div className={styles.nameLine}>
                <span className={styles.name} data-testid="player-name-line">{name}</span>
                {experienceTag}
            </div> : <span className={styles.name} data-testid="player-name-line">{name}</span>}
            <div className={styles.metadata} data-testid="player-meta-line">
                {detailsNode}
                {locks.length > 0 ? <LockedAssetNotice locks={locks} /> : null}
                {lineupPin ? <LineupPinTag pin={lineupPin} /> : null}
                {metadata}
            </div>
            {stats != null || showEligibility ? <div className={statsClass} data-testid="player-stats-line">
                {stats == null ? null : showEligibility ? <div className={styles.statsContent}>{statsContent}</div> : statsContent}
                {showEligibility ? <PlayerEligibilityTags yearsExp={yearsExp} careerGames={careerGames} onTaxi={onTaxi} separated={stats != null && variant !== 'table'} /> : null}
            </div> : null}
        </div>
    </div>
}

function BirthdayAvatar({ name, uri, size, birthdate }: { name: string; uri: string | null; size: number; birthdate?: string | null }) {
    const birthday = playerIsBirthdayToday(birthdate)
    return <div className={styles.avatar}>
        <Avatar name={name} uri={uri} size={size} />
        {birthday ? <div aria-label={`${birthdayPlayerName(name)} birthday today`} className={styles.birthdayBadge}>
            <span className={styles.birthdayBadgeText}>🎂</span>
        </div> : null}
    </div>
}

export const PlayerRow = memo(function PlayerRow(props: PlayerRowProps) {
    if (!props.showTags && props.jerseyNumber === undefined && (props.playerId || props.nbaId)) {
        return <PlayerRowWithJersey {...props} />
    }
    return renderPlayerRow(props, props.showTags ? null : props.jerseyNumber)
})

function PlayerRowWithJersey(props: PlayerRowProps) {
    const jersey = useJerseyNumber(props.playerId, props.nbaId, props.jerseyNumber)
    return renderPlayerRow(props, jersey)
}

function DetailsWithFetchedAge({ team, positions, jersey, playerId, nbaId }: Pick<PlayerRowProps, 'team' | 'playerId' | 'nbaId'> & { positions: readonly string[]; jersey: string | null | undefined }) {
    const displayAge = usePlayerAge(playerId, undefined, undefined, nbaId)
    const ageText = displayAge ? (displayAge.decimal ? displayAge.value.toFixed(1) : String(displayAge.value)) : null
    return <PlayerDetailsLine team={team} positions={positions} jersey={jersey} age={ageText} />
}
