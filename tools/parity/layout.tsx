import type { CSSProperties, ReactNode } from 'react'
import base from '@/components/ui/base.module.css'

type TypeToken = { fontSize?: number; lineHeight?: number; fontVariant?: readonly string[] } & Omit<CSSProperties, 'lineHeight' | 'fontVariant'>

/** A typeScale or textStyles token as an inline style; its line height is in pixels. */
export function typeStyle({ lineHeight, fontVariant, ...rest }: TypeToken): CSSProperties {
    return { ...rest, ...lineHeight == null ? null : { lineHeight: `${lineHeight}px` }, ...fontVariant ? { fontVariant: fontVariant.join(' ') } : null }
}

/** A box with the app's View defaults, for laying out cases. */
export function View({ style, children }: { style?: CSSProperties; children?: ReactNode }) {
    return <div className={base.view} style={style}>{children}</div>
}

/** A label with the app's Text defaults. */
export function Text({ style, children }: { style?: CSSProperties; children?: ReactNode }) {
    return <span className={base.text} style={style}>{children}</span>
}
