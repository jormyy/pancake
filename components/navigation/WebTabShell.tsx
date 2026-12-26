import MaterialIcons from '@/components/ui/MaterialIcons'
import { Outlet } from 'react-router'
import { ComponentProps, startTransition, type MouseEvent, type PropsWithChildren, useCallback, useEffect, useRef, useState } from 'react'
import { useWindowDimensions } from '@/lib/window-dimensions'
import { createPortal } from 'react-dom'
import { Link, useGlobalSearchParams, usePathname, useRouter } from '@/lib/navigation'
import { useLeagueContext } from '@/contexts/league-context'
import { usePendingTradeCount } from '@/hooks/use-pending-trade-count'
import { useBootShellHandoff } from '@/hooks/use-boot-shell-handoff'
import { brand, breakpoints, colors, controlSize, spacing, themeVariablesCss, webBackgrounds, webOverlays } from '@/constants/tokens'
import { cx } from '@/lib/cx'
import { ScrollArea } from '@/components/ui/ScrollArea'
import { hasShellBackHeader, SHELL_SECTION_CHILDREN } from '@/constants/navigation'
import { Sheet } from '@/components/ui/Sheet'
import styles from './WebTabShell.module.css'
import pancakeLogo from '@/assets/images/pancake_logo.png'

type IconName = ComponentProps<typeof MaterialIcons>['name']
type RouteHref = '/' | '/players' | '/roster' | '/trades' | '/league' | '/profile'

const PRIMARY_NAV: { label: string; href: RouteHref; icon: IconName }[] = [
    { label: 'Matchup', href: '/', icon: 'home' },
    { label: 'Roster', href: '/roster', icon: 'assignment' },
    { label: 'Players', href: '/players', icon: 'groups' },
    { label: 'Trades', href: '/trades', icon: 'swap-horiz' },
]

const MOBILE_NAV: { label: string; href: RouteHref; icon: IconName }[] = [
    ...PRIMARY_NAV,
    { label: 'League', href: '/league', icon: 'emoji-events' },
]

const MOBILE_LABELS: Record<RouteHref, string> = {
    '/': 'Home',
    '/players': 'Players',
    '/roster': 'Roster',
    '/trades': 'Trades',
    '/league': 'League',
    '/profile': 'Profile',
}

const SECTION_TITLES: { label: string; href: RouteHref }[] = [
    ...MOBILE_NAV.map(({ label, href }) => ({ label, href })),
    { label: 'Profile', href: '/profile' },
]

const PAGE_TITLES: { prefix: string; label: string }[] = [
    { prefix: '/matchup', label: 'Matchup' },
    { prefix: '/timeline', label: 'Season timeline' },
    { prefix: '/lineup', label: 'Lineup' },
    { prefix: '/claim-player', label: 'Waiver Claim' },
    { prefix: '/propose-trade', label: 'Propose Trade' },
    { prefix: '/team-roster', label: 'Team Roster' },
    { prefix: '/player/', label: 'Player' },
    { prefix: '/bracket', label: 'Playoffs' },
    { prefix: '/commissioner-settings', label: 'League Settings' },
    { prefix: '/create-league', label: 'Create League' },
    { prefix: '/join-league', label: 'Join League' },
    { prefix: '/change-password', label: 'Change Password' },
    { prefix: '/notification-settings', label: 'Notifications' },
    { prefix: '/rookie-draft-room', label: 'Rookie Draft' },
    { prefix: '/draft', label: 'Draft Room' },
]

/** Gradients and translucent overlays the theme variables do not carry yet, applied inline. */
const SIDEBAR_BACKGROUND = { backgroundImage: webBackgrounds.sidebar }
const ACTIVE_BADGE = { backgroundColor: webOverlays.navBadgeActive }
// The scroller fills the sidebar from a zero basis, as its React Native `flex: 1` did.
const FILL = { flex: 1 }

type TabPress = {
    defaultPrevented?: boolean
    preventDefault?: () => void
    metaKey?: boolean
    ctrlKey?: boolean
    shiftKey?: boolean
    altKey?: boolean
    button?: number
    nativeEvent?: TabPress
}

const transitionedPresses = new WeakSet<object>()

function isPlainTabPress(event: unknown) {
    if (event == null || typeof event !== 'object') return false
    const press = ((event as TabPress).nativeEvent ?? event) as TabPress
    if (typeof press !== 'object' || press === null) return false
    if (press.defaultPrevented || press.metaKey || press.ctrlKey || press.shiftKey || press.altKey) return false
    if (press.button !== undefined && press.button !== 0) return false
    if (transitionedPresses.has(press) || transitionedPresses.has(event)) return false
    transitionedPresses.add(press)
    transitionedPresses.add(event)
    const outer = event as TabPress
    outer.preventDefault?.()
    if (press !== outer) press.preventDefault?.()
    return true
}

