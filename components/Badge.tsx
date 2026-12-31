import { INJURY_COLORS, colors } from '@/constants/tokens'
import { Badge } from '@/components/ui/Badge'
import { injuryTagKind } from '@/components/InjuryTag'

export { Badge } from '@/components/ui/Badge'

export function InjuryBadge({ status, abbreviated = false }: { status: string | null | undefined; abbreviated?: boolean }) {
    if (!status || injuryTagKind(status)) return null
    const value = status.trim().toLowerCase()
    const label = value === 'ir' ? 'IR' : status
    const ariaLabel = label === 'IR' ? 'Injured reserve' : status
    const text = abbreviated && label.length > 2 ? label.charAt(0).toUpperCase() : label
    return <Badge size="compact" label={text} aria-label={ariaLabel} color={INJURY_COLORS[label] ?? colors.textMuted} variant="solid" />
}
