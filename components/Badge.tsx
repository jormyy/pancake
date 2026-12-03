import { INJURY_COLORS, colors } from '@/constants/tokens'
import { Badge } from '@/components/ui/Badge'
import { injuryTagKind } from '@/components/InjuryTag'

export { Badge } from '@/components/ui/Badge'

export function InjuryBadge({ status }: { status: string | null | undefined }) {
    if (!status || injuryTagKind(status)) return null
    const value = status.trim().toLowerCase()
    const label = value === 'ir' ? 'IR' : status
    const accessibilityLabel = label === 'IR' ? 'Injured reserve' : status
    const colorKey = label
    return <Badge size="compact" label={label} accessibilityLabel={accessibilityLabel} color={INJURY_COLORS[colorKey] ?? colors.textMuted} variant="solid" />
}
