import { showAlert, showSuccess } from '@/lib/alert'
import { sessionGeneration } from '@/lib/session-cache-registry'
import { getErrorMessage, NotSentError, SavedUnreadError, UnconfirmedError } from '@/lib/shared/errors'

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

/** Facts a person confirmed, held against what is known later. A screen's own state is not one: see `useFacts`. */
export type FactTicket = { readonly same: () => boolean }

/**
 * Something the person confirmed. Leaving the screen never ends it: it is sent, or they are told it was not,
 * on whatever screen they are. Use a scope ticket for what the screen shows, and this for whether to send.
 */
export type Decision = {
    /** What the person chose, in words. */
    readonly action: string
    /** False once the account or league has changed, without saying so. */
    readonly holds: () => boolean
    /** False once the account or league has changed, after saying so. */
    readonly stands: () => boolean
    /** Says why it was not sent. */
    readonly stop: (reason: string) => false
    /** Says that it was sent, on whatever screen they are. */
    readonly done: (title: string, message?: string) => void
    /** Says that the write failed, or that nobody knows. A screen still showing the action has its own plain title. */
    readonly fail: (error: unknown, here?: boolean | string) => void
    /** Says how it ended when it was neither sent in full nor refused. */
    readonly say: (title: string, message: string) => void
}

/**
 * `action` completes "Could not …", or is the question itself.
 * `team` is a screen's own view of the league, for when it can see a change first.
 */
export function decide(action: string, team?: FactTicket): Decision {
    const session = sessionGeneration()
    const switches = teamSwitches
    const words = `${action.charAt(0).toLowerCase()}${action.slice(1).replace(/\?$/, '')}`
    const title = `Could not ${words}`
    let told = false
    const tell = (heading: string, message: string): false => {
        if (!told) showAlert(heading, message)
        told = true
        return false
    }
    // The next account must not read whom the last one was dropping.
    const sameAccount = () => session === sessionGeneration()
    const stop = (reason: string) => sameAccount() ? tell(title, reason)
        : tell('Your last change was not sent', 'Your account changed first. Check it and try again.')
    const say = (heading: string, message: string) => {
        if (sameAccount()) tell(heading, message)
        else tell('Check your last change', 'Your account changed before we could confirm it.')
    }
    const holds = () => sameAccount() && switches === teamSwitches && (team?.same() ?? true)
    return {
        action,
        holds,
        stands: () => holds() || stop('You switched leagues before it was sent.'),
        stop,
        done: (title, message) => { if (sameAccount()) showSuccess(title, message) },
        fail: (error, here = false) => {
            if (error instanceof UnconfirmedError) say('Check your last change', `We tried to ${words}, but no answer came back. It may have gone through. Check before you try again.`)
            else if (error instanceof NotSentError) stop(error.message)
            else if (error instanceof SavedUnreadError) say('Check your roster', error.message)
            else say(here === true ? 'Error' : here || title, getErrorMessage(error))
        },
        say,
    }
}
