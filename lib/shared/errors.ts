export const RULE_CODES = {

    weeklyAddLimit: 'PA001',

    onWaivers: 'PA002',

    rosterFull: 'PA003',

    ineligibleIr: 'PA005',
    ineligibleTaxi: 'PA009',
    rosterHold: 'roster_hold',
} as const

export function errorCode(error: unknown): string | undefined {
    const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined
    return typeof code === 'string' ? code : undefined
}

export class RequestError extends Error {
    code?: string

    constructor(message: string, options: { code?: string } = {}) {
        super(message)
        this.code = options.code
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
