import React from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { findDismissDelta, resolveHref, RouteBoundary, useLocalSearchParams, useRouter, type Router } from '@/lib/navigation'

vi.mock('react-native', () => ({ Text: 'Text' }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let screen: ReactTestRenderer | undefined
afterEach(async () => { await act(async () => screen?.unmount()); screen = undefined })

describe('resolveHref', () => {
    it.each([
        ['/(modals)/join-league', '/join-league'],
        ['/(tabs)', '/'],
        ['/(tabs)/index', '/'],
        ['/(auth)/sign-up', '/sign-up'],
        ['/league?tab=settings', '/league?tab=settings'],
        ['/players', '/players'],
    ])('strips route groups from %s', (href, expected) => {
        expect(resolveHref(href)).toBe(expected)
    })

    it('fills dynamic segments and serializes the remaining params', () => {
        expect(resolveHref({ pathname: '/player/[id]', params: { id: 'a b', tab: 'stats' } })).toBe('/player/a%20b?tab=stats')
        expect(resolveHref({ pathname: '/(modals)/matchup', params: { matchupId: 'm1', date: '2026-01-02', empty: undefined, none: null } }))
            .toBe('/matchup?matchupId=m1&date=2026-01-02')
        expect(resolveHref({ pathname: '/players', params: { ids: ['a', 'b'] } })).toBe('/players?ids=a&ids=b')
    })
})

describe('findDismissDelta', () => {
    it('pops back to the most recent earlier entry for the target', () => {
        expect(findDismissDelta(['/', '/league', '/draft-room', '/league', '/timeline'], 4, '/league')).toBe(-1)
        expect(findDismissDelta(['/', '/league', '/draft-room'], 2, '/')).toBe(-2)
    })

    it('reports no entry when the target is not behind the current one', () => {
        expect(findDismissDelta(['/', '/draft-room'], 1, '/league')).toBeNull()
        expect(findDismissDelta(['/league'], 0, '/league')).toBeNull()
    })
})

describe('router hooks', () => {
    async function mount(path: string) {
        const captured: { router?: Router; params?: Record<string, unknown> } = {}
        function Probe() {
            captured.router = useRouter()
            captured.params = useLocalSearchParams()
            return null
        }
        const router = createMemoryRouter([{ path: '*', element: React.createElement(Probe) }, { path: '/player/:id', element: React.createElement(Probe) }], { initialEntries: [path] })
        await act(async () => { screen = create(React.createElement(RouterProvider, { router })) })
        return { captured, router }
    }

    it('merges route params with repeated and single search params', async () => {
        const { captured } = await mount('/player/p1?tab=stats&ids=a&ids=b')
        expect(captured.params).toEqual({ id: 'p1', tab: 'stats', ids: ['a', 'b'] })
    })

    it('pushes resolved hrefs and replaces individual params without touching others', async () => {
        const { captured, router } = await mount('/league?tab=draft&league=l1')
        await act(async () => captured.router!.setParams({ tab: 'settings', league: undefined }))
        expect(router.state.location.search).toBe('?tab=settings')
        expect(router.state.historyAction).toBe('REPLACE')
        await act(async () => captured.router!.push({ pathname: '/(modals)/matchup', params: { matchupId: 'm1' } }))
        expect(`${router.state.location.pathname}${router.state.location.search}`).toBe('/matchup?matchupId=m1')
        expect(router.state.historyAction).toBe('PUSH')
    })
})

describe('RouteBoundary', () => {
    it('shows the fallback for a render error and clears it on retry', async () => {
        let fail = true
        const Screen = () => {
            if (fail) throw new Error('boom')
            return React.createElement('Screen')
        }
        let retry!: () => Promise<void>
        const fallback = ({ error, retry: next }: { error: Error; retry: () => Promise<void> }) => {
            retry = next
            return React.createElement('Fallback', { message: error.message })
        }
        const router = createMemoryRouter([{ path: '/', element: React.createElement(RouteBoundary, { fallback }, React.createElement(Screen)) }])
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
        try {
            await act(async () => { screen = create(React.createElement(RouterProvider, { router })) })
            expect(screen!.root.findByType('Fallback' as React.ElementType).props.message).toBe('boom')
            fail = false
            await act(async () => retry())
            expect(screen!.root.findAllByType('Screen' as React.ElementType)).toHaveLength(1)
        } finally { consoleError.mockRestore() }
    })
})
