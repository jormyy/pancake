import { StyleSheet } from 'react-native'
import { brand, colors, controlSize, fontFamily, fontWeight, layout, motion, radii, shadows, spacing, webBackgrounds, webOverlays, type WebOnlyViewStyle, typeScale } from '@/constants/tokens'

const MOBILE_TOPBAR_HEIGHT = layout.shell.topbarHeight
const MOBILE_BOTTOMBAR_HEIGHT = layout.shell.bottomBarHeight

export const styles = StyleSheet.create({
    root: {
        flex: 1,
        minHeight: '100%',
        backgroundColor: colors.bgScreen,
    },
    rootDesktop: {
        flexDirection: 'row',
    },
    rootCompact: {
        flexDirection: 'column',
    },
    flex1: { flex: 1, minWidth: 0 },
    pressed: {
        opacity: motion.pressedOpacity,
    },

    sidebar: {
        width: layout.sidebarWidth,
        flexShrink: 0,

        height: '100vh',
        maxHeight: '100vh',
        backgroundColor: brand.surface,
        backgroundImage: webBackgrounds.sidebar,
        paddingBottom: spacing.lg,
        borderRightWidth: 1,
        borderRightColor: brand.divider,
    } as unknown as WebOnlyViewStyle,
    sidebarScroll: {
        flex: 1,
    },
    sidebarScrollContent: {
        paddingHorizontal: spacing.xl,
        paddingTop: spacing['2xl'],
        gap: spacing.md,
    },
    brandRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.lg,
        paddingHorizontal: spacing.md,
        paddingTop: spacing.sm,
        paddingBottom: spacing.xl,
    },
    brandMark: {
        width: controlSize.minTouch,
        height: controlSize.minTouch,
    },
    brandMarkCompact: {
        width: controlSize.minTouch,
        height: controlSize.minTouch,
    },
    brandTitle: {
        ...typeScale.heading,
        fontFamily: fontFamily.display,
        fontWeight: fontWeight.extrabold,
        color: brand.on,
    },

    leagueSwitchWrap: {
        position: 'relative',
        zIndex: 20,
        marginBottom: spacing.md,
    },
    leagueSwitch: {
        minHeight: layout.shell.leagueHeight,
        flexShrink: 0,
        width: '100%',
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.lg,
        paddingHorizontal: spacing.lg,
        paddingVertical: spacing.md,
        borderRadius: radii.lg,
        backgroundColor: brand.overlay,
        borderWidth: 1,
        borderColor: brand.borderSubtle,
    },
    leagueSwitchHover: {
        backgroundColor: brand.overlayHover,
    },
    leagueName: {
        ...typeScale.row,
        color: brand.onStrong,
        fontWeight: fontWeight.bold,
        fontFamily: fontFamily.displayMedium,
    },
    leagueMeta: {
        ...typeScale.caption,
        color: brand.onSubtle,
    },
    commissionerSlot: { height: controlSize.minTouch },

    leagueSwitchWrapLight: {

        marginBottom: spacing.none,
    },
    leagueSwitchLight: {
        minHeight: controlSize.minTouch,
        paddingVertical: spacing.xs,
        paddingHorizontal: spacing.md,
        gap: spacing.md,
        backgroundColor: colors.bgMuted,
        borderColor: colors.borderLight,
    },
    leagueSwitchLightHover: {
        backgroundColor: colors.bgSubtle,
    },
    leagueNameLight: {
        ...typeScale.title,
        color: colors.textPrimary,
        fontWeight: fontWeight.bold,
    },
    leagueMetaLight: {
        ...typeScale.caption,
        color: colors.textMuted,
    },

    leagueMenuLayer: {
        position: 'fixed',
        top: spacing.none,
        right: spacing.none,
        bottom: spacing.none,
        left: spacing.none,
        zIndex: 1000,
    } as unknown as WebOnlyViewStyle,

    leagueMenu: {
        position: 'absolute',
        zIndex: 100,
        borderRadius: radii.xl,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.bgCard,
        boxShadow: shadows.lg,
    } as WebOnlyViewStyle,
    leagueMenuItem: {
        minHeight: controlSize.minTouch,
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.lg,
        padding: spacing.md,
        borderRadius: radii.md,
    },
    leagueMenuItemActive: {
        backgroundColor: colors.bgMuted,
    },
    leagueMenuItemHover: {
        backgroundColor: colors.bgSubtle,
    },
    leagueMenuName: {
        ...typeScale.small,
        color: colors.textPrimary,
        fontWeight: fontWeight.bold,
    },
    leagueMenuMeta: {
        ...typeScale.caption,
        color: colors.textMuted,
    },

    navGroup: {
        gap: spacing.xs,
    },
    navDivider: {
        height: 1,
        marginVertical: spacing.sm,
        marginHorizontal: spacing.lg,
        backgroundColor: brand.borderSubtle,
    },
    sideNavItem: {
        display: 'flex',
        width: '100%',
        height: controlSize.minTouch,
        minHeight: controlSize.minTouch,
        flexShrink: 0,
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.lg,
        paddingHorizontal: spacing.lg,
        borderRadius: radii.lg,
        textDecorationLine: 'none',
    } as WebOnlyViewStyle,
    navIconFrame: {
        width: controlSize.icon.md,
        height: controlSize.icon.md,
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
    },
    sideNavItemHover: {
        backgroundColor: brand.overlay,
    },

    sideNavItemActive: {
        backgroundColor: colors.primary,
    },
    sideNavItemDisabled: {
        opacity: motion.pressedOpacity,
    },
    sideNavText: {
        ...typeScale.row,
        flex: 1,
        color: brand.onStrong,
        fontWeight: fontWeight.semibold,
    },
    sideNavTextActive: {
        color: brand.on,
    },

    navBadge: {
        minWidth: controlSize.button.md.icon,
        height: controlSize.button.md.icon,
        paddingHorizontal: spacing.xs,
        borderRadius: radii.full,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: colors.primary,
    },
    navBadgeActive: {
        backgroundColor: webOverlays.navBadgeActive,
    },
    navBadgeText: {
        ...typeScale.micro,
        fontWeight: fontWeight.bold,
        color: colors.textWhite,
    },
    bottomNavIconWrap: {
        position: 'relative',
    },
    bottomNavBadge: {
        position: 'absolute',
        top: -spacing.xs,
        right: -spacing.lg,
        borderWidth: 1.5,
        borderColor: colors.bgCard,
    },

    sidebarFooter: {
        paddingHorizontal: spacing.lg,
        paddingTop: spacing.md,
        borderTopWidth: 1,
        borderTopColor: brand.borderSubtle,
    },
    userChip: {
        minHeight: controlSize.button.lg.height,
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.lg,
        paddingHorizontal: spacing.md,
        borderRadius: radii.md,
    },
    userChipHover: {
        backgroundColor: brand.overlay,
    },

    userChipActive: {
        backgroundColor: colors.primary,
    },
    userTextActive: {
        color: brand.on,
    },
    userName: {
        ...typeScale.small,
        color: brand.onStrong,
        fontWeight: fontWeight.bold,
    },
    userMeta: {
        ...typeScale.caption,
        color: brand.onSubtle,
    },

    content: {
        flex: 1,
        minWidth: 0,
        backgroundColor: colors.bgScreen,
    },

    contentCompact: {
        paddingTop: `var(--pancake-mobile-topbar-height, calc(${MOBILE_TOPBAR_HEIGHT}px + env(safe-area-inset-top, ${spacing.none}px)))`,
    } as unknown as WebOnlyViewStyle,
    contentCompactBottom: {
        paddingBottom: `calc(${MOBILE_BOTTOMBAR_HEIGHT}px + env(safe-area-inset-bottom, ${spacing.none}px))`,
    } as unknown as WebOnlyViewStyle,

    mobileTopbar: {
        position: 'fixed',
        top: spacing.none,
        left: spacing.none,
        right: spacing.none,
        zIndex: 50,
        minHeight: `calc(${MOBILE_TOPBAR_HEIGHT}px + env(safe-area-inset-top, ${spacing.none}px))`,
        paddingTop: `calc(${spacing.xs}px + env(safe-area-inset-top, ${spacing.none}px))`,
        paddingBottom: spacing.xs,
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.md,
        paddingLeft: `calc(${spacing.lg}px + env(safe-area-inset-left, ${spacing.none}px))`,
        paddingRight: `calc(${spacing.lg}px + env(safe-area-inset-right, ${spacing.none}px))`,
        backgroundColor: colors.bgCard,
        borderBottomWidth: 1,
        borderBottomColor: colors.borderLight,
    } as unknown as WebOnlyViewStyle,
    mobileLeagueWrap: {
        flex: 1,
        minWidth: 0,
    },
    mobileMenuButton: {
        width: controlSize.minTouch,
        height: controlSize.minTouch,
        flexShrink: 0,
        borderRadius: radii.lg,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: colors.bgMuted,
    },
    mobileBottomNav: {
        position: 'fixed',
        left: spacing.none,
        right: spacing.none,
        bottom: spacing.none,
        zIndex: 50,
        height: `calc(${MOBILE_BOTTOMBAR_HEIGHT}px + env(safe-area-inset-bottom, ${spacing.none}px))`,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-around',
        paddingBottom: `calc(${spacing.xs}px + env(safe-area-inset-bottom, ${spacing.none}px))`,
        backgroundColor: webOverlays.mobileBottomNav,
        borderTopWidth: 1,
        borderTopColor: colors.borderLight,
        boxShadow: shadows.topNav,
    } as unknown as WebOnlyViewStyle,
    bottomNavItem: {
        display: 'flex',
        flex: 1,
        minHeight: controlSize.minTouch,
        height: layout.shell.tabHeight,
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: spacing.xs,
        textDecorationLine: 'none',
    } as WebOnlyViewStyle,
    bottomNavText: {
        ...typeScale.micro,
        width: '100%',
        fontWeight: fontWeight.bold,
        color: colors.textMuted,
        textAlign: 'center',
    },
    bottomNavTextActive: {
        color: colors.primaryDark,
    },

    sheetItem: {
        minHeight: controlSize.minTouch,
        flexDirection: 'row',
        alignItems: 'center',
        gap: spacing.lg,
        borderRadius: radii.md,
        paddingHorizontal: spacing.sm,
    },
    sheetItemActive: {
        backgroundColor: colors.bgMuted,
    },
    sheetItemTextActive: {
        color: colors.primaryDark,
    },
    sheetItemText: {
        ...typeScale.row,
        flex: 1,
        color: colors.textPrimary,
        fontWeight: fontWeight.bold,
    },
})
