import { Platform, type TextStyle, type ViewStyle } from 'react-native'

export const palette = {
    maple50: '#FAEADC',
    maple100: '#F2D3B6',
    maple200: '#E2A36A',
    maple500: '#A65317',
    maple600: '#854314',
    maple900: '#4F2812',

    cream50: '#FFFDF7',
    cream100: '#F7F1E8',
    cream150: '#F0E7D9',
    cream200: '#E8DAC7',
    cream300: '#D3C1AB',
    cream400: '#BFA88F',

    espresso: '#1F2421',
    coffee: '#29332E',
    mocha: '#4D5A54',
    latte: '#627068',
    cappuccino: '#6D6155',
    oatmilk: '#A99379',
    hint: '#9A8B78',

    red50: '#FEF2F2',
    red100: '#FEE2E2',
    red200: '#FECACA',
    red300: '#FCA5A5',
    red500: '#EF4444',
    red600: '#DC2626',
    red900: '#991B1B',
    redDark: '#7F1D1D',
    redBright: '#d00',

    green50: '#EDF7F1',
    green100: '#CFEADB',
    green200: '#B7DDC9',
    green300: '#DCFCE7',
    green500: '#2F7A5B',
    green600: '#276A4F',
    green700: '#205A43',
    green800: '#1D4939',
    green900: '#15372B',

    blue500: '#386C8F',

    purple100: '#EFE8F2',
    purple300: '#CBB8D6',
    purple500: '#7B558E',
    purple600: '#654275',

    indigo500: '#6366F1',

    amber200: '#FDE68A',
    amber300: '#F7E0AD',
    amber400: '#C7862B',
    amber600: '#9E671F',
    amber700: '#805017',

    posCoral: '#B0372A',
    posBurnt: '#A34A00',
    posForest: '#2E6B34',
    posTeal: '#14695F',
    posPlum: '#7D3C78',
    posAmber: '#8A6500',
    posSage: '#5C7250',

    white: '#fff',
    gray50: '#fafafa',
    gray100: '#f9f9f9',
    gray150: '#f5f5f5',
    gray200: '#f3f3f3',
    gray250: '#f0f0f0',
    gray300: '#e5e7eb',
    gray350: '#eee',
    gray400: '#ddd',
    gray500: '#ccc',
    gray550: '#bbb',
    gray600: '#aaa',
    gray650: '#999',
    gray700: '#888',
    gray750: '#6B7280',
    gray800: '#666',
    gray850: '#555',
    gray900: '#333',
    gray950: '#111',
    black: '#11181C',
} as const

const night = {
    bgScreen: '#111113',
    bgSubtle: '#161618',
    bgCard: '#1C1C1E',
    bgInput: '#242427',
    bgMuted: '#2A2A2D',
    separator: '#333336',
    border: '#444448',
    textPrimary: '#EBEBEF',
    textSecondary: '#B4B4BA',
    textMuted: '#8E8E93',
    textPlaceholder: '#76767C',
    textDisabled: '#5C5C61',
    maple: '#E3A473',
    mapleStrong: '#F0C49C',
    mapleAccent: '#C97E45',
    mapleTint: '#2C2219',
    mapleTintSoft: '#231C16',
    mapleFill: '#A0602F',
    mapleBorder: '#5E4129',
    mapleBorderSoft: '#473222',
    red: '#F87171',
    redText: '#FCA5A5',
    redTint: '#3B1D1D',
    redTintSoft: '#2E1919',
    redBorder: '#6B2B2B',
    green: '#4FB286',
    greenText: '#9EE0BF',
    greenLive: '#5FD39C',
    greenStrong: '#7FD9AE',
    greenTint: '#173328',
    greenTintSoft: '#14261E',
    greenTintStrong: '#1D3A2C',
    greenBorder: '#2F5E48',
    amber: '#E2A84B',
    amberText: '#F3C97C',
    amberTint: '#3A2C14',
    amberBorder: '#6B5320',
    purple: '#B48FC7',
    purpleText: '#C9A6DA',
    purpleTint: '#2C2335',
    blue: '#7FB0D3',
    indigo: '#8B8DF8',
    posCoral: '#E07B6E',
    posBurnt: '#E8924A',
    posForest: '#6DB878',
    posTeal: '#4DB5A6',
    posPlum: '#C98AC4',
    posAmber: '#D4AE45',
    posSage: '#9DB88E',
} as const

const LIGHT_THEME: Record<string, string> = {}

function webColor(name: string, fallback: string) {
    LIGHT_THEME[name] = fallback
    return Platform.OS === 'web' ? `var(--pancake-${name}, ${fallback})` : fallback
}

export function alpha(color: string, a: number): string {
    if (!color.startsWith('#')) return `color-mix(in srgb, ${color} ${Math.round(a * 100)}%, transparent)`
    let h = color.replace('#', '')
    if (h.length === 3) h = h.split('').map((c) => c + c).join('')
    const r = parseInt(h.slice(0, 2), 16)
    const g = parseInt(h.slice(2, 4), 16)
    const b = parseInt(h.slice(4, 6), 16)
    return `rgba(${r}, ${g}, ${b}, ${a})`
}

