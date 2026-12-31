import { SavedScreenTab, useSavedScreenDay } from '@/contexts/saved-screen-day'
import { Activity, type SyntheticEvent, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode, type RefObject } from 'react'
import { UNSAFE_LocationContext as LocationContext, useLocation, useOutlet, type Location } from 'react-router'
import { onPrepareTab, TabEntryContext, TabHoldsContext } from '@/contexts/kept-tab'
import { useLeagueContext } from '@/contexts/league-context'
import { useAuth } from '@/hooks/use-auth'
import styles from './KeptTabs.module.css'

type Tab = { pathname: string; outlet: ReactElement | null; holds: Set<object> }

// `inert` also removes the list from accessibility and touch scrolling. Stop actions, not scroll gestures.
function blockAction(event: SyntheticEvent) {
    event.preventDefault()
    event.stopPropagation()
}

const TAB_PATHS = ['/', '/roster', '/players', '/trades', '/league']

/**
 * The tab routes' outlet. It keeps the page of each opened tab, so returning shows the finished page where the
 * person left it instead of building it again. A tab in the background runs no effects, so it reads and
 * subscribes to nothing, and its page still sees the location it was left at.
 */
export function KeptTabs() {
    const saved = useSavedScreenDay()
    const outlet = useOutlet()
    const { pathname } = useLocation()
    const { user } = useAuth()
    const { current } = useLeagueContext()
    const owner = JSON.stringify([user?.id, current?.id])
    const host = useRef<HTMLDivElement>(null)
    const [kept, setKept] = useState<{ owner: string; pathname: string; tabs: Tab[] }>({ owner, pathname: '', tabs: [] })
    if (kept.owner !== owner || kept.pathname !== pathname) {
        const sameOwner = kept.owner === owner
        const tabs = kept.tabs.filter(tab => tab.pathname === kept.pathname
            ? pathname === kept.pathname || (sameOwner && tab.holds.size === 0)
            : sameOwner)
        if (TAB_PATHS.includes(pathname) && !tabs.some(tab => tab.pathname === pathname)) tabs.push({ pathname, outlet, holds: new Set() })
        setKept({ owner, pathname, tabs })
    }
    return (
        <div ref={host} className={styles.tabs}>
            {kept.tabs.map(tab => {
                const active = tab.pathname === pathname
                const readOnly = active && saved?.tab === pathname
                return (
                    <div key={tab.pathname} className={active ? styles.tab : styles.aside} aria-hidden={!active} data-tab={tab.pathname}>
                        <Activity mode={active ? 'visible' : 'hidden'}>
                            <div ref={keepLayout} className={styles.page} aria-disabled={readOnly || undefined}
                                onClickCapture={readOnly ? blockAction : undefined}
                                onPointerDownCapture={readOnly ? blockAction : undefined}
                                onKeyDownCapture={readOnly ? event => event.stopPropagation() : undefined}
                                onSubmitCapture={readOnly ? blockAction : undefined}>
                                <TabLocation active={active}>
                                    <SavedScreenTab value={tab.pathname}>
                                        <TabHoldsContext.Provider value={tab.holds}>{tab.outlet}</TabHoldsContext.Provider>
                                    </SavedScreenTab>
                                </TabLocation>
                            </div>
                        </Activity>
                    </div>
                )
            })}
            {TAB_PATHS.includes(pathname) ? null : outlet}
            <TabVisibility host={host} pathname={pathname} />
        </div>
    )
}

/** Activity hides a page with an inline `display: none`, which would discard its layout. TabVisibility hides it instead. */
const keepLayout = (page: HTMLElement | null) => { if (page) page.style.setProperty = () => {} }

/** Hides the background pages with `visibility`. That restyles a whole page, so it waits until the new tab has painted. */
function TabVisibility({ host, pathname }: { host: RefObject<HTMLDivElement | null>; pathname: string }) {
    useLayoutEffect(() => { show(host, pathname) }, [host, pathname])
    useEffect(() => {
        let timer: ReturnType<typeof setTimeout> | undefined
        const hideOthers = () => {
            for (const tab of keptTabs(host)) if (tab.dataset.tab !== pathname) tab.style.visibility = 'hidden'
        }
        const frame = requestAnimationFrame(() => { timer = setTimeout(hideOthers) })
        const stop = onPrepareTab(next => {
            show(host, next)
            // A frame still to come would replace this timer's handle, and the timer would later hide the opened tab.
            cancelAnimationFrame(frame)
            clearTimeout(timer)
            timer = setTimeout(hideOthers, 1000)
        })
        return () => {
            stop()
            cancelAnimationFrame(frame)
            clearTimeout(timer)
        }
    }, [host, pathname])
    return null
}

const keptTabs = (host: RefObject<HTMLDivElement | null>) => host.current?.querySelectorAll<HTMLElement>(':scope > [data-tab]') ?? []

function show(host: RefObject<HTMLDivElement | null>, pathname: string) {
    for (const tab of keptTabs(host)) if (tab.dataset.tab === pathname) tab.style.visibility = ''
}

const plain = (location: Location) => !location.search && !location.hash && !location.state

function TabLocation({ active, children }: { active: boolean; children: ReactNode }) {
    const live = useContext(LocationContext)
    const [seen, setSeen] = useState(live)
    const [entry, setEntry] = useState(live.location.key)
    // Returning by a plain tab link keeps the same value, so the page has nothing to render again.
    // That value's `key` is then an earlier entry's. A page that needs the current one reads TabEntryContext.
    if (active && seen !== live && !(plain(seen.location) && plain(live.location))) setSeen(live)
    if (active && entry !== live.location.key) setEntry(live.location.key)
    return (
        <TabEntryContext.Provider value={entry}>
            <LocationContext.Provider value={seen}>{children}</LocationContext.Provider>
        </TabEntryContext.Provider>
    )
}
