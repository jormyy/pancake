// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { LoadingState } from '@/components/ui/LoadingState'

afterEach(cleanup)

it('renders a busy skeleton of two cards without depending on React Native', () => {
    const { container } = render(<LoadingState className="extra" />)
    const root = container.firstElementChild as HTMLElement
    expect(root.tagName).toBe('DIV')
    expect(root.getAttribute('aria-busy')).toBe('true')
    expect(root.className.split(' ')).toEqual(['wrap', 'extra'])
    expect([...root.children].map(card => card.className)).toEqual(['card', 'card'])
    expect([...root.querySelectorAll('.bar')].map(bar => bar.className)).toEqual([
        'bar wide', 'bar mid', 'bar short', 'bar full', 'bar mid',
    ])
})
