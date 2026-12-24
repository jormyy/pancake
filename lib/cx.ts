/** Joins class names, skipping falsy entries: cx(styles.row, active && styles.active). */
export function cx(...names: (string | false | null | undefined)[]): string {
    return names.filter(Boolean).join(' ')
}
