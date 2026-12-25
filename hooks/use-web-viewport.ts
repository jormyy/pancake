import { useEffect, useState } from 'react'
import { useWindowDimensions } from '@/lib/window-dimensions'

export function useWebViewport() {
    const { width, height } = useWindowDimensions()
    const [webViewport, setWebViewport] = useState<{ width: number; height: number } | null>(null)

    useEffect(() => {
        if (typeof window === 'undefined') return
        const syncViewport = () => setWebViewport({ width: window.innerWidth, height: window.innerHeight })
        syncViewport()
        window.addEventListener('resize', syncViewport)
        return () => window.removeEventListener('resize', syncViewport)
    }, [])

    const viewportWidth = webViewport !== null ? webViewport.width : width
    const viewportHeight = webViewport !== null ? webViewport.height : height

    return {
        viewportWidth,
        viewportHeight,
        compactLandscape: viewportWidth >= 600 && viewportHeight < 500,
    }
}
