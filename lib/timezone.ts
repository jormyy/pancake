export const DEFAULT_LEAGUE_TIMEZONE = 'America/Los_Angeles'

const resolvedZones = new Map<string, string>()

export function resolveLeagueTimezone(timezone?: string | null): string {
  if (!timezone) return DEFAULT_LEAGUE_TIMEZONE
  const cached = resolvedZones.get(timezone)
  if (cached) return cached
  let resolved = DEFAULT_LEAGUE_TIMEZONE
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(0)
    resolved = timezone
  } catch {
    resolved = DEFAULT_LEAGUE_TIMEZONE
  }
  resolvedZones.set(timezone, resolved)
  return resolved
}

const DEFAULT_DATETIME_OPTIONS: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }
const genericZoneLabels = new Map<string, string | null>()
const shortZoneLabels = new Map<string, string>()
const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
const defaultDateTimeCache = new Map<string, string>()
const clockCache = new Map<string, string>()
const todayCache = new Map<string, { minute: number; value: string }>()

function putBounded(map: Map<string, string>, key: string, value: string): void {
  if (map.size >= 256) map.clear()
  map.set(key, value)
}

export function formatLeagueDateTime(
  value: string | number | Date,
  timezone: string = DEFAULT_LEAGUE_TIMEZONE,
  options?: Intl.DateTimeFormatOptions,
): string {
  const date = value instanceof Date ? value : new Date(value)
  const ms = date.getTime()
  if (!Number.isFinite(ms)) return 'unknown'
  const zone = resolveLeagueTimezone(timezone)
  if (!options) {
    const minute = Math.floor(ms / 60_000)
    const key = `${zone}:${minute}`
    const cached = defaultDateTimeCache.get(key)
    if (cached !== undefined) return cached
    const formatted = `${cachedFormatter('datetime', zone, DEFAULT_DATETIME_OPTIONS).format(date)} ${leagueTimezoneLabel(zone, date)}`
    putBounded(defaultDateTimeCache, key, formatted)
    return formatted
  }
  const formatted = optionFormatter(zone, options).format(date)
  return options.hour || options.timeStyle ? `${formatted} ${leagueTimezoneLabel(zone, date)}` : formatted
}

export function formatLeagueDate(value: string | number | Date, timezone: string = DEFAULT_LEAGUE_TIMEZONE): string {
  if (typeof value === 'string' && value.length === 10 && value.charCodeAt(4) === 45 && value.charCodeAt(7) === 45) {
    const year = Number(value.slice(0, 4))
    const month = Number(value.slice(5, 7))
    const day = Number(value.slice(8, 10))
    if (Number.isInteger(year) && month >= 1 && month <= 12 && day >= 1) {
      const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
      const maxDay = month === 2 && leap ? 29 : DAYS_IN_MONTH[month - 1]
      if (day <= maxDay) return `${SHORT_MONTHS[month - 1]} ${day}, ${year}`
    }
    return 'unknown'
  }
  const date = value instanceof Date ? value : new Date(value)
  if (!Number.isFinite(date.getTime())) return 'unknown'
  return cachedFormatter('date', resolveLeagueTimezone(timezone), { year: 'numeric', month: 'short', day: 'numeric' }).format(date)
}

export function formatLeagueTime(value: string | number | Date, timezone: string = DEFAULT_LEAGUE_TIMEZONE): string {
  const date = value instanceof Date ? value : new Date(value)
  if (!Number.isFinite(date.getTime())) return 'unknown'
  const zone = resolveLeagueTimezone(timezone)
  return `${cachedFormatter('time', zone, { hour: 'numeric', minute: '2-digit' }).format(date)} ${leagueTimezoneLabel(zone, date)}`
}

const formatterCache = new Map<string, Intl.DateTimeFormat>()

function optionFormatter(zone: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${zone}:${JSON.stringify(options)}`
  let formatter = formatterCache.get(key)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', { ...options, timeZone: zone })
    formatterCache.set(key, formatter)
  }
  return formatter
}

function cachedFormatter(kind: string, timezone: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${kind}:${timezone}`
  let formatter = formatterCache.get(key)
  if (!formatter) { formatter = new Intl.DateTimeFormat('en-US', { ...options, timeZone: timezone }); formatterCache.set(key, formatter) }
  return formatter
}

