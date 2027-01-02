import { memo, useCallback, useState, type CSSProperties, type Ref } from 'react'
import { cx } from '@/lib/cx'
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
    /** The fallback abbreviation's text class. */
    textClassName?: string
    fallback?: boolean | 'space'
    fallbackRef?: Ref<HTMLSpanElement>
}

export const TeamLogo = memo(function TeamLogo({ team, size, textClassName, fallback = true, fallbackRef }: TeamLogoProps) {
    const uri = teamLogoUrl(team)
    const [status, setStatus] = useState<'pending' | 'loaded' | 'failed'>('pending')
    const handleError = useCallback(() => setStatus('failed'), [])
    if (fallback === 'space') {
        if (!uri) return null
        if (status === 'failed') return <span aria-hidden className={styles.logo} style={logoStyle(size)} />
    } else if (!uri || status === 'failed') {
        return fallback ? <span ref={fallbackRef} className={cx(styles.fallback, textClassName)}>{team}</span> : null
    }
    // An unreachable image can paint its broken icon before the error event removes it.
    const pending = fallback === 'space' && status === 'pending'
    return <img src={uri} alt={team} className={styles.logo} style={pending ? { ...logoStyle(size), visibility: 'hidden' } : logoStyle(size)}
        draggable={false} data-testid="team-logo" onError={handleError} onLoad={pending ? () => setStatus('loaded') : undefined} />
})