const GRID = 4
const unit = (steps: number) => steps * GRID
const halfUnit = (steps: number) => steps * (GRID / 2)

export const foundation = {
    grid: GRID,
    halfGrid: GRID / 2,
    minTouch: unit(11),
} as const

export const colors = {
    transparent: 'transparent',
    textPrimary: webColor('text-primary', palette.espresso),
    textSecondary: webColor('text-secondary', palette.mocha),
    textMuted: webColor('text-muted', palette.latte),
    textPlaceholder: webColor('text-placeholder', palette.cappuccino),
    textDisabled: webColor('text-disabled', palette.oatmilk),
    textFaint: webColor('text-faint', palette.gray500),
    inputPlaceholder: webColor('input-placeholder', palette.hint),
    textWhite: palette.white,
    onAccent: webColor('on-accent', palette.white),

    bgScreen: webColor('bg-screen', palette.cream100),
    bgCard: webColor('bg-card', palette.cream50),
    bgMuted: webColor('bg-muted', palette.cream200),
    bgSubtle: webColor('bg-subtle', palette.cream150),
    bgInput: webColor('bg-input', palette.cream150),

    separator: webColor('separator', palette.cream300),
    border: webColor('border', palette.cream400),
    borderLight: webColor('border-light', palette.cream300),

    primary: webColor('primary', palette.maple500),
    primaryLight: webColor('primary-light', palette.maple50),
    primaryBorder: webColor('primary-border', palette.maple200),
    primaryBorderSoft: webColor('primary-border-soft', palette.maple100),
    primaryDark: webColor('primary-dark', palette.maple600),
    primaryHover: palette.maple600,

    danger: webColor('danger', palette.red600),
    dangerLight: webColor('danger-light', palette.red100),
    dangerSurface: webColor('danger-surface', palette.red50),
    dangerBorder: webColor('danger-border', palette.red200),
    dangerDark: webColor('danger-dark', palette.red900),

    success: webColor('success', palette.green500),
    successLight: webColor('success-light', palette.green100),
    successSurface: webColor('success-surface', palette.green50),
    successSurfaceStrong: webColor('success-surface-strong', palette.green300),
    successBorder: webColor('success-border', palette.green200),
    successLive: webColor('success-live', palette.green600),
    successTextStrong: webColor('success-text-strong', palette.green700),
    successText: webColor('success-text', palette.green800),
    successDark: webColor('success-dark', palette.green900),

    warning: webColor('warning', palette.amber400),
    warningLight: webColor('warning-light', palette.amber300),
    warningBorder: webColor('warning-border', palette.amber200),
    warningDark: webColor('warning-dark', palette.amber600),

    info: webColor('info', palette.purple500),
    infoLight: webColor('info-light', palette.purple100),
    infoDark: webColor('info-dark', palette.purple600),

    accent: webColor('accent', palette.blue500),

    injuryTagOut: palette.red600,
    injuryTagDtd: palette.amber600,
} as const

export const spacing = {
    none: 0,
    xxs: halfUnit(1),
    xs: unit(1),
    sm: halfUnit(3),
    md: unit(2),
    lg: unit(3),
    xl: unit(4),
    '2xl': unit(5),
    '3xl': unit(6),
    '4xl': unit(8),
    '5xl': unit(10),
} as const

export const spaceHierarchy = {
    micro: spacing.xxs,
    inline: spacing.xs,
    control: spacing.sm,
    element: spacing.md,
    group: spacing.lg,
    card: spacing.xl,
    gutter: spacing['2xl'],
    section: spacing['3xl'],
    major: spacing['4xl'],
    page: spacing['5xl'],
} as const

export const borderWidth = {
    thin: 1,
    medium: 1.5,
    strong: 2,
    accent: 3,
} as const

export const radii = {
    none: 0,
    xxs: halfUnit(1),
    xs: unit(1),
    sm: halfUnit(3),
    md: unit(2),
    lg: halfUnit(5),
    xl: unit(3),
    '2xl': unit(4),
    '3xl': unit(5),
    full: 9999,
} as const

const TYPE_SCALE = [10, 11, 12, 13, 14, 16, 18, 20, 24, 28, 32] as const

export const fontSize = {
    '2xs': TYPE_SCALE[0],
    xs: TYPE_SCALE[1],
    sm: TYPE_SCALE[2],
    md: TYPE_SCALE[3],
    '2md': TYPE_SCALE[4],
    lg: TYPE_SCALE[5],
    xl: TYPE_SCALE[6],
    '2xl': TYPE_SCALE[7],
    '3xl': TYPE_SCALE[8],
    '4xl': TYPE_SCALE[9],
    '5xl': TYPE_SCALE[10],
} as const

const WEB_SANS_FALLBACK =
    "-apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif"

export const fontFamily = {
    display:
        Platform.OS === 'web'
            ? `Outfit_700Bold, ${WEB_SANS_FALLBACK}`
            : 'Outfit_700Bold',
    displayMedium:
        Platform.OS === 'web'
            ? `Outfit_600SemiBold, ${WEB_SANS_FALLBACK}`
            : 'Outfit_600SemiBold',
    control:
        Platform.OS === 'web'
            ? `Outfit_500Medium, ${WEB_SANS_FALLBACK}`
            : 'Outfit_500Medium',
} as const

