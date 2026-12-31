import { endOfLeagueDayUTC } from '@/lib/timezone'

// The server includes the entire deadline date in New York, regardless of league timezone.
export function tradeCutoffAt(deadline: string): number {
    return Date.parse(endOfLeagueDayUTC(deadline, 'America/New_York')) + 1
}
