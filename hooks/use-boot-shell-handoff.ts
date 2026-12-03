import { useEffect, useLayoutEffect } from 'react'
import { Platform } from 'react-native'
import { APP_MOUNTED_MARK, BOOT_SHELL_ID } from '@/constants/boot-shell-ids'
import { useAuth } from '@/hooks/use-auth'

const useBrowserLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect

export function useBootShellHandoff(): void {
    const { loading } = useAuth()
    useBrowserLayoutEffect(() => {
        if (Platform.OS !== 'web' || loading) return
        const remove = () => {
            document.getElementById(BOOT_SHELL_ID)?.remove()
            document.documentElement.removeAttribute('data-pancake-boot')

            try { performance.mark(APP_MOUNTED_MARK) } catch {}
        }
        const card = document.getElementById('pancake-boot-home')
        const readySelector: Record<string, string> = {
            '/': '[aria-current="date"]',
            '/roster': '[aria-label="Edit lineup and pins"]',
            '/players': '[aria-label="Search players"]',
            '/trades': '[aria-label="Trade sections"]',
        }
        const pathname = typeof window === 'undefined' ? '' : (window.location?.pathname ?? '')
        const selector = readySelector[pathname]
        if (!card || card.hidden || card.dataset?.cached !== '1' || !selector || !document.body || typeof MutationObserver === 'undefined' || document.querySelector(selector)) { remove(); return }
        const observer = new MutationObserver(() => {
            if (window.location?.pathname === pathname && !document.querySelector(selector)) return
            observer.disconnect()
            remove()
        })
        observer.observe(document.body, { childList: true, subtree: true })
        const timer = window.setTimeout(() => { observer.disconnect(); remove() }, 1500)
        return () => { observer.disconnect(); window.clearTimeout(timer) }
    }, [loading])
}
