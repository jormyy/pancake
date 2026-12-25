// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { ModuleKind, transpileModule } from 'typescript'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import React from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { ModalScreen } from '@/components/ui/ModalScreen'
import { PageHeader } from '@/components/ui/Page'

vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 390, height: 844 }) }))
vi.mock('react-native', () => ({
    Platform: { OS: 'web' }, Text: 'span', StyleSheet: { create: (styles: unknown) => styles },
    View: ({ children }: React.PropsWithChildren) => React.createElement('div', {}, children),
    useWindowDimensions: () => ({ width: 390, height: 844 }),
}))
vi.mock('react-native-safe-area-context', () => ({ SafeAreaView: 'div' }))
vi.mock('@/components/ui/MaterialIcons', () => ({ default: ({ name }: { name: string }) => React.createElement('i', { 'data-icon': name }) }))
afterEach(cleanup)

const icons = () => [...document.querySelectorAll('[data-icon]')].map(icon => icon.getAttribute('data-icon'))

it('names the compact lineup back control', () => {
    render(<PageHeader compact title="Lineup" onBack={() => {}} backLabel="Close lineup" />)
    expect(screen.getByRole('button', { name: 'Close lineup' }).tagName).toBe('BUTTON')
    expect(screen.getByTestId('page-header-compact')).toBeTruthy()
})

it.each(['Trade analysis', 'Propose trade', 'Claim player', 'Lineup', 'Team roster', 'Bracket', 'Draft', 'Settings'])('keeps web navigation without repeating the title for %s', title => {
    render(<PageHeader title={title} onBack={() => {}} backLabel="Back" />)
    expect(screen.getByRole('button', { name: 'Back' })).toBeTruthy()
    expect(screen.queryByText(title)).toBeNull()
    expect(icons()).toEqual(['close'])
})

it('keeps modal actions and web back navigation without repeating the title', () => {
    render(<PageHeader title="Settings" onBack={() => {}} actions={<span data-action="save" />} />)
    expect(document.querySelectorAll('[data-action]')).toHaveLength(1)
    expect(screen.queryByText('Settings')).toBeNull()
    expect(screen.getAllByRole('button')).toHaveLength(1)
})

it('separates section bars from their first content row', () => {
    render(<PageHeader tabs={<span>Tabs</span>} />)
    expect(screen.getByTestId('page-header-standard').className.split(' ')).toEqual(expect.arrayContaining(['header', 'standard']))
})

it('shows the lineup title with the shared arrow back affordance', () => {
    const onBack = vi.fn()
    render(<PageHeader title="Week 23 lineup" showTitle compact onBack={onBack} backLabel="Back to lineup" />)
    expect(screen.getByText('Week 23 lineup').className).toContain('title')
    expect(screen.getByText('Week 23 lineup').className).not.toContain('srOnly')
    expect(icons()).toEqual(['arrow-back'])
    fireEvent.click(screen.getByRole('button', { name: 'Back to lineup' }))
    expect(onBack).toHaveBeenCalledOnce()
})

it('renders the bracket header without its divider or close icon, with the title as the page heading', () => {
    const onBack = vi.fn()
    render(<ModalScreen title="Playoffs" showTitle divider={false} onBack={onBack} backLabel="Back to league standings"><span>Bracket</span></ModalScreen>)
    expect(screen.getByTestId('page-header-standard').className).toContain('borderless')
    expect(icons()).toEqual(['arrow-back'])
    expect(screen.getByRole('heading', { level: 1, name: 'Playoffs' }).className).not.toContain('srOnly')
    fireEvent.click(screen.getByRole('button', { name: 'Back to league standings' }))
    expect(onBack).toHaveBeenCalledOnce()
})

it('moves every page header with one edit to the base header token', () => {
    const edited = readFileSync('constants/tokens.ts', 'utf8').replace('pageHeaderHeight: unit(14)', 'pageHeaderHeight: unit(16)')
    const module = { exports: {} as { scaleVariables: () => Record<string, string> } }
    runInNewContext(transpileModule(edited, { compilerOptions: { module: ModuleKind.CommonJS } }).outputText,
        { module, exports: module.exports, require: () => ({ Platform: { OS: 'web' } }) })
    expect(module.exports.scaleVariables()['layout-page-header-height']).toBe('64px')
})
