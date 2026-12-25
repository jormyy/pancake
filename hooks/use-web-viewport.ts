import { useEffect, useState } from 'react'
import { Platform } from 'react-native'
import { useWindowDimensions } from '@/lib/window-dimensions'

export function useWebViewport() {
    const { width, height } = useWindowDimensions()
    const [webViewport, setWebViewport] = useState<{ width: number; height: number } | null>(null)

    useEffect(() => {
        if (Platform.OS !== 'web' || typeof window === 'undefined') return
        const syncViewport = () => setWebViewport({ width: window.innerWidth, height: window.innerHeight })
        syncViewport()
        window.addEventListener('resize', syncViewport)
        return () => window.removeEventListener('resize', syncViewport)
    }, [])

    const viewportWidth = Platform.OS === 'web' && webViewport !== null ? webViewport.width : width
    const viewportHeight = Platform.OS === 'web' && webViewport !== null ? webViewport.height : height

    return {
        viewportWidth,
        viewportHeight,
        compactLandscape: viewportWidth >= 600 && viewportHeight < 500,
    }
}
