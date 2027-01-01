export function activeRosterOverflow(activeCount: number, rosterSize: number | null): number {
    if (rosterSize == null) return 0
    return Math.max(0, activeCount - Math.max(0, rosterSize))
}
