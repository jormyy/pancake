import { useLayoutEffect, useState } from 'react'
import { MemoryRouter } from 'react-router'
import { SettingsPanel } from '@/components/league/SettingsPanel'
import { Page, PageHeader } from '@/components/ui'
import { ScreenStatusProvider } from '@/components/ui/ScreenStatusOverlay'
import { authStorageKey } from '@/lib/auth-session'
import { clearScreenViews } from '@/lib/cache/screen-cache'
import { setSessionOwner } from '@/lib/session-cache-registry'
import type { LeagueInfo } from '@/types/app'
import fonts from '@/web/fonts.css?inline'
import { setControlLayoutLeague } from '../settings'

type Scenario = 'one' | 'none-active' | 'none-setup' | 'several' | 'error'
type Reply = { ok: boolean; body: unknown }

const ACCOUNT = 'account'
const MEMBER = 'member-1'
const LEAGUE_ID = 'league-1'
const SEASON = 'season-1'
const TODAY = '2026-11-01'
const WAIVER_ORDER = Array.from({ length: 4 }, (_, index) => ({
    memberId: index === 0 ? MEMBER : `member-${index + 1}`,
    teamName: `Team ${index + 1}`,
    displayName: `Manager ${index + 1}`,
    priority: index + 1,
}))

