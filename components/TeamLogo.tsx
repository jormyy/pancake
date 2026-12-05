import { memo, useCallback, useState } from 'react'
import { Image, Text, type ImageStyle, type StyleProp, type TextStyle } from 'react-native'

const ESPN_CODES: Record<string, string> = {
    ATL: 'atl', BOS: 'bos', BKN: 'bkn', CHA: 'cha', CHI: 'chi', CLE: 'cle', DAL: 'dal', DEN: 'den', DET: 'det', GSW: 'gs',
    HOU: 'hou', IND: 'ind', LAC: 'lac', LAL: 'lal', MEM: 'mem', MIA: 'mia', MIL: 'mil', MIN: 'min', NOP: 'no', NYK: 'ny',
    OKC: 'okc', ORL: 'orl', PHI: 'phi', PHX: 'phx', POR: 'por', SAC: 'sac', SAS: 'sa', TOR: 'tor', UTA: 'utah', WAS: 'wsh',
}

const URL_CACHE: Record<string, string> = {}
const SOURCE_CACHE: Record<string, { uri: string }> = {}
for (const [team, code] of Object.entries(ESPN_CODES)) {
    const uri = `https://a.espncdn.com/combiner/i?img=/i/teamlogos/nba/500/${code}.png&w=64&h=64`
    URL_CACHE[team] = uri
    SOURCE_CACHE[team] = { uri }
}

const LOGO_STYLE_CACHE = new Map<number, ImageStyle>()
function logoStyle(size: number): ImageStyle {
    let style = LOGO_STYLE_CACHE.get(size)
    if (!style) {
        style = { width: size, height: size, flexShrink: 0 }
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

export const TeamLogo = memo(function TeamLogo({ team, size, textStyle, fallback = true }: { team: string; size: number; textStyle?: StyleProp<TextStyle>; fallback?: boolean }) {
    const key = SOURCE_CACHE[team] ? team : team.trim().toUpperCase()
    const source = SOURCE_CACHE[key]
    const [failed, setFailed] = useState(false)
    const handleError = useCallback(() => setFailed(true), [])
    if (!source || failed) return fallback ? <Text style={textStyle} numberOfLines={1}>{team}</Text> : null
    return <Image source={source} style={logoStyle(size)} resizeMode="contain"
        accessibilityRole="image" accessibilityLabel={team} testID="team-logo" onError={handleError} />
})
