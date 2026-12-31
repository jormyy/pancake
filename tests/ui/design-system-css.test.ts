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

it('ignores comments and files outside the app style roots', () => {
    expect(scan('/* padding: 12px; color: #000 */ .a { margin: 0 }')).toEqual([])
    expect(scanCssModule('.a { padding: 12px }', 'web/fonts.module.css')).toEqual([])
})

it('rejects fixed text and control colors that stay dark on a dark screen', () => {
    expect(scan(':where(.text) { color: black; } .status { background-color: white; }')).toEqual([
        'color:color:black', 'color:background-color:white',
    ])
    expect(scanCssModule('.retry { color: navy; }', 'lib/recovery.module.css')).toMatchObject([{ kind: 'color', property: 'color' }])
    expect(scan('.label { color: inherit; background: transparent; fill: currentColor; }')).toEqual([])
})

it('keeps a lock button’s whole touch box in the row instead of borrowing its neighbor’s space', () => {
    const slot = `composes: button from '../ui/base.module.css'; width: var(--pancake-touch); height: var(--pancake-touch);`
    expect(scan(`.lock { ${slot} margin: 0 calc((var(--pancake-icon-sm) - var(--pancake-touch)) / 2); }`))
        .toEqual(['overlap:margin:0 calc((var(--pancake-icon-sm) - var(--pancake-touch)) / 2)'])
    expect(scan(`.lock { ${slot} margin-inline: var(--pancake-space-2xl); } .icon { width: 18px; }`)).toEqual([])
    expect(scan(`.lock { composes: button from '../ui/base.module.css'; width: 18px; height: 32px; }`))
        .toEqual(['target:width:18px', 'target:height:32px'])
})

it('counts padding and borders inside full-width date controls so adjacent ranges do not overlap', () => {
    const field = `width: 100%; min-height: var(--pancake-touch); padding-left: var(--pancake-space-sm);
        border: var(--pancake-border-thin) solid var(--pancake-border-light);`
    expect(scan(`.date { ${field} }`)).toEqual(['overlap:width:100%'])
    expect(scan(`.date { box-sizing: border-box; ${field} }`)).toEqual([])
})