function tradesNavLabel(label: string, pendingCount: number) {
    if (pendingCount <= 0) return label
    return `${label}, ${pendingCount} pending offer${pendingCount === 1 ? '' : 's'}`
}

function isRouteActive(pathname: string, href: RouteHref) {
    if (href === '/league' && ['/profile', '/notification-settings', '/change-password', '/create-league', '/join-league', '/draft', '/rookie-draft-room', '/bracket', '/commissioner-settings', '/timeline'].some(route => pathname === route || pathname.startsWith(`${route}/`))) return true
    if ((SHELL_SECTION_CHILDREN[href] ?? []).some((prefix) => pathname.startsWith(prefix))) return true
    if (href === '/') return pathname === '/' || pathname === '' || pathname === '/index' || pathname === '/(tabs)' || pathname === '/(tabs)/index'
    return pathname.startsWith(href)
}

function injectThemeVariables() {
    if (typeof document === 'undefined' || document.getElementById('pancake-web-theme-vars')) return

    const style = document.createElement('style')
    style.id = 'pancake-web-theme-vars'
    style.textContent = themeVariablesCss()
    document.head.appendChild(style)
}

function usePancakeWebTheme() {
    useEffect(() => {
        injectThemeVariables()
    }, [])
}

function useDocumentTitle() {
    const pathname = usePathname()
    useEffect(() => {
        if (typeof document === 'undefined') return
        const label = PAGE_TITLES.find((item) => pathname.startsWith(item.prefix))?.label ??
            SECTION_TITLES.find((item) => isRouteActive(pathname, item.href))?.label
        document.title = label ? `${label} · Pancake` : 'Pancake'
    }, [pathname])
}

function BrandMark({ compact = false }: { compact?: boolean }) {
    return <img src={pancakeLogo} alt="" draggable={false} className={styles.brandMark} data-testid={compact ? 'pancake-brand' : undefined} />
}

function NavIcon({ name, active = false, size = controlSize.icon.md }: { name: IconName; active?: boolean; size?: number }) {
    return (
        <div className={styles.navIconFrame} aria-hidden>
            <MaterialIcons name={name} size={size} color={active ? colors.textWhite : brand.onStrong} />
        </div>
    )
}

