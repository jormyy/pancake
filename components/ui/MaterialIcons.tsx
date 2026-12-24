import type fullGlyphMap from '@/assets/fonts/MaterialIcons.full-glyphs.json'
import shippedGlyphs from '@/assets/fonts/MaterialIcons.glyphs.json'
import { domStyle } from '@/lib/dom-style'
import styles from './MaterialIcons.module.css'

type MaterialIconName = keyof typeof fullGlyphMap

type MaterialIconsProps = {
    name: MaterialIconName
    size?: number
    color?: string
    /** A React Native style from a caller that has not converted yet. */
    style?: Parameters<typeof domStyle>[0]
    'aria-hidden'?: boolean
    accessibilityLabel?: string
    testID?: string
}

const glyphs: Partial<Record<string, number>> = shippedGlyphs

/** Renders a glyph from the subset MaterialIcons font declared in app/fonts.css. */
export default function MaterialIcons({ name, size = 12, color, style, accessibilityLabel, testID, ...props }: MaterialIconsProps) {
    const glyph = glyphs[name]
    return (
        <span {...props} aria-label={accessibilityLabel} data-testid={testID} className={styles.icon} style={{ fontSize: size, color, ...domStyle(style) }}>
            {glyph === undefined ? '' : String.fromCodePoint(glyph)}
        </span>
    )
}
