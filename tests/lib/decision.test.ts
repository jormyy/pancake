import { beforeEach, expect, it, vi } from 'vitest'
import { decide } from '@/lib/decision'
import { setSessionOwner } from '@/lib/session-cache-registry'

const alerts = vi.hoisted(() => ({ showAlert: vi.fn(), showSuccess: vi.fn() }))
vi.mock('@/lib/alert', () => alerts)
beforeEach(() => { vi.clearAllMocks(); setSessionOwner('account') })

it.each(['stop', 'stands', 'fail', 'say', 'done'] as const)('%s never shows the next account whom the last one was dropping', end => {
    const decision = decide('drop Jordan')
    setSessionOwner('someone else')
    if (end === 'stands') expect(decision.stands()).toBe(false)
    else if (end === 'say' || end === 'done') decision[end]('Jordan dropped', 'Jordan left your roster.')
    else if (end === 'fail') decision.fail(new Error('Jordan is in a trade.'))
    else decision.stop('Jordan is in a trade.')
    expect(JSON.stringify([alerts.showAlert.mock.calls, alerts.showSuccess.mock.calls])).not.toContain('Jordan')
    expect(alerts.showAlert).toHaveBeenCalledTimes(end === 'done' ? 0 : 1)
})
