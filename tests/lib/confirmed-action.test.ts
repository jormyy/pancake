import { afterEach, expect, expectTypeOf, it, vi } from 'vitest'
import { confirmTarget } from '@/lib/confirmed-action'
import type { resetDraft, stopDraft } from '@/lib/draft'
import type { rejectTrade, vetoTrade, withdrawTrade } from '@/lib/trades'
import type { cancelWaiverClaim } from '@/lib/waivers'
import type { IRResolutionModal } from '@/components/IRResolutionModal'
import type { RosterPlayer } from '@/lib/roster'

afterEach(() => { vi.unstubAllGlobals() })

it('rejects one-tap draft, trade, claim and roster losses and delivers only the confirmed ID', () => {
    type Commands = typeof stopDraft | typeof resetDraft | typeof rejectTrade | typeof vetoTrade | typeof withdrawTrade | typeof cancelWaiverClaim
    type Resolution = React.ComponentProps<typeof IRResolutionModal>
    expectTypeOf<string>().not.toExtend<Parameters<Commands>[0]>()
    expectTypeOf<RosterPlayer>().not.toExtend<Parameters<NonNullable<Resolution['onDrop']> | Resolution['onDropAndActivate']>[0]>()

    const submit = vi.fn<typeof resetDraft>()
    const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true)
    vi.stubGlobal('window', Object.assign(new EventTarget(), { confirm }))
    const request = (id: string) => confirmTarget('reset', id, 'Reset draft?', 'This clears every pick.', confirmed => {
        expectTypeOf(confirmed).not.toExtend<Parameters<typeof stopDraft>[0]>()
        return submit(confirmed)
    }, 'Reset draft')
    request('rookie-draft')
    expect(submit).not.toHaveBeenCalled()
    request('startup-draft')
    expect(submit).toHaveBeenCalledExactlyOnceWith('startup-draft')
})
