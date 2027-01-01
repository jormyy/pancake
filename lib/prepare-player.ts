let preparer: ((playerId: string) => void) | undefined

/** The signed-in app says how it prepares a player's page. Returns the removal. */
export function onPreparePlayer(prepare: (playerId: string) => void) {
    preparer = prepare
    return () => { if (preparer === prepare) preparer = undefined }
}

/** Call when a control that opens a player's page is pressed: the page's code and first read start before the click arrives. */
export function preparePlayer(playerId: string) {
    preparer?.(playerId)
}
