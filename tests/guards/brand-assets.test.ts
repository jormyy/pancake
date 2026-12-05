import { readFileSync } from 'node:fs'
import path from 'node:path'
import { inflateSync } from 'node:zlib'
import { expect, it } from 'vitest'

const ROOT = path.resolve(__dirname, '../..')
const SAFE_RADIUS_RATIO = 0.4
const BACKGROUND_TOLERANCE = 4

type Image = { width: number; height: number; data: Buffer }
type Color = [number, number, number]

export function decodePng(buffer: Buffer): Image {
    const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    if (!buffer.subarray(0, 8).equals(signature)) throw new Error('not a PNG')
    let width = 0
    let height = 0
    let colorType = 0
    let interlace = 0
    const chunks: Buffer[] = []
    for (let offset = 8; offset < buffer.length;) {
        const length = buffer.readUInt32BE(offset)
        const type = buffer.toString('latin1', offset + 4, offset + 8)
        const data = buffer.subarray(offset + 8, offset + 8 + length)
        offset += 12 + length
        if (type === 'IHDR') {
            width = data.readUInt32BE(0)
            height = data.readUInt32BE(4)
            if (data[8] !== 8 || data[10] !== 0 || data[11] !== 0) throw new Error('unsupported PNG')
            colorType = data[9]
            interlace = data[12]
        } else if (type === 'IDAT') chunks.push(data)
        else if (type === 'IEND') break
    }
    if (interlace !== 0 || (colorType !== 2 && colorType !== 6)) throw new Error('unsupported PNG')
    const channels = colorType === 6 ? 4 : 3
    const raw = inflateSync(Buffer.concat(chunks))
    const stride = width * channels
    const data = Buffer.alloc(width * height * 4)
    let previous = Buffer.alloc(stride)
    for (let y = 0; y < height; y += 1) {
        const filter = raw[y * (stride + 1)]
        const scanline = raw.subarray(y * (stride + 1) + 1, y * (stride + 1) + 1 + stride)
        const row = Buffer.alloc(stride)
        for (let x = 0; x < stride; x += 1) {
            const left = x >= channels ? row[x - channels] : 0
            const above = previous[x] ?? 0
            const upperLeft = x >= channels ? previous[x - channels] ?? 0 : 0
            let value = scanline[x]
            if (filter === 1) value = (value + left) & 255
            else if (filter === 2) value = (value + above) & 255
            else if (filter === 3) value = (value + ((left + above) >> 1)) & 255
            else if (filter === 4) {
                const estimate = left + above - upperLeft
                const leftDistance = Math.abs(estimate - left)
                const aboveDistance = Math.abs(estimate - above)
                const cornerDistance = Math.abs(estimate - upperLeft)
                value = (value + (leftDistance <= aboveDistance && leftDistance <= cornerDistance ? left : aboveDistance <= cornerDistance ? above : upperLeft)) & 255
            } else if (filter !== 0) throw new Error('unsupported PNG filter')
            row[x] = value
        }
        for (let x = 0; x < width; x += 1) {
            const source = x * channels
            const target = (y * width + x) * 4
            data[target] = row[source]
            data[target + 1] = row[source + 1]
            data[target + 2] = row[source + 2]
            data[target + 3] = channels === 4 ? row[source + 3] : 255
        }
        previous = row
    }
    return { width, height, data }
}

export function maskableSafeRegionViolations(image: Image, background: Color) {
    const centerX = image.width / 2
    const centerY = image.height / 2
    const radius = image.width * SAFE_RADIUS_RATIO
    const violations: { x: number; y: number; radius: number }[] = []
    for (let y = 0; y < image.height; y += 1) {
        for (let x = 0; x < image.width; x += 1) {
            const offset = (y * image.width + x) * 4
            const difference = Math.max(
                Math.abs(image.data[offset] - background[0]),
                Math.abs(image.data[offset + 1] - background[1]),
                Math.abs(image.data[offset + 2] - background[2]),
            )
            if (difference <= BACKGROUND_TOLERANCE) continue
            const distance = Math.hypot(x + 0.5 - centerX, y + 0.5 - centerY)
            if (distance > radius) violations.push({ x, y, radius: distance })
        }
    }
    return violations
}

export function assertMaskableSafe(image: Image, background: Color) {
    const violations = maskableSafeRegionViolations(image, background)
    if (violations.length) {
        const first = violations[0]
        throw new Error(`${violations.length} mark pixel(s) outside the maskable safe circle; first at (${first.x}, ${first.y}) radius ${first.radius.toFixed(1)}`)
    }
}

export function assertOpaque(image: Image) {
    for (let offset = 3; offset < image.data.length; offset += 4) {
        if (image.data[offset] === 255) continue
        const pixel = (offset - 3) / 4
        throw new Error(`transparent pixel at (${pixel % image.width}, ${Math.floor(pixel / image.width)}) with alpha ${image.data[offset]}`)
    }
}

const parseHex = (value: string): Color => [
    Number.parseInt(value.slice(1, 3), 16),
    Number.parseInt(value.slice(3, 5), 16),
    Number.parseInt(value.slice(5, 7), 16),
]

const manifest = JSON.parse(readFileSync(path.join(ROOT, 'public/manifest.webmanifest'), 'utf8')) as {
    background_color: string
    icons: { src: string; purpose?: string }[]
}
const maskableIcons = manifest.icons.filter((icon) => icon.purpose?.split(/\s+/).includes('maskable'))
const background = parseHex(manifest.background_color)

it('keeps every manifest maskable install icon inside the central safe circle', () => {
    expect(maskableIcons.length).toBeGreaterThan(0)
    for (const icon of maskableIcons) {
        const image = decodePng(readFileSync(path.join(ROOT, 'public', icon.src.replace(/^\//, ''))))
        assertMaskableSafe(image, background)
    }
})

it('flags a mark pixel outside the 40 percent safe circle', () => {
    const icon = maskableIcons[0]
    const image = decodePng(readFileSync(path.join(ROOT, 'public', icon.src.replace(/^\//, ''))))
    const copy = { width: image.width, height: image.height, data: Buffer.from(image.data) }
    const x = Math.floor(image.width / 2 + image.width * SAFE_RADIUS_RATIO + 8)
    const y = Math.floor(image.height / 2)
    const offset = (y * image.width + x) * 4
    copy.data[offset] = 0
    copy.data[offset + 1] = 0
    copy.data[offset + 2] = 0
    copy.data[offset + 3] = 255
    expect(maskableSafeRegionViolations(copy, background)).toContainEqual(expect.objectContaining({ x, y }))
    expect(() => assertMaskableSafe(copy, background)).toThrow(/mark pixel\(s\) outside the maskable safe circle/)
})

const opaqueIcons = [
    'assets/images/icon.png',
    'public/apple-touch-icon.png',
    'public/pwa-192.png',
    'public/pwa-512.png',
    'public/pwa-512-maskable.png',
]

it('keeps every install icon opaque', () => {
    for (const icon of opaqueIcons) {
        expect(() => assertOpaque(decodePng(readFileSync(path.join(ROOT, icon))))).not.toThrow()
    }
})

it('flags a transparent install icon pixel', () => {
    const image = decodePng(readFileSync(path.join(ROOT, opaqueIcons[0])))
    const copy = { width: image.width, height: image.height, data: Buffer.from(image.data) }
    copy.data[3] = 254
    expect(() => assertOpaque(copy)).toThrow(/transparent pixel at \(0, 0\) with alpha 254/)
})
