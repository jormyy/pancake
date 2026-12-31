// @vitest-environment happy-dom
import { fireEvent, renderHook } from '@testing-library/react'
import { expect, it } from 'vitest'
import { useScrollAnchor } from '@/hooks/use-scroll-anchor'

it('never saves the elastic part of a swipe as extra space under a restored proposal', () => {
    // Standalone WebKit: the editor returned to a 626px viewport with 741px of content
    // after the 58px Retry bar cleared. On iOS a second swipe can pass the scroll limit.
    const editor = document.createElement('div')
    const content = editor.appendChild(document.createElement('div'))
    const lead = content.appendChild(document.createElement('div'))
    Object.defineProperty(editor, 'clientHeight', { value: 626 })
    Object.defineProperty(content, 'offsetHeight', { get: () => 741 + (parseFloat(content.style.paddingBottom) || 0) })
    Object.defineProperty(editor, 'scrollHeight', { get: () => content.offsetHeight })
    const { result, unmount } = renderHook(useScrollAnchor)
    const anchor = result.current
    anchor.scrollRef(editor)
    anchor.leadRef(lead)
    try {
        anchor.restore(173)
        expect(editor.scrollHeight).toBe(799)
        editor.scrollTop = 231
        fireEvent.scroll(editor)
        expect(editor.scrollHeight).toBe(799)
        editor.scrollTop = 115
        fireEvent.scroll(editor)
        expect(editor.scrollHeight).toBe(741)
    } finally {
        anchor.scrollRef(null)
        unmount()
    }
})
