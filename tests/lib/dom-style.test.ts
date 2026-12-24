import { expect, it } from 'vitest'
import { domStyle } from '@/lib/dom-style'

it('flattens nested and falsy React Native styles in order', () => {
    expect(domStyle([{ color: 'red', opacity: 1 }, false, null, [undefined, { opacity: 0 }]])).toEqual({ color: 'red', opacity: 0 })
    expect(domStyle([false, null, undefined])).toBeUndefined()
})

it('expands axis shorthands and lets a single side win whatever the order', () => {
    expect(domStyle([{ paddingLeft: 4 }, { paddingHorizontal: 20, marginVertical: 2 }])).toEqual({
        paddingLeft: 4, paddingRight: 20, marginTop: 2, marginBottom: 2,
    })
})

it('keeps React Native pixel line heights and font variants', () => {
    expect(domStyle({ lineHeight: 14, fontVariant: ['tabular-nums'] })).toEqual({ lineHeight: '14px', fontVariant: 'tabular-nums' })
})

it('drops native-only keys and refuses styles it cannot convert', () => {
    expect(domStyle({ borderCurve: 'continuous', minWidth: 20 })).toEqual({ minWidth: 20 })
    expect(() => domStyle({ shadowOpacity: 0.2 })).toThrow('shadowOpacity')
})

it('writes React Native transform arrays as CSS transforms', () => {
    expect(domStyle({ transform: [{ translateX: 4 }, { translateY: -2 }, { scale: 1.2 }, { rotate: '45deg' }] })).toEqual({
        transform: 'translateX(4px) translateY(-2px) scale(1.2) rotate(45deg)',
    })
})

it('drops an unconvertible style in production instead of breaking the screen', () => {
    const previous = process.env.NODE_ENV
    process.env.NODE_ENV = 'production'
    try {
        expect(domStyle({ shadowOpacity: 0.2, minWidth: 20 })).toEqual({ minWidth: 20 })
    } finally {
        process.env.NODE_ENV = previous
    }
})
