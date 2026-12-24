/** Route documents prerendered at build time: the pathname each renders and its file under dist/. */
export const STATIC_DOCUMENTS = [
    '/', '/players', '/dynasty', '/roster', '/trades', '/league', '/profile', '/draft',
    '/sign-in', '/sign-up',
    '/bracket', '/change-password', '/claim-player', '/commissioner-settings', '/create-league', '/draft-room',
    '/join-league', '/lineup', '/matchup', '/notification-settings', '/propose-trade', '/rookie-draft-room',
    '/team-roster', '/timeline', '/player/[id]', '/+not-found',
].map(pathname => ({ pathname, file: pathname === '/' ? 'index.html' : `${pathname.slice(1)}.html` }))
