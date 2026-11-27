import { queueRookiePickNotification } from '../_shared/notificationDraft.ts'
import type { Json } from '../_shared/database.ts'
import { supabase } from '../_shared/supabase.ts'
import {
  assertUuid,
  integerField,
  json,
  optionalBooleanField,
  optionalIntegerField,
  optionalStringField,
  optionalUuidArrayField,
  readJsonObject,
  NotFoundError,
  requireCommissioner,
  requireCommissionerForDraft,
  requireUser,
  throwDb,
  uuidField,
  ValidationError,
  verifyOwnMember,
} from '../_shared/apiRuntime.ts'

const MIN_BID = 1
const ROOKIE_DRAFT_ROUNDS = 3
const MAX_ROOKIE_DRAFT_ROUNDS = 3
const DEFAULT_ROSTER_SIZE = 20
const DEFAULT_TAXI_SLOTS = 2
const DEFAULT_DRAFT_TIMER_SECONDS = 30
const NOMINATION_ORDER_MODES = ['user_nominated', 'by_projection', 'alphabetical'] as const
const ROOKIE_TIMER_EXPIRY_BEHAVIORS = ['auto_pick', 'skip_pick', 'pause_draft', 'commissioner_pick'] as const
const ROOKIE_DESTINATIONS = ['active', 'taxi', 'drop'] as const
type NominationOrderMode = (typeof NOMINATION_ORDER_MODES)[number]
type RookieTimerExpiryBehavior = (typeof ROOKIE_TIMER_EXPIRY_BEHAVIORS)[number]
type RookieDestination = (typeof ROOKIE_DESTINATIONS)[number]
type RookieSelectionInput = {
  memberId: string
  playerId: string
  destination: RookieDestination
  dropRosterPlayerIds: string[]
  expectedOverallPick: number | null
}
type SnakePickResult = {
  pick: {
    id: string
    overall_pick: number
    round: number
    pick_in_round: number
    member_id: string
    draft_pick_id: string | null
  }
  remaining: number
  league_id: string
  league_season_id: string
  is_mock: boolean
}
type AuctionDraftStartOptions = {
  isMock: boolean
  timerSeconds: number
  budgetPerTeam: number | null
}
const OFFICIAL_ROOKIE_TIMER_LEAGUE_ID = 'faab8d8f-6a60-4bbc-8f5d-44050b652cdd'
type RookieDraftStartOptions = {
  isMock: boolean
  timerSeconds?: number
  rounds: number
  timerExpiryBehavior: RookieTimerExpiryBehavior
}
type MockDraftRoomOptions = {
  draftType: 'auction' | 'snake'
  roomName: string | null
  scheduledAt: string | null
  nominationOrderMode: NominationOrderMode
  timerSeconds: number
  budgetPerTeam: number | null
  rounds: number
  timerExpiryBehavior: RookieTimerExpiryBehavior
}

