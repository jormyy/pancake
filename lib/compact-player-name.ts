const MAX_CHARS = 14

export const LOGO_CHARS = 2

const COMPACT_NAME_FONT_SIZE = 10
const SAFETY_MARGIN_PX = 2
const SUFFIX_PATTERN = /^(jr\.?|sr\.?|ii|iii|iv|v)$/i
const NUMERIC_SUFFIX_PATTERN = /^(.*?)(\d{1,4})$/
const TRAILING_SEPARATORS = /[\s.-]+$/
const ELLIPSIS = '…'

const NARROW_GLYPHS = new Set(['i', 'l', 'I', 'j', 't', 'f', 'r', 'J'])
const WIDE_GLYPHS = new Set(['m', 'w', 'M', 'W', '@', '%'])
const DIGIT_PATTERN = /[0-9]/

type FitOptions = { keepInitial?: boolean }

function nameParts(name: string): string[] {
    const parts = name.trim().split(/\s+/).filter(Boolean)
    if (parts.length > 1 && SUFFIX_PATTERN.test(parts[parts.length - 1])) parts.pop()
    if (parts.length > 2 && /^\d{1,4}$/.test(parts[parts.length - 1])) {
        const digits = parts.pop()!
        parts[parts.length - 1] = `${parts[parts.length - 1]} ${digits}`
    }
    return parts
}

function surnameKey(value: string): string {
    return value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '')
}

export function playerSurnameKey(name: string): string {
    const parts = nameParts(name)
    return surnameKey(parts[parts.length - 1] ?? '')
}

export function duplicateSurnameKeys(names: readonly (string | null | undefined)[]): Set<string> {
    const seen = new Set<string>()
    const duplicates = new Set<string>()
    for (const name of names) {
        if (!name) continue
        const key = playerSurnameKey(name)
        if (!key) continue
        if (seen.has(key)) duplicates.add(key)
        else seen.add(key)
    }
    return duplicates
}

function glyphWidth(char: string, fontSize: number): number {
    if (char === ' ') return fontSize * 0.28
    if (char === '.' || char === ',') return fontSize * 0.3
    if (char === '-' || char === '\u2013') return fontSize * 0.38
    if (char === ELLIPSIS) return fontSize * 0.9
    if (char === "'" || char === '\u2019') return fontSize * 0.24
    if (DIGIT_PATTERN.test(char)) return fontSize * 0.6
    if (WIDE_GLYPHS.has(char)) return fontSize * 0.88
    if (NARROW_GLYPHS.has(char)) return fontSize * 0.3
    if (char === char.toUpperCase()) return fontSize * 0.72
    return fontSize * 0.56
}

export function estimateCompactNameWidth(text: string, fontSize = COMPACT_NAME_FONT_SIZE): number {
    return Array.from(text).reduce((total, char) => total + glyphWidth(char, fontSize), 0) + SAFETY_MARGIN_PX
}

function fits(text: string, maxWidthPx: number): boolean {
    return estimateCompactNameWidth(text) <= maxWidthPx
}

function cutToWidth(text: string, maxWidthPx: number, suffix = ''): string {
    const chars = Array.from(text)
    let low = 0
    let high = chars.length
    while (low < high) {
        const mid = Math.ceil((low + high) / 2)
        const head = chars.slice(0, mid).join('').replace(TRAILING_SEPARATORS, '')
        if (head && fits(`${head}${ELLIPSIS}${suffix}`, maxWidthPx)) low = mid
        else high = mid - 1
    }
    const head = chars.slice(0, low).join('').replace(TRAILING_SEPARATORS, '')
    if (head) return `${head}${ELLIPSIS}${suffix}`
    return suffix && fits(`${ELLIPSIS}${suffix}`, maxWidthPx) ? `${ELLIPSIS}${suffix}` : ''
}

function truncate(text: string, maxWidthPx: number): string {
    const numeric = text.match(NUMERIC_SUFFIX_PATTERN)
    if (numeric && numeric[1].trim()) return cutToWidth(numeric[1], maxWidthPx, numeric[2])
    return cutToWidth(text, maxWidthPx)
}

function fitSurname(surname: string, maxWidthPx: number): string {
    if (fits(surname, maxWidthPx)) return surname
    const lead = surname.split('-')[0]
    if (lead && lead !== surname) {
        const hyphenated = `${lead}${ELLIPSIS}`
        if (fits(hyphenated, maxWidthPx)) return hyphenated
    }
    return truncate(surname, maxWidthPx)
}

export function fitCompactPlayerName(name: string, maxWidthPx: number, options: FitOptions = {}): string {
    if (!name || !Number.isFinite(maxWidthPx) || maxWidthPx <= 0) return ''
    const parts = nameParts(name)
    if (parts.length === 0) return ''
    const surname = parts[parts.length - 1]
    if (parts.length === 1) return fitSurname(surname, maxWidthPx)
    const initial = `${Array.from(parts[0])[0]}.`
    const full = `${initial} ${surname}`
    if (fits(full, maxWidthPx)) return full
    if (!options.keepInitial) return fitSurname(surname, maxWidthPx)
    const lead = surname.split('-')[0]
    if (lead && lead !== surname && fits(`${initial} ${lead}${ELLIPSIS}`, maxWidthPx)) return `${initial} ${lead}${ELLIPSIS}`
    return truncate(full, maxWidthPx)
}

export function compactPlayerName(name: string, reservedChars = 0): string {
    const maxChars = MAX_CHARS - reservedChars
    const parts = name.trim().split(/\s+/).filter(Boolean)
    if (parts.length > 1 && /^(jr\.?|sr\.?|ii|iii|iv|v)$/i.test(parts.at(-1)!)) parts.pop()
    const surname = parts.at(-1) ?? ''
    const full = parts.length < 2 ? surname : `${Array.from(parts[0])[0]}. ${surname}`
    const chars = Array.from(full)
    if (chars.length <= maxChars) return full
    const cut = chars.slice(0, maxChars - 1).join('')

    const surnameStart = full.length - surname.length
    const hyphen = cut.lastIndexOf('-')
    const kept = hyphen > surnameStart ? cut.slice(0, hyphen) : cut
    return `${kept.replace(/[\s.-]+$/, '')}…`
}
