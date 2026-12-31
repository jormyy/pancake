// WCAG uses linear RGB. Reject translucent colors rather than guessing what is behind them.
function luminance(color) {
    const hex = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(color)
    const rgb = hex ?? /^rgb\((\d+), (\d+), (\d+)\)$/.exec(color)
    if (!rgb) throw new Error(`Expected an opaque RGB color, got ${color}`)
    const [r, g, b] = rgb.slice(1).map(byte => {
        const value = parseInt(byte, hex ? 16 : 10) / 255
        return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export function contrastRatio(ink, surface) {
    const a = luminance(ink), b = luminance(surface)
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}
