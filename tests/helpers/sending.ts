import type { Write } from '@/lib/sending'

/** Sends at once, for tests of what comes before and after the one write. */
export const sendNow: Write = async act => act()
