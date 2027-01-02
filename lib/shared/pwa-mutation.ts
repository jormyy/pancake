import { queueMutation, type MutationInput } from '@/lib/cache/mutation-queue'
import { holdPwaUpdate } from '@/lib/pwa-update-guard'
import { requestId, withRequestId } from '@/lib/api-client'
import { isOnline, onLifecycle } from '@/lib/lifecycle'

export type PwaMutationOptions = { requestId?: string; waitForOnline?: boolean; signal?: AbortSignal; queued?: MutationInput }

type ActiveHold = { reason: string; release: () => void }
const activeHolds = new Set<ActiveHold>()
const rpcHoldReasons: Readonly<Record<string, readonly string[]>> = {
    set_player_slot_moves_atomic: ['setPlayerSlotMoves'],
    add_free_agent_atomic: ['addFreeAgent'],
    drop_player_atomic: ['dropPlayer'],
    activate_roster_player_with_overflow_atomic: ['activateRosterPlayerWithOverflow'],
    activate_roster_player_with_lineup_atomic: ['activateRosterPlayerWithLineup'],
    create_league: ['createLeague'],
    join_league_by_invite_code: ['joinLeague'],
    update_league_configuration_atomic: ['updateLeagueConfiguration'],
    commissioner_adjust_faab_balance_atomic: ['adjustFaabBalance'],
    commissioner_override_weekly_add_count_atomic: ['overrideWeeklyAddCount'],
    save_client_settings_atomic: ['updateTeamName', 'setLineupOptimizerEnabled', 'updateNotificationPreferences', 'notification preferences'],
    save_profile_names_atomic: ['saveProfileNames'],
    notif_publish_announcement_atomic: ['league announcement'],
}

export function releaseQueuedRpcHold(rpcName: string): void {
    const reasons = rpcHoldReasons[rpcName]
    if (!reasons) return
    const releasedReasons = new Set<string>()
    for (const hold of [...activeHolds]) {
        if (!reasons.includes(hold.reason) || releasedReasons.has(hold.reason)) continue
        releasedReasons.add(hold.reason)
        hold.release()
    }
}

export function assertMutationOnline(): void {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new Error('Connect to the internet to make this change.')
}

async function waitForOnline(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    if (isOnline() || typeof window === 'undefined') return
    await new Promise<void>((resolve, reject) => {
        const cleanup = () => {
            stop()
            signal?.removeEventListener('abort', aborted)
        }
        const stop = onLifecycle(['online'], () => { cleanup(); resolve() })
        const aborted = () => { cleanup(); reject(signal?.reason) }
        signal?.addEventListener('abort', aborted, { once: true })
    })
}

export async function withPwaMutation<T>(reason: string, write: (requestId: string) => PromiseLike<T>, options: PwaMutationOptions = {}): Promise<T> {
    const id = requestId(options.requestId)
    const releaseHold = holdPwaUpdate(reason)
    const entry: ActiveHold = {
        reason,
        release: () => {
            activeHolds.delete(entry)
            releaseHold()
        },
    }
    if (!options.waitForOnline && !options.queued) activeHolds.add(entry)
    try {
        if (options.queued) {
            // Release immediately after durable queueing so offline or waiting actions do not pin PWA updates.
            const pending = queueMutation<T>(options.queued, id)
            entry.release()
            return await pending
        }
        if (options.waitForOnline && typeof navigator !== 'undefined' && navigator.onLine === false) await waitForOnline(options.signal)
        options.signal?.throwIfAborted()
        return await withRequestId(id, () => write(id))
    } finally {
        entry.release()
    }
}
