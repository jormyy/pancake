import { ReactNode } from 'react'
import { AuthBrandMark } from '@/components/auth/AuthBrandMark'
import { authWebAttributes } from '@/components/auth/authScaffoldCss'
import { AuthHero, type AuthHeroContent } from '@/components/auth/AuthHero'
import styles from './AuthScaffold.module.css'

type AuthScaffoldProps = {
    title: string
    hero: AuthHeroContent
    children: ReactNode
    footer: ReactNode
}

export function AuthScaffold({
    title,
    hero,
    children,
    footer,
}: AuthScaffoldProps) {
    return (
        <div className={styles.container}>
            <div className={styles.shell} {...authWebAttributes('shell')}>
                <AuthHero content={hero} />

                <div className={styles.formPanel}>
                    <div className={styles.scroller} {...authWebAttributes('scroll')}>
                        <div className={styles.formScroll}>
                            <div className={styles.formCard} {...authWebAttributes('card')}>
                                <div className={styles.heading}>
                                    <div className={styles.mobileBrand} {...authWebAttributes('mobile-brand')}>
                                        <AuthBrandMark compact />
                                    </div>
                                    <span className={styles.title} role="heading" aria-level={1}>{title}</span>
                                </div>

                                {children}

                                <div className={styles.footer}>{footer}</div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    )
}
