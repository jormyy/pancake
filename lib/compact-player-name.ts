const MAX_CHARS = 14

export const LOGO_CHARS = 2

const SUFFIX_PATTERN = /^(jr\.?|sr\.?|ii|iii|iv|v)$/i
const NUMERIC_SUFFIX_PATTERN = /^(.*?)(\d{1,4})$/
const TRAILING_SEPARATORS = /[\s.-]+$/
const ELLIPSIS = '…'
const ELLIPSIS_CANVAS_DELTA_PX = 0.5
const FALLBACK_GLYPH_WIDTH_PX = 6.2
const COMPACT_NAME_FONT = '700 10px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif'

let measureContext: CanvasRenderingContext2D | null | undefined

function nameParts(name: string): string[] {
    const parts = name.trim().split(/\s+/).filter(Boolean)
    if (parts.length > 1 && SUFFIX_PATTERN.test(parts[parts.length - 1])) parts.pop()
    if (parts.length > 2 && /^\d{1,4}$/.test(parts[parts.length - 1])) {
        const digits = parts.pop()!
        parts[parts.length - 1] = `${parts[parts.length - 1]} ${digits}`
    }
    return parts
}

export function measureCompactNameWidth(text: string): number {
    if (typeof document !== 'undefined') {
        if (measureContext === undefined) {
            measureContext = document.createElement('canvas').getContext('2d')
            if (measureContext) measureContext.font = COMPACT_NAME_FONT
        }
        if (measureContext) return measureContext.measureText(text).width + (text.includes(ELLIPSIS) ? ELLIPSIS_CANVAS_DELTA_PX : 0)
    }
    return Array.from(text).length * FALLBACK_GLYPH_WIDTH_PX
}

function fits(text: string, maxWidthPx: number, measureWidth: (text: string) => number): boolean {
    return measureWidth(text) <= maxWidthPx
}

function cutToWidth(
    text: string,
    maxWidthPx: number,
    measureWidth: (text: string) => number,
    suffix = '',
    prefix = '',
): string {
    const chars = Array.from(text)
    let low = 0
    let high = chars.length
    while (low < high) {
        const mid = Math.ceil((low + high) / 2)
        const head = chars.slice(0, mid).join('').replace(TRAILING_SEPARATORS, '')
        if (head && fits(`${prefix}${head}${ELLIPSIS}${suffix}`, maxWidthPx, measureWidth)) low = mid
        else high = mid - 1
    }
    const head = chars.slice(0, low).join('').replace(TRAILING_SEPARATORS, '')
    if (head) return `${prefix}${head}${ELLIPSIS}${suffix}`
    const lead = prefix.trimEnd()
    if (suffix) {
        const tail = `${lead}${ELLIPSIS}${suffix}`
        if (fits(tail, maxWidthPx, measureWidth)) return tail
        // Drop the initial's punctuation before losing the number that distinguishes two names.
        const shortTail = `${lead.replace(/\.$/, '')}${ELLIPSIS}${suffix}`
        if (fits(shortTail, maxWidthPx, measureWidth)) return shortTail
    }
    return lead && fits(lead, maxWidthPx, measureWidth) ? lead : ''
}

function truncate(text: string, maxWidthPx: number, measureWidth: (text: string) => number, prefix = ''): string {
    const numeric = text.match(NUMERIC_SUFFIX_PATTERN)
    if (numeric && numeric[1].trim()) return cutToWidth(numeric[1], maxWidthPx, measureWidth, numeric[2], prefix)
    return cutToWidth(text, maxWidthPx, measureWidth, '', prefix)
}

function fitSurname(surname: string, maxWidthPx: number, measureWidth: (text: string) => number): string {
    if (fits(surname, maxWidthPx, measureWidth)) return surname
    const lead = surname.split('-')[0]
    if (lead && lead !== surname) {
        const hyphenated = `${lead}${ELLIPSIS}`
        if (fits(hyphenated, maxWidthPx, measureWidth)) return hyphenated
    }
    return truncate(surname, maxWidthPx, measureWidth)
}

export function fitCompactPlayerName(
    name: string,
    maxWidthPx: number,
    measureWidth: (text: string) => number = measureCompactNameWidth,
): string {
    if (!name || !Number.isFinite(maxWidthPx) || maxWidthPx <= 0) return ''
    const parts = nameParts(name)
    if (parts.length === 0) return ''
    const surname = parts[parts.length - 1]
    if (parts.length === 1) return fitSurname(surname, maxWidthPx, measureWidth)
    const initial = `${Array.from(parts[0])[0]}.`
    const full = `${initial} ${surname}`
    if (fits(full, maxWidthPx, measureWidth)) return full
    const lead = surname.split('-')[0]
    if (lead && lead !== surname) {
        const hyphenated = `${initial} ${lead}${ELLIPSIS}`
        if (fits(hyphenated, maxWidthPx, measureWidth)) return hyphenated
    }
    return truncate(surname, maxWidthPx, measureWidth, `${initial} `)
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
