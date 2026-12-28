import type { ComponentType } from 'react'
import { Outlet, type RouteObject } from 'react-router'
import { RouteBoundary, type ErrorBoundaryProps } from '@/lib/navigation'

import * as RootLayout from '@/app/_layout'
import * as TabsLayout from '@/app/(tabs)/_layout'
import * as Home from '@/app/(tabs)/index'
import * as Players from '@/app/(tabs)/players'
import * as Dynasty from '@/app/(tabs)/dynasty'
import * as Roster from '@/app/(tabs)/roster'
import * as Trades from '@/app/(tabs)/trades'
import * as League from '@/app/(tabs)/league'
import * as Profile from '@/app/(tabs)/profile'
import * as Draft from '@/app/(tabs)/draft'
import * as SignIn from '@/app/(auth)/sign-in'
import * as SignUp from '@/app/(auth)/sign-up'
import * as ModalsLayout from '@/app/(modals)/_layout'
import * as Bracket from '@/app/(modals)/bracket'
import * as ChangePassword from '@/app/(modals)/change-password'
import * as ClaimPlayer from '@/app/(modals)/claim-player'
import * as CommissionerSettings from '@/app/(modals)/commissioner-settings'
import * as CreateLeague from '@/app/(modals)/create-league'
import * as DraftRoom from '@/app/(modals)/draft-room'
import * as JoinLeague from '@/app/(modals)/join-league'
import * as Lineup from '@/app/(modals)/lineup'
import * as Matchup from '@/app/(modals)/matchup'
import * as NotificationSettings from '@/app/(modals)/notification-settings'
import * as ProposeTrade from '@/app/(modals)/propose-trade'
import * as RookieDraftRoom from '@/app/(modals)/rookie-draft-room'
import * as TeamRoster from '@/app/(modals)/team-roster'
import * as Timeline from '@/app/(modals)/timeline'
import * as PlayerDetail from '@/app/player/[id]'
import * as NotFound from '@/app/+not-found'

type RouteModule = { default?: ComponentType; ErrorBoundary?: ComponentType<ErrorBoundaryProps> }

function element({ default: Screen = Outlet, ErrorBoundary }: RouteModule, layout = false) {
    if (!ErrorBoundary) return <Screen />
    return <RouteBoundary layout={layout} fallback={props => <ErrorBoundary {...props} />}><Screen /></RouteBoundary>
}

const page = (path: string, module: RouteModule): RouteObject => ({ path, element: element(module) })

/** Mirrors the former Expo Router file tree; route groups do not appear in URLs. */
export const routes: RouteObject[] = [{
    element: element(RootLayout, true),
    children: [
        {
            element: element(TabsLayout, true),
            children: [
                { index: true, element: element(Home) },
                page('players', Players),
                page('dynasty', Dynasty),
                page('roster', Roster),
                page('trades', Trades),
                page('league', League),
                page('profile', Profile),
                page('draft', Draft),
            ],
        },
        {
            children: [
                page('sign-in', SignIn),
                page('sign-up', SignUp),
            ],
        },
        {
            element: element(ModalsLayout),
            children: [
                page('bracket', Bracket),
                page('change-password', ChangePassword),
                page('claim-player', ClaimPlayer),
                page('commissioner-settings', CommissionerSettings),
                page('create-league', CreateLeague),
                page('draft-room', DraftRoom),
                page('join-league', JoinLeague),
                page('lineup', Lineup),
                page('matchup', Matchup),
                page('notification-settings', NotificationSettings),
                page('propose-trade', ProposeTrade),
                page('rookie-draft-room', RookieDraftRoom),
                page('team-roster', TeamRoster),
                page('timeline', Timeline),
            ],
        },
        page('player/:id', PlayerDetail),
        page('*', NotFound),
    ],
}]
