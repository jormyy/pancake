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
