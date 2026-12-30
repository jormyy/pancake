type Scope = { season_id?: string; member_id?: string; date?: string | null; week?: number }
export type HomeSelection = { matchupId?: string; seasonId?: string | null; memberIds?: string[]; date?: string; week?: number; roundStartWeek?: number; roundEndWeek?: number }
type Hint = { topic: string; scopes?: Scope[] | null; details?: { resource: string }[] | null }
const topics = new Set(['roster', 'lineup', 'score', 'stat', 'player_stats', 'game', 'resources', 'inventory', 'announcement', 'forecast', 'settings', 'member', 'season'])
const knownTopics = new Set(['roster', 'lineup', 'score', 'stat', 'player_stats', 'game', 'resources', 'inventory', 'announcement', 'forecast', 'settings', 'member', 'season', 'trade', 'claim', 'draft', 'activity', 'profile'])
const scoreTopics = new Set(['score', 'stat', 'player_stats', 'game'])
const ignoredInventoryResources = new Set(['picks', 'claims', 'waivers', 'priority', 'faab', 'activity'])
const scoreTables = new Set(['nba_games', 'player_game_stats', 'matchups', 'matchup_totals'])
// Tables never read by view_home, view_context, or private.live_score_basis.
const homeIgnoredTables = new Set([
    'trade_value_cache',
    'search_cache_refresh_state',
    'player_season_averages',
    'player_projections',
    'sleeper_projection_rows',
    'fantasypros_projection_rows',
    'projection_sync_runs',
    'dynasty_rankings',
    'dynasty_news',
    'lineup_optimizer_settings',
    'notification_preferences',
    'league_player_taxi_exits',
    'league_member_taxi_exits',
])

export function homeHintAffects(hint: Hint, selection: HomeSelection): boolean {
    const topic = hint.topic
    const details = hint.details
    if (Array.isArray(details) && details.length > 0) {
        if (topic === 'score' || topic === 'resources') {
            let allAvg = true
            for (let i = 0; i < details.length; i++) if (details[i]?.resource !== 'averages') { allAvg = false; break }
            if (allAvg) return false
        } else if (topic === 'inventory') {
            let allIgnored = true
            for (let i = 0; i < details.length; i++) {
                const d = details[i]
                if (!d || !ignoredInventoryResources.has(d.resource)) { allIgnored = false; break }
            }
            if (allIgnored) return false
        }
    }
    const scopes = hint.scopes
    if (!Array.isArray(scopes) || scopes.length === 0 || !selection.seasonId) return true
    for (let i = 0; i < scopes.length; i++) if (!scopes[i] || typeof scopes[i] !== 'object') return true
    const isScore = scoreTopics.has(topic)
    const firstWeek = isScore ? selection.roundStartWeek ?? selection.week : selection.week
    const lastWeek = isScore ? selection.roundEndWeek ?? selection.week : selection.week
    for (let i = 0; i < scopes.length; i++) {
        const scope = scopes[i]
        if (scope.season_id && scope.season_id !== selection.seasonId) continue
        if (scope.week != null && firstWeek != null && lastWeek != null && (scope.week < firstWeek || scope.week > lastWeek)) continue
        if (topic === 'lineup' && scope.date && selection.date && scope.date !== selection.date) continue
        if (topic === 'roster' && scope.member_id && selection.memberIds?.length && !selection.memberIds.includes(scope.member_id)) continue
        return true
    }
    return false
}

export function homeVersionAffects(change: { topic: string; scope: Record<string, unknown> }, selection: HomeSelection): boolean {
    if (change.topic === 'catchup') return true
    const scope = change.scope
    if (scope.homeChanged === false) return false
    const rawTopics = Array.isArray(scope.topics) ? scope.topics : [change.topic]
    const rawHints = Array.isArray(scope.hints) ? scope.hints : null
    const tables = scope.tables
    let allTablesIgnored = false
    if (scope.homeChanged !== true && Array.isArray(tables) && tables.length > 0) {
        allTablesIgnored = true
        for (let i = 0; i < tables.length; i++) {
            const table = tables[i]
            if (typeof table !== 'string' || !homeIgnoredTables.has(table)) { allTablesIgnored = false; break }
        }
    }
    for (let i = 0; i < rawTopics.length; i++) {
        const raw = rawTopics[i]
        const topic = raw === 'members' ? 'member'
            : (raw === 'players' || raw === 'projections') ? 'resources'
            : raw === 'claims' ? 'claim' : raw
        if (typeof topic !== 'string' || !knownTopics.has(topic)) return true
        if (!topics.has(topic) || allTablesIgnored) continue
        if (topic === 'forecast' && selection.matchupId && Array.isArray(scope.forecastMatchupIds) && scope.forecastMatchupIds.length > 0) {
            let allStr = true
            let matched = false
            for (let j = 0; j < scope.forecastMatchupIds.length; j++) {
                const id = scope.forecastMatchupIds[j]
                if (typeof id !== 'string') { allStr = false; break }
                if (id === selection.matchupId) matched = true
            }
            if (allStr) {
                if (matched) return true
                continue
            }
        }
        if (!rawHints || rawHints.length === 0) return true
        let foundHint = false
        for (let j = 0; j < rawHints.length; j++) {
            const h = rawHints[j] as Hint | null
            if (h && typeof h === 'object' && h.topic === topic) {
                foundHint = true
                if (homeHintAffects(h, selection)) return true
            }
        }
        if (!foundHint) return true
    }
    return false
}


