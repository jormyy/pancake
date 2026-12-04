import { LineupPinTag } from '@/components/LineupPinTag'
import type { LineupPin } from '@/lib/lineup/pins'
import { LockedAssetNotice } from '@/components/roster/LockedAssetNotice'
import type { AssetLock } from '@/lib/locked-assets'
import { memo, type ReactNode } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { colors, componentTokens, spacing, textStyles } from '@/constants/tokens'
import { PlayerAvatar } from '@/components/player/PlayerAvatar'
import { useJerseyNumber } from '@/hooks/use-jersey-number'
import { Avatar } from '@/components/Avatar'
import { PlayerDetailsLine } from '@/components/player/PlayerDetailsLine'
import { InjuryTag } from '@/components/InjuryTag'
import { PlayerEligibilityTags } from '@/components/player/PlayerEligibilityTags'
import { usePlayerAge } from '@/hooks/use-player-age'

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
    variant?: 'compact' | 'standard'
    showTags?: boolean
}

const EMPTY_LOCKS: readonly AssetLock[] = []
const EMPTY_POSITIONS: readonly string[] = []

export const PlayerRow = memo(function PlayerRow({ lineupPin, locks = EMPTY_LOCKS, playerId, name, jerseyNumber, nbaId, headshotUrl, team, positions = EMPTY_POSITIONS, age, birthdate, yearsExp, careerGames, onTaxi, injuryStatus, stats, metadata, live = false, compact = false, variant, showTags = false }: PlayerRowProps) {
    compact = variant ? variant === 'compact' : compact
    const jersey = useJerseyNumber(playerId, nbaId, showTags ? null : jerseyNumber)
    const avatarSize = componentTokens.playerRow[compact ? 'compact' : 'standard'].avatarSize
    const statsContent = typeof stats === 'string' || typeof stats === 'number'
        ? <Text style={live ? STAT_LIVE : styles.statText} numberOfLines={compact ? undefined : 1}>{stats}</Text> : stats
    return <View style={compact ? ROW_COMPACT : styles.row} testID="player-row-content">
        <View testID="player-row-avatar">{headshotUrl ? <Avatar name={name} uri={headshotUrl} size={avatarSize} /> : <PlayerAvatar name={name} nbaId={nbaId} size={avatarSize} />}<InjuryTag status={injuryStatus} avatarSize={avatarSize} /></View>
        <View style={compact ? COPY_COMPACT : styles.copy}>
            {/* With tags, the R or Yr tag sits right after the name. */}
            {showTags ? <View style={styles.nameLine}>
                <Text style={styles.name} testID="player-name-line" numberOfLines={1}>{name}</Text>
                <ExperienceTag yearsExp={yearsExp} />
            </View> : <Text style={styles.name} testID="player-name-line" numberOfLines={1}>{name}</Text>}
            <View style={compact ? META_COMPACT : styles.metadata} testID="player-meta-line">
                {showTags ? <DetailsWithAge team={team} positions={positions} jersey={jersey} playerId={playerId} nbaId={nbaId} birthdate={birthdate} age={age} />
                    : <PlayerDetailsLine team={team} positions={positions} jersey={jersey} />}
                {locks.length > 0 ? <LockedAssetNotice locks={locks} /> : null}
                <LineupPinTag pin={lineupPin} />
                {metadata}
            </View>
            {stats != null || showTags ? <View style={showTags ? STATS_WITH_TAGS : styles.stats} testID="player-stats-line">
                {stats == null ? null : showTags ? <View style={styles.statsContent}>{statsContent}</View> : statsContent}
                {/* The taxi tag ends the stats line, leaving the details line for team, positions and age. */}
                {showTags ? <PlayerEligibilityTags yearsExp={yearsExp} careerGames={careerGames} onTaxi={onTaxi} separated={stats != null} /> : null}
            </View> : null}
        </View>
    </View>
})

// Rows with tags add age to the details line; only they look up a birthdate.
function DetailsWithAge({ team, positions, jersey, playerId, nbaId, birthdate, age }: Pick<PlayerRowProps, 'team' | 'playerId' | 'nbaId' | 'birthdate' | 'age'> & { positions: readonly string[]; jersey: string | null | undefined }) {
    const displayAge = usePlayerAge(playerId, birthdate, age, nbaId)
    const ageText = displayAge ? (displayAge.decimal ? displayAge.value.toFixed(1) : String(displayAge.value)) : null
    return <PlayerDetailsLine team={team} positions={positions} jersey={jersey} age={ageText} />
}

// A small pill after the name, no taller than the name's line: green R for rookies, otherwise maple Yr N.
// Rookies carry R alone, so the year tag starts at Yr 2.
function ExperienceTag({ yearsExp }: Pick<PlayerRowProps, 'yearsExp'>) {
    if (yearsExp === 0) return <View style={ROOKIE_PILL}><Text style={ROOKIE_TEXT} accessibilityLabel="Rookie" testID="player-experience-tag">R</Text></View>
    return yearsExp != null && yearsExp > 0
        ? <View style={YEAR_PILL}><Text style={YEAR_TEXT} accessibilityLabel={`Year ${yearsExp + 1}`} testID="player-experience-tag">{`Yr ${yearsExp + 1}`}</Text></View>
        : null
}

const styles = StyleSheet.create({
    row: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: componentTokens.playerRow.standard.gap },
    compactRow: { gap: componentTokens.playerRow.compact.gap },
    copy: { flex: 1, minWidth: 0, gap: componentTokens.playerRow.standard.copyGap },
    compactCopy: { gap: componentTokens.playerRow.compact.copyGap },
    compactMetadata: { flexWrap: 'wrap' },
    name: { ...componentTokens.playerRow.name, flexShrink: 1, minWidth: 0 },
    experiencePill: { ...componentTokens.badge.experience, flexShrink: 0 },
    experienceText: componentTokens.badge.experienceLabel,
    rookiePill: { backgroundColor: colors.successLight },
    rookieText: { color: colors.successText },
    yearPill: { backgroundColor: colors.primaryLight },
    yearText: { color: colors.primaryDark },
    nameLine: { flexDirection: 'row', alignItems: 'center', gap: componentTokens.playerRow.metadataGap, minWidth: 0 },

    metadata: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: componentTokens.playerRow.metadataGap, minHeight: componentTokens.badge.inline.minHeight, minWidth: 0, marginTop: spacing.xxs },
    stats: { minHeight: textStyles.meta.lineHeight, minWidth: 0 },
    statsWithTags: { flexDirection: 'row', alignItems: 'center', gap: componentTokens.playerRow.metadataGap },
    // Lets long stats lines shrink and wrap so the taxi tag stays in view.
    statsContent: { flexShrink: 1, minWidth: 0 },
    statText: { ...componentTokens.playerRow.metadata, color: colors.primaryDark, fontVariant: ['tabular-nums'] },
    live: { color: colors.success },
})

const ROW_COMPACT = [styles.row, styles.compactRow]
const COPY_COMPACT = [styles.copy, styles.compactCopy]
const META_COMPACT = [styles.metadata, styles.compactMetadata]
const STAT_LIVE = [styles.statText, styles.live]
const STATS_WITH_TAGS = [styles.stats, styles.statsWithTags]
const ROOKIE_PILL = [styles.experiencePill, styles.rookiePill]
const ROOKIE_TEXT = [styles.experienceText, styles.rookieText]
const YEAR_PILL = [styles.experiencePill, styles.yearPill]
const YEAR_TEXT = [styles.experienceText, styles.yearText]