function jsonObject(value: Json | undefined, label: string): { [key: string]: Json | undefined } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be a JSON object.`)
  }
  return value
}

function jsonString(value: Json | undefined, label: string): string {
  if (typeof value !== 'string') throw new Error(`${label} must be a string.`)
  return value
}

function jsonNumber(value: Json | undefined, label: string): number {
  if (typeof value !== 'number') throw new Error(`${label} must be a number.`)
  return value
}

function jsonBoolean(value: Json | undefined, label: string): boolean {
  if (typeof value !== 'boolean') throw new Error(`${label} must be a boolean.`)
  return value
}

function jsonNullableString(value: Json | undefined, label: string): string | null {
  if (value === null) return null
  return jsonString(value, label)
}

function parseSnakePickResult(value: Json | null): SnakePickResult {
  const root = jsonObject(value ?? undefined, 'Snake-pick result')
  const pick = jsonObject(root.pick, 'Snake-pick result pick')

  return {
    pick: {
      id: jsonString(pick.id, 'pick.id'),
      overall_pick: jsonNumber(pick.overall_pick, 'pick.overall_pick'),
      round: jsonNumber(pick.round, 'pick.round'),
      pick_in_round: jsonNumber(pick.pick_in_round, 'pick.pick_in_round'),
      member_id: jsonString(pick.member_id, 'pick.member_id'),
      draft_pick_id: jsonNullableString(pick.draft_pick_id, 'pick.draft_pick_id'),
    },
    remaining: jsonNumber(root.remaining, 'remaining'),
    league_id: jsonString(root.league_id, 'league_id'),
    league_season_id: jsonString(root.league_season_id, 'league_season_id'),
    is_mock: jsonBoolean(root.is_mock, 'is_mock'),
  }
}

function splitDraftAction(path: string): { draftId: string; action: string } | null {
  const match = path.match(/^\/draft\/([^/]+)\/([^/]+)$/)
  if (!match) return null
  assertUuid(match[1], 'draftId')
  return { draftId: match[1], action: match[2] }
}

function nominationOrderMode(body: Record<string, unknown>): NominationOrderMode {
  const value = optionalStringField(body, 'nominationOrderMode') ?? 'user_nominated'
  if (!NOMINATION_ORDER_MODES.includes(value as NominationOrderMode)) {
    throw new ValidationError(`Invalid nomination order mode: ${value}`)
  }
  return value as NominationOrderMode
}

function rookieTimerExpiryBehavior(body: Record<string, unknown>): RookieTimerExpiryBehavior {
  const value = optionalStringField(body, 'timerExpiryBehavior') ?? 'auto_pick'
  if (!ROOKIE_TIMER_EXPIRY_BEHAVIORS.includes(value as RookieTimerExpiryBehavior)) {
    throw new ValidationError(`Invalid rookie draft timeout behavior: ${value}`)
  }
  return value as RookieTimerExpiryBehavior
}

function auctionDraftStartOptions(body: Record<string, unknown>): AuctionDraftStartOptions {
  return {
    isMock: optionalBooleanField(body, 'isMock') ?? false,
    timerSeconds: optionalIntegerField(body, 'timerSeconds', { min: 5, max: 3600 }) ?? DEFAULT_DRAFT_TIMER_SECONDS,
    budgetPerTeam: optionalIntegerField(body, 'budgetPerTeam', { min: 1, max: 1_000_000 }),
  }
}

function rookieDraftRounds(body: Record<string, unknown>): number {
  return optionalIntegerField(body, 'rounds', { min: 1, max: MAX_ROOKIE_DRAFT_ROUNDS }) ?? ROOKIE_DRAFT_ROUNDS
}

export function rookieDraftStartOptions(body: Record<string, unknown>, leagueId?: string): RookieDraftStartOptions {
  const isMock = optionalBooleanField(body, 'isMock') ?? false
  const officialTimer = !isMock && leagueId === OFFICIAL_ROOKIE_TIMER_LEAGUE_ID
  const max = officialTimer ? 1209600 : 604800
  if (body.timerSeconds === null) throw new ValidationError(`timerSeconds must be between 60 and ${max}`)
  return {
    isMock,
    timerSeconds: optionalIntegerField(body, 'timerSeconds', { min: 60, max }) ?? (officialTimer ? undefined : 60),
    rounds: rookieDraftRounds(body),
    timerExpiryBehavior: rookieTimerExpiryBehavior(body),
  }
}

export function mockDraftRoomOptions(body: Record<string, unknown>): MockDraftRoomOptions {
  const draftType = optionalStringField(body, 'draftType') ?? 'auction'
  if (draftType !== 'auction' && draftType !== 'snake') {
    throw new ValidationError(`Invalid mock draft room type: ${draftType}`)
  }
  const scheduledAt = optionalStringField(body, 'scheduledAt')
  if (scheduledAt) {
    const parsed = new Date(scheduledAt)
    if (Number.isNaN(parsed.getTime())) throw new ValidationError('scheduledAt must be an ISO date string')
  }

  return {
    draftType,
    roomName: optionalStringField(body, 'roomName'),
    scheduledAt,
    nominationOrderMode: nominationOrderMode(body),
    timerSeconds: optionalIntegerField(body, 'timerSeconds', draftType === 'snake' ? { min: 60, max: 604800 } : { min: 5, max: 3600 }) ?? (draftType === 'snake' ? 60 : DEFAULT_DRAFT_TIMER_SECONDS),
    budgetPerTeam: optionalIntegerField(body, 'budgetPerTeam', { min: 1, max: 1_000_000 }),
    rounds: rookieDraftRounds(body),
    timerExpiryBehavior: rookieTimerExpiryBehavior(body),
  }
}

async function startDraft(leagueId: string, mode: NominationOrderMode, options: AuctionDraftStartOptions): Promise<unknown> {
  if (options.isMock) {
    throw new ValidationError('Mock drafts must be created and started from a mock draft room')
  }

  const { data, error } = await supabase.rpc('start_auction_draft_atomic', {
    p_league_id: leagueId,
    p_nomination_order_mode: mode,
    p_is_mock: false,
    p_pick_timer_seconds: options.timerSeconds,
    p_budget_per_team: options.budgetPerTeam ?? undefined,
    p_timer_expiry_behavior: 'auction_no_bid',
  })
  if (error) throwDb(error)
  return data
}

async function createMockDraftRoom(
  leagueId: string,
  memberId: string,
  userId: string,
  options: MockDraftRoomOptions,
): Promise<unknown> {
  const { data, error } = await supabase.rpc('create_mock_draft_room_atomic', {
    p_league_id: leagueId,
    p_member_id: memberId,
    p_user_id: userId,
    p_room_name: options.roomName ?? undefined,
    p_draft_type: options.draftType,
    p_scheduled_at: options.scheduledAt ?? undefined,
    p_nomination_order_mode: options.nominationOrderMode,
    p_rounds: options.rounds,
    p_pick_timer_seconds: options.timerSeconds,
    p_budget_per_team: options.budgetPerTeam ?? undefined,
    p_timer_expiry_behavior: options.timerExpiryBehavior,
  })
  if (error) throwDb(error)
  return data
}

async function joinMockDraftRoom(draftId: string, memberId: string, userId: string): Promise<void> {
  const { error } = await supabase.rpc('join_mock_draft_room_atomic', {
    p_draft_id: draftId,
    p_member_id: memberId,
    p_user_id: userId,
  })
  if (error) throwDb(error)
}

async function leaveMockDraftRoom(draftId: string, memberId: string, userId: string): Promise<void> {
  const { error } = await supabase.rpc('leave_mock_draft_room_atomic', {
    p_draft_id: draftId,
    p_member_id: memberId,
    p_user_id: userId,
  })
  if (error) throwDb(error)
}

async function deleteMockDraftRoom(draftId: string, memberId: string, userId: string): Promise<void> {
  const { error } = await supabase.rpc('delete_mock_draft_room_atomic', {
    p_draft_id: draftId,
    p_member_id: memberId,
    p_user_id: userId,
  })
  if (error) throwDb(error)
}

async function startMockDraftRoom(draftId: string, memberId: string, userId: string): Promise<unknown> {
  const { data, error } = await supabase.rpc('start_mock_draft_room_atomic', {
    p_draft_id: draftId,
    p_member_id: memberId,
    p_user_id: userId,
  })
  if (error) throwDb(error)
  return data
}

async function stopDraft(draftId: string, actorUserId: string): Promise<void> {
  const { error } = await supabase.rpc('stop_draft_atomic', { p_draft_id: draftId, p_actor_user_id: actorUserId })
  if (error) throwDb(error)
}

async function resetDraft(draftId: string, actorUserId: string): Promise<void> {
  const { error } = await supabase.rpc('reset_draft_atomic', { p_draft_id: draftId, p_actor_user_id: actorUserId })
  if (error) throwDb(error)
}

async function pauseDraft(draftId: string, actorUserId: string): Promise<void> {
  const { error } = await supabase.rpc('pause_draft_atomic', { p_draft_id: draftId, p_actor_user_id: actorUserId })
  if (error) throwDb(error)
}

async function resumeDraft(draftId: string, actorUserId: string): Promise<void> {
  const { error } = await supabase.rpc('resume_draft_atomic', { p_draft_id: draftId, p_actor_user_id: actorUserId })
  if (error) throwDb(error)
}

async function nominatePlayer(draftId: string, memberId: string, playerId: string, userId: string): Promise<unknown> {
  const { data, error } = await supabase.rpc('create_auction_nomination_atomic', {
    p_draft_id: draftId,
    p_member_id: memberId,
    p_player_id: playerId,
    p_user_id: userId,
  })
  if (error) {
    if (error.code === '23505') {
      if (error.message?.includes('nominations_one_open_per_draft')) {
        throw new ValidationError('A nomination is already open - wait for it to close')
      }
      throw new ValidationError('Player already nominated in this draft')
    }
    throwDb(error)
  }
  return data
}

async function placeBid(
  draftId: string,
  memberId: string,
  nominationId: string,
  amount: number,
  userId: string,
  toTaxi = false,
): Promise<void> {
  if (!Number.isInteger(amount) || amount < MIN_BID) {
    throw new ValidationError('Bid amount must be a positive integer')
  }

  const { error } = await supabase.rpc('place_auction_bid_atomic', {
    p_draft_id: draftId,
    p_member_id: memberId,
    p_nomination_id: nominationId,
    p_amount: amount,
    p_user_id: userId,
    p_to_taxi: toTaxi,
  })
  if (error) throwDb(error)
}

async function withdrawNomination(
  draftId: string,
  memberId: string,
  nominationId: string,
  userId: string,
): Promise<{ withdrawn: boolean }> {
  const { data: visibleNomination, error: visibleError } = await supabase
    .from('nominations')
    .select('id')
    .eq('id', nominationId)
    .eq('draft_id', draftId)
    .eq('nominating_member_id', memberId)
    .eq('status', 'open')
    .maybeSingle()
  if (visibleError) throwDb(visibleError)
  if (!visibleNomination) return { withdrawn: false }

  const { data, error } = await supabase.rpc('withdraw_auction_nomination_atomic', {
    p_nomination_id: nominationId,
    p_member_id: memberId,
    p_user_id: userId,
  })
  if (error) throwDb(error)
  return { withdrawn: Boolean(data) }
}

export async function startRookieDraft(
  leagueId: string,
  options: RookieDraftStartOptions = {
    isMock: false,
    rounds: ROOKIE_DRAFT_ROUNDS,
    timerExpiryBehavior: 'auto_pick',
  },
): Promise<unknown> {
  options = rookieDraftStartOptions({ ...options }, leagueId)
  if (options.isMock) {
    throw new ValidationError('Mock drafts must be created and started from a mock draft room')
  }

  const { data, error } = await supabase.rpc('start_rookie_draft_atomic', {
    p_league_id: leagueId,
    p_rounds: options.rounds,
    p_is_mock: false,
    p_pick_timer_seconds: options.timerSeconds,
    p_timer_expiry_behavior: options.timerExpiryBehavior,
  })
  if (error) throwDb(error)
  return data
}

async function makeSnakePick(draftId: string, memberId: string, playerId: string, toTaxi = false): Promise<Record<string, unknown>> {
  const { data: rpcData, error: rpcError } = await supabase.rpc('make_snake_pick_atomic', {
    p_draft_id: draftId,
    p_member_id: memberId,
    p_player_id: playerId,
    p_to_taxi: toTaxi,
  })
  if (rpcError) throwDb(rpcError)

  return snakePickResponse(memberId, playerId, rpcData)
}

function rookieSelectionInput(body: Record<string, unknown>): RookieSelectionInput {
  const destination = optionalStringField(body, 'destination')
  if (!ROOKIE_DESTINATIONS.includes(destination as RookieDestination)) {
    throw new ValidationError('destination must be active, taxi, or drop')
  }
  return {
    memberId: uuidField(body, 'memberId'),
    playerId: uuidField(body, 'playerId'),
    destination: destination as RookieDestination,
    dropRosterPlayerIds: optionalUuidArrayField(body, 'dropRosterPlayerIds'),
    expectedOverallPick: optionalIntegerField(body, 'expectedOverallPick', { min: 1 }),
  }
}

async function makeRookieSelection(draftId: string, input: RookieSelectionInput): Promise<Record<string, unknown>> {
  const { data, error } = await supabase.rpc('make_rookie_selection_atomic', {
    p_draft_id: draftId,
    p_member_id: input.memberId,
    p_player_id: input.playerId,
    p_destination: input.destination,
    p_drop_roster_player_ids: input.dropRosterPlayerIds,
    p_expected_overall_pick: input.expectedOverallPick ?? undefined,
  })
  if (error) throwDb(error)
  const result = parseSnakePickResult(data)
  const root = jsonObject(data ?? undefined, 'Rookie selection result')
  return {
    pick: result.pick,
    remaining: result.remaining,
    newPlayerId: input.playerId,
    isMock: result.is_mock,
    destination: input.destination,
    dropped: Array.isArray(root.dropped) ? root.dropped : [],
    activeCount: typeof root.active_count === 'number' ? root.active_count : null,
    taxiCount: typeof root.taxi_count === 'number' ? root.taxi_count : null,
    rosterOverflow: false,
    taxiSlotsAvailable: false,
  }
}

async function commissionerSnakePick(
  draftId: string,
  memberId: string,
  playerId: string,
  actorUserId: string,
  toTaxi = false,
): Promise<Record<string, unknown>> {
  const { data: rpcData, error: rpcError } = await supabase.rpc('commissioner_snake_pick_atomic', {
    p_draft_id: draftId,
    p_member_id: memberId,
    p_player_id: playerId,
    p_actor_user_id: actorUserId,
    p_to_taxi: toTaxi,
  })
  if (rpcError) throwDb(rpcError)

  const response = await snakePickResponse(memberId, playerId, rpcData)
  const result = parseSnakePickResult(rpcData)
  if (!result.is_mock) {
    await queueRookiePickNotification(draftId, memberId, playerId, result.pick.id).catch(console.error)
  }
  return response
}

async function snakePickResponse(
  memberId: string,
  playerId: string,
  rpcData: Json | null,
): Promise<Record<string, unknown>> {
  const result = parseSnakePickResult(rpcData)

  if (result.is_mock) {
    return {
      pick: result.pick,
      remaining: result.remaining,
      rosterOverflow: false,
      taxiSlotsAvailable: false,
      newPlayerId: playerId,
      isMock: true,
    }
  }

  const { data: leagueRow, error: leagueError } = await supabase
    .from('leagues')
    .select('roster_size, taxi_slots')
    .eq('id', result.league_id)
    .single()
  if (leagueError) throwDb(leagueError)

  const [{ count: activeCount, error: activeError }, { count: taxiCount, error: taxiError }] = await Promise.all([
    supabase
      .from('roster_players')
      .select('id', { count: 'exact', head: true })
      .eq('member_id', memberId)
      .eq('league_season_id', result.league_season_id)
      .eq('is_on_ir', false)
      .eq('is_on_taxi', false),
    supabase
      .from('roster_players')
      .select('id', { count: 'exact', head: true })
      .eq('member_id', memberId)
      .eq('league_season_id', result.league_season_id)
      .eq('is_on_taxi', true),
  ])
  if (activeError) throwDb(activeError)
  if (taxiError) throwDb(taxiError)

  return {
    pick: result.pick,
    remaining: result.remaining,
    rosterOverflow: (activeCount ?? 0) > (leagueRow?.roster_size ?? DEFAULT_ROSTER_SIZE),
    taxiSlotsAvailable: (taxiCount ?? 0) < (leagueRow?.taxi_slots ?? DEFAULT_TAXI_SLOTS),
    newPlayerId: playerId,
    isMock: false,
  }
}

export async function autoPickBest(draftId: string, memberId: string, toTaxi = false): Promise<Record<string, unknown>> {
  const { data: rpcData, error: rpcError } = await supabase.rpc('auto_pick_snake_pick_atomic', {
    p_draft_id: draftId,
    p_member_id: memberId,
    p_reason: 'manual',
    p_to_taxi: toTaxi,
  })
  if (rpcError) throwDb(rpcError)

  const playerId = jsonString(jsonObject(rpcData ?? undefined, 'Auto-pick result').player_id, 'player_id')
  return snakePickResponse(memberId, playerId, rpcData)
}

async function processExpiredSnakePick(draftId: string, memberId: string): Promise<Record<string, unknown>> {
  const { data: nextPick, error: nextPickError } = await supabase
    .from('snake_draft_picks')
    .select('id, member_id')
    .eq('draft_id', draftId)
    .is('player_id', null)
    .is('skipped_at', null)
    .order('overall_pick', { ascending: true })
    .limit(1)
    .maybeSingle()
  if (nextPickError) throwDb(nextPickError)
  if (!nextPick) return { processed: false, picked: false }
  if (nextPick.member_id !== memberId) {
    throw new ValidationError("It's not your pick")
  }

  const { data, error } = await supabase.rpc('process_expired_snake_pick_atomic', {
    p_draft_id: draftId,
  })
  if (error) throwDb(error)

  const row = (data ?? [])[0]
  if (!row) return { processed: false, picked: false }
  if (row.error_code || row.error_message) {
    throw new ValidationError(row.error_message ?? row.error_code ?? 'Expired pick processing failed')
  }

  return {
    processed: true,
    pickId: row.pick_id,
    memberId: row.member_id,
    playerId: row.player_id,
    picked: row.picked,
  }
}

async function requireDraftLeagueMember(userId: string, draftId: string): Promise<string> {
  const { data: draft, error: draftError } = await supabase
    .from('drafts')
    .select('league_id')
    .eq('id', draftId)
    .maybeSingle()
  if (draftError) throwDb(draftError)
  if (!draft) throw new NotFoundError('Draft not found')

  const { data: membership, error: membershipError } = await supabase
    .from('league_members')
    .select('id')
    .eq('league_id', draft.league_id)
    .eq('user_id', userId)
    .maybeSingle()
  if (membershipError) throwDb(membershipError)
  if (!membership) throw new NotFoundError('Draft not found')
  return membership.id
}

async function activateRookieDraftLeague(draftId: string, userId: string): Promise<{ activated: boolean }> {
  await requireDraftLeagueMember(userId, draftId)
  const { data, error } = await supabase.rpc('activate_rookie_draft_league_for_user_atomic', {
    p_draft_id: draftId,
    p_user_id: userId,
  })
  if (error) throwDb(error)
  return { activated: Boolean(data) }
}

async function reseedRookieDraftPicks(draftId: string): Promise<{ reseeded: number }> {
  const { data: draft, error: draftError } = await supabase
    .from('drafts')
    .select('rounds')
    .eq('id', draftId)
    .maybeSingle()
  if (draftError) throwDb(draftError)
  if (!draft) throw new NotFoundError('Draft not found')

  const draftRounds = Number(draft.rounds ?? ROOKIE_DRAFT_ROUNDS)
  const { data, error } = await supabase.rpc('reseed_rookie_draft_picks_atomic', {
    p_draft_id: draftId,
    p_rounds: draftRounds,
  })
  if (error) throwDb(error)
  return { reseeded: Number(data ?? 0) }
}

async function rookieStartWarning(leagueId: string, options: RookieDraftStartOptions): Promise<Json | null> {
  const { data, error } = await supabase.rpc('draft_timer_start_warning', {
    p_league_id: leagueId,
    p_rounds: options.rounds,
    p_pick_timer_seconds: options.timerSeconds,
  })
  if (error) throwDb(error)
  return data
}

export async function handleDraftRoute(req: Request, path: string): Promise<Response | null> {
  if (req.method !== 'POST') return null

  if (path === '/draft/start') {
    const body = await readJsonObject(req)
    const userId = await requireUser(req)
    const leagueId = uuidField(body, 'leagueId')
    await requireCommissioner(userId, leagueId)
    return json({ ok: true, draft: await startDraft(leagueId, nominationOrderMode(body), auctionDraftStartOptions(body)) })
  }

  if (path === '/draft/start-rookie' || path === '/draft/rookie-start-warning') {
    const body = await readJsonObject(req)
    const userId = await requireUser(req)
    const leagueId = uuidField(body, 'leagueId')
    await requireCommissioner(userId, leagueId)
    const options = rookieDraftStartOptions(body, leagueId)
    const warning = await rookieStartWarning(leagueId, options)
    if (path === '/draft/rookie-start-warning') return json({ ok: true, warning })
    return json({ ok: true, warning, draft: await startRookieDraft(leagueId, options) })
  }

  if (path === '/draft/mock-room/create') {
    const body = await readJsonObject(req)
    const userId = await requireUser(req)
    const leagueId = uuidField(body, 'leagueId')
    const memberId = uuidField(body, 'memberId')
    await verifyOwnMember(userId, memberId)
    return json({ ok: true, draft: await createMockDraftRoom(leagueId, memberId, userId, mockDraftRoomOptions(body)) })
  }

  const action = splitDraftAction(path)
  if (!action) return null

  const { draftId } = action
  const body = await readJsonObject(req)
  const userId = await requireUser(req)

  if (action.action === 'stop') {
    await requireCommissionerForDraft(userId, draftId)
    await stopDraft(draftId, userId)
    return json({ ok: true })
  }

  if (action.action === 'reset') {
    await requireCommissionerForDraft(userId, draftId)
    await resetDraft(draftId, userId)
    return json({ ok: true })
  }

  if (action.action === 'pause') {
    await requireCommissionerForDraft(userId, draftId)
    await pauseDraft(draftId, userId)
    return json({ ok: true })
  }

  if (action.action === 'resume') {
    await requireCommissionerForDraft(userId, draftId)
    await resumeDraft(draftId, userId)
    return json({ ok: true })
  }

  if (action.action === 'join-mock-room') {
    const memberId = uuidField(body, 'memberId')
    await verifyOwnMember(userId, memberId)
    await joinMockDraftRoom(draftId, memberId, userId)
    return json({ ok: true })
  }

  if (action.action === 'leave-mock-room') {
    const memberId = uuidField(body, 'memberId')
    await verifyOwnMember(userId, memberId)
    await leaveMockDraftRoom(draftId, memberId, userId)
    return json({ ok: true })
  }

  if (action.action === 'start-mock-room') {
    const memberId = uuidField(body, 'memberId')
    await verifyOwnMember(userId, memberId)
    return json({ ok: true, draft: await startMockDraftRoom(draftId, memberId, userId) })
  }

  if (action.action === 'delete-mock-room') {
    const memberId = uuidField(body, 'memberId')
    await verifyOwnMember(userId, memberId)
    await deleteMockDraftRoom(draftId, memberId, userId)
    return json({ ok: true })
  }

  if (action.action === 'nominate') {
    const memberId = uuidField(body, 'memberId')
    await verifyOwnMember(userId, memberId)
    return json({ ok: true, nomination: await nominatePlayer(draftId, memberId, uuidField(body, 'playerId'), userId) })
  }

  if (action.action === 'bid') {
    const memberId = uuidField(body, 'memberId')
    await verifyOwnMember(userId, memberId)
    await placeBid(draftId, memberId, uuidField(body, 'nominationId'), integerField(body, 'amount', { min: MIN_BID, max: 1_000_000 }), userId, optionalBooleanField(body, 'toTaxi') ?? false)
    return json({ ok: true })
  }

  if (action.action === 'withdraw-nomination') {
    const memberId = uuidField(body, 'memberId')
    await verifyOwnMember(userId, memberId)
    return json({ ok: true, ...await withdrawNomination(draftId, memberId, uuidField(body, 'nominationId'), userId) })
  }

  if (action.action === 'snake-pick') {
    const memberId = uuidField(body, 'memberId')
    await verifyOwnMember(userId, memberId)
    return json({ ok: true, ...await makeSnakePick(draftId, memberId, uuidField(body, 'playerId'), optionalBooleanField(body, 'toTaxi') ?? false) })
  }

  if (action.action === 'rookie-selection') {
    const input = rookieSelectionInput(body)
    await verifyOwnMember(userId, input.memberId)
    return json({ ok: true, ...await makeRookieSelection(draftId, input) })
  }

  if (action.action === 'commissioner-pick') {
    await requireCommissionerForDraft(userId, draftId)
    return json({
      ok: true,
      ...await commissionerSnakePick(draftId, uuidField(body, 'memberId'), uuidField(body, 'playerId'), userId, optionalBooleanField(body, 'toTaxi') ?? false),
    })
  }

  if (action.action === 'auto-pick') {
    const memberId = uuidField(body, 'memberId')
    await verifyOwnMember(userId, memberId)
    return json({ ok: true, ...await autoPickBest(draftId, memberId, optionalBooleanField(body, 'toTaxi') ?? false) })
  }

  if (action.action === 'process-expired-pick') {
    const memberId = uuidField(body, 'memberId')
    await verifyOwnMember(userId, memberId)
    return json({ ok: true, ...await processExpiredSnakePick(draftId, memberId) })
  }

  if (action.action === 'activate-rookie-league') {
    return json({ ok: true, ...await activateRookieDraftLeague(draftId, userId) })
  }

  if (action.action === 'reseed-picks') {
    await requireCommissionerForDraft(userId, draftId)
    return json({ ok: true, ...await reseedRookieDraftPicks(draftId) })
  }

  if (action.action === 'close-expired') {
    await requireDraftLeagueMember(userId, draftId)
    const { data, error } = await supabase.rpc('close_expired_auction_nominations_atomic', { p_limit: 10 })
    if (error) throwDb(error)
    const closed = (data ?? []).filter((r: { closed: boolean }) => r.closed).length
    return json({ ok: true, closed })
  }

  if (action.action === 'pause-for-absence') {
    await requireCommissionerForDraft(userId, draftId)
    const { error } = await supabase.rpc('pause_draft_for_absence_atomic', {
      p_draft_id: draftId,
      p_actor_user_id: userId,
    })
    if (error) throwDb(error)
    return json({ ok: true })
  }

  if (action.action === 'resume-if-absent') {
    await requireCommissionerForDraft(userId, draftId)
    const { error } = await supabase.rpc('resume_draft_if_absent_atomic', {
      p_draft_id: draftId,
      p_actor_user_id: userId,
    })
    if (error) throwDb(error)
    return json({ ok: true, resumed: true })
  }

  return null
}