export const lineHeight = {
    meta: 14,
    body: 18,
    control: 20,
    roomy: 22,
    title: 24,
    display: 42,
} as const

export const tracking = {
    none: 0,
    tight: 0.3,
    normal: 0.4,
    label: 0.5,
    table: 0.6,
    caps: 0.8,
    wide: 1,
} as const

export const fontWeight = {
    light: '300' as const,
    regular: '400' as const,
    medium: '500' as const,
    semibold: '600' as const,
    bold: '700' as const,
    extrabold: '800' as const,
    black: '900' as const,
}

const tabularNums: TextStyle['fontVariant'] = ['tabular-nums']

const step = (size: number, leading: number) => ({ fontSize: size, lineHeight: leading })

export const typeScale = {
    micro: step(fontSize['2xs'], unit(3)),
    caption: step(fontSize.xs, halfUnit(7)),
    small: step(fontSize.sm, halfUnit(7)),
    row: step(fontSize.md, unit(4)),
    body: step(fontSize.md, halfUnit(9)),
    number: step(fontSize['2md'], halfUnit(9)),
    title: step(fontSize.lg, unit(5)),
    heading: step(fontSize.xl, unit(6)),
    headline: step(fontSize['2xl'], unit(6)),
    score: step(fontSize['3xl'], unit(7)),
    display: step(fontSize['4xl'], unit(8)),
    hero: step(fontSize['5xl'], unit(9)),
} as const satisfies Record<string, TextStyle>

export const textStyles = {
    hero: { fontFamily: fontFamily.display, ...typeScale.hero, fontWeight: fontWeight.black, fontVariant: tabularNums },
    compactScore: { fontFamily: fontFamily.display, ...typeScale.score, fontWeight: fontWeight.black, fontVariant: tabularNums },
    pageTitle: { fontFamily: fontFamily.display, ...typeScale.heading, fontWeight: fontWeight.bold, color: colors.textPrimary },
    rowTitle: { ...typeScale.row, fontWeight: fontWeight.semibold, color: colors.textPrimary },
    body: { ...typeScale.body, color: colors.textSecondary },
    meta: { ...typeScale.small, color: colors.textMuted },
    sectionLabel: { ...typeScale.caption, fontWeight: fontWeight.extrabold, letterSpacing: tracking.caps, textTransform: 'uppercase' as const, color: colors.textMuted },
    stat: { ...typeScale.small, fontVariant: tabularNums, color: colors.textSecondary },
    tableHeader: { ...typeScale.micro, fontWeight: fontWeight.extrabold, letterSpacing: tracking.table, textTransform: 'uppercase' as const, color: colors.textMuted },
    tableCell: { ...typeScale.small, fontVariant: tabularNums, color: colors.textSecondary },
} satisfies Record<string, TextStyle>

export const table = {
    headerHeight: unit(7),
    rowHeight: unit(12),
    rowHeightCompact: unit(11),
    statColWidth: unit(11),
    scoreColWidth: unit(8),
    scoreBreakdownRowHeight: unit(10),
    cellPadX: spacing.sm,
} as const

export const controlSize = {
    minTouch: foundation.minTouch,
    badge: { height: unit(4) },
    icon: { sm: unit(4), md: unit(5), lg: unit(6) },
    avatar: { sm: unit(7), md: unit(8), lg: unit(11), profile: unit(13) },
    button: {
        inline: { height: unit(7), padX: spacing.md, font: typeScale.small.fontSize, line: typeScale.small.lineHeight, icon: unit(4), gap: spacing.xs },
        sm: { height: unit(11), padX: spacing.lg, font: typeScale.small.fontSize, line: typeScale.small.lineHeight, icon: unit(4), gap: spacing.sm },
        md: { height: unit(11), padX: spacing.xl, font: typeScale.body.fontSize, line: typeScale.body.lineHeight, icon: halfUnit(9), gap: spacing.md },
        lg: { height: unit(12), padX: spacing['2xl'], font: typeScale.title.fontSize, line: typeScale.title.lineHeight, icon: unit(5), gap: spacing.md },
    },
    field: {
        fontSize: fontSize.lg,
        md: unit(11),
    },
} as const

export const brand = {
    surface: '#18211D',
    surfaceDeep: '#101713',
    surfaceDeeper: '#0B110E',
    on: '#FFF8EA',
    onStrong: '#DDE5D7',
    onMuted: '#BFC6B4',
    onSubtle: '#9FA690',
    overlay: 'rgba(255, 248, 234, 0.07)',
    overlayHover: 'rgba(255, 248, 234, 0.12)',
    borderSubtle: 'rgba(255, 248, 234, 0.08)',
    divider: 'rgba(0, 0, 0, 0.24)',
} as const

export const scrim = 'rgba(28, 18, 10, 0.55)' as const

