import { AuthBrandMark } from '@/components/auth/AuthBrandMark'
import { authWebAttributes } from '@/components/auth/authScaffoldCss'
import { webBackgrounds } from '@/constants/tokens'
import styles from './AuthHero.module.css'

export type AuthHeroContent = {
    title: string
    copy: string
    proofItems: readonly string[]
}

// The gradient is a token; CSS Modules may not hold gradients.
const PANEL_BACKGROUND = { backgroundImage: webBackgrounds.authHero }

export function AuthHero({ content }: { content: AuthHeroContent }) {
    return (
        <div className={styles.panel} style={PANEL_BACKGROUND} {...authWebAttributes('hero')}>
            <div className={styles.brandTop}>
                <AuthBrandMark />
            </div>

            <div className={styles.content}>
                <span className={styles.title}>{content.title}</span>
                <span className={styles.copy}>{content.copy}</span>
            </div>

            <div className={styles.proofGrid}>
                {content.proofItems.map(item => (
                    <div key={item} className={styles.proofCard}>
                        <span className={styles.proofText}>{item}</span>
                    </div>
                ))}
            </div>
        </div>
    )
}
