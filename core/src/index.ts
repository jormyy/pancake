export { calculateFantasyPoints, roundFantasyPoints, snakeToStatLine } from './scoring/formula'
export type { StatLine, ScoringSettings } from './scoring/types'
export { overlayLiveScores, liveLineStats } from './live/overlay'
export { createLivePoller, fetchLiveSnapshot, readLiveSnapshot, keepNewestGames, LIVE_PHONE_POLL_MS } from './live/poll'
export type { LiveResponse } from './live/poll'
export { nextLiveRecovery, PAST_TIP_LIMIT_MS, recentlyTipped } from './live/recovery'
export { gameAvailable, gamePhase, hasPeriodLabel, isPausedClockStatusText, periodBreakPeriod } from './live/phase'
export type { GamePhase, PhaseGame } from './live/phase'
export { homeHintAffects, homeVersionAffects, homeForecastOnly, mergeHomeForecast, homeScoresOnly, mergeHomeScores } from './live/changes'
export { decodeSavedLiveView, prepareHomeRead } from './live/saved'
export type { HomeSelection } from './live/changes'
export type { LiveSnapshot, LiveLine, PublicLiveGame, SavedLiveMatchup, SavedLivePlayer, PublicLiveStats } from './live/overlay'

export { currentSeasonYear } from './season/year'
export { isRegularSeasonGameId } from './season/gameId'
export { resolveSeasonWeekNumber } from './season/weekPolicy'
export type { SeasonWeekRange, SeasonWeekResolutionMode } from './season/weekPolicy'
export {
    assertScheduleFresh,
    buildScheduleSyncPlan,
    buildSeasonWeekRows,
    etDateKey,
    normalizedScheduleTimestamp,
    playoffFit,
    seasonEndYearFromScheduleLabel,
    seasonYearForGameDate,
} from './season/schedule'
export type {
    ScheduleGameRow,
    ScheduleSourceGame,
    ScheduleSyncPlan,
    SeasonWeekRow,
} from './season/schedule'

export { fetchAllPages } from './db/fetchAllPages'

export { endOfETDayUTC, toETDate, todayET } from './dates'

export {
    LIVE_POLL_LEASE_TTL_SECONDS,
    LIVE_POLL_LOCK_KEY,
    addDaysToETDate,
    dateFromETDate,
    livePollCandidateDates,
} from './sync/livePoll'

export { isIREligible, isDTD, isTaxiEligible } from './roster/eligibility'

export {
    canPlayLineupSlot,
    LINEUP_SLOT_ALLOWED_POSITIONS,
    LINEUP_SLOT_TYPES,
    SLOT_TYPES,
} from './positions'
export type { LineupSlotType, SlotType } from './positions'

export {
    MAX_TRADE_EXPIRATION_DAYS,
    MAX_TRADE_FAAB_AMOUNT,
    MAX_TRADE_ITEMS,
    MAX_TRADE_NOTES_BYTES,
    MAX_TRADE_PARTICIPANTS,
    utf8ByteLength,
} from './trades/limits'

export {
    analyzeDynastyTrade,
    DYNASTY_TRADE_MODEL_VERSION,
    DYNASTY_STRATEGIES,
    valueDynastyAsset,
    valueDynastyAssets,
} from './dynasty/decisionEngine'
export type {
    DynastyAsset,
    DynastyAssetComponents,
    DynastyAssetResult,
    DynastyEngineContext,
    DynastyFaabAsset,
    DynastyPickAsset,
    DynastyPlayerAsset,
    DynastyRosterSlotAsset,
    DynastySource,
    DynastyStrategy,
    DynastyTradeAnalysis,
    DynastyTradeRoute,
    DynastyTradeTeamResult,
    DynastyValueRange,
} from './dynasty/decisionEngine'

export {
    compareTradeTotals,
    curveTradeValue,
    scoreTradeSides,
    TRADE_FORMULA_VERSION,
} from './dynasty/tradeScoring'

export {
    LEAGUE_STATUSES,
    DRAFT_STATUSES,
    DRAFT_TYPES,
    NOMINATION_STATUSES,
    TRADE_STATUSES,
    TRADE_SIDES,
    MATCHUP_TYPES,
    WAIVER_CLAIM_STATUSES,
    ROSTER_SLOT_TYPES,
    NBA_POSITIONS,
} from './types/enums'
export type {
    LeagueStatus,
    DraftStatus,
    DraftType,
    NominationStatus,
    TradeStatus,
    TradeSide,
    MatchupType,
    WaiverClaimStatus,
    RosterSlotType,
    NBAPosition,
} from './types/enums'

export { chooseBestAssignments } from './lineup/assignments'
export type { AssignablePlayer } from './lineup/assignments'
export { estimateMatchup, MATCHUP_FORECAST_VERSION } from './forecast/matchup'
export type { ForecastGame, ForecastTeam, MatchupEstimate } from './forecast/matchup'
export { lastTaxiYear, projectPickSlots, slotOddsToThirds, SLOT_PROJECTION_VERSION } from './picks/projectedSlots'
export type { SlotPlayerInjury, SlotProjectionResult, SlotProjectionSnapshot, SlotSnapshotFreeAgent, SlotSnapshotPlayer, SlotSnapshotWeek, TaxiTenure } from './picks/projectedSlots'