export function homeForecastOnly(change: { topic: string; scope: Record<string, unknown> }): boolean {
    if (change.topic === 'catchup') return false
    const names = Array.isArray(change.scope.topics) ? change.scope.topics : [change.topic]
    const tables = change.scope.tables
    if (names.length === 0 || !Array.isArray(tables) || tables.length === 0) return false
    for (let i = 0; i < names.length; i++) if (names[i] !== 'forecast') return false
    for (let i = 0; i < tables.length; i++) if (tables[i] !== 'matchup_forecasts') return false
    return true
}

export function mergeHomeForecast<T>(saved: T, update: unknown, version: string): T | undefined {
    const previous = saved as { context?: { leagueId?: string; seasonId?: string }; matchup?: { id?: string } }
    const patch = update as { section?: string; context?: { leagueId?: string; seasonId?: string; version?: unknown }; matchup?: { id?: string }; forecast?: unknown } | null
    if (!previous.context?.leagueId || !previous.context.seasonId || !previous.matchup?.id
        || patch?.section !== 'forecast' || !Object.hasOwn(patch, 'forecast')
        || patch.context?.leagueId !== previous.context.leagueId || patch.context?.seasonId !== previous.context.seasonId
        || String(patch.context?.version) !== version || patch.matchup?.id !== previous.matchup.id) return undefined
    return { ...saved, context: { ...previous.context, version: patch.context.version }, forecast: patch.forecast }
}


export function homeScoresOnly(change: { topic: string; scope: Record<string, unknown> }): boolean {
    if (change.topic === 'catchup') return false
    const names = Array.isArray(change.scope.topics) ? change.scope.topics : [change.topic]
    const tables = change.scope.tables
    if (names.length === 0 || !Array.isArray(tables) || tables.length === 0) return false
    for (let i = 0; i < names.length; i++) if (!scoreTopics.has(String(names[i]))) return false
    for (let i = 0; i < tables.length; i++) if (!scoreTables.has(String(tables[i]))) return false
    return true
}

export function mergeHomeScores<T>(saved: T, update: unknown, version: string): T | undefined {
    const previous = saved as { context?: { leagueId?: string; seasonId?: string }; matchup?: { id?: string }; selectedDate?: string; forecast?: unknown }
    const patch = update as { section?: string; context?: { leagueId?: string; seasonId?: string; version?: unknown }; matchup?: { id?: string }; selectedDate?: string; forecastStale?: unknown } & Record<string, unknown> | null
    if (!previous.context?.leagueId || !previous.context.seasonId || !previous.matchup?.id || !previous.selectedDate
        || patch?.section !== 'scores' || patch.context?.leagueId !== previous.context.leagueId
        || patch.context?.seasonId !== previous.context.seasonId || String(patch.context?.version) !== version
        || patch.matchup?.id !== previous.matchup.id || patch.selectedDate !== previous.selectedDate
        || !Array.isArray(patch.weekDays) || !Array.isArray(patch.leagueMatchups) || !Array.isArray(patch.todaysGames)
        || !Array.isArray(patch.startedTeams) || !Array.isArray(patch.liveBasis)
        || (Object.hasOwn(patch, 'liveGames') && !Array.isArray(patch.liveGames))
        || !patch.liveStats || typeof patch.liveStats !== 'object' || Array.isArray(patch.liveStats)
        || !patch.teamMatchups || typeof patch.teamMatchups !== 'object' || Array.isArray(patch.teamMatchups)
        || !(typeof patch.forecastStale === 'boolean' || patch.forecastStale === null)) return undefined
    const forecast = previous.forecast
    if (forecast && (typeof forecast !== 'object' || patch.forecastStale === null)) return undefined
    const merged: Record<string, unknown> = {
        ...saved,
        matchup: patch.matchup,
        selectedDate: patch.selectedDate,
        weekDays: patch.weekDays,
        leagueMatchups: patch.leagueMatchups,
        todaysGames: patch.todaysGames,
        liveStats: patch.liveStats,
        startedTeams: patch.startedTeams,
        teamMatchups: patch.teamMatchups,
        liveBasis: patch.liveBasis,
        context: { ...previous.context, version: patch.context.version },
    }
    if (Array.isArray(patch.liveGames)) merged.liveGames = patch.liveGames
    if (forecast) merged.forecast = { ...(forecast as object), stale: patch.forecastStale }
    return merged as T
}
