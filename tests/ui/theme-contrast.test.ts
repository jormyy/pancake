import { expect, it } from 'vitest'
import { WEB_THEME_VARS, WEB_THEME_VARS_DARK } from '@/constants/tokens'

// WCAG relative luminance uses linear RGB, not the encoded sRGB bytes.
function luminance(hex: string) {
    const bytes = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(hex)
    if (!bytes) throw new Error(`Expected an opaque RGB token, got ${hex}`)
    const [r, g, b] = bytes.slice(1).map(byte => {
        const value = parseInt(byte, 16) / 255
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

it('keeps default text, recovery messages and trade status readable on light and dark surfaces', () => {
    for (const [mode, colors] of Object.entries({ light: WEB_THEME_VARS, dark: WEB_THEME_VARS_DARK })) {
        const check = (ink: string, surface: string) => {
            const a = luminance(colors[ink]), b = luminance(colors[surface])
            const contrast = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
            expect(contrast, `${mode}: ${ink} on ${surface}`).toBeGreaterThanOrEqual(4.5)
        }
        for (const surface of ['bg-screen', 'bg-card', 'bg-subtle', 'bg-input', 'bg-muted']) {
            check('text-primary', surface)
            check('text-secondary', surface)
        }
        for (const status of ['pending', 'neutral', 'good', 'bad']) check(`status-${status}-text`, `status-${status}-bg`)
    }
})