function base64url(value: unknown) {
    return btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function seedSession() {
    const iat = Math.floor(Date.now() / 1000) - 60
    const exp = iat + 7200
    const token = [
        base64url({ typ: 'JWT', alg: 'HS256' }),
        base64url({ iss: 'http://127.0.0.1:54321/auth/v1', sub: ACCOUNT, aud: 'authenticated', role: 'authenticated', iat, exp }),
        'sig',
    ].join('.')
    window.localStorage.setItem(authStorageKey('http://127.0.0.1:54321'), JSON.stringify({
        access_token: token,
        refresh_token: 'fixture-refresh',
        token_type: 'bearer',
        expires_at: exp,
        user: { id: ACCOUNT, aud: 'authenticated' },
    }))
    setSessionOwner(ACCOUNT)
}

function leagueFor(scenario: Scenario, limitOverride?: number | null): LeagueInfo {
    const base = {
        id: LEAGUE_ID,
        name: 'Fixture League',
        status: 'active' as LeagueInfo['status'],
        timezone: 'America/Los_Angeles',
        trade_deadline: null as string | null,
        weekly_add_limit: 7 as number | null,
        waiver_mode: 'faab' as const,
        invite_code: 'PANCAKE2027',
        deleted_at: null,
    } as LeagueInfo
    let result = base
    if (scenario === 'none-active') result = { ...base, weekly_add_limit: null, trade_deadline: null }
    else if (scenario === 'none-setup') result = { ...base, status: 'setup', weekly_add_limit: null, trade_deadline: null }
    else if (scenario === 'several') result = { ...base, weekly_add_limit: 5, trade_deadline: '2026-12-10' }
    return limitOverride !== undefined ? { ...result, weekly_add_limit: limitOverride } : result
}

function rosterPayload(scenario: Scenario, league: LeagueInfo, stale = false) {
    const claims = scenario === 'one'
        ? [{ status: 'pending', processDate: '2026-11-02' }]
        : scenario === 'several'
            ? [{ status: 'pending', processDate: '2026-11-03' }, { status: 'pending', processDate: '2026-11-04' }]
            : []
    return {
        context: {
            leagueId: league.id, memberId: MEMBER, seasonId: SEASON, seasonYear: 2027, weekNumber: 4,
            today: TODAY, version: 1, stale,
            league, member: { user_id: ACCOUNT }, season: { id: SEASON, is_current: true },
        },
        waiverPriority: 2,
        claims,
        transactionState: {
            leagueSeasonId: SEASON,
            waiverMode: league.waiver_mode,
            faabBalance: scenario === 'several' ? 85 : 100,
            weeklyAddLimit: league.weekly_add_limit,
            weeklyAddCount: scenario === 'several' ? 3 : 0,
            addLimitResetsAt: '2026-11-09T05:00:00Z',
            seasonAddCount: 0,
            weekStartDate: '2026-11-02',
            weekEndDate: '2026-11-08',
        },
    }
}

type Bridge = {
    open: (scenario: Scenario, clear?: boolean) => void
    saveWeeklyAddLimit: (limit: number, remount?: boolean) => void
    release: (override?: { fail?: boolean; scenario?: Scenario; stale?: boolean; limit?: number | null }) => void
    remount: () => void
    pendingCount: () => number
    actions: () => string[]
    clearActions: () => void
}

declare global {
    interface Window {
        __settingsDeadlines?: Bridge
    }
}

const pending: ((reply: Reply) => void)[] = []
let currentScenario: Scenario = 'one'
let currentLimit: number | null | undefined
let recorded: string[] = []

function installFetchStub() {
    const previous = window.fetch
    window.fetch = (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
        if (url.includes('/rest/v1/rpc/view_roster')) {
            return new Promise<Response>(resolve => {
                pending.push(reply => resolve(new Response(JSON.stringify(reply.body), {
                    status: reply.ok ? 200 : 500,
                    headers: { 'Content-Type': 'application/json' },
                })))
            })
        }
        return previous(input, init)
    }
    return () => { window.fetch = previous }
}

function applyLeague(scenario: Scenario, limitOverride?: number | null) {
    currentScenario = scenario
    currentLimit = limitOverride
    const league = leagueFor(scenario, limitOverride)
    setControlLayoutLeague({
        user: { id: ACCOUNT },
        current: { id: MEMBER, leagues: league },
        currentLeague: league,
        membershipValidated: true,
        membershipError: null,
        refresh: async () => {},
    })
    return league
}

export default function SettingsDeadlines() {
    const [league, setLeague] = useState<LeagueInfo>(() => {
        seedSession()
        return applyLeague('one')
    })
    const [mountKey, setMountKey] = useState(0)

    useLayoutEffect(() => {
        const restoreFetch = installFetchStub()
        window.__settingsDeadlines = {
            open(scenario, clear = true) {
                pending.length = 0
                if (clear) clearScreenViews()
                const next = applyLeague(scenario)
                setLeague(next)
                setMountKey(value => value + 1)
            },
            saveWeeklyAddLimit(limit, remount = false) {
                pending.length = 0
                const next = applyLeague(currentScenario, limit)
                setLeague(next)
                if (remount) setMountKey(value => value + 1)
            },
            release(override) {
                const scenario = override?.scenario ?? currentScenario
                const fail = override?.fail ?? scenario === 'error'
                const limit = override?.limit !== undefined ? override.limit : currentLimit
                const targetLeague = leagueFor(scenario, limit)
                const body = fail ? { message: 'Could not load' } : rosterPayload(scenario, targetLeague, override?.stale ?? false)
                for (const resolve of pending.splice(0)) resolve({ ok: !fail, body })
            },
            remount() {
                pending.length = 0
                setMountKey(value => value + 1)
            },
            pendingCount: () => pending.length,
            actions: () => [...recorded],
            clearActions: () => { recorded = [] },
        }
        return () => {
            delete window.__settingsDeadlines
            setControlLayoutLeague(null)
            restoreFetch()
        }
    }, [])

    const settings = {
        context: {
            leagueId: league.id, memberId: MEMBER, seasonId: SEASON, seasonYear: 2027, weekNumber: 4,
            today: TODAY, version: 1, stale: false,
        },
        activeDraft: null,
    }

    return (
        <MemoryRouter initialEntries={['/league?tab=settings']}>
            <style>{fonts + 'html,body,#root{height:100%}#root{display:flex;flex-direction:column}'}</style>
            <ScreenStatusProvider>
                <Page title="League">
                    <PageHeader title="Settings" showTitle onBack={() => recorded.push('back')} backLabel="League sections" />
                    <div
                        style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}
                        onClickCapture={event => {
                            const link = (event.target as HTMLElement | null)?.closest('a')
                            if (link) {
                                event.preventDefault()
                                recorded.push(`link:${link.getAttribute('href')}`)
                            }
                        }}
                    >
                        <SettingsPanel
                            key={mountKey}
                            settings={settings}
                            inviteCode={league.invite_code}
                            isCommissioner
                            waiverOrder={WAIVER_ORDER}
                            myMemberId={MEMBER}
                            onShareInviteCode={() => recorded.push('share')}
                            onOpenBracket={() => recorded.push('bracket')}
                            onOpenCommissionerSettings={() => recorded.push('commissioner')}
                        />
                    </div>
                </Page>
            </ScreenStatusProvider>
        </MemoryRouter>
    )
}
