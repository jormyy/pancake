import { expect, it } from 'vitest'
import { scanCssModule } from '../../scripts/check-design-system.mjs'

const scan = (css: string) => scanCssModule(css, 'components/ui/Fixture.module.css').map(({ kind, property, value }) => `${kind}:${property}:${value}`)

it('accepts scale and color tokens, zero and percentages', () => {
    expect(scan(`.a { padding: var(--pancake-space-md) 0; gap: var(--pancake-space-lg); color: var(--pancake-text-primary);
        border-radius: var(--pancake-radius-lg); width: 52%; min-height: var(--pancake-touch); margin: 0; }`)).toEqual([])
})

it('rejects literal spacing, type and radius values', () => {
    expect(scan('.a { padding: 12px 8px; font-size: 14px; border-radius: 6px; letter-spacing: 0.5em; }')).toEqual([
        'css:padding:12px', 'css:padding:8px', 'css:font-size:14px', 'css:border-radius:6px', 'css:letter-spacing:0.5em',
    ])
})

it('rejects raw colors, gradients and a literal touch size', () => {
    expect(scan('.a { color: #fff; background: rgba(0, 0, 0, 0.5); background-image: linear-gradient(red, blue); min-height: 44px; }')).toEqual([
        'color:color:#fff', 'color:background:rgba(0, 0, 0, 0.5)', 'gradient:background-image:linear-gradient(red, blue)', 'touch:min-height:44px',
    ])
})

it('ignores comments and files outside app and components', () => {
    expect(scan('/* padding: 12px; color: #000 */ .a { margin: 0 }')).toEqual([])
    expect(scanCssModule('.a { padding: 12px }', 'web/fonts.module.css')).toEqual([])
})
