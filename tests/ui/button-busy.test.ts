import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'


it('marks a button busy and disabled while its request is open', async () => {
    const { Button } = await import('@/components/ui/Button')
    const saving = renderToStaticMarkup(React.createElement(Button, { title: 'Sign In', loading: true, onClick: () => {} }))
    const idle = renderToStaticMarkup(React.createElement(Button, { title: 'Sign In', onClick: () => {} }))
    expect(saving).toContain('aria-busy="true"')
    expect(saving).toContain('aria-disabled="true"')
    expect(idle).not.toContain('aria-busy="true"')
    expect(idle).not.toContain('aria-disabled="true"')
})
