// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { layout, spacing } from '@/constants/tokens'
import { ScreenStatusOverlay, ScreenStatusProvider, ScreenStatusScrollView } from '@/components/ui/ScreenStatusOverlay'

vi.mock('react-native', () => ({ Platform: { OS: 'web' }, StyleSheet: { create: (styles: unknown) => styles } }))
vi.mock('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ width: 390, height: 844 }) }))
afterEach(cleanup)

const content = () => screen.getByTestId('scroller').firstElementChild as HTMLElement

it('reserves room under a scroller while a notice shows and lets the pointer through while none does', () => {
    const view = (notice?: string) => <ScreenStatusProvider>
        <ScreenStatusScrollView testID="scroller" contentContainerStyle={{ paddingBottom: spacing.md }}><span>Rows</span></ScreenStatusScrollView>
        <ScreenStatusOverlay>{notice}</ScreenStatusOverlay>
    </ScreenStatusProvider>
    const { rerender } = render(view())
    expect(screen.getByTestId('screen-status-notice').className).toContain('overlayIdle')
    expect(content().style.paddingBottom).toBe(`${spacing.md}px`)
    rerender(view('Offline. Showing saved trades.'))
    const overlay = screen.getByTestId('screen-status-notice')
    expect(overlay.className).not.toContain('overlayIdle')
    expect(overlay.style.bottom).toBe(`${layout.shell.statusNoticeBottom.compact}px`)
    expect(screen.getByText('Offline. Showing saved trades.')).toBeTruthy()
    // happy-dom measures the notice as 0 tall: the room is the notice offset and gap above the caller's own padding.
    expect(content().style.paddingBottom).toBe(`${spacing.md + layout.shell.statusNoticeBottom.compact + spacing.sm}px`)
})

it('reports scrolls in the React Native event shape', () => {
    const onScroll = vi.fn()
    render(<ScreenStatusProvider><ScreenStatusScrollView testID="scroller" onScroll={onScroll}><span>Rows</span></ScreenStatusScrollView></ScreenStatusProvider>)
    const scroller = screen.getByTestId('scroller')
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 1600 })
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 700 })
    scroller.scrollTop = 250
    fireEvent.scroll(scroller)
    expect(onScroll.mock.calls[0][0].nativeEvent).toMatchObject({ contentOffset: { y: 250 }, contentSize: { height: 1600 }, layoutMeasurement: { height: 700 } })
})
