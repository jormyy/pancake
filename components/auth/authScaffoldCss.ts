import { breakpoints, spacing } from '@/constants/tokens'

type AuthPart = 'hero' | 'shell' | 'scroll' | 'card' | 'mobile-brand'

/** The data attribute AUTH_SCAFFOLD_CSS targets, so the prerendered page lays out before scripts run. */
export function authWebAttributes(part: AuthPart): Record<`data-auth-${AuthPart}`, ''> {
    return { [`data-auth-${part}`]: '' } as Record<`data-auth-${AuthPart}`, ''>
}

export const AUTH_SCAFFOLD_CSS = `
html [data-auth-hero] { display: none; }
html [data-auth-scroll] > div {
    justify-content: flex-start;
    padding: calc(env(safe-area-inset-top, ${spacing.none}px) + ${spacing.lg}px) ${spacing.lg}px calc(env(safe-area-inset-bottom, ${spacing.none}px) + ${spacing.lg}px);
}
html [data-auth-card] { padding: ${spacing.xl}px; }
@media (min-width: ${breakpoints.phone}px) {
    html [data-auth-scroll] > div {
        justify-content: center;
        padding: ${spacing['3xl']}px ${spacing['2xl']}px;
    }
    html [data-auth-card] { padding: ${spacing['3xl']}px; }
}
@media (min-width: ${breakpoints.auth}px) {
    html [data-auth-shell] { flex-direction: row; }
    html [data-auth-hero] { display: flex; }
    html [data-auth-mobile-brand] { display: none; }
    html [data-auth-scroll] > div { padding: ${spacing['4xl']}px; }
}
`
