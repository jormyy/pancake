import { useCallback } from 'react'
import { useRouter, type Href } from '@/lib/navigation'

export function useGoBack(fallback: Href) {
    const router = useRouter()
    return useCallback(() => {
        if (!router.canGoBack || router.canGoBack()) router.back()
        else router.replace(fallback)
    }, [router, fallback])
}
