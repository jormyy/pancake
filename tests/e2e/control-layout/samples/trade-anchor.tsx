import { useEffect, useState } from 'react'
import { MemoryRouter } from 'react-router'
import type { DynastyTradeAnalysis, DynastyTradeTeamResult } from '@pancake/core'
import { ChangedOffer } from '@/components/trades/ChangedOffer'
import { ParticipantTradePanel } from '@/components/trades/ParticipantTradePanel'
import { TradeValueCard } from '@/components/trades/TradeValueCard'
import { ScrollArea } from '@/components/ui/ScrollArea'
import { useScrollAnchor } from '@/hooks/use-scroll-anchor'
import { rosterPlayer } from '@/tests/helpers/fixtures'
import fonts from '@/web/fonts.css?inline'
import styles from '@/components/screens/modals/propose-trade.module.css'

const teams: Record<string, string> = { home: 'Bay City', west: 'West Harbor Wolves', east: 'Eastside Falcons' }
const names = ['Jordan Smith', 'Eli Brooks', 'Milo Reed', 'Ari Green', 'Sam Lee', 'Alex Fox', 'Theo Grant', 'Omar Hill']
const roster = names.map((name, index) => {
    const row = rosterPlayer({ id: `slot-${index}` })
    row.players = { ...row.players, id: `player-${index}`, display_name: name }
    return row
})
const team = (memberId: string, valuesReceived: number, valuesSent: number, rosterSlotEffect = 0): DynastyTradeTeamResult => ({
    memberId, valuesReceived, valuesSent, rosterSlotEffect, packageEffect: 0, replacementEffect: 0,
    shortTermPoints: 0, longTermValue: valuesReceived - valuesSent, impact: valuesReceived - valuesSent + rosterSlotEffect,
})
const quote = (...results: DynastyTradeTeamResult[]): DynastyTradeAnalysis => ({
    strategy: 'overall', assets: [], sources: [], confidence: 1, missingInputs: [], assumptions: [], teams: results,
})
// Sending two players to one team costs it a cut. Splitting them between the teams does not.
const quotes = {
    west: quote(team('home', 100, 120), team('west', 120, 50, -27.5), team('east', 50, 100)),
    east: quote(team('home', 100, 120), team('west', 60, 50), team('east', 110, 100)),
}
const plan = { dropPlayerIds: [], irPlayerIds: [], taxiPlayerIds: [] }

/** The proposal editor's own notices, scroller, value card and team panel. New values arrive when the check sends "values", and "offer" changes the offer behind it. */
export default function TradeAnchor() {
    const { scrollRef, leadRef } = useScrollAnchor()
    const [to, setTo] = useState<'west' | 'east'>('west')
    const [valued, setValued] = useState(to)
    const [changed, setChanged] = useState(false)
    useEffect(() => {
        const change = () => setChanged(shown => !shown)
        addEventListener('offer', change)
        return () => removeEventListener('offer', change)
    }, [])
    useEffect(() => {
        const arrive = () => setValued(to)
        addEventListener('values', arrive)
        return () => removeEventListener('values', arrive)
    }, [to])
    return (
        <MemoryRouter>
            <style>{fonts}</style>
            <div style={{ height: '100dvh', display: 'flex', flexDirection: 'column' }}>
                <div className={styles.notices}>{changed ? <ChangedOffer onReopen={() => {}} /> : null}</div>
                <ScrollArea ref={scrollRef} style={{ flex: 1, minHeight: 0 }} contentClassName={styles.scrollContent} data-testid="editor">
                    <div ref={leadRef} className={styles.lead}>
                        <TradeValueCard analysis={quotes[valued]} updating={valued !== to} loading={false} empty={false} myMemberId="home"
                            participantIds={['home', 'west', 'east']} participantName={id => teams[id]}
                            proposal={{ plan, roster, incoming: [] }} />
                    </div>
                    <ParticipantTradePanel
                        participant={{
                            memberId: 'home', destinationIds: ['west', 'east'], defaultDestinationId: 'west', roster, picks: [],
                            selectedPlayerIds: new Set(roster.map(row => row.players.id)), selectedPickIds: new Set(),
                            playerDestinationIds: Object.fromEntries(roster.map((row, index) => [row.players.id, index ? 'west' : to])),
                            pickDestinationIds: {}, faabInputs: {},
                        }}
                        myMemberId="home" participantName={id => teams[id]} faabEnabled={false} avgMap={new Map()} avgStatsMap={new Map()}
                        blockedPlayerIds={new Set()} blockedPickIds={new Set()} onTogglePlayer={() => {}} onTogglePick={() => {}}
                        onPlayerDestinationChange={(_member, _asset, destination) => setTo(destination as 'west' | 'east')}
                        onPickDestinationChange={() => {}} onFaabChange={() => {}}
                    />
                </ScrollArea>
            </div>
        </MemoryRouter>
    )
}
