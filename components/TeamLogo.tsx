import { memo, useCallback, useState, type CSSProperties } from 'react'
import { domStyle } from '@/lib/dom-style'
import styles from './TeamLogo.module.css'

const ESPN_CODES: Record<string, string> = {
    ATL: 'atl', BOS: 'bos', BKN: 'bkn', CHA: 'cha', CHI: 'chi', CLE: 'cle', DAL: 'dal', DEN: 'den', DET: 'det', GSW: 'gs',
    HOU: 'hou', IND: 'ind', LAC: 'lac', LAL: 'lal', MEM: 'mem', MIA: 'mia', MIL: 'mil', MIN: 'min', NOP: 'no', NYK: 'ny',
    OKC: 'okc', ORL: 'orl', PHI: 'phi', PHX: 'phx', POR: 'por', SAC: 'sac', SAS: 'sa', TOR: 'tor', UTA: 'utah', WAS: 'wsh',
}

const URL_CACHE: Record<string, string> = {}
for (const [team, code] of Object.entries(ESPN_CODES)) {
    URL_CACHE[team] = `https://a.espncdn.com/combiner/i?img=/i/teamlogos/nba/500/${code}.png&w=64&h=64`
}

const LOGO_STYLE_CACHE = new Map<number, CSSProperties>()
function logoStyle(size: number): CSSProperties {
    let style = LOGO_STYLE_CACHE.get(size)
    if (!style) {
        style = { width: size, height: size }
        LOGO_STYLE_CACHE.set(size, style)
    }
    return style
}

export function teamLogoUrl(team: string | null | undefined): string | null {
    if (!team) return null
    const direct = URL_CACHE[team]
    if (direct) return direct
    return URL_CACHE[team.trim().toUpperCase()] ?? null
}

type TeamLogoProps = {
    team: string
    size: number
    /** A React Native text style for the fallback, from a caller that has not converted yet. */
    textStyle?: Parameters<typeof domStyle>[0]
    fallback?: boolean
}

export const TeamLogo = memo(function TeamLogo({ team, size, textStyle, fallback = true }: TeamLogoProps) {
    const uri = teamLogoUrl(team)
    const [failed, setFailed] = useState(false)
    const handleError = useCallback(() => setFailed(true), [])
    if (!uri || failed) return fallback ? <span className={styles.fallback} style={domStyle(textStyle)}>{team}</span> : null
    return <img src={uri} alt={team} className={styles.logo} style={logoStyle(size)} draggable={false} data-testid="team-logo" onError={handleError} />
})