export function formatLeagueClock(value: string | number | Date, timezone: string = DEFAULT_LEAGUE_TIMEZONE): string {
  const date = value instanceof Date ? value : new Date(value)
  const ms = date.getTime()
  if (!Number.isFinite(ms)) return 'unknown'
  const zone = resolveLeagueTimezone(timezone)
  const minute = Math.floor(ms / 60_000)
  const key = `${zone}:${minute}`
  const cached = clockCache.get(key)
  if (cached !== undefined) return cached
  const formatted = cachedFormatter('clock', zone, { hour: 'numeric', minute: '2-digit' }).format(date)
  putBounded(clockCache, key, formatted)
  return formatted
}

export function todayLeague(timezone?: string | null, now: Date = new Date()): string {
  const zone = resolveLeagueTimezone(timezone)
  const minute = Math.floor(now.getTime() / 60_000)
  const cached = todayCache.get(zone)
  if (cached && cached.minute === minute) return cached.value
  const parts = cachedFormatter('day', zone, {
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now)
  let year = '', month = '', day = ''
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]
    if (p.type === 'year') year = p.value
    else if (p.type === 'month') month = p.value
    else if (p.type === 'day') day = p.value
  }
  const result = `${year}-${month}-${day}`
  todayCache.set(zone, { minute, value: result })
  return result
}

export function endOfLeagueDayUTC(day: string, timezone?: string | null): string {
  const next = new Date(`${day}T00:00:00Z`).getTime() + 86_400_000
  const formatter = cachedFormatter('endday', resolveLeagueTimezone(timezone), {
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  })
  let midnight = next
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const parts = formatter.formatToParts(midnight)
    const part = (type: string) => parts.find(value => value.type === type)!.value
    const local = Date.parse(`${part('year')}-${part('month')}-${part('day')}T${part('hour')}:${part('minute')}:${part('second')}Z`)
    midnight += next - local
  }
  return new Date(midnight - 1).toISOString()
}

export function leagueTimezoneLabel(timezone?: string | null, now: Date = new Date()): string {
  const zone = resolveLeagueTimezone(timezone)
  let generic = genericZoneLabels.get(zone)
  if (generic === undefined) {
    const label = cachedFormatter('label:generic', zone, { timeZoneName: 'shortGeneric' })
      .formatToParts(now).find(part => part.type === 'timeZoneName')?.value
    generic = label && !label.includes(' ') ? label : null
    genericZoneLabels.set(zone, generic)
  }
  if (generic !== null) return generic
  const hourBucket = Math.floor(now.getTime() / 3_600_000)
  const shortKey = `${zone}:${hourBucket}`
  let shortLabel = shortZoneLabels.get(shortKey)
  if (shortLabel === undefined) {
    shortLabel = cachedFormatter('label:short', zone, { timeZoneName: 'short' })
      .formatToParts(now).find(part => part.type === 'timeZoneName')?.value ?? zone
    if (shortZoneLabels.size > 256) shortZoneLabels.clear()
    shortZoneLabels.set(shortKey, shortLabel)
  }
  return shortLabel
}

export function startOfLeagueDayUTC(day: string, timezone?: string | null): Date {
  const previous = new Date(Date.parse(`${day}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10)
  return new Date(Date.parse(endOfLeagueDayUTC(previous, timezone)) + 1)
}

export function leagueDateTimeInput(value: Date, timezone?: string | null): string {
  const zone = resolveLeagueTimezone(timezone)
  const key = `input-ca:${zone}`
  let formatter = formatterCache.get(key)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    })
    formatterCache.set(key, formatter)
  }
  const parts = formatter.formatToParts(value)
  let year = '', month = '', day = '', hour = '', minute = ''
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]
    if (p.type === 'year') year = p.value
    else if (p.type === 'month') month = p.value
    else if (p.type === 'day') day = p.value
    else if (p.type === 'hour') hour = p.value
    else if (p.type === 'minute') minute = p.value
  }
  return `${year}-${month}-${day} ${hour}:${minute}`
}

export function parseLeagueDateTime(value: string, timezone?: string | null): Date | null {
  const normalized = value.trim().replace('T', ' ')
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(normalized)) return null
  const target = Date.parse(`${normalized.replace(' ', 'T')}:00Z`)
  if (!Number.isFinite(target)) return null
  const [day, time] = normalized.split(' ')
  const [hour, minute] = time.split(':').map(Number)
  let result = new Date(startOfLeagueDayUTC(day, timezone).getTime() + (hour * 60 + minute) * 60_000)
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const displayed = leagueDateTimeInput(result, timezone)
    if (displayed === normalized) return result
    const local = Date.parse(`${displayed.replace(' ', 'T')}:00Z`)
    result = new Date(result.getTime() + target - local)
  }
  return null
}
