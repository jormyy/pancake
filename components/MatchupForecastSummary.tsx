import type { MatchupForecastDisplay } from '@/types/matchup-forecast'
import styles from './MatchupForecastSummary.module.css'

export function MatchupForecastSummary({ forecast, myMemberId, opponentMemberId, error }: {
    forecast: MatchupForecastDisplay | null
    pending: boolean
    stale: boolean
    error: boolean
    myMemberId: string
    opponentMemberId: string
}) {
    const teams = [myMemberId, opponentMemberId].map(memberId => forecast?.teams.find(team => team.memberId === memberId))
    const finals = teams.map(team => Math.max(0, Number.isFinite(team?.projectedFinal) ? team!.projectedFinal! : Number.isFinite(team?.currentPoints) ? team!.currentPoints : 0))
    const total = finals[0] + finals[1]
    const probabilities = teams.map((team, index) => forecast?.tieProbability === 1 ? 0.5 : Math.max(0, Math.min(1,
        team?.winProbability != null && Number.isFinite(team.winProbability) ? team.winProbability : total > 0 ? finals[index] / total : 0.5)))
    const split = probabilities[0]
    const missingOdds = error ? 'n/a' : 'pending'
    const missing = forecast ? 'n/a' : missingOdds
    const projection = (index: number) => {
        const value = teams[index]?.projectedFinal
        return value != null && Number.isFinite(value) ? `${forecast?.missingInputs?.some(input => input.startsWith('Projection substituted:') && forecast.games?.some(game => game.memberId === teams[index]?.memberId && input === `Projection substituted: ${game.playerId}:${game.gameId}`)) ? '~' : ''}${Math.round(value)} proj` : missing === 'pending' ? missing : `${missing} proj`
    }
    // The view can be stale during an ordinary refresh. Only the forecast itself flags invalidated odds.
    const hasOdds = forecast && !forecast.stale
    const odds = (index: number) => hasOdds ? `${Math.round(probabilities[index] * 100)}% win` : missingOdds === 'pending' ? missingOdds : `${missingOdds} win`
    return <div className={styles.summary} data-testid="matchup-forecast">
        <span className={styles.value} data-testid="matchup-projection-left">{projection(0)}</span>
        <span className={styles.value} data-testid="matchup-odds-left">{odds(0)}</span>
        <div className={styles.bar} data-testid="matchup-probability-bar" role="img"
            aria-label={hasOdds ? `Win probability: ${odds(0)} to ${odds(1)}` : `Win probability ${missingOdds}`}>
            {hasOdds ? <>
                <div className={split >= 0.5 ? styles.leading : styles.trailing} style={{ flex: split }} />
                <div className={split < 0.5 ? styles.leading : styles.trailing} style={{ flex: 1 - split }} />
            </> : null}
        </div>
        <span className={styles.value} data-testid="matchup-odds-right">{odds(1)}</span>
        <span className={styles.value} data-testid="matchup-projection-right">{projection(1)}</span>
    </div>
}
