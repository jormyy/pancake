import { readFileSync } from 'node:fs'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { Document } from '@/web/document'

vi.mock('@/components/auth/AuthDocumentForm', () => ({ AuthDocumentForm: () => null }))
vi.mock('react-native', () => ({ Platform: { OS: 'web' } }))
vi.mock('@/constants/boot-shell', () => ({ BOOT_SHELL_CSS: '', BOOT_SHELL_HTML: '', BOOT_SHELL_SCRIPT: '' }))
vi.mock('@/lib/theme-preference', () => ({ THEME_BOOT_SCRIPT: '' }))

const assets = { script: '/assets/main.js', modulePreloads: ['/assets/chunk.js'], stylesheets: ['/assets/main.css'], fonts: ['/assets/bold.woff2', '/assets/icons.woff2'] }

it('preloads the built font files and loads the entry in the exported document', () => {
    const html = renderToStaticMarkup(React.createElement(Document, { pathname: '/', assets }))
    const preloads = [...html.matchAll(/<link rel="preload" href="([^"]+)" as="font" type="font\/woff2" crossorigin="anonymous"\/>/g)].map(match => match[1])
    expect(preloads).toEqual(assets.fonts)
    expect(html).toContain('<link rel="stylesheet" href="/assets/main.css"/>')
    expect(html).toContain('<link rel="modulepreload" href="/assets/chunk.js" crossorigin=""/>')
    expect(html).toContain('<script type="module" crossorigin="" src="/assets/main.js"></script>')
    expect(html).toContain('<div id="root"></div>')
})

it('declares every critical face, blocking only on the icon font', () => {
    const css = readFileSync('web/fonts.css', 'utf8')
    const faces = [...css.matchAll(/font-family: '([^']+)';\s*src: url\('([^']+)'\) format\('woff2'\);\s*font-display: (\w+);/g)]
        .map(([, family, src, display]) => ({ family, src, display }))
    expect(faces).toEqual([
        { family: 'Outfit_500Medium', src: '../assets/fonts/Outfit_500Medium.woff2', display: 'optional' },
        { family: 'Outfit_600SemiBold', src: '../assets/fonts/Outfit_600SemiBold.woff2', display: 'optional' },
        { family: 'Outfit_700Bold', src: '../assets/fonts/Outfit_700Bold.woff2', display: 'optional' },
        { family: 'material', src: '../assets/fonts/MaterialIcons.woff2', display: 'block' },
    ])
})