function LeagueSwitcher({ tone = 'dark' }: { tone?: 'dark' | 'light' }) {
    const { memberships, current, setCurrent, membershipStatus } = useLeagueContext()
    const { height: viewportHeight } = useWindowDimensions()
    const [open, setOpen] = useState(false)
    const [anchor, setAnchor] = useState<{ x: number; y: number; width: number; height: number } | null>(null)
    const wrapRef = useRef<HTMLDivElement>(null)
    const triggerRef = useRef<HTMLButtonElement>(null)
    const activeOptionRef = useRef<HTMLButtonElement>(null)
    const menuRef = useRef<HTMLDivElement>(null)
    const pathname = usePathname()
    const light = tone === 'light'
    const router = useRouter()
    const [joining, setJoining] = useState(false)
    const closeMenu = useCallback(() => {
        setOpen(false)
        triggerRef.current?.focus()
    }, [])

    useEffect(() => { setOpen(false); setJoining(false) }, [pathname])
    useEffect(() => {
        if (!open || typeof document === 'undefined') return
        activeOptionRef.current?.focus()
        const close = () => setOpen(false)
        const onKey = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                event.preventDefault()
                closeMenu()
            } else if (event.key === 'Tab') {
                const menu = menuRef.current
                const options = menu?.querySelectorAll<HTMLElement>('button')
                if (!options?.length) return
                const first = options[0]
                const last = options[options.length - 1]
                if (!menu?.contains(document.activeElement) ||
                    (event.shiftKey ? document.activeElement === first : document.activeElement === last)) {
                    event.preventDefault()
                    const target = event.shiftKey ? last : first
                    target.focus()
                }
            }
        }
        document.addEventListener('keydown', onKey)

        window.addEventListener('popstate', close)
        return () => {
            document.removeEventListener('keydown', onKey)
            window.removeEventListener('popstate', close)
        }
    }, [closeMenu, open])

    const toggleMenu = () => {
        if (open) { closeMenu(); return }
        const node = wrapRef.current
        if (!node) return
        const { left, top, width, height } = node.getBoundingClientRect()
        setAnchor({ x: left, y: top, width, height })
        setOpen(true)
    }
    const nameClass = light ? styles.leagueNameLight : styles.leagueName
    const metaClass = light ? styles.leagueMetaLight : styles.leagueMeta
    const chevronColor = light ? colors.textMuted : brand.onMuted

    if (!current) {
        const waiting = membershipStatus !== 'empty' && membershipStatus !== 'unavailable'
        return (
            <div className={light ? styles.leagueSwitchWrapLight : styles.leagueSwitchWrap}>
                <div className={light ? styles.leagueSwitchLight : styles.leagueSwitch} aria-busy={waiting}>
                    <div className={styles.flex1}>
                        <span className={cx(nameClass, styles.clip)} aria-hidden={waiting}>{waiting ? '\u00a0' : membershipStatus === 'empty' ? 'No league' : 'League unavailable'}</span>
                        {light ? null : (
                            <span className={cx(metaClass, styles.clip)} aria-hidden={waiting}>{waiting ? '\u00a0' : membershipStatus === 'empty' ? 'Create or join from League' : 'Waiting for league access'}</span>
                        )}
                    </div>
                </div>
            </div>
        )
    }

    const currentLeagueName = current.leagues?.name ?? 'Pancake League'
    const currentTeamName = current.team_name ?? 'Team'

    return (
        <div ref={wrapRef} className={light ? styles.leagueSwitchWrapLight : styles.leagueSwitchWrap}>
            <button
                ref={triggerRef}
                type="button"
                onClick={toggleMenu}
                className={light ? styles.leagueSwitchButtonLight : styles.leagueSwitchButton}
                aria-label="Switch league"
                aria-expanded={open}
            >
                <div className={styles.flex1}>
                    <span className={nameClass}>{currentLeagueName}</span>
                    {light ? null : (
                        <span className={metaClass}>{currentTeamName}</span>
                    )}
                </div>
                <MaterialIcons name={open ? 'expand-less' : 'expand-more'} size={controlSize.icon.md} color={chevronColor} />
            </button>

            {open && anchor && typeof document !== 'undefined' ? createPortal(
                <div className={styles.leagueMenuLayer}>
                <button type="button" className={styles.leagueMenuBackdrop} onClick={closeMenu} aria-label="Close league menu" />
                <div
                    className={styles.leagueMenu}
                    style={{
                        top: anchor.y + anchor.height + spacing.xs,
                        left: anchor.x,
                        width: anchor.width,
                        maxHeight: Math.max(0, viewportHeight - anchor.y - anchor.height - spacing.xs - spacing.sm),
                    }}
                >
                    <div ref={menuRef} className={styles.leagueMenuContent}>
                    {memberships.map((membership) => {
                        const active = membership.id === current.id
                        return (
                            <button
                                key={membership.id}
                                ref={active ? activeOptionRef : undefined}
                                type="button"
                                onClick={() => {
                                    setCurrent(membership)
                                    closeMenu()
                                }}
                                aria-label={`Switch to ${membership.leagues?.name ?? 'League'}`}
                                aria-selected={active}
                                className={active ? styles.leagueMenuItemActive : styles.leagueMenuItemHoverable}
                            >
                                <div className={styles.flex1}>
                                    <span className={styles.leagueMenuName}>{membership.leagues?.name ?? 'League'}</span>
                                    <span className={styles.leagueMenuMeta}>{membership.team_name ?? 'Team'}</span>
                                </div>
                                {active ? <MaterialIcons name="check" size={controlSize.icon.sm} color={colors.primary} /> : null}
                            </button>
                        )
                    })}
                    <button type="button" className={styles.leagueMenuItem} aria-label="Join or create a league"
                        onClick={() => { closeMenu(); setJoining(true) }}>
                        <MaterialIcons name="add" size={controlSize.icon.sm} color={colors.primary} />
                        <span className={styles.leagueMenuNameFill}>Join or create a league</span>
                    </button>
                    </div>
                </div>
                </div>,
                document.body,
            ) : null}
            <Sheet visible={joining} accessibilityLabel="Join or create a league" onClose={() => setJoining(false)}>
                <button type="button" className={styles.leagueMenuItem} aria-label="Join with Invite Code"
                    onClick={() => { setJoining(false); router.push('/(modals)/join-league') }}>
                    <span className={styles.leagueMenuNameWrap}>Join with Invite Code</span>
                </button>
                <button type="button" className={styles.leagueMenuItem} aria-label="Create a League"
                    onClick={() => { setJoining(false); router.push('/(modals)/create-league') }}>
                    <span className={styles.leagueMenuNameWrap}>Create a League</span>
                </button>
            </Sheet>
        </div>
    )
}

