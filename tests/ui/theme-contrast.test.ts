import { expect, it } from 'vitest'
import { WEB_THEME_VARS, WEB_THEME_VARS_DARK } from '@/constants/tokens'
import { contrastRatio } from '../helpers/contrast.mjs'

it('keeps default text, recovery messages and trade status readable on light and dark surfaces', () => {
    for (const [mode, colors] of Object.entries({ light: WEB_THEME_VARS, dark: WEB_THEME_VARS_DARK })) {
        const check = (ink: string, surface: string) => {
            const contrast = contrastRatio(colors[ink], colors[surface])
            expect(contrast, `${mode}: ${ink} on ${surface}`).toBeGreaterThanOrEqual(4.5)
        }
        for (const surface of ['bg-screen', 'bg-card', 'bg-subtle', 'bg-input', 'bg-muted']) {
            check('text-primary', surface)
            check('text-secondary', surface)
        }
        for (const status of ['pending', 'neutral', 'good', 'bad']) check(`status-${status}-text`, `status-${status}-bg`)
    }
})