const SHADOW_WEB = {
    none: 'none',
    sm: '0 1px 2px rgba(34, 41, 36, 0.06), 0 1px 3px rgba(34, 41, 36, 0.08)',
    md: '0 8px 22px rgba(34, 41, 36, 0.10)',
    lg: '0 18px 48px rgba(34, 41, 36, 0.14), 0 4px 14px rgba(34, 41, 36, 0.08)',
    xl: '0 24px 70px rgba(34, 41, 36, 0.18)',
    topNav: '0 -8px 28px rgba(34, 41, 36, 0.12)',
    brandGlow: '0 10px 24px rgba(166, 83, 23, 0.26)',
    brandGlowInset: '0 10px 24px rgba(166, 83, 23, 0.30), inset 0 1px 0 rgba(255, 255, 255, 0.28)',
} as const

export type ElevationLevel = 'none' | 'sm' | 'md' | 'lg' | 'xl' | 'topNav' | 'brandGlow' | 'brandGlowInset'

const SHADOW_NATIVE: Record<ElevationLevel, object> = {
    none: {},
    sm: { shadowColor: palette.coffee, shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.08, shadowRadius: 3, elevation: 1 },
    md: { shadowColor: palette.coffee, shadowOffset: { width: 0, height: 6 }, shadowOpacity: 0.10, shadowRadius: 16, elevation: 3 },
    lg: { shadowColor: palette.coffee, shadowOffset: { width: 0, height: 14 }, shadowOpacity: 0.14, shadowRadius: 34, elevation: 8 },
    xl: { shadowColor: palette.coffee, shadowOffset: { width: 0, height: 18 }, shadowOpacity: 0.18, shadowRadius: 46, elevation: 12 },
    topNav: { shadowColor: palette.coffee, shadowOffset: { width: 0, height: -6 }, shadowOpacity: 0.10, shadowRadius: 24, elevation: 8 },
    brandGlow: { shadowColor: palette.maple500, shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.40, shadowRadius: 12, elevation: 6 },
    brandGlowInset: { shadowColor: palette.maple500, shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.45, shadowRadius: 12, elevation: 6 },
}

export function elevation(level: ElevationLevel) {
    return Platform.OS === 'web' ? ({ boxShadow: SHADOW_WEB[level] } as object) : SHADOW_NATIVE[level]
}

export const shadows = SHADOW_WEB

export type WebOnlyViewStyle = ViewStyle & {
    backdropFilter?: string
    WebkitBackdropFilter?: string
    backgroundImage?: string
    boxShadow?: string
}

export const webBackgrounds = {
    authHero: `radial-gradient(circle at 24% 12%, rgba(166, 83, 23, 0.30), transparent 30%), radial-gradient(circle at 80% 30%, rgba(47, 122, 91, 0.22), transparent 34%), linear-gradient(155deg, ${brand.surface} 0%, ${brand.surfaceDeeper} 100%)`,
    sidebar: `radial-gradient(circle at 18% 0%, rgba(166, 83, 23, 0.26), transparent 34%), linear-gradient(180deg, ${brand.surface} 0%, ${brand.surfaceDeeper} 100%)`,
} as const

export const webOverlays = {
    mobileBottomNav: webColor('overlay-mobile-bottom-nav', 'rgba(255, 253, 247, 0.94)'),
    navBadgeActive: 'rgba(255, 255, 255, 0.28)',
} as const

export const webMasks = {
    fadeRight: 'linear-gradient(to right, black calc(100% - 40px), transparent)',
    fadeLeft: 'linear-gradient(to right, transparent, black 40px)',
    fadeBoth: 'linear-gradient(to right, transparent, black 40px, black calc(100% - 40px), transparent)',
} as const

function themedSelector(theme: 'dark' | 'system', selectors: string): string {
    const root = `:root[data-theme="${theme}"]`
    return selectors.split(',')
        .map((selector) => (selector === 'html' || selector === ':root' ? root : `${root} ${selector}`))
        .join(',')
}
const darkThemeSelector = (selectors: string) => themedSelector('dark', selectors)
const systemThemeSelector = (selectors: string) => themedSelector('system', selectors)

export const webChrome = {
    themeColor: palette.cream50,
    themeColorDark: night.bgScreen,
    rootBackgroundCss: `html,body,#root{background-color:${palette.cream50};}`
        + `${darkThemeSelector('html,body,#root')}{background-color:${night.bgScreen};}`
        + `@media (prefers-color-scheme: dark){${systemThemeSelector('html,body,#root')}{background-color:${night.bgScreen};}}`,
} as const

export const tints = {
    selectedIndicatorStrong: alpha(palette.white, 0.7),
    selectedIndicatorMuted: alpha(palette.white, 0.5),
    dangerAction: alpha(palette.red500, 0.13),
    dangerFocusRing: alpha(palette.red500, 0.14),
} as const

export const motion = {
    pressedOpacity: 0.76,
} as const

/** react-native-web's default Switch drawing, which the app's switches have always used. */
const switchColors = {
    'switch-track': '#939393',
    'switch-track-on': '#A3D3CF',
    'switch-track-disabled': '#D5D5D5',
    'switch-thumb': '#FAFAFA',
    'switch-thumb-on': '#009688',
    'switch-thumb-disabled': '#BDBDBD',
    'switch-thumb-shadow': '0px 1px 3px rgba(0,0,0,0.5)',
} as const

