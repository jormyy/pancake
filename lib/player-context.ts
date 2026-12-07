import { formatAvgPoints, formatStat } from '@/lib/format'

type PlayerContextInput = {
    position?: string | null
    eligiblePositions?: string[] | null
    yearsExp?: number | null
    avgFantasyPoints?: number | null
    avgMinutesPlayed?: number | null
}

export function playerEligiblePositions(player: PlayerContextInput): string[] {
    if (player.eligiblePositions?.length) return player.eligiblePositions
    return player.position ? [player.position] : []
}

export function playerSeasonContextText(player: PlayerContextInput): string {
    if (player.avgFantasyPoints == null && player.avgMinutesPlayed == null) return 'No stats yet'
    return `${formatAvgPoints(player.avgFantasyPoints)} FP · ${formatStat(player.avgMinutesPlayed)} mins`
}

const laDateFormatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit',
})

function losAngelesDate(now: Date): [number, number, number] {
    return laDateFormatter.format(now).split('-').map(Number) as [number, number, number]
}

function playerAge(birthdate?: string | null, now = new Date()): number | null {
    if (!birthdate) return null
    const birth = new Date(`${birthdate.slice(0, 10)}T00:00:00Z`)
    if (!Number.isFinite(birth.getTime())) return null
    const [year, month, day] = losAngelesDate(now)
    const birthMonth = birth.getUTCMonth()
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
    const birthDay = birthMonth === 1 && birth.getUTCDate() === 29 && !leap ? 28 : birth.getUTCDate()
    const beforeBirthday = month - 1 < birthMonth ||
        (month - 1 === birthMonth && day < birthDay)
    const age = year - birth.getUTCFullYear() - Number(beforeBirthday)
    return age >= 0 ? age : null
}

export function playerIsBirthdayToday(birthdate?: string | null, now = new Date()): boolean {
    if (!birthdate) return false
    const value = birthdate.slice(0, 10)
    const birth = new Date(`${value}T00:00:00Z`)
    if (!Number.isFinite(birth.getTime())) return false
    const [year, month, day] = losAngelesDate(now)
    const birthMonth = birth.getUTCMonth() + 1
    const birthDay = birth.getUTCDate()
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
    const observedDay = birthMonth === 2 && birthDay === 29 && !leap ? 28 : birthDay
    return month === birthMonth && day === observedDay
}

export function playerBirthdayAge(birthdate?: string | null, now = new Date()): number | null {
    if (!playerIsBirthdayToday(birthdate, now)) return null
    return playerAge(birthdate, now)
}

export function playerAgeDecimal(birthdate?: string | null, now = new Date()): number | null {
    const whole = playerAge(birthdate, now)
    if (whole == null || !birthdate) return null
    const birth = new Date(`${birthdate.slice(0, 10)}T00:00:00Z`)
    const [year, month, day] = losAngelesDate(now)
    const lastBirthday = Date.UTC(birth.getUTCFullYear() + whole, birth.getUTCMonth(), birth.getUTCDate())
    const nextBirthday = Date.UTC(birth.getUTCFullYear() + whole + 1, birth.getUTCMonth(), birth.getUTCDate())
    const fraction = (Date.UTC(year, month - 1, day) - lastBirthday) / (nextBirthday - lastBirthday)
    return Math.floor((whole + Math.min(Math.max(fraction, 0), 0.999)) * 10) / 10
}
