import { memo, useContext } from 'react'
import MaterialIcons from '@/components/ui/MaterialIcons'
import { isTaxiEligible } from '@pancake/core'
import { PlayerEligibilityContext } from '@/contexts/player-eligibility-context'
import { colors, componentTokens } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import styles from './PlayerEligibilityTags.module.css'

export const PlayerEligibilityTags = memo(function PlayerEligibilityTags({ yearsExp, careerGames, onTaxi = false, separated = false }: { yearsExp?: number | null; careerGames?: number | null; onTaxi?: boolean; separated?: boolean }) {
    const taxiSlots = useContext(PlayerEligibilityContext)
    const eligible = isTaxiEligible(yearsExp ?? null, careerGames ?? null)
    if (!(taxiSlots > 0 && (eligible || onTaxi))) return null
    const description = `${eligible ? 'Taxi eligible' : careerGames == null ? 'On taxi, eligibility unknown' : 'On taxi, no longer eligible'}, ${careerGames == null ? 'career games unknown' : `${careerGames} career regular-season games`}`
    const warning = onTaxi && !eligible && careerGames != null
    const foreground = warning ? colors.warningDark : colors.infoDark
    return <div className={styles.tag} aria-label={description} data-testid="player-eligibility-tags">
        {separated ? <span className={styles.separator}>·</span> : null}
        <MaterialIcons name="local-taxi" size={componentTokens.badge.label.lineHeight} color={foreground} />
        <span className={cx(styles.label, warning ? styles.warning : styles.info)}>{careerGames ?? '—'}</span>
    </div>
})