export const layout = {
    contentMaxWidth: 1280,
    formMaxWidth: 720,
    lineupMaxWidth: 680,
    statLineupMaxWidth: 1120,
    railWidth: 320,
    sidebarWidth: 264,
    pagePadX: { compact: spaceHierarchy.group, regular: spaceHierarchy.gutter },
    pageHeaderHeight: unit(14),
    loadingMinHeight: unit(80),
    shell: {
        topbarHeight: unit(14),
        bottomBarHeight: unit(16),
        tabHeight: halfUnit(27),
        leagueHeight: unit(17),
        crestSize: halfUnit(17),
        statusNoticeBottom: { compact: unit(18), regular: unit(36) },
    },
    auth: { maxWidth: unit(112), markSize: foundation.minTouch, heroMarkSize: unit(24), heroContentWidth: unit(160), heroCopyWidth: unit(140) },
    gameCard: { width: unit(24), compactWidth: unit(22), scoreWidth: unit(6) },
    sheet: { maxWidth: unit(140), headerHeight: unit(13), grabberWidth: unit(9), grabberHeight: unit(1) },
    filter: { fieldMinWidth: halfUnit(71), multiChipMinWidth: unit(14) },
    roster: { tagHeight: halfUnit(11), bidInputWidth: unit(16), actionMinWidth: unit(13) },
    gameLog: { compactMinWidth: unit(90) },
    matchup: { otherEntryWidth: unit(55) },
    lineup: { slotLabelWidth: unit(9), emptyMinHeight: unit(80), emptyCopyMaxWidth: unit(80) },
    tradeReview: { maxWidth: unit(225) },
    deferred: { minHeight: unit(80) },
    inviteSuccess: { maxWidth: unit(105), compactActionsWidth: unit(55) },
    webPush: { rowMinHeight: unit(15), copyMinWidth: unit(45), placeholderWidth: unit(20) },
    feedback: { toastMaxWidth: unit(110), dialogMaxWidth: unit(105), toastAccentWidth: unit(1), dismissIconSize: halfUnit(9) },
    profile: { photoBadgeSize: halfUnit(11), photoBadgeIcon: unit(3) },
    claim: { sideColumnWidth: unit(95), bidInputWidth: unit(16), footerBidInputWidth: unit(14), checkSize: unit(6), checkIcon: unit(4) },
    welcome: { brandMarkSize: unit(14), featureMinHeight: unit(12), featureIconSize: halfUnit(17), featureIconGlyph: halfUnit(9) },
    dynasty: { searchMaxWidth: unit(105), errorMaxWidth: unit(130), footerHeight: halfUnit(27) },
    players: { resultsMinHeight: unit(80), sortDirBasis: unit(35), filterCountSize: unit(5) },
    draft: { pickNumberWidth: unit(7), pickTeamMaxWidth: unit(35), compactBarHeight: halfUnit(27), adminBarCompactWidth: unit(63), compactTitleMinWidth: halfUnit(35), compactTitleMaxWidth: unit(24),
        roomActionWidth: unit(37), chipBasis: halfUnit(39), denseChipBasis: unit(11), timerPresetBasis: unit(50), timerUnitsBasis: unit(45), customTimerWidth: halfUnit(59) },
    league: { statMinWidth: unit(16), rankWidth: unit(5), tradeCountWidth: unit(19), panelMinHeight: unit(80), playoffScoreMinWidth: unit(22), standingsRankWidth: unit(7), standingsColWidth: unit(16), standingsColNarrowWidth: unit(13),
        pickRoundWidth: unit(30), pickRoundCompactWidth: unit(22), pickRowDenseMinHeight: unit(7) },
    auction: {
        bidPanelCompactWidth: halfUnit(159),
        bidInputWidth: unit(21),
        bidInputCompactWidth: halfUnit(35),
        bidButtonMinWidth: unit(28),
        bidButtonCompactMinWidth: unit(24),
        historyRowMinHeight: halfUnit(19),
        orderPillMinWidth: unit(15),
        orderPillMinHeight: halfUnit(13),
    },
    commissioner: { scoreInputWidth: unit(18), segmentMinWidth: unit(19), overrideButtonWidth: unit(23), actionBasis: unit(46), stepValueWidth: unit(5) },
    settings: { rowHeight: unit(12), eventRowHeight: halfUnit(23), toggleHeight: halfUnit(13), switchWidth: unit(16) },
} as const

