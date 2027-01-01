import { showAlert } from '@/lib/alert'
import { sessionGeneration } from '@/lib/session-cache-registry'
import { getErrorMessage } from '@/lib/shared/errors'

export const ROSTER_CHANGED = 'Your roster changed. Check it and try again.'
export const ROSTER_UNREAD = 'Your latest roster did not load. Check it and try again.'
export const OFFLINE = 'You are offline. Connect and try again.'

let teamInView: string | undefined
let teamSwitches = 0

// A screen ends before it can see the league change, so what outlives the screen asks here.
export function setTeamInView(memberId: string | undefined): void {
    if (!memberId || memberId === teamInView) return
    if (teamInView) teamSwitches += 1
    teamInView = memberId
}

/**
 * Something the person confirmed. Leaving the screen never ends it: it is sent, or they are told it was not,
 * on whatever screen they are. Use a scope ticket for what the screen shows, and this for whether to send.
 */
export type Decision = {
    /** False once the account or league has changed, after saying so. */
    readonly stands: () => boolean
    /** Says why it was not sent. */
    readonly stop: (reason: string) => false
    /** Says that the write failed. A screen still showing the action keeps its own plain title. */
    readonly fail: (error: unknown, here?: boolean) => void
}

/**
 * `action` completes "Could not …", or is the question itself.
 * `sameTeam` is a screen's own view of the team, for when it can see a change first.
 */
export function decide(action: string, sameTeam: () => boolean = () => true): Decision {
    const session = sessionGeneration()
    const switches = teamSwitches
    const title = `Could not ${action.charAt(0).toLowerCase()}${action.slice(1).replace(/\?$/, '')}`
    let told = false
    const tell = (heading: string, message: string): false => {
        if (!told) showAlert(heading, message)
        told = true
        return false
    }
    const stop = (reason: string) => tell(title, reason)
    return {
        stands: () => {
            // The next account must not read whom the last one was dropping.
            if (session !== sessionGeneration()) return tell('Your last change was not sent', 'Your account changed first. Check it and try again.')
            return (switches === teamSwitches && sameTeam()) || stop('You switched leagues before it was sent.')
        },
        stop,
        fail: (error, here = false) => {
            if (session !== sessionGeneration()) tell('Check your last change', 'Your account changed before we could confirm it.')
            else tell(here ? 'Error' : title, getErrorMessage(error))
        },
    }
}
