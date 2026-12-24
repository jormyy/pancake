import { StyleSheet } from 'react-native'
import pancakeLogo from '@/assets/images/pancake_logo.png'
import { layout } from '@/constants/tokens'

export function AuthBrandMark({ compact = false }: { compact?: boolean }) {
    const style = compact ? styles.markCompact : styles.mark

    return (
        <img
            src={pancakeLogo}
            alt=""
            draggable={false}
            width={style.width}
            height={style.height}
            style={{ ...style, display: 'block', objectFit: 'contain', flexShrink: 0 }}
        />
    )
}

const styles = StyleSheet.create({
    mark: {
        width: layout.auth.heroMarkSize,
        height: layout.auth.heroMarkSize,
    },
    markCompact: {
        width: layout.auth.markSize,
        height: layout.auth.markSize,
    },
})
