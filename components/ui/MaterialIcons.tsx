import type { CSSProperties } from 'react'
import type fullGlyphMap from '@/assets/fonts/MaterialIcons.full-glyphs.json'
import shippedGlyphs from '@/assets/fonts/MaterialIcons.glyphs.json'
import styles from './MaterialIcons.module.css'

type MaterialIconName = keyof typeof fullGlyphMap

type MaterialIconsProps = {
    name: MaterialIconName
    size?: number
    color?: string
    style?: CSSProperties
    'aria-hidden'?: boolean
    'aria-label'?: string
    'data-testid'?: string
}

const glyphs: Partial<Record<string, number>> = shippedGlyphs

/** Renders a glyph from the subset MaterialIcons font declared in app/fonts.css. */
export default function MaterialIcons({ name, size = 12, color, style, 'aria-label': ariaLabel, 'data-testid': testId, ...props }: MaterialIconsProps) {
    const glyph = glyphs[name]
    return (
        <span {...props} aria-label={ariaLabel} data-testid={testId} className={styles.icon} style={{ fontSize: size, color, ...style }}>
            {glyph === undefined ? '' : String.fromCodePoint(glyph)}
        </span>
    )
}