export const componentTokens = {
    playerRow: {
        compact: { avatarSize: controlSize.avatar.sm, minHeight: table.rowHeightCompact, gap: spacing.md, copyGap: spacing.none, paddingVertical: spacing.xs, paddingHorizontal: spacing.sm },
        standard: { avatarSize: controlSize.avatar.md, minHeight: table.rowHeight, gap: spacing.md, copyGap: spacing.xxs, paddingVertical: spacing.sm, paddingHorizontal: spacing.sm },
        name: textStyles.rowTitle,
        metadata: textStyles.meta,
        metadataGap: spacing.xxs,
        lineupHeight: controlSize.minTouch + spacing.md,
        actionWidth: controlSize.minTouch,
        statCount: 10,
    },
    tradeAnalyzer: { builderWidth: unit(225), teamTabWidth: unit(24), pendingHeight: unit(16) },
    trade: {
        assetRowMinHeight: unit(8),
        assetIconSize: unit(7),
        statusMinHeight: unit(7),
        pickBadgeSize: unit(9),
        actionMinWidth: unit(24),
        assetBlockBasis: unit(50),
        overviewColumnBasis: unit(70),
    },
    matchupRow: {
        rowHeight: unit(14),
        nameLineHeight: unit(9),
        compactNameLineHeight: unit(6),
        gameLineHeight: unit(4),
        slotWidth: unit(13),
        pointsWidth: unit(13),
        statWidth: halfUnit(17),
        wideStatWidth: halfUnit(23),
        nameMinWidth: halfUnit(65),
        standardAvatar: controlSize.avatar.sm,
        minHeight: table.rowHeight,
        paddingVertical: spacing.sm,
        gap: spacing.md,
        compactSlotWidth: controlSize.minTouch,
        compactScoreTargetWidth: controlSize.minTouch,
        compactScoreWidth: unit(6),
        denseScoreWidth: unit(10),
        compactScoreGap: spacing.xs,
        compactScoreHitInset: spacing.lg,
        compactScoreTextInset: spacing.none,
        compactGap: spacing.none,
        compactAvatarGap: spacing.xxs,
        compactGameLogo: halfUnit(7),
        compactGameLineGap: spacing.xxs,
        compactPaddingHorizontal: spacing.md,
    },
    pageHeader: {
        standard: { minHeight: layout.pageHeaderHeight, paddingVertical: spacing.xs, title: textStyles.pageTitle },
        compact: { minHeight: layout.pageHeaderHeight - spacing.md, paddingVertical: spacing.xxs, title: { ...textStyles.pageTitle, fontSize: fontSize.lg, lineHeight: fontSize['2xl'] } },
        tabs: { minHeight: controlSize.minTouch + borderWidth.thin, paddingVertical: spacing.none },
        gap: spacing.md,
        borderWidth: borderWidth.thin,
    },
    listHeader: { minHeight: table.headerHeight, paddingHorizontal: spacing.sm, backgroundColor: colors.bgSubtle, label: textStyles.tableHeader },
    textLink: { minHeight: controlSize.minTouch, lineHeight: fontSize['2xl'] },
    lineupControls: {
        gap: spacing.xs,
        action: { flex: 1, minHeight: controlSize.minTouch, minWidth: controlSize.minTouch, borderRadius: radii.md, borderWidth: borderWidth.thin, borderColor: colors.primaryBorder },
        seasonFlex: 1.4,
        label: { ...textStyles.body, color: colors.primaryDark, fontWeight: fontWeight.semibold, textAlign: 'center' as const },
    },
    daySelector: {
        dotSize: unit(1),
        dotRadius: radii.full,
        dashRadius: borderWidth.thin,
        indicatorOffset: borderWidth.thin,
        standard: { paddingHorizontal: spacing.lg, paddingVertical: spacing.sm, gap: spacing.sm },
        compact: { paddingHorizontal: spacing.none, paddingVertical: spacing.xxs, gap: spacing.xxs },
        target: controlSize.minTouch,
    },
    sectionBand: {
        minHeight: table.headerHeight,
        actionHeight: controlSize.minTouch,
        matchupPaddingHorizontal: spacing.md,
        plain: { marginBottom: spacing.xxs, marginLeft: spacing.xs },
        paddingHorizontal: spacing.lg,
        paddingVertical: spacing.xs,
        gap: spacing.md,
        label: textStyles.sectionLabel,
        tones: {
            default: { backgroundColor: colors.bgSubtle, color: colors.textMuted },
            taxi: { backgroundColor: colors.infoLight, color: colors.info },
            starters: { backgroundColor: colors.primaryLight, color: colors.textMuted },
        },
    },
    badge: {
        standard: { paddingHorizontal: spacing.md, paddingVertical: spacing.xxs, borderRadius: radii.sm },
        status: { paddingHorizontal: spacing.md, paddingVertical: spacing.xxs, borderRadius: radii.full },
        small: { paddingHorizontal: spacing.sm, paddingVertical: spacing.xxs, borderRadius: radii.sm },
        outlined: { paddingHorizontal: spacing.md, paddingVertical: spacing.xs, borderRadius: radii['3xl'], borderWidth: borderWidth.thin, borderColor: colors.borderLight },
        outlinedCompact: { paddingVertical: spacing.xxs },
        scoreLetterSpacing: textStyles.tableHeader.letterSpacing,
        ownership: { minHeight: controlSize.badge.height, paddingHorizontal: spacing.sm, paddingVertical: spacing.none, borderRadius: radii.sm, width: halfUnit(45), maxCompactWidth: unit(24) },
        position: { minHeight: controlSize.badge.height, paddingHorizontal: spacing.xxs, paddingVertical: spacing.none, borderRadius: radii.xs, label: { ...typeScale.micro, fontWeight: fontWeight.extrabold, letterSpacing: tracking.tight } },
        inline: { minHeight: controlSize.badge.height, paddingHorizontal: spacing.xxs, paddingVertical: spacing.none },
        experience: { height: typeScale.row.lineHeight, paddingHorizontal: spacing.xs, borderRadius: radii.xs, justifyContent: 'center' as const },
        experienceLabel: { ...typeScale.micro, fontWeight: fontWeight.bold },
        count: { minWidth: halfUnit(9), minHeight: halfUnit(9), paddingVertical: spacing.none, paddingHorizontal: spacing.xs, borderRadius: radii.full },
        tintOpacity: 0.13,
        label: { ...typeScale.caption, fontWeight: fontWeight.bold },
        countLabel: { ...typeScale.micro, fontWeight: fontWeight.bold },
    },
    statCell: {
        width: table.statColWidth,
        summary: { width: '100%' as const, textAlign: 'center' as const, ...typeScale.title, fontWeight: fontWeight.bold, color: colors.textPrimary, fontVariant: tabularNums },
        text: { ...textStyles.meta, fontWeight: fontWeight.semibold, textAlign: 'right' as const },
        highlight: { color: colors.primaryDark, fontWeight: fontWeight.extrabold },
    },
    segmentedControl: {
        minHeight: controlSize.minTouch,
        minWidth: controlSize.minTouch,
        paddingHorizontal: spacing.lg,
        gap: spacing.sm,
        radius: radii['3xl'],
        underlineWidth: borderWidth.strong,
        pillLabel: { ...typeScale.small, fontWeight: fontWeight.bold, fontFamily: fontFamily.displayMedium, color: colors.textSecondary },
        tabLabel: { ...typeScale.body, fontWeight: fontWeight.semibold, color: colors.textMuted },
    },
    sheet: {
        ...layout.sheet,
        phoneMaxHeight: '88%' as const,
        desktopMaxHeight: '86%' as const,
        phoneRadius: radii['3xl'],
        desktopRadius: radii['2xl'],
        contentPadding: spacing.xl,
        title: textStyles.pageTitle,
    },
} as const

