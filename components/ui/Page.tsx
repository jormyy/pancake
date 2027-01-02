import type { ReactNode, Ref } from 'react'
import MaterialIcons from '@/components/ui/MaterialIcons'
import { useWindowDimensions } from '@/lib/window-dimensions'
import { breakpoints, colors, controlSize, layout } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import styles from './Page.module.css'

type PageWidth = 'content' | 'form' | 'full'

export function usePageMetrics() {
    const { width } = useWindowDimensions()
    const compact = width < breakpoints.compact
    const padX = compact ? layout.pagePadX.compact : layout.pagePadX.regular
    const shellInset = compact ? 0 : layout.sidebarWidth
    return {
        compact,
        padX,
        usableWidth: width - shellInset - 2 * padX,
    }
}

export function Page({
    title,
    width = 'content',
    padded = false,
    children,
}: {
    title: string
    width?: PageWidth
    padded?: boolean
    children: ReactNode
}) {
    const { padX } = usePageMetrics()
    return (
        <div className={styles.screen}>
            <span className={styles.heading} role="heading" aria-level={1}>{title}</span>
            <div className={cx(styles.column, width !== 'full' && styles[width])} style={padded ? { paddingLeft: padX, paddingRight: padX } : undefined}>
                {children}
            </div>
        </div>
    )
}

export function BackButton({ onClick, label = 'Back', icon = 'arrow-back', ref, describedBy }: {
    onClick: () => void
    label?: string
    icon?: 'arrow-back' | 'close'
    ref?: Ref<HTMLButtonElement>
    describedBy?: string
}) {
    return (
        <button ref={ref} type="button" className={styles.back} onClick={onClick} aria-label={label} aria-describedby={describedBy}>
            <MaterialIcons name={icon} size={controlSize.icon.lg} color={colors.textPrimary} />
        </button>
    )
}

/** Back hides the title and its meta unless the header shows the title, so a meta needs showTitle. */
type HeaderTitle =
    | { showTitle: true; meta?: string; reserveMeta?: boolean }
    | { showTitle?: boolean; meta?: undefined; reserveMeta?: undefined }

export function PageHeader({
    title,
    meta,
    reserveMeta = false,
    tabs,
    actions,
    onBack,
    backLabel,
    backRef,
    backDescribedBy,
    titleIsPageHeading = false,
    showTitle = false,
    divider = true,
    compact = false,
    variant,
}: HeaderTitle & {
    title?: string
    tabs?: ReactNode
    actions?: ReactNode
    onBack?: () => void
    backLabel?: string
    backRef?: Ref<HTMLButtonElement>
    backDescribedBy?: string
    titleIsPageHeading?: boolean
    divider?: boolean
    compact?: boolean
    variant?: 'compact' | 'standard'
}) {
    const { padX } = usePageMetrics()
    const small = variant ? variant === 'compact' : compact
    const hideTitle = Boolean(title && onBack && !tabs && !showTitle)
    const headingProps = titleIsPageHeading ? ({ role: 'heading', 'aria-level': 1 } as const) : {}
    return (
        <div data-testid={small ? 'page-header-compact' : 'page-header-standard'}
            className={cx(styles.header, small ? styles.compact : styles.standard, !divider && styles.borderless)}
            style={{ paddingLeft: padX, paddingRight: padX }}>
            {hideTitle && titleIsPageHeading ? <span className={styles.heading} {...headingProps}>{title}</span> : null}
            {onBack ? (
                <div className={styles.backSlot}>
                    <BackButton ref={backRef} onClick={onBack} label={backLabel} describedBy={backDescribedBy} icon={hideTitle ? 'close' : 'arrow-back'} />
                </div>
            ) : null}
            <div className={styles.main}>
                {tabs ?? (title && !hideTitle ? (
                    <>
                        <span className={cx(styles.title, small && styles.titleCompact)} {...headingProps}>{title}</span>
                        {meta || reserveMeta ? <span className={styles.meta}>{meta ?? ''}</span> : null}
                    </>
                ) : null)}
            </div>
            {actions ? <div className={styles.actions}>{actions}</div> : null}
        </div>
    )
}

