import { isDatabaseContention } from '../_shared/databaseRetry.ts'
import { supabase } from '../_shared/supabase.ts'
import { isTransientError, TRANSIENT_HTTP_STATUSES, TransientHttpError } from '../_shared/transientError.ts'
import { renewCurrentWorkLease } from '../_shared/workContext.ts'
import type { OptimizerSetting } from '../lineup-optimizer/settings.ts'

const PAGE_SIZE = 1000
const MAX_ATTEMPTS = 5
// Roster rules, a departed player, an asset reservation or a trade capacity hold.
const ROSTER_REFUSALS = new Set(['P0001', 'P0002', 'PA004', 'PT409'])

function throwRpcFailure(error: { message: string }, status: number): never {
  // PostgREST reports a failed fetch as status 0, with runtime-specific text.
  if (status === 0 || TRANSIENT_HTTP_STATUSES.has(status)) throw new TransientHttpError(status, error.message)
  throw error
}

async function attemptAutoIr<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    await renewCurrentWorkLease()
    try {
      return await run()
    } catch (error) {
      const retryable = error instanceof TransientHttpError || isTransientError(error) || isDatabaseContention(error)
      if (!retryable || attempt === MAX_ATTEMPTS) throw error
      await renewCurrentWorkLease()
      await new Promise(resolve => setTimeout(resolve, 25 * 2 ** (attempt - 1)))
    }
  }
}

async function readPage(timezone: string, after?: OptimizerSetting): Promise<OptimizerSetting[]> {
  let query = supabase.rpc('get_nightly_auto_ir_members', { p_timezone: timezone })
    .order('league_id').order('member_id').limit(PAGE_SIZE)
  // Teams can opt out during a pass, so an offset can jump over the next team.
  if (after) query = query.or(`league_id.gt.${after.league_id},and(league_id.eq.${after.league_id},member_id.gt.${after.member_id})`)
  const { data, error, status } = await query
  if (error) throwRpcFailure(error, status)
  if (!Array.isArray(data) || data.some(row => !row?.league_id || !row.league_season_id || !row.member_id)) {
    throw new Error('Invalid nightly Auto IR member list.')
  }
  return data
}

async function prepareMember(member: OptimizerSetting): Promise<void> {
  // The optimizer normalizes a missing response to no moves. An irreversible
  // waiver award needs the original status and a confirmed result instead.
  const { data, error, status } = await supabase.rpc('auto_manage_ir_service', {
    p_league_id: member.league_id, p_league_season_id: member.league_season_id, p_member_id: member.member_id,
  })
  if (error) {
    if ((status === 400 || status === 409) && ROSTER_REFUSALS.has(error.code)) {
      console.error('[process-waivers] nightly Auto IR refused', { member, error: error.message })
      return
    }
    throwRpcFailure(error, status)
  }
  if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.skipped)) {
    throw new Error('Invalid nightly Auto IR result.')
  }
  for (const skip of data.skipped) {
    if (!skip || typeof skip !== 'object' || Array.isArray(skip) || typeof skip.reason !== 'string') {
      throw new Error('Invalid nightly Auto IR skipped move.')
    }
    if (typeof skip.sqlstate === 'string' && !ROSTER_REFUSALS.has(skip.sqlstate)) {
      throw Object.assign(new Error(skip.reason), { code: skip.sqlstate })
    }
  }
}

export async function runNightlyAutoIr(timezone: string): Promise<void> {
  let after: OptimizerSetting | undefined
  for (;;) {
    const members = await attemptAutoIr(() => readPage(timezone, after))
    for (const member of members) await attemptAutoIr(() => prepareMember(member))
    if (members.length < PAGE_SIZE) return
    after = members[members.length - 1]
  }
}
