import { LineupPinTag } from '@/components/LineupPinTag'
import type { LineupPin } from '@/lib/lineup/pins'
import { LockedAssetNotice } from '@/components/roster/LockedAssetNotice'
import type { AssetLock } from '@/lib/locked-assets'
import { memo, type ReactNode } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { colors, componentTokens, controlSize, radii, spacing, textStyles, typeScale } from '@/constants/tokens'
import { playerHeadshotUrl } from '@/lib/format'
import { useJerseyNumber } from '@/hooks/use-jersey-number'
import { Avatar } from '@/components/Avatar'
import { PlayerDetailsLine } from '@/components/player/PlayerDetailsLine'
import { InjuryTag } from '@/components/InjuryTag'
import { PlayerEligibilityTags } from '@/components/player/PlayerEligibilityTags'
import { isTaxiEligible } from '@pancake/core'
import { usePlayerAge } from '@/hooks/use-player-age'
import { playerAgeDecimal, playerIsBirthdayToday } from '@/lib/player-context'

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
        ? <Text style={live ? styles.statLive : styles.statText} numberOfLines={compact ? undefined : 1}>{stats}</Text> : stats
    const experienceTag = !showTags ? null
        : yearsExp === 0 ? <View style={styles.rookiePill}><Text style={styles.rookieText} accessibilityLabel="Rookie" testID="player-experience-tag">R</Text></View>
        : yearsExp != null && yearsExp > 0 ? <View style={styles.yearPill}><Text style={styles.yearText} accessibilityLabel={`Year ${yearsExp + 1}`} testID="player-experience-tag">{`Yr ${yearsExp + 1}`}</Text></View>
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
    const statsStyle = variant === 'table' ? styles.tableStats : showTags ? styles.statsWithTags : styles.stats
    return <View style={compact ? styles.rowCompact : styles.row} testID="player-row-content">
        <View testID="player-row-avatar"><BirthdayAvatar name={name} uri={avatarUri} size={avatarSize} birthdate={birthdate} />{injuryStatus ? <InjuryTag status={injuryStatus} avatarSize={avatarSize} /> : null}</View>
        <View style={compact ? styles.copyCompact : styles.copy}>
            {showTags ? <View style={styles.nameLine}>
                <Text style={styles.name} testID="player-name-line" numberOfLines={1}>{name}</Text>
                {experienceTag}
            </View> : <Text style={styles.name} testID="player-name-line" numberOfLines={1}>{name}</Text>}
            <View style={styles.metadata} testID="player-meta-line">
                {detailsNode}
                {locks.length > 0 ? <LockedAssetNotice locks={locks} /> : null}
                {lineupPin ? <LineupPinTag pin={lineupPin} /> : null}
                {metadata}
            </View>
            {stats != null || showEligibility ? <View style={statsStyle} testID="player-stats-line">
                {stats == null ? null : showEligibility ? <View style={styles.statsContent}>{statsContent}</View> : statsContent}
                {showEligibility ? <PlayerEligibilityTags yearsExp={yearsExp} careerGames={careerGames} onTaxi={onTaxi} separated={stats != null && variant !== 'table'} /> : null}
            </View> : null}
        </View>
    </View>
}

function BirthdayAvatar({ name, uri, size, birthdate }: { name: string; uri: string | null; size: number; birthdate?: string | null }) {
    const birthday = playerIsBirthdayToday(birthdate)
    return <View>
        <Avatar name={name} uri={uri} size={size} />
        {birthday ? <View accessible accessibilityLabel={`${birthdayPlayerName(name)} birthday today`} pointerEvents="none" style={styles.birthdayBadge}>
            <Text style={styles.birthdayBadgeText}>🎂</Text>
        </View> : null}
    </View>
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

const styles = StyleSheet.create({
    row: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: componentTokens.playerRow.standard.gap },
    rowCompact: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: componentTokens.playerRow.compact.gap },
    copy: { flex: 1, minWidth: 0, gap: componentTokens.playerRow.standard.copyGap },
    copyCompact: { flex: 1, minWidth: 0, gap: componentTokens.playerRow.compact.copyGap },
    name: { ...componentTokens.playerRow.name, flexShrink: 1, minWidth: 0 },
    rookiePill: { ...componentTokens.badge.experience, flexShrink: 0, backgroundColor: colors.successLight },
    rookieText: { ...componentTokens.badge.experienceLabel, color: colors.successText },
    yearPill: { ...componentTokens.badge.experience, flexShrink: 0, backgroundColor: colors.primaryLight },
    yearText: { ...componentTokens.badge.experienceLabel, color: colors.primaryDark },
    nameLine: { flexDirection: 'row', alignItems: 'center', gap: componentTokens.playerRow.metadataGap, minWidth: 0 },
    metadata: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: componentTokens.playerRow.metadataGap, minHeight: componentTokens.badge.inline.minHeight, minWidth: 0, marginTop: spacing.xxs },
    stats: { minHeight: textStyles.meta.lineHeight, minWidth: 0 },
    statsWithTags: { minHeight: textStyles.meta.lineHeight, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: componentTokens.playerRow.metadataGap },
    tableStats: { flexDirection: 'row-reverse', justifyContent: 'space-between', alignItems: 'center' },
    statsContent: { flexShrink: 1, minWidth: 0 },
    statText: { ...componentTokens.playerRow.metadata, color: colors.primaryDark, fontVariant: ['tabular-nums'] },
    statLive: { ...componentTokens.playerRow.metadata, color: colors.success, fontVariant: ['tabular-nums'] },
    birthdayBadge: { position: 'absolute', right: -spacing.xs, top: -spacing.xs, width: controlSize.badge.height, height: controlSize.badge.height, borderRadius: radii.full, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.warningDark },
    birthdayBadgeText: { ...typeScale.micro },
})