/** The anchor Link clones for a sidebar item, taking its href and press handler. */
function NavAnchor({ href, onPress, ...props }: { href?: string; onPress?: (event: MouseEvent<HTMLAnchorElement>) => void } & Omit<ComponentProps<'a'>, 'href' | 'onClick'>) {
    return <a href={href} onClick={onPress} {...props} />
}

function SidebarNavButton({
    label,
    icon,
    active,
    href,
    badge,
    accessibilityLabel,
}: {
    label: string
    icon: IconName
    active?: boolean
    href: ComponentProps<typeof Link>['href']
    badge?: number
    accessibilityLabel?: string
}) {
    const router = useRouter()
    const onLinkPress = (event: unknown) => {
        if (!isPlainTabPress(event)) return
        startTransition(() => router.dismissTo(href))
    }
    return (
        <Link href={href} dismissTo asChild onPress={onLinkPress}>
            <NavAnchor
                className={active ? styles.sideNavItemActive : styles.sideNavItem}
                aria-label={accessibilityLabel ?? label}
                aria-selected={active}
                aria-current={active ? 'page' : undefined}
            >
                <NavIcon name={icon} active={active} />
                <span className={active ? styles.sideNavTextActive : styles.sideNavText}>{label}</span>
                {typeof badge === 'number' && badge > 0 ? (
                    <div className={styles.navBadge} style={active ? ACTIVE_BADGE : undefined} aria-hidden>
                        <span className={styles.navBadgeText}>{badge}</span>
                    </div>
                ) : null}
            </NavAnchor>
        </Link>
    )
}

const ACCOUNT_ROUTES = ['/profile', '/notification-settings', '/change-password']

function WebSidebar() {
    const pathname = usePathname()
    const onAccountPage = ACCOUNT_ROUTES.some(route => pathname === route || pathname.startsWith(`${route}/`))
    const pendingTradeCount = usePendingTradeCount()

    return (
        <div className={styles.sidebar} style={SIDEBAR_BACKGROUND} role="navigation" aria-label="Primary">
            <ScrollArea style={FILL} contentClassName={styles.sidebarScrollContent}>
                <div className={styles.brandRow}>
                    <BrandMark />
                    <span className={styles.brandTitle}>Pancake</span>
                </div>

                <LeagueSwitcher />

                <div className={styles.navGroup}>
                    {PRIMARY_NAV.map((item) => {
                        const isTrades = item.href === '/trades'
                        return (
                            <SidebarNavButton
                                key={item.href}
                                label={item.href === '/' ? 'Home' : item.label}
                                icon={item.icon}
                                active={isRouteActive(pathname, item.href)}
                                href={item.href as ComponentProps<typeof Link>['href']}
                                badge={isTrades ? pendingTradeCount : undefined}
                                accessibilityLabel={isTrades ? tradesNavLabel(item.label, pendingTradeCount) : item.label}
                            />
                        )
                    })}
                </div>

                <div className={styles.navGroup}>
                    <SidebarNavButton
                        label="League"
                        icon="emoji-events"
                        active={isRouteActive(pathname, '/league') && !onAccountPage}
                        href="/league"
                    />
                    <SidebarNavButton
                        label="Profile"
                        icon="person"
                        active={onAccountPage}
                        href="/profile"
                    />
                </div>

            </ScrollArea>
        </div>
    )
}

function MobileTopBar({ onMenuPress }: { onMenuPress: () => void }) {
    const bar = useRef<HTMLDivElement>(null)
    // Publishes the bar's height, as its onLayout did, so content below can clear it.
    useEffect(() => {
        const node = bar.current
        const root = typeof document === 'undefined' ? null : document.documentElement
        if (!node || !root || typeof node.offsetHeight !== 'number') return
        const measure = () => root.style.setProperty('--pancake-mobile-topbar-height', `${node.offsetHeight}px`)
        measure()
        const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
        observer?.observe(node)
        return () => {
            observer?.disconnect()
            root.style.removeProperty('--pancake-mobile-topbar-height')
        }
    }, [])
    return (
        <div ref={bar} className={styles.mobileTopbar} data-testid="mobile-topbar">
            <BrandMark compact />
            <div className={styles.mobileLeagueWrap}>
                <LeagueSwitcher tone="light" />
            </div>
            <button type="button" onClick={onMenuPress} className={styles.mobileMenuButton} aria-label="Open menu">
                <MaterialIcons name="menu" size={controlSize.icon.md} color={colors.textPrimary} />
            </button>
        </div>
    )
}

