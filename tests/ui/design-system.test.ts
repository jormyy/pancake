import { EXCEPTIONS, composesViolations, designSystemViolations, scanDesignSystem } from '../../scripts/check-design-system.mjs'
import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { componentTokens, controlSize } from '@/constants/tokens'
import { PlayerRow } from '@/components/ui/PlayerRow'
import { Badge } from '@/components/ui/Badge'
import { SectionBand } from '@/components/ui/SectionBand'
import { ListHeader } from '@/components/ui/ListHeader'
import { StatCell } from '@/components/ui/StatCell'
import { findByTestId, isOneLine } from '../helpers/host-tree'

vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 390, height: 844 }) }))
vi.mock('react-native', () => ({ Image: 'Image',
    View: 'View', Text: 'Text', Pressable: 'Pressable', Modal: 'Modal', ScrollView: 'ScrollView', Platform: { OS: 'web' },
    StyleSheet: { create: (value: unknown) => value }, useWindowDimensions: () => ({ width: 390, height: 844 }),
}))
vi.mock('react-native-safe-area-context', () => ({ SafeAreaView: 'SafeAreaView', useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }))
vi.mock('@/lib/supabase', () => ({ supabase: {} }))
vi.mock('@/components/Avatar', () => ({ Avatar: 'Avatar' }))
vi.mock('@/components/player/PlayerAvatar', () => ({ PlayerAvatar: 'Avatar' }))
vi.mock('@/components/PosTag', () => ({ PosTag: 'PosTag' }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let screen: ReactTestRenderer
const render = async (element: React.ReactElement) => { await act(async () => { screen = create(element) }); return screen }
afterEach(async () => { await act(async () => screen?.unmount()); vi.doUnmock('@/constants/tokens') })


it('preserves the shipped phone and lineup measurements', () => {
    expect(controlSize.field.fontSize).toBe(16)
    expect(componentTokens.playerRow.compact.avatarSize).toBe(28)
    expect(componentTokens.playerRow.standard.avatarSize).toBe(32)
    expect(componentTokens.playerRow.name.fontSize).toBe(13)
    expect(componentTokens.playerRow.metadata.fontSize).toBe(12)
})

it.each([false, true])('keeps long player names on one line with metadata at compact=%s', async compact => {
    await render(React.createElement(PlayerRow, { name: 'A Very Long Player Name That Must Remain Visible', team: 'LAL', compact }))
    const name = findByTestId(screen.root, 'player-name-line')
    expect(isOneLine(name)).toBe(true)
    expect(name.props.children).toBe('A Very Long Player Name That Must Remain Visible')
    expect(screen.root.findByType('Avatar' as React.ElementType).props.size).toBe(compact ? 28 : 32)
    expect(findByTestId(screen.root, 'player-meta-line').props.className).toContain('metadata')
})

it('keeps action bands and sortable headers at the minimum target size', async () => {
    await render(React.createElement(React.Fragment, null,
        React.createElement(SectionBand, { label: 'Starters', variant: 'action', detail: 'Auto-set' }),
        React.createElement(ListHeader, { interactive: true }, 'Sort by points'),
    ))
    const [band, header] = screen.root.findAllByType('div' as React.ElementType).filter(node => /\b(band|row)\b/.test(node.props.className))
    expect(band.props.className).toContain('action')
    expect(header.props.className).toContain('interactive')
    expect(componentTokens.sectionBand.actionHeight).toBeGreaterThanOrEqual(44)
    expect(controlSize.minTouch).toBeGreaterThanOrEqual(44)
    expect(band.props['aria-label']).toBe('Starters')
})

it('retains badge labels and allows enlarged text to increase its height', async () => {
    await render(React.createElement(Badge, { label: 'DTD', accessibilityLabel: 'Day-To-Day', inline: true }))
    const badge = screen.root.findByType('div' as React.ElementType)
    expect(badge.props['aria-label']).toBe('Day-To-Day')
    expect(badge.props.className).toContain('inline')
    expect(badge.props.style.height).toBeUndefined()
    expect(componentTokens.badge.inline.minHeight).toBe(16)
})

it.each([[null, false, '—'], [0, false, '0.0'], [12.6, true, '13']])('formats %s with integer=%s as %s', async (value, integer, expected) => {
    await render(React.createElement(StatCell, { value, integer }))
    expect(screen.root.findByType('span' as React.ElementType).props.children).toBe(expected)
})

it('requires shared design tokens throughout app and feature components', () => {
    expect(designSystemViolations()).toEqual([])
})
it.each([
    'const style = { color: "#ff0000" }',
    'const style = { backgroundColor: "rgba(0,0,0,0.5)" }',
    'const style = { color: "white" }',
    'const style = { fontSize: 16 }',
    'const style = { fontSize: \"16px\" }',
    'const shade = \"rebeccapurple\"; const style = { color: shade }',
    'const style = { [\"padding\"]: 16 }',
    'const style = { padding: 2 * 8 }',
    'const style = { color: `rgba(255,0,0,${opacity})` }',
    'const style = { borderTopLeftRadius: 8 }',
    'const style = { padding: 0, marginTop: 12, gap: 4 }',
    'const gap = 12; const style = { columnGap: gap }',
    'const style = { paddingBottom: inset + 16 }',
    'const style = { fontSize: compact ? 12 : 16 }',
    '<Text fontSize={16} />',
    "import { fontSize } from '@/constants/tokens'",
    "import { lineHeight as leading } from '@/constants/tokens'",
    "import { palette } from '@/constants/tokens'",
    "import { uiColors } from '@/constants/tokens'",
    'const css = `padding: 12px 8px; border-radius: 4px; font-size: 16px`',
    'const style = { minHeight: 44 }',
    'const style = { width: wide ? 60 : 44 }',
])('rejects a raw design literal: %s', source => {
    expect(scanDesignSystem(source, 'components/Fixture.tsx').length).toBeGreaterThan(0)
})
it('accepts shared tokens, runtime sizes and structural numbers', () => {
    expect(scanDesignSystem('const style = { padding: spacing.md, margin: spacing.lg * 2, fontSize: typeScale.title.fontSize, borderRadius: radii.md, color: colors.primary, flex: 1, opacity: 0.5, top: insets.top }')).toEqual([])
    expect(scanDesignSystem('const styles = { left: { flex: 1, minWidth: 0 }, right: { flex: 1 } }')).toEqual([])
    expect(scanDesignSystem('const style = { minHeight: controlSize.minTouch, width: 80, height: 40 }')).toEqual([])
    expect(scanDesignSystem('const style = { padding: 16 }', 'components/ui/Fixture.tsx')).toHaveLength(1)
    expect(scanDesignSystem('const style = { padding: 16 }', 'constants/tokens.ts')).toEqual([])
})

it('reports an exception that no longer matches a literal', () => {
    const exceptions = [...EXCEPTIONS, { file: 'components/Fixture.tsx', property: 'padding', value: '16', reason: 'fixture' }]
    expect(designSystemViolations(process.cwd(), exceptions).map((item: { value: string }) => item.value)).toEqual(['16 is a stale exception'])
})






it('rejects a composed CSS Module class that is not defined', () => {
    const modules: Record<string, string> = {
        'components/ui/text.module.css': '.meta { composes: text from "./base.module.css"; }\n.tableCell { composes: meta; }',
        'components/ui/base.module.css': ':where(.text) { display: inline; }\n.text {}',
    }
    const read = (file: string) => modules[file] ?? null
    expect(composesViolations('.cell { composes: tableCell from "../ui/text.module.css"; }', 'components/player/Cell.module.css', read)).toEqual([])
    expect(composesViolations('.cell { composes: missing from "../ui/text.module.css"; }', 'components/player/Cell.module.css', read).map(item => item.value))
        .toEqual(['missing from ../ui/text.module.css'])
    expect(composesViolations('.a { composes: b; }', 'components/x.module.css', read).map(item => item.value)).toEqual(['b'])
    expect(composesViolations('.a { composes: tableCell from "./nowhere.module.css"; }', 'components/x.module.css', read)).toHaveLength(1)
})
