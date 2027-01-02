// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it } from 'vitest'
import { Sheet } from '@/components/ui/Sheet'
import { FeedbackProvider, feedbackBridge } from '@/components/ui/feedback'
import { Document } from '@/web/document'
import { documentWorkerScript } from '../helpers/document-worker-script'

afterEach(cleanup)

it('keeps the held update notice off trade picker actions and the discard question until the last dialog closes', async () => {
    const html = renderToStaticMarkup(<Document pathname="/propose-trade" assets={{ script: '/assets/main.js', modulePreloads: [], stylesheets: [], fonts: [] }} />)
    const page = new DOMParser().parseFromString(html, 'text/html')
    const styles = Array.from(page.head.querySelectorAll('style'))
    document.head.append(...styles)
    const client = Object.assign(new EventTarget(), {
        isSecureContext: true,
        __pancakePwaHolds: new Map([[Symbol(), { reason: 'trade editor' }]]),
    })
    new Function('window', 'document', 'navigator', documentWorkerScript())(client, document, navigator)
    render(<FeedbackProvider>{null}</FeedbackProvider>)
    const picker = render(<Sheet visible title="Your players, picks and FAAB" onClose={() => {}}><button>Add</button></Sheet>)
    client.dispatchEvent(new Event('pancake-pwa-reload'))
    const notice = document.getElementById('pancake-update-notice')!
    try {
        expect(notice.querySelector('button')?.disabled).toBe(true)
        expect(getComputedStyle(notice).display).toBe('none')
        picker.unmount()
        expect(getComputedStyle(notice).display).not.toBe('none')
        await act(async () => { void feedbackBridge.api!.confirm({ title: 'Discard this trade?', confirmText: 'Discard' }) })
        expect(screen.getByText('Discard this trade?')).toBeTruthy()
        expect(getComputedStyle(notice).display).toBe('none')
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
        expect(getComputedStyle(notice).display).not.toBe('none')
    } finally {
        notice.remove()
        styles.forEach(style => style.remove())
    }
})
