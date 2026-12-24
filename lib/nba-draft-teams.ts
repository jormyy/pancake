import draftTeamsByYear from './nba-draft-teams.json'

const DRAFT_TEAMS = draftTeamsByYear as Record<string, string | undefined>

// Each year stores space-separated 3-letter NBA draft-night codes in overall-pick order (1..N).
export function nbaDraftTeam(draftYear: number | null | undefined, overallPick: number | null | undefined): string | null {
    if (draftYear == null || overallPick == null || !Number.isInteger(draftYear) || !Number.isInteger(overallPick) || overallPick < 1) {
        return null
    }
    const picks = DRAFT_TEAMS[String(draftYear)]
    if (!picks) return null
    const offset = (overallPick - 1) * 4
    if (offset + 3 > picks.length) return null
    return picks.slice(offset, offset + 3)
}
