import { useEffect, useState } from 'react'
import { useLocalSearchParams } from '@/lib/navigation'
import { TeamTimelineScreen } from '@/components/timeline/TeamTimelineScreen'
import { useLeagueContext } from '@/contexts/league-context'
import { useBrowserReadActivity } from '@/hooks/use-browser-read-activity'
import { useScope } from '@/hooks/use-scope'
import { getLeagueMembers } from '@/lib/league'
import type { TimelineFilter } from '@/lib/timeline'

export default function TimelineScreen() {
    const { memberId, entityId, filter } = useLocalSearchParams<{ memberId?: string; entityId?: string; filter?: string }>()
    const { current, currentLeague, membershipValidated, membershipError, online } = useLeagueContext()
    const activity = useBrowserReadActivity()
    const selectedFilter: TimelineFilter = filter === 'claims' || filter === 'trades' || filter === 'lineups' || filter === 'scores' ? filter : 'all'
    const reading = online && activity.active
    const enabled = membershipValidated && !membershipError && Boolean(current)
    const leagueId = currentLeague?.id ?? null
    const own = !memberId || memberId === current?.id
    const named = useScope(leagueId, memberId)
    const [other, setOther] = useState<{ scope: typeof named; name: string | null }>()
    useEffect(() => {
        if (own || !leagueId || !enabled || !reading) return
        const ticket = named.latest()
        // The name is only a label. The activity has its own error and Retry, so a failed read keeps the neutral one.
        void getLeagueMembers(leagueId).then(members => ticket.commit(() => setOther({
            scope: named, name: members.find(member => member.id === memberId)?.team_name ?? null,
        }))).catch(() => {})
    }, [own, leagueId, memberId, enabled, reading, named])
    return <TeamTimelineScreen timezone={currentLeague?.timezone} leagueId={leagueId} memberId={memberId ?? current?.id ?? null}
        entityId={entityId} filter={selectedFilter} showTitle={false} online={reading}
        own={own} teamName={(own ? current?.team_name : other?.scope === named ? other.name : null) ?? undefined}
        enabled={enabled} />
}
