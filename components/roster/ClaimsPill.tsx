import { useRouter } from '@/lib/navigation'
import { Button } from '@/components/ui/Button'
import { controlSize, radii } from '@/constants/tokens'

export function ClaimsPill({ count }: { count: number | undefined }) {
    const { push } = useRouter()
    if (count === undefined) {
        return (
            <Button title="Waivers" size="inline" variant="outline" style={styles.pill} disabled />
        )
    }
    return (
        <Button
            title={`${count} ${count === 1 ? 'Waiver' : 'Waivers'}`}
            size="inline"
            variant="outline"
            style={styles.pill}
            aria-label={`${count} pending claims, open ${count > 0 ? 'Waivers' : 'Players'}`}
            onClick={() =>
                push(count > 0 ? '/players?section=waivers' : '/players?section=players')
            }
        />
    )
}

const styles = {
    pill: {
        minWidth: controlSize.minTouch,
        minHeight: controlSize.minTouch,
        borderRadius: radii.full,
    },
}
