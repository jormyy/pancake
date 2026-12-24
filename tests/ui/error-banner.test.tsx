// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ErrorBanner } from '@/components/ui/ErrorBanner'

vi.mock('react-native', () => ({ Text: 'span', Platform: { OS: 'web' } }))
afterEach(cleanup)

it('is a native button that names the failure and retries on click', () => {
    const onRetry = vi.fn()
    render(<ErrorBanner message="Couldn't load standings." onRetry={onRetry} />)
    const banner = screen.getByRole('button', { name: "Couldn't load standings." })
    expect(banner.tagName).toBe('BUTTON')
    expect(banner.getAttribute('type')).toBe('button')
    expect(banner.getAttribute('aria-live')).toBe('polite')
    expect(banner.textContent).toContain("Couldn't load standings.")
    expect(banner.textContent).toContain('Retry')
    fireEvent.click(banner)
    expect(onRetry).toHaveBeenCalledOnce()
})

it('falls back to the default retry message', () => {
    render(<ErrorBanner onRetry={() => {}} />)
    expect(screen.getByRole('button', { name: 'Failed to load. Tap to retry.' })).toBeTruthy()
})
