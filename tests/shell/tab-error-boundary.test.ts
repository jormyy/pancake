// @vitest-environment happy-dom
import React from 'react'
import { act, render, type RenderResult } from '@testing-library/react'
import { findMock } from '@/tests/helpers/mock-host'
import { afterEach, expect, it, vi } from 'vitest'
import * as TabsLayout from '@/app/(tabs)/_layout'

vi.mock('@/components/navigation/WebTabShell', () => ({ default: () => null }))
vi.mock('@/components/EmptyState', async () => { const { mockHost } = await import('@/tests/helpers/mock-host'); return ({ EmptyState: mockHost('EmptyState'), StatusEmptyState: mockHost('StatusEmptyState') }) })
let screen: RenderResult

afterEach(async () => { await act(async () => screen?.unmount()); vi.unstubAllGlobals(); vi.restoreAllMocks() })

it('offers a document reload when a lazy tab cannot load', async () => {
    const reload = vi.fn()
    const retry = vi.fn(async () => {})
    vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { reload } }))
    const Boundary = (TabsLayout as { ErrorBoundary?: React.ComponentType<{ error: Error; retry: () => Promise<void> }> }).ErrorBoundary
    expect(Boundary).toEqual(expect.any(Function))
    await act(async () => { screen = render(React.createElement(Boundary!, { error: new Error('Loading module 42 failed'), retry })) })
    const fallback = findMock(screen.baseElement, 'EmptyState')
    expect(fallback.props.actionLabel).toBe('Reload')
    await act(async () => fallback.props.onAction())
    expect(reload).toHaveBeenCalledOnce()
    expect(retry).not.toHaveBeenCalled()
})

it('retries the route when a document reload is unavailable', async () => {
    const retry = vi.fn(async () => {})
    const Boundary = (TabsLayout as { ErrorBoundary?: React.ComponentType<{ error: Error; retry: () => Promise<void> }> }).ErrorBoundary
    expect(Boundary).toEqual(expect.any(Function))
    await act(async () => { screen = render(React.createElement(Boundary!, { error: new Error('Unavailable module'), retry })) })
    const { onAction } = findMock(screen.baseElement, 'EmptyState').props
    // The action checks for a window only when it runs, as it would outside a browser.
    vi.stubGlobal('window', undefined)
    try { await onAction() } finally { vi.unstubAllGlobals() }
    expect(retry).toHaveBeenCalledOnce()
})