function MobileBottomNav() {
    const pathname = usePathname()
    const params = useGlobalSearchParams<{ tradeId?: string | string[] }>()
    const router = useRouter()
    const pendingTradeCount = usePendingTradeCount()

    return (
        <div className={styles.mobileBottomNav} role="navigation" aria-label="Primary">
            {MOBILE_NAV.map((item) => {
                const active = isRouteActive(pathname, item.href)
                const atDestination = (item.href === '/' ? active : pathname === item.href) && !hasShellBackHeader(pathname, params)
                const badge = item.href === '/trades' ? pendingTradeCount : 0
                const displayLabel = MOBILE_LABELS[item.href]
                return (
                    <button
                        key={item.href}
                        type="button"
                        onClick={(event) => {
                            if (atDestination) return
                            if (isPlainTabPress(event)) startTransition(() => router.dismissTo(item.href))
                            else router.dismissTo(item.href)
                        }}
                        className={styles.bottomNavItem}
                        role="link"
                        aria-label={item.href === '/trades' ? tradesNavLabel(item.label, pendingTradeCount) : item.label}
                        aria-selected={active}
                        aria-current={active ? 'page' : undefined}
                    >
                        <div className={styles.bottomNavIconWrap} aria-hidden>
                            <MaterialIcons name={item.icon} size={controlSize.icon.lg} color={active ? colors.primary : colors.textMuted} />
                            {badge > 0 ? (
                                <div className={styles.bottomNavBadge}>
                                    <span className={styles.navBadgeText}>{badge}</span>
                                </div>
                            ) : null}
                        </div>
                        <span className={active ? styles.bottomNavTextActive : styles.bottomNavText}>
                            {displayLabel}
                        </span>
                    </button>
                )
            })}
        </div>
    )
}

function MobileMenuSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
    const router = useRouter()
    const { currentLeague, isCommissioner } = useLeagueContext()
    const menuItems = [
        { key: 'settings', label: 'League settings', icon: 'settings' as IconName, onPress: () => router.push('/league?tab=settings') },
        ...(isCommissioner ? [{ key: 'commissioner', label: 'Commissioner tools', icon: 'admin-panel-settings' as IconName, onPress: () => router.push('/(modals)/commissioner-settings') }] : []),
        { key: 'invite', label: 'Invite link', icon: 'group-add' as IconName, onPress: () => { void import('@/lib/invite-share').then(({ shareInviteMessage }) => shareInviteMessage(`Join my Pancake league! Use invite code: ${currentLeague?.invite_code}`)) } },
        { key: 'notifications', label: 'Notification settings', icon: 'notifications-active' as IconName, onPress: () => router.push('/(modals)/notification-settings') },
        { key: 'profile', label: 'Profile', icon: 'person' as IconName, onPress: () => router.push('/profile') },
    ]

    return (
        <Sheet visible={visible} accessibilityLabel="Menu" onClose={onClose}>
            {menuItems.map((item) => (
                <button
                    key={item.key}
                    type="button"
                    onClick={() => {
                        item.onPress()
                        onClose()
                    }}
                    className={styles.sheetItem}
                    aria-label={item.label}
                >
                    <MaterialIcons name={item.icon} size={controlSize.icon.md} color={colors.textSecondary} />
                    <span className={styles.sheetItemText}>{item.label}</span>
                    <MaterialIcons name="chevron-right" size={controlSize.icon.md} color={colors.textPlaceholder} />
                </button>
            ))}
        </Sheet>
    )
}

export function WebAppShell({ children, chrome = true }: PropsWithChildren<{ chrome?: boolean }>) {
    const { width } = useWindowDimensions()
    const compact = width < breakpoints.compact
    usePancakeWebTheme()
    useDocumentTitle()

    useBootShellHandoff()
    const [menuOpen, setMenuOpen] = useState(false)

    return (
        <div className={chrome ? compact ? styles.rootCompact : styles.rootDesktop : styles.flex1}>
            {chrome ? (compact ? <MobileTopBar onMenuPress={() => setMenuOpen(true)} /> : <WebSidebar />) : null}
            <div key="route-content" className={chrome ? compact ? styles.contentCompact : styles.content : styles.flex1} role={chrome ? 'main' : undefined}>{children}</div>
            {chrome && compact ? (
                <>
                    <MobileBottomNav />
                    <MobileMenuSheet visible={menuOpen} onClose={() => setMenuOpen(false)} />
                </>
            ) : null}
        </div>
    )
}

export default function WebTabsLayout() {
    return <Outlet />
}
