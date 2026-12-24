import type { CSSProperties } from 'react'

/**
 * Converts a React Native style (object, array, or falsy) into an inline DOM style, so a converted component can
 * accept styles from callers that still use React Native. Remove with react-native-web in phase 4.
 */
type NativeStyle = object | false | null | undefined | 0 | '' | readonly NativeStyle[]

const DROPPED = new Set(['borderCurve', 'includeFontPadding', 'textAlignVertical', 'elevation', 'writingDirection'])
const UNSUPPORTED = new Set(['shadowColor', 'shadowOffset', 'shadowOpacity', 'shadowRadius', 'transform', 'textShadowColor', 'textShadowOffset', 'textShadowRadius'])

function flatten(style: NativeStyle, into: Record<string, unknown>) {
    if (!style) return
    if (Array.isArray(style)) {
        for (const item of style) flatten(item, into)
        return
    }
    Object.assign(into, style)
}

export function domStyle(style: NativeStyle): CSSProperties | undefined {
    const flat: Record<string, unknown> = {}
    flatten(style, flat)
    const css: Record<string, unknown> = {}
    // React Native lets a single side win over its axis shorthand, whatever the order.
    const isAxis = (key: string) => key.endsWith('Horizontal') || key.endsWith('Vertical')
    const entries = Object.entries(flat).sort(([a], [b]) => Number(isAxis(b)) - Number(isAxis(a)))
    for (const [key, value] of entries) {
        if (value === undefined || DROPPED.has(key)) continue
        if (UNSUPPORTED.has(key)) throw new Error(`domStyle cannot convert the React Native style "${key}"`)
        if (key === 'paddingHorizontal' || key === 'marginHorizontal') {
            const side = key.slice(0, -'Horizontal'.length)
            css[`${side}Left`] = value
            css[`${side}Right`] = value
        } else if (key === 'paddingVertical' || key === 'marginVertical') {
            const side = key.slice(0, -'Vertical'.length)
            css[`${side}Top`] = value
            css[`${side}Bottom`] = value
        } else if (key === 'lineHeight' && typeof value === 'number') {
            css.lineHeight = `${value}px`
        } else if (key === 'fontVariant' && Array.isArray(value)) {
            css.fontVariant = value.join(' ')
        } else {
            css[key] = value
        }
    }
    return Object.keys(css).length ? css as CSSProperties : undefined
}
