export function blockedActionProps(reason: string | null, busy = false) {
    return {
        accessibilityHint: reason ?? undefined,
        accessibilityState: { disabled: busy || reason != null },
    }
}
