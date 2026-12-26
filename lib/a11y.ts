export function blockedActionProps(reason: string | null, busy = false) {
    return {
        'aria-description': reason ?? undefined,
        accessibilityState: { disabled: busy || reason != null },
    }
}