export const srOnly = {
    position: 'absolute' as const,
    width: 1,
    height: 1,
    margin: -1,
    overflow: 'hidden' as const,
    opacity: 0,
}

export const breakpoints = {
    phone: 560,
    compact: 780,
    auth: 860,
    desktop: 1000,
} as const

export const INJURY_COLORS: Record<string, string> = {
    Questionable: palette.amber700,
    Doubtful: palette.maple600,
    Out: palette.red900,
    DTD: palette.red900,
    IR: palette.redDark,
}

export const TX_COLORS: Record<string, string> = {
    fa_add: webColor('tx-add', palette.green500),
    waiver_add: webColor('tx-waiver', palette.purple500),
    trade_in: webColor('tx-trade-in', palette.blue500),
    fa_drop: webColor('tx-drop', palette.red500),
    waiver_drop: webColor('tx-drop', palette.red500),
    trade_out: webColor('tx-trade-out', palette.maple500),
    ir_designate: webColor('tx-ir', palette.amber400),
    ir_return: webColor('tx-ir-return', palette.indigo500),
    draft_won: webColor('tx-add', palette.green500),
}

export const TRADE_STATUS_COLORS: Record<string, { bg: string; text: string }> = {
    pending: { bg: webColor('status-pending-bg', palette.amber300), text: webColor('status-pending-text', palette.maple900) },
    accepted: { bg: webColor('status-good-bg', palette.green100), text: webColor('status-good-text', palette.green900) },
    rejected: { bg: webColor('status-bad-bg', palette.red100), text: webColor('status-bad-text', palette.red900) },
    withdrawn: { bg: webColor('status-neutral-bg', palette.cream200), text: webColor('status-neutral-text', palette.mocha) },
    completed: { bg: webColor('status-good-bg', palette.green100), text: webColor('status-good-text', palette.green900) },
    expired: { bg: webColor('status-neutral-bg', palette.cream200), text: webColor('status-neutral-text', palette.mocha) },
    vetoed: { bg: webColor('status-bad-bg', palette.red100), text: webColor('status-bad-text', palette.red900) },
}

export const positionColors: Record<string, string> = {
    PG: webColor('pos-pg', palette.posCoral),
    SG: webColor('pos-sg', palette.posBurnt),
    SF: webColor('pos-sf', palette.posForest),
    PF: webColor('pos-pf', palette.posTeal),
    C: webColor('pos-c', palette.posPlum),
    G: webColor('pos-g', palette.posAmber),
    F: webColor('pos-f', palette.posSage),
}

export const WEB_THEME_VARS: Record<string, string> = LIGHT_THEME

