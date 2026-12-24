// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import React from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { EmptyState, StatusEmptyState } from '@/components/EmptyState'

vi.mock('react-native', () => ({ Text: 'span', Platform: { OS: 'web' } }))
vi.mock('@/components/ui', () => ({
    Button: ({ title, onPress }: { title: string; onPress: () => void }) => React.createElement('button', { type: 'button', onClick: onPress }, title),
}))
vi.mock('@/components/ui/PromptFrame', () => ({ PromptFrame: ({ children }: React.PropsWithChildren) => React.createElement('section', {}, children) }))
afterEach(cleanup)

it('shows the full-screen message, description and action', () => {
    const onAction = vi.fn()
    render(<EmptyState icon="explore-off" message="This page doesn't exist" description="The link may be outdated." actionLabel="Back to Home" onAction={onAction} />)
    expect(screen.getByText("This page doesn't exist")).toBeTruthy()
    expect(screen.getByText('The link may be outdated.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Back to Home' }))
    expect(onAction).toHaveBeenCalledOnce()
})

it('reserves space for longer copy while hiding the measuring text from assistive technology', () => {
    render(<EmptyState message="Loading" description="Short" reserveCopy={{ message: 'A longer reserved title', description: 'A longer reserved description' }} />)
    expect(screen.getByText('A longer reserved title').getAttribute('aria-hidden')).toBe('true')
    expect(screen.getByText('A longer reserved description').getAttribute('aria-hidden')).toBe('true')
    expect(screen.getByText('Loading').getAttribute('aria-hidden')).toBeNull()
})

it('announces status and keeps its slot while loading', () => {
    const { rerender } = render(<StatusEmptyState loading message="No activity" description="Activity shows here." accessibilityLabel="Activity status" nativeID="activity-status" />)
    const status = screen.getByRole('status', { name: 'Activity status' })
    expect(status.id).toBe('activity-status')
    expect(status.getAttribute('aria-busy')).toBe('true')
    expect(screen.queryByText('No activity')).toBeNull()
    rerender(<StatusEmptyState message="No activity" description="Activity shows here." accessibilityLabel="Activity status" />)
    expect(screen.getByRole('status').getAttribute('aria-busy')).toBeNull()
    expect(screen.getByText('No activity')).toBeTruthy()
})
