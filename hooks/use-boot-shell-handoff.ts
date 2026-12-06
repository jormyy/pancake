import { useEffect, useLayoutEffect } from 'react'
import { Platform } from 'react-native'
import { APP_MOUNTED_MARK, BOOT_SHELL_ID } from '@/constants/boot-shell-ids'
import { useAuth } from '@/hooks/use-auth'

const useBrowserLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect

export function useBootShellHandoff(): void {
    const { loading } = useAuth()
    useBrowserLayoutEffect(() => {
        if (Platform.OS !== 'web' || loading) return
        document.getElementById(BOOT_SHELL_ID)?.remove()
        document.documentElement.removeAttribute('data-pancake-boot')
        try { performance.mark(APP_MOUNTED_MARK) } catch {}
    }, [loading])
}
