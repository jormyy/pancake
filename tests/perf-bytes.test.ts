import { describe, expect, it } from 'vitest'
import { byteSizes, documentAssets } from '../scripts/measure-web-bytes.mjs'

describe('web byte measurement', () => {
    it('counts each local document dependency once', () => {
        const html = `
            <script type="module" src="/assets/main.js"></script>
            <link href="/assets/main.js" rel="modulepreload">
            <link rel="modulepreload" href="/assets/vendor.js" crossorigin="">
            <link rel="modulepreload" href="//outside.invalid/vendor.js">
            <link rel="preload" href="/font.woff2" as="font">
            <img src="https://outside.invalid/image"><img src="/logo.png">
            <link rel="stylesheet" href="/a.css">`
        expect(documentAssets(html)).toEqual(['/a.css', '/assets/main.js', '/assets/vendor.js', '/font.woff2', '/logo.png'])
    })

    it('compresses actual bytes with both codecs', () => {
        const sizes = byteSizes(Buffer.from('pancake '.repeat(1000)))
        expect(sizes.raw).toBe(8000)
        expect(sizes.gzip).toBeLessThan(sizes.raw)
        expect(sizes.br).toBeLessThan(sizes.gzip)
        expect(byteSizes(Buffer.from('pancake '.repeat(1000)))).toEqual(sizes)
    })

})
