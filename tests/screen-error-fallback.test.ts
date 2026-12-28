// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { findMock } from '@/tests/helpers/mock-host'
import { describe, expect, it, vi } from 'vitest'
import { ScreenErrorFallback } from '@/components/ScreenErrorFallback'

vi.mock('@/components/EmptyState', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ EmptyState: mockHost('EmptyState'), StatusEmptyState: mockHost('StatusEmptyState') }) })


describe('screen error fallback', () => {
    it('renders the shared empty state whose Try again action invokes the route retry', async () => {
        vi.stubGlobal('__DEV__', false)
        const retry = vi.fn(async () => undefined)
        let renderer!: RenderResult
        try {
            await act(async () => {
                renderer = render(React.createElement(ScreenErrorFallback, { error: new Error('boom'), retry }))
            })
            const state = findMock(renderer.baseElement, 'EmptyState')

            expect(state.props).toMatchObject({ message: 'Something went wrong', actionLabel: 'Try again' })
            expect(state.props.description).not.toContain('boom')
            await act(async () => { state.props.onAction(); await Promise.resolve() })
            expect(retry).toHaveBeenCalledOnce()
        } finally {
            await act(async () => { renderer?.unmount() })
            vi.unstubAllGlobals()
        }
    })
})
