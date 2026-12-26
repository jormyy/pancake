import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { Document, type DocumentAssets } from './document'

/** Renders the static HTML document for a route. */
export function renderDocument(pathname: string, assets: DocumentAssets) {
    const markup = renderToStaticMarkup(
        <MemoryRouter initialEntries={[pathname]}>
            <Document pathname={pathname} assets={assets} />
        </MemoryRouter>,
    )
    return `<!DOCTYPE html>${markup}`
}
