import { isDatabaseContention } from '../_shared/databaseRetry.ts'
import { errorMessage } from '../_shared/responses.ts'
import { supabase } from '../_shared/supabase.ts'
import { isTransientError, transientRpcError } from '../_shared/transientError.ts'
import { renewCurrentWorkLease } from '../_shared/workContext.ts'
import { manageIrForMemberStrict } from '../lineup-optimizer/ir.ts'
import type { OptimizerSetting } from '../lineup-optimizer/settings.ts'

const PAGE_SIZE = 1000
const MAX_ATTEMPTS = 5

async function attemptAutoIr<T>(run: () => Promise<T>, onPermanentFailure: (error: unknown) => void): Promise<T | undefined> {
  for (let attempt = 1; ; attempt++) {
    await renewCurrentWorkLease()
    try {
      return await run()
    } catch (error) {
      // Missing RPCs and permanent refusals remain best-effort. Exhausted contention
      // must escape before the worker records this midnight as prepared.
      if (!isTransientError(error) && !isDatabaseContention(error)) {
        onPermanentFailure(error)
        return
      }
      if (attempt === MAX_ATTEMPTS) throw error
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
  if (error) throw transientRpcError(error, status)
  return data ?? []
}

export async function runNightlyAutoIr(timezone: string): Promise<void> {
  let after: OptimizerSetting | undefined
  for (;;) {
    const members = await attemptAutoIr(() => readPage(timezone, after), error => {
      console.error('[process-waivers] nightly Auto IR teams unavailable', { timezone, error: errorMessage(error) })
    })
    if (!members) return
    for (const member of members) {
      await attemptAutoIr(() => manageIrForMemberStrict(member), error => {
        console.error('[process-waivers] nightly Auto IR failed', { member, error: errorMessage(error) })
      })
    }
    if (members.length < PAGE_SIZE) return
    after = members[members.length - 1]
  }
}
