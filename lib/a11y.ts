export function blockedActionProps(reason: string | null, busy = false) {
    return {
        'aria-description': reason ?? undefined,
        'aria-disabled': busy || reason != null,
    }
}
