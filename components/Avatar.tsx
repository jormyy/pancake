import { memo, useEffect, useRef, useState } from 'react'
import { View, Text, Image, StyleSheet, Platform, type ImageStyle, type TextStyle, type ViewStyle } from 'react-native'
import { colors, controlSize, fontWeight, typeScale } from '@/constants/tokens'
import { getInitials } from '@/lib/format'

const loadedImageUris = new Set<string>()
const circleStyleCache = new Map<string, ViewStyle[]>()
const textStyleCache = new Map<string, TextStyle>()
const imageStyleCache = new Map<string, ImageStyle>()
const sourceCache = new Map<string, { uri: string }>()
const baseCircleStyle = StyleSheet.create({
    circle: {
        flexShrink: 0,
        borderCurve: 'continuous',
        justifyContent: 'center',
        alignItems: 'center',
    },
}).circle

let sharedObserver: IntersectionObserver | null = null
let sharedObserverCtor: typeof IntersectionObserver | null = null
const observerCallbacks = new WeakMap<Element, () => void>()

function getSharedObserver(): IntersectionObserver | null {
    if (Platform.OS !== 'web' || typeof IntersectionObserver === 'undefined') return null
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

function getCircleStyle(size: number, color: string): ViewStyle[] {
    const key = `${size}:${color}`
    let cached = circleStyleCache.get(key)
    if (!cached) {
        cached = [baseCircleStyle, { width: size, height: size, borderRadius: size / 2, backgroundColor: color }]
        if (circleStyleCache.size > 64) circleStyleCache.clear()
        circleStyleCache.set(key, cached)
    }
    return cached
}

function getTextStyle(fontSize: number, lineHeight: number, textColor: string): TextStyle {
    const key = `${fontSize}:${lineHeight}:${textColor}`
    let cached = textStyleCache.get(key)
    if (!cached) {
        cached = StyleSheet.create({
            t: {
                fontWeight: fontWeight.bold,
                fontSize,
                lineHeight,
                color: textColor,
            },
        }).t
        if (textStyleCache.size > 64) textStyleCache.clear()
        textStyleCache.set(key, cached)
    }
    return cached
}

function getImageStyle(size: number, visible: boolean): ImageStyle {
    const key = `${size}:${visible ? 1 : 0}`
    let cached = imageStyleCache.get(key)
    if (!cached) {
        cached = StyleSheet.create({
            i: { position: 'absolute', width: size, height: size, borderRadius: size / 2, opacity: visible ? 1 : 0 },
        }).i
        if (imageStyleCache.size > 64) imageStyleCache.clear()
        imageStyleCache.set(key, cached)
    }
    return cached
}

function getImageSource(uri: string): { uri: string } {
    let cached = sourceCache.get(uri)
    if (!cached) {
        if (sourceCache.size > 512) sourceCache.clear()
        cached = { uri }
        sourceCache.set(uri, cached)
    }
    return cached
}

function canLoadImmediately(uri: string | null | undefined): boolean {
    return !uri || loadedImageUris.has(uri) || Platform.OS !== 'web' || typeof IntersectionObserver === 'undefined'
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
    const containerRef = useRef<View | null>(null)
    const [visibleUri, setVisibleUri] = useState<string | null>(() => (uri && immediate ? uri : null))
    const [loadState, setLoadState] = useState<{ uri: string | null | undefined; status: 0 | 1 | 2 }>({ uri: null, status: 0 })
    const type = size <= 38 ? typeScale.small : size <= 44 ? typeScale.number : typeScale.heading

    useEffect(() => {
        if (!uri) return
        if (canLoadImmediately(uri)) {
            setVisibleUri(prev => (prev === uri ? prev : uri))
            return
        }
        const container = containerRef.current as unknown as Element | null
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
        <View ref={containerRef} style={getCircleStyle(size, color)}>
            {initials !== '?' ? <Text style={getTextStyle(type.fontSize, type.lineHeight, textColor)}>{initials}</Text> : null}
            {activeUri && !failed ? (
                <Image
                    source={getImageSource(activeUri)}
                    style={getImageStyle(size, loaded || isCached)}
                    resizeMode="cover"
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
        </View>
    )
})

