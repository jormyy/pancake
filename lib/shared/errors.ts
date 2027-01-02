export const RULE_CODES = {

    weeklyAddLimit: 'PA001',

    onWaivers: 'PA002',

    rosterFull: 'PA003',

    ineligibleIr: 'PA005',
    ineligibleTaxi: 'PA009',
    rosterHold: 'roster_hold',
} as const

/** The code of an error that says only that no answer came back. What was asked may still have been done. */
export const UNANSWERED = 'unanswered'

export function errorCode(error: unknown): string | undefined {
    const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined
    return typeof code === 'string' ? code : undefined
}

export function errorStatus(error: unknown): number | undefined {
    const status = typeof error === 'object' && error !== null ? (error as { status?: unknown }).status : undefined
    return typeof status === 'number' ? status : undefined
}

export class RequestError extends Error {
    code?: string
    status?: number

    constructor(message: string, options: { code?: string; status?: number } = {}) {
        super(message)
        this.code = options.code
        this.status = options.status
    }
}

// The database rolls these back and says so itself, but PostgREST reports them as a 500.
const ROLLED_BACK = new Set(['P0002', '55P03'])

/**
 * The one reading of an answer that is not a success. True only when the server surely changed nothing.
 * After any other, each 5xx included, the change may have been saved.
 */
export function isRefusal(status: number, code?: string): boolean {
    return status >= 400 && status < 500 && status !== 408 && status !== 429 || code !== undefined && ROLLED_BACK.has(code)
}

/** No answer came back for a request. A change it carried may have been saved. */
export function unanswered(): RequestError {
    return new RequestError('No answer came back. Check your connection and try again.', { code: UNANSWERED, status: 504 })
}

/** True when the server said no, so that a next try is a new request. */
export function wasRefused(error: unknown): boolean {
    const code = errorCode(error)
    return code !== UNANSWERED && (Boolean(code) || isRefusal(errorStatus(error) ?? 0))
}

/** How a confirmed action ended when the server did not say. `Decision.fail` has the words for it, and says them once. */
export abstract class SendError extends Error {}

/** A change was sent, and nobody knows whether it was saved. */
export class UnconfirmedError extends SendError {
    constructor() {
        super('No answer came back. It may have been saved. Check before you try again.')
    }
}

/** The action had ended before this change of it, so the change was not sent. */
export class NotSentError extends SendError {}

export const STILL_PENDING = 'An earlier change is still pending. Try again once it is sent.'

/** The change before this one waits in the queue, so the action stopped there. */
export class QueuedError extends NotSentError {
    constructor() {
        super(STILL_PENDING)
    }
}

/** A change was saved, but what it changed could not be read again. */
export class SavedUnreadError extends Error {
    constructor() {
        super('Your change was saved, but your latest roster did not load. Check it before you make another change.')
    }
}

export function rpcError(error: { message: string; code?: string }, message = error.message): RequestError {
    return new RequestError(message, { code: error.code })
}

export function getErrorMessage(error: unknown): string {
    if (error instanceof Error) return error.message
    if (typeof error === 'string') return error
    if (typeof error === 'object' && error !== null && typeof (error as { message?: unknown }).message === 'string') {
        return (error as { message: string }).message
    }
    return String(error)
}
