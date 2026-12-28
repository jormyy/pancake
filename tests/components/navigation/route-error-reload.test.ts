// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { findMock } from '@/tests/helpers/mock-host'
import { expect, it, vi } from 'vitest'
import { RouteErrorBoundary } from '@/components/navigation/RouteErrorBoundary'
import { requestPwaReload } from '@/lib/pwa-update-guard'

vi.mock('@/components/EmptyState', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ EmptyState: mockHost('EmptyState'), StatusEmptyState: mockHost('StatusEmptyState') }) })
vi.mock('@/lib/pwa-update-guard', () => ({ requestPwaReload: vi.fn() }))

it('uses guarded update recovery from the missing-screen Reload button', async () => {
    vi.stubGlobal('window', { location: { reload: vi.fn() } })
    let screen: RenderResult
    try {
        await act(async () => { screen = render(React.createElement(RouteErrorBoundary, { error: new Error('ChunkLoadError'), retry: vi.fn() })) })
        await act(async () => findMock(screen.baseElement, 'EmptyState').props.onAction())
        expect(requestPwaReload).toHaveBeenCalledOnce()
    } finally {
        await act(async () => screen?.unmount())
        vi.unstubAllGlobals()
    }
})
