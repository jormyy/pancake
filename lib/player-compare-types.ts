export type CompareGame = {
    id: string
    gameDate: string
    statsDate: string | null
    seasonYear: number
    didNotPlay: boolean
    gameFinal: boolean
    started: boolean
    isHome: boolean | null
    homeTeam: string
    awayTeam: string
    minutesPlayed: number | null
    points: number | null
    rebounds: number | null
    offensiveRebounds: number | null
    defensiveRebounds: number | null
    assists: number | null
    steals: number | null
    blocks: number | null
    turnovers: number | null
    personalFouls: number | null
    fieldGoalsMade: number | null
    fieldGoalsAttempted: number | null
    threePointersMade: number | null
    threePointersAttempted: number | null
    freeThrowsMade: number | null
    freeThrowsAttempted: number | null
    plusMinus: number | null
    doubleDouble: boolean
    tripleDouble: boolean
}

export type CompareBio = {
    playerId: string
    displayName: string
    status: string | null
    nbaId: string | null
    team: string | null
    position: string | null
    eligiblePositions: string[]
    jerseyNumber: string | null
    birthdate: string | null
    heightInches: number | null
    weightLb: number | null
    draftStatus: string | null
    draftYear: number | null
    draftRound: number | null
    draftOverallPick: number | null
    yearsExp: number | null
    careerRegularSeasonGames: number | null
    injuryStatus: string | null
    injuryReason: string | null
    injuryExpectedReturn: string | null
    dynastyRank: number | null
}

export type SeasonCoverage = {
    seasonYear: number
    firstRecorded: string | null
    lastRecorded: string | null
    recordedGames: number
    scheduledGames: number
}
