let zonedFormatters: Map<string, Intl.DateTimeFormat> | null = null

function zonedParts(date: Date, timeZone: string): { year: number; month: number } {
    zonedFormatters ??= new Map()
    let formatter = zonedFormatters.get(timeZone)
    if (!formatter) {
        formatter = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: 'numeric' })
        zonedFormatters.set(timeZone, formatter)
    }
    const [monthText, yearText] = formatter.format(date).split('/')

    const year = Number(yearText)
    const month = Number(monthText)
    if (!Number.isInteger(year) || !Number.isInteger(month)) {
        throw new Error(`Could not resolve season year in ${timeZone}`)
    }

    return { year, month }
}

export function currentSeasonYear(
    now = new Date(),
    timeZone = 'America/New_York',
): number {
    const { year, month } = zonedParts(now, timeZone)
    return month >= 10 ? year + 1 : year
}
