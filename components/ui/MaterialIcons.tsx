import { Text, type StyleProp, type TextProps, type TextStyle } from 'react-native'
import type fullGlyphMap from '@/assets/fonts/MaterialIcons.full-glyphs.json'
import shippedGlyphs from '@/assets/fonts/MaterialIcons.glyphs.json'

type MaterialIconName = keyof typeof fullGlyphMap

type MaterialIconsProps = Omit<TextProps, 'style' | 'children'> & {
    name: MaterialIconName
    size?: number
    color?: string
    style?: StyleProp<TextStyle>
}

const glyphs: Partial<Record<string, number>> = shippedGlyphs

/** Renders a glyph from the subset MaterialIcons font declared in app/fonts.css. */
export default function MaterialIcons({ name, size = 12, color, style, ...props }: MaterialIconsProps) {
    const glyph = glyphs[name]
    return (
        <Text
            selectable={false}
            {...props}
            style={[{ fontSize: size, color, fontFamily: 'material', fontWeight: 'normal', fontStyle: 'normal' }, style]}
        >
            {glyph === undefined ? '' : String.fromCodePoint(glyph)}
        </Text>
    )
}
