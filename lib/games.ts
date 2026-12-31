export type NBAGameRow = {
    id: string
    nba_game_id: string | null
    home_team: string
    away_team: string
    home_score: number
    away_score: number
    status: string
    game_status_text: string | null
    game_date: string
    game_time?: string | null
    liveVerified?: boolean
    liveFeed?: {
        clockAt: number | null
        statsAt: number | null
        source: 'nba' | 'espn' | null
        players: string[]
        onCourt: string[]
    }
}

export type LiveStatLine = {
    source?: 'nba' | 'espn'
    onCourt?: boolean
    points: number
    rebounds: number
    assists: number
    steals: number
    blocks: number
    turnovers: number | null
    threeMade: number
    fgMade: number
    fgAttempted: number
    ftMade: number
    ftAttempted: number
    fouls: number
    doubleDouble: boolean
    tripleDouble: boolean
    minutesPlayed: number | null
    didNotPlay: boolean
}
