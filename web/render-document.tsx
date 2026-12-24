import { renderToStaticMarkup } from 'react-dom/server'
import { StyleSheet } from 'react-native'
import { MemoryRouter } from 'react-router'
import { Document, type DocumentAssets } from './document'

/** Renders the static HTML document for a route, including the react-native-web styles it used. */
export function renderDocument(pathname: string, assets: DocumentAssets) {
    const markup = renderToStaticMarkup(
        <MemoryRouter initialEntries={[pathname]}>
            <Document pathname={pathname} assets={assets} />
        </MemoryRouter>,
    )
    const sheet = (StyleSheet as unknown as { getSheet: () => { id: string; textContent: string } }).getSheet()
    const style = `<style id="${sheet.id}">${sheet.textContent}</style>`
    return `<!DOCTYPE html>${markup.replace('</head>', `${style}</head>`)}`
}
