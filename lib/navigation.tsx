import { Children, Component, cloneElement, isValidElement, useCallback, useEffect, useMemo, type ReactElement, type ReactNode } from 'react'
import { Navigate, useLocation, useNavigate, useParams, useSearchParams } from 'react-router'
import { domStyle } from '@/lib/dom-style'
import linkStyles from './navigation.module.css'

type ParamValue = string | number | boolean | null | undefined | readonly (string | number)[]
export type Href = string | { pathname: string; params?: Record<string, ParamValue> }
export type SearchParams = Record<string, string | string[] | undefined>

const GROUP_SEGMENT = /\/\((?:tabs|modals|auth)\)(?=\/|$)/g

function normalizePath(pathname: string) {
    const stripped = pathname.replace(GROUP_SEGMENT, '').replace(/\/index$/, '')
    return stripped === '' ? '/' : stripped
}

export function resolveHref(href: Href): string {
    if (typeof href === 'string') {
        const [path, rest = ''] = href.split(/(?=[?#])/)
        return `${normalizePath(path)}${rest}`
    }
    const params = { ...href.params }
    const pathname = href.pathname.replace(/\[([^\]]+)\]/g, (_, name: string) => {
        const value = params[name]
        delete params[name]
        return encodeURIComponent(String(value ?? ''))
    })
    const query = new URLSearchParams()
    for (const [key, value] of Object.entries(params)) {
        if (value == null) continue
        if (Array.isArray(value)) value.forEach(item => query.append(key, String(item)))
        else query.set(key, String(value))
    }
    const search = query.toString()
    return `${normalizePath(pathname)}${search ? `?${search}` : ''}`
}

const historyEntries: string[] = []

/** History delta that pops back to the most recent earlier entry at target, or null when none exists. */
export function findDismissDelta(entries: readonly (string | undefined)[], index: number, target: string) {
    for (let entry = index - 1; entry >= 0; entry -= 1) {
        if (entries[entry] === target) return entry - index
    }
    return null
}

const historyIndex = () => {
    if (typeof window === 'undefined') return 0
    const idx = (window.history.state as { idx?: unknown } | null)?.idx
    return typeof idx === 'number' ? idx : 0
}

/** Records the path at each history index so dismissTo can pop back to an earlier entry. */
export function NavigationHistoryTracker() {
    const location = useLocation()
    useEffect(() => {
        const idx = historyIndex()
        historyEntries.length = idx + 1
        historyEntries[idx] = location.pathname + location.search
    }, [location.pathname, location.search])
    return null
}

export type Router = {
    push: (href: Href) => void
    navigate: (href: Href) => void
    replace: (href: Href) => void
    back: () => void
    canGoBack: () => boolean
    dismissTo: (href: Href) => void
    setParams: (params: Record<string, ParamValue>) => void
}

export function useRouter(): Router {
    const navigate = useNavigate()
    const [, setSearchParams] = useSearchParams()
    return useMemo<Router>(() => ({
        push: href => { void navigate(resolveHref(href)) },
        navigate: href => { void navigate(resolveHref(href)) },
        replace: href => { void navigate(resolveHref(href), { replace: true }) },
        back: () => { void navigate(-1) },
        canGoBack: () => historyIndex() > 0,
        dismissTo: href => {
            const target = resolveHref(href)
            const idx = historyIndex()
            const delta = findDismissDelta(historyEntries, idx, target)
            if (delta !== null) void navigate(delta)
            else if (historyEntries[idx] !== target) void navigate(target, { replace: true })
        },
        setParams: params => {
            setSearchParams(current => {
                const next = new URLSearchParams(current)
                for (const [key, value] of Object.entries(params)) {
                    next.delete(key)
                    if (value == null) continue
                    if (Array.isArray(value)) value.forEach(item => next.append(key, String(item)))
                    else next.set(key, String(value))
                }
                return next
            }, { replace: true })
        },
    }), [navigate, setSearchParams])
}

export function usePathname() {
    return useLocation().pathname
}

function useMergedParams<T extends SearchParams>(): T {
    const routeParams = useParams()
    const [searchParams] = useSearchParams()
    return useMemo(() => {
        const merged: SearchParams = {}
        for (const key of new Set(searchParams.keys())) {
            const values = searchParams.getAll(key)
            merged[key] = values.length > 1 ? values : values[0]
        }
        for (const [key, value] of Object.entries(routeParams)) {
            if (value !== undefined) merged[key] = value
        }
        return merged as T
    }, [routeParams, searchParams])
}

export function useLocalSearchParams<T extends SearchParams = SearchParams>(): T {
    return useMergedParams<T>()
}

export function useGlobalSearchParams<T extends SearchParams = SearchParams>(): T {
    return useMergedParams<T>()
}

/** Only the active route is mounted, so a mounted screen is always focused. */
export function useIsFocused() {
    return true
}

export function useFocusEffect(effect: () => void | (() => void)) {
    useEffect(() => effect(), [effect])
}

export function Redirect({ href }: { href: Href }) {
    return <Navigate to={resolveHref(href)} replace />
}

type PressEvent = { defaultPrevented?: boolean; preventDefault?: () => void; metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean; button?: number; nativeEvent?: PressEvent }

function isModifiedPress(event: PressEvent | undefined) {
    const press = event?.nativeEvent ?? event
    return !!press && (!!press.metaKey || !!press.ctrlKey || !!press.shiftKey || !!press.altKey || (press.button !== undefined && press.button !== 0))
}

type LinkProps = {
    href: Href
    replace?: boolean
    dismissTo?: boolean
    asChild?: boolean
    onPress?: (event: PressEvent) => void
    /** A React Native style from a caller that has not converted yet. */
    style?: Parameters<typeof domStyle>[0]
    children?: ReactNode
}

export function Link({ href, replace, dismissTo, asChild, onPress, style, children }: LinkProps) {
    const router = useRouter()
    const target = resolveHref(href)
    const handlePress = useCallback((event: PressEvent) => {
        onPress?.(event)
        const press = event?.nativeEvent ?? event
        if (event?.defaultPrevented || press?.defaultPrevented || isModifiedPress(event)) return
        event?.preventDefault?.()
        if (dismissTo) router.dismissTo(target)
        else if (replace) router.replace(target)
        else router.push(target)
    }, [dismissTo, onPress, replace, router, target])

    if (asChild) {
        const child = Children.only(children)
        if (!isValidElement(child)) return null
        return cloneElement(child as ReactElement<{ href?: string; onPress?: (event: PressEvent) => void }>, { href: target, onPress: handlePress })
    }
    return <a href={target} className={linkStyles.link} style={domStyle(style)} onClick={handlePress}>{children}</a>
}

export type ErrorBoundaryProps = { error: Error; retry: () => Promise<void> }

type RouteBoundaryProps = { fallback: (props: ErrorBoundaryProps) => ReactNode; children?: ReactNode }

class RouteBoundaryInner extends Component<RouteBoundaryProps, { error: Error | null }> {
    state = { error: null as Error | null }

    static getDerivedStateFromError(error: unknown) {
        return { error: error instanceof Error ? error : new Error(String(error)) }
    }

    retry = async () => { this.setState({ error: null }) }

    render() {
        const { error } = this.state
        return error ? this.props.fallback({ error, retry: this.retry }) : this.props.children
    }
}

/** Per-route error boundary that resets when the path changes, matching Expo Router's ErrorBoundary export. */
export function RouteBoundary(props: RouteBoundaryProps) {
    const { pathname } = useLocation()
    return <RouteBoundaryInner key={pathname} {...props} />
}

const navigationListeners = new Set<() => void>()

/** Called by the app router whenever a navigation starts. */
export function notifyNavigationStart() {
    navigationListeners.forEach(listener => listener())
}

export function onNavigationStart(listener: () => void) {
    navigationListeners.add(listener)
    return () => { navigationListeners.delete(listener) }
}
