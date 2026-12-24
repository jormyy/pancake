import { memo, useEffect, useRef, useState, type CSSProperties } from 'react'
import { colors, controlSize, typeScale } from '@/constants/tokens'
import { getInitials } from '@/lib/format'
import styles from './Avatar.module.css'

const loadedImageUris = new Set<string>()
const circleStyleCache = new Map<string, CSSProperties>()

let sharedObserver: IntersectionObserver | null = null
let sharedObserverCtor: typeof IntersectionObserver | null = null
const observerCallbacks = new WeakMap<Element, () => void>()

function getSharedObserver(): IntersectionObserver | null {
    if (typeof IntersectionObserver === 'undefined') return null
    if (typeof IntersectionObserver.prototype?.unobserve !== 'function') return null
    if (!sharedObserver || sharedObserverCtor !== IntersectionObserver) {
        sharedObserverCtor = IntersectionObserver
        sharedObserver = new IntersectionObserver(entries => {
            for (let i = 0; i < entries.length; i++) {
                const entry = entries[i]
                if (!entry.isIntersecting) continue
                const cb = observerCallbacks.get(entry.target)
                if (cb) {
                    observerCallbacks.delete(entry.target)
                    sharedObserver?.unobserve(entry.target)
                    cb()
                }
            }
        }, { rootMargin: '128px' })
    }
    return sharedObserver
}

function getCircleStyle(size: number, color: string): CSSProperties {
    const key = `${size}:${color}`
    let cached = circleStyleCache.get(key)
    if (!cached) {
        cached = { width: size, height: size, borderRadius: size / 2, backgroundColor: color }
        if (circleStyleCache.size > 64) circleStyleCache.clear()
        circleStyleCache.set(key, cached)
    }
    return cached
}

function canLoadImmediately(uri: string | null | undefined): boolean {
    return !uri || loadedImageUris.has(uri) || typeof IntersectionObserver === 'undefined'
}

type Props = {
    name: string
    color?: string
    textColor?: string
    size?: number
    uri?: string | null
}

export const Avatar = memo(function Avatar({ name, color = colors.bgMuted, textColor = colors.textSecondary, size = controlSize.avatar.md, uri }: Props) {
    const immediate = canLoadImmediately(uri)
    const containerRef = useRef<HTMLDivElement | null>(null)
    const [visibleUri, setVisibleUri] = useState<string | null>(() => (uri && immediate ? uri : null))
    const [loadState, setLoadState] = useState<{ uri: string | null | undefined; status: 0 | 1 | 2 }>({ uri: null, status: 0 })
    const type = size <= 38 ? typeScale.small : size <= 44 ? typeScale.number : typeScale.heading

    useEffect(() => {
        if (!uri) return
        if (canLoadImmediately(uri)) {
            setVisibleUri(prev => (prev === uri ? prev : uri))
            return
        }
        const container = containerRef.current
        if (!container) return
        const observer = getSharedObserver()
        if (observer) {
            observerCallbacks.set(container, () => setVisibleUri(uri))
            observer.observe(container)
            return () => {
                observerCallbacks.delete(container)
                observer.unobserve(container)
            }
        }
        let active = true
        const localObserver = new IntersectionObserver(entries => {
            if (active && entries.some(entry => entry.isIntersecting)) {
                setVisibleUri(uri)
                localObserver.disconnect()
            }
        }, { rootMargin: '128px' })
        localObserver.observe(container)
        return () => {
            active = false
            localObserver.disconnect()
        }
    }, [uri])

    const activeUri = uri && (immediate || uri === visibleUri || loadedImageUris.has(uri)) ? uri : null
    const status = loadState.uri === activeUri ? loadState.status : 0
    const loaded = status === 1
    const failed = status === 2
    const isCached = !!activeUri && loadedImageUris.has(activeUri)
    const initials = (!loaded || failed) ? getInitials(name) : '?'

    return (
        <div ref={containerRef} className={styles.circle} style={getCircleStyle(size, color)}>
            {initials !== '?' ? <span className={styles.initials} style={{ fontSize: type.fontSize, lineHeight: `${type.lineHeight}px`, color: textColor }}>{initials}</span> : null}
            {activeUri && !failed ? (
                <img
                    src={activeUri}
                    alt=""
                    draggable={false}
                    className={styles.image}
                    style={{ width: size, height: size, borderRadius: size / 2, opacity: loaded || isCached ? 1 : 0 }}
                    onLoad={() => {
                        loadedImageUris.add(activeUri)
                        if (loadedImageUris.size > 512) loadedImageUris.delete(loadedImageUris.values().next().value!)
                        setLoadState({ uri: activeUri, status: 1 })
                    }}
                    onError={() => {
                        loadedImageUris.delete(activeUri)
                        setLoadState({ uri: activeUri, status: 2 })
                    }}
                />
            ) : null}
        </div>
    )
})
