import { colors, positionColors } from './tokens'

export function slotColor(slotType: string): string {
    if (slotType === 'IR') return colors.danger
    return positionColors[slotType] ?? colors.textMuted
}
