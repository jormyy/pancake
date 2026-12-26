import { render } from '@testing-library/react'
import type { ReactElement } from 'react'

// Captured when the test file loads, before tests stub `window`, `document` or `navigator` with stand-ins.
const realDocument = document

/**
 * Renders into a container from the real document, so hook tests can keep stand-in browser globals: Testing Library
 * then never reaches for the global document.
 */
export function renderDetached(ui: ReactElement) {
    const baseElement = realDocument.body.appendChild(realDocument.createElement('div'))
    return render(ui, { baseElement, container: baseElement.appendChild(realDocument.createElement('div')) })
}