export const WEB_THEME_VARS_DARK: Record<string, string> = {
    'text-primary': night.textPrimary,
    'text-secondary': night.textSecondary,
    'text-muted': night.textMuted,
    'text-placeholder': night.textPlaceholder,
    'text-disabled': night.textDisabled,
    'text-faint': night.textDisabled,
    'input-placeholder': night.textPlaceholder,
    'on-accent': night.bgScreen,
    'bg-screen': night.bgScreen,
    'bg-card': night.bgCard,
    'bg-muted': night.bgMuted,
    'bg-subtle': night.bgSubtle,
    'bg-input': night.bgInput,
    'separator': night.separator,
    'border': night.border,
    'border-light': night.separator,
    'primary': night.mapleFill,
    'primary-light': night.mapleTint,
    'primary-border': night.mapleBorder,
    'primary-border-soft': night.mapleBorderSoft,
    'primary-dark': night.maple,
    'danger': night.red,
    'danger-light': night.redTint,
    'danger-surface': night.redTintSoft,
    'danger-border': night.redBorder,
    'danger-dark': night.redText,
    'success': night.green,
    'success-light': night.greenTint,
    'success-surface': night.greenTintSoft,
    'success-surface-strong': night.greenTintStrong,
    'success-border': night.greenBorder,
    'success-live': night.greenLive,
    'success-text-strong': night.greenStrong,
    'success-text': night.greenText,
    'success-dark': night.greenText,
    'warning': night.amber,
    'warning-light': night.amberTint,
    'warning-border': night.amberBorder,
    'warning-dark': night.amberText,
    'info': night.purple,
    'info-light': night.purpleTint,
    'info-dark': night.purpleText,
    'accent': night.blue,
    'overlay-mobile-bottom-nav': 'rgba(17, 17, 19, 0.94)',
    'status-pending-bg': night.amberTint,
    'status-pending-text': night.amberText,
    'status-good-bg': night.greenTint,
    'status-good-text': night.greenText,
    'status-bad-bg': night.redTint,
    'status-bad-text': night.redText,
    'status-neutral-bg': night.bgMuted,
    'status-neutral-text': night.textSecondary,
    'tx-add': night.greenLive,
    'tx-waiver': night.purpleText,
    'tx-trade-in': night.blue,
    'tx-drop': night.redText,
    'tx-trade-out': night.maple,
    'tx-ir': night.amberText,
    'tx-ir-return': night.indigo,
    'pos-pg': night.posCoral,
    'pos-sg': night.posBurnt,
    'pos-sf': night.posForest,
    'pos-pf': night.posTeal,
    'pos-c': night.posPlum,
    'pos-g': night.posAmber,
    'pos-f': night.posSage,
}

const kebab = (name: string) => name.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)
const px = (value: number) => `${value}px`

/** Theme-independent scale tokens as `--pancake-*` custom properties, for CSS Modules. */
export function scaleVariables(): Record<string, string> {
    const vars: Record<string, string> = {}
    const add = (prefix: string, values: Record<string, number | string>, unit: (value: number) => string = px) => {
        for (const [name, value] of Object.entries(values)) vars[`${prefix}-${kebab(name)}`] = typeof value === 'number' ? unit(value) : value
    }
    add('space', spacing)
    add('space', spaceHierarchy)
    add('radius', radii)
    add('border', borderWidth)
    add('font-size', fontSize)
    add('line', lineHeight)
    add('tracking', tracking)
    add('weight', fontWeight)
    add('font', fontFamily)
    // react-native-web's `System` font, which Text uses when it sets no family.
    vars['font-system'] = '-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif'
    vars.scrim = scrim
    add('brand', brand)
    add('tint', tints)
    // White in both themes, like colors.textWhite.
    vars['text-white'] = colors.textWhite
    vars['injury-tag-out'] = colors.injuryTagOut
    vars['injury-tag-dtd'] = colors.injuryTagDtd
    vars['primary-hover'] = colors.primaryHover
    vars['pressed-opacity'] = String(motion.pressedOpacity)
    Object.assign(vars, switchColors)
    add('shadow', shadows)
    for (const [name, step] of Object.entries(typeScale)) {
        vars[`type-${kebab(name)}-size`] = px(step.fontSize)
        vars[`type-${kebab(name)}-line`] = px(step.lineHeight)
    }
    vars.touch = px(controlSize.minTouch)
    add('icon', controlSize.icon)
    add('avatar', controlSize.avatar)
    vars['badge-height'] = px(controlSize.badge.height)
    for (const [size, button] of Object.entries(controlSize.button)) add(`button-${size}`, button)
    vars['field-font-size'] = px(controlSize.field.fontSize)
    vars['field-height'] = px(controlSize.field.md)
    const flatten = (prefix: string, values: object) => {
        for (const [name, value] of Object.entries(values)) {
            if (typeof value === 'number') vars[`${prefix}-${kebab(name)}`] = px(value)
            else if (value && typeof value === 'object') flatten(`${prefix}-${kebab(name)}`, value)
        }
    }
    flatten('layout', layout)
    flatten('badge', componentTokens.badge)
    flatten('player-row', componentTokens.playerRow)
    flatten('table', table)
    flatten('section-band', componentTokens.sectionBand)
    flatten('trade-analyzer', componentTokens.tradeAnalyzer)
    flatten('trade', componentTokens.trade)
    flatten('matchup-row', componentTokens.matchupRow)
    flatten('day-selector', componentTokens.daySelector)
    return vars
}

export function themeVariablesCss(): string {
    const declarations = (vars: Record<string, string>) =>
        Object.entries(vars).map(([name, value]) => `--pancake-${name}:${value};`).join('')
    const dark = `${declarations(WEB_THEME_VARS_DARK)}color-scheme:dark;`
    return `:root{${declarations(WEB_THEME_VARS)}${declarations(scaleVariables())}color-scheme:light;}`
        + `${darkThemeSelector(':root')}{${dark}}`
        + `@media (prefers-color-scheme: dark){${systemThemeSelector(':root')}{${dark}}}`
}
