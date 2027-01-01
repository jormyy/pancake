import { AssetSelectionRow } from '@/components/roster/LockedAssetNotice'
import { useWebViewport } from '@/hooks/use-web-viewport'
import { assetLockReason, readAssetLocks } from '@/lib/locked-assets'
import { cachedScreenView, readScreenView, subscribeScreenView, type ScreenScope } from '@/lib/cache/screen-cache'
import { screenScope } from '@/lib/cache/screen-scope'
import type { ClaimEditorView } from '@/lib/cache/view-types'
import { clearEditorDraft, readEditorDraft, saveEditorDraft } from '@/lib/editor-draft'
import { groupRosterOptions, rosterSlotLabel } from '@/lib/player-roster-options'
import { isClaimDraft } from '@/lib/claim-draft'

import { holdPwaUpdate } from '@/lib/pwa-update-guard'
import { PlayerRowContent } from '@/components/player/PlayerRowContent'
import { useRosterLegality } from '@/hooks/use-roster-legality'
import { readPersistentCache, writePersistentCache } from '@/lib/persistent-cache'
import { getLeagueMembers } from '@/lib/league'
import { useDraftActivity as useModalActivity } from '@/components/league/draft-room/useDraftActivity'
import { ScreenFrame } from '@/components/ui/ScreenFrame'
import MaterialIcons from '@/components/ui/MaterialIcons'
import { useLocalSearchParams } from '@/lib/navigation'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { IRResolutionModal } from '@/components/IRResolutionModal'
import { useLeagueContext } from '@/contexts/league-context'
import { useOnlineStatus } from '@/hooks/use-online-status'
import { useAuth } from '@/hooks/use-auth'
import { RosterPlayer } from '@/lib/roster'
import { getPlayer } from '@/lib/players'
import { claimProcessDateLabel, claimProcessTimeLabel, submitWaiverClaim, editWaiverClaim, scheduledClaimLabel } from '@/lib/waivers'
import { type MemberTransactionState } from '@/lib/league'

import { addLimitSummary, claimRosterProblems, pickupDestinations, reportPickupError } from '@/lib/pickup'
import { blockedActionProps } from '@/lib/a11y'
import { useAddLimitGate } from '@/hooks/use-add-limit-gate'
import { useRosterHoldCheck } from '@/hooks/use-roster-hold-check'
import { useScope } from '@/hooks/use-scope'
import { RosterHoldWarning } from '@/components/roster/RosterHoldWarning'
import { breakpoints, colors, layout, spacing } from '@/constants/tokens'
import { ClaimWeek } from './ClaimWeek'
import { serverClockKnown, serverClockOffset } from '@/lib/server-clock'
import { cx } from '@/lib/cx'
import { ScrollArea } from '@/components/ui/ScrollArea'
import { TextField } from '@/components/ui/TextField'
import styles from './claim-player.module.css'
import { LoadingState, PageHeader, usePageMetrics } from '@/components/ui'
import { SwitchRow } from '@/components/ui/SwitchRow'
import { Card } from '@/components/ui/Card'
import { SectionBand } from '@/components/ui/SectionBand'
import { showAlert, showSuccess } from '@/lib/alert'
import { partitionRoster, rosterLimits, rosterLocation, sameRosterLimits, staleRosterLimitsNotice } from '@/lib/roster-capacity'

import { EmptyState } from '@/components/EmptyState'
import { useGoBack } from '@/components/ui/useGoBack'

const CLAIM_REFRESH_ERROR = 'Could not refresh the waiver claim. Try again.'
const CLAIM_CARD = { gap: spacing.lg }
const DROP_GROUP = { overflow: 'hidden' } as const
const FILL = { flex: 1 }

type ClaimSnapshot = { taxiExitIds?: string[]; player: Awaited<ReturnType<typeof getPlayer>>; roster: RosterPlayer[]; priority: number | null; clearsAt: string | null; transactionState: MemberTransactionState | null }

function cleanSavedClaim(scope: ScreenScope): ClaimEditorView | undefined {
    const saved = cachedScreenView<ClaimEditorView>(scope)
    return saved && !saved.dirty ? saved.value : undefined
}

export default function ClaimPlayerScreen() {
    const recoveryReady = useRef(false)
    useEffect(() => holdPwaUpdate('claim editor', () => recoveryReady.current), [])
    const { playerId, claimId, dropPlayerId, destination } = useLocalSearchParams<{ playerId: string; claimId?: string; dropPlayerId?: string; destination?: string }>()
    const { current, currentLeague } = useLeagueContext()
    const { user } = useAuth()
    const online = useOnlineStatus()
    const goBack = useGoBack('/players')

    const limits = useMemo(() => rosterLimits(currentLeague), [currentLeague])
    const limitsRef = useRef(limits)
    limitsRef.current = limits
    const rosterSize = limits?.rosterSize
    const leagueId = currentLeague?.id
    const memberId = current?.id
    const userId = user?.id
    const ownerKey = JSON.stringify([userId, memberId, leagueId, playerId, claimId, ...(dropPlayerId ? [dropPlayerId, destination] : [])])
    const cacheKey = `pancake:claim-player:v1:${ownerKey}`
    const [draftOwner, setDraftOwner] = useState<{ key: string; scope: string; seasonId: string } | null>(null)
    const weekReturn = useRef<HTMLDivElement>(null)
    const draftOwnerRef = useRef(draftOwner)
    draftOwnerRef.current = draftOwner
    const initializedForm = useRef<string | null>(null)
    const submittedForm = useRef<string | null>(null)
    if (draftOwner?.key !== ownerKey) recoveryReady.current = false
    useEffect(() => () => {
        if (draftOwnerRef.current) clearEditorDraft('claim', draftOwnerRef.current.scope)
    }, [])
    const [initialCache] = useState<ClaimSnapshot | null>(() => (userId && memberId && leagueId && playerId
        ? cleanSavedClaim(screenScope('claim-editor', leagueId, memberId, { playerId, claimId }, userId)) : undefined) ?? readPersistentCache<ClaimSnapshot>(cacheKey))
    const [loadError, setLoadError] = useState<string | null>(null)
    const [player, setPlayer] = useState<ClaimSnapshot['player'] | null>(initialCache?.player ?? null)
    const [myRoster, setMyRoster] = useState<RosterPlayer[]>(initialCache?.roster ?? [])
    const [priority, setPriority] = useState<number | null>(initialCache?.priority ?? null)
    const [clearsAt, setClearsAt] = useState<string | null>(initialCache?.clearsAt ?? null)
    const [transactionState, setTransactionState] = useState<MemberTransactionState | null>(initialCache?.transactionState ?? null)
    const [taxiExitIds, setTaxiExitIds] = useState(new Set(initialCache?.taxiExitIds ?? []))
    const [taxiChoice, setTaxiChoice] = useState<{ owner: string; value: boolean } | null>(null)
    const [irChoice, setIRChoice] = useState<{ owner: string; value: boolean } | null>(null)
    const [bidInput, setBidInput] = useState('0')
    const [savedProcessDate, setSavedProcessDate] = useState<string | null>(null)
    const [loading, setLoading] = useState(!initialCache)
    const [openedOnSaved, setOpenedOnSaved] = useState(false)
    const [confirmedOwner, setConfirmedOwner] = useState<string | null>(null)
    const confirmed = confirmedOwner === ownerKey
    const [selectedDrop, setSelectedDrop] = useState<RosterPlayer | null>(null)
    const bodyScrollRef = useRef<HTMLDivElement>(null)
    const dropSectionRef = useRef<HTMLDivElement>(null)
    const firstDropIdRef = useRef<string | null>(null)
    useEffect(() => {
        if (draftOwner?.key !== ownerKey || !confirmed || submittedForm.current === ownerKey) return
        recoveryReady.current = saveEditorDraft('claim', draftOwner.scope, {
            bid: bidInput, dropPlayerId: selectedDrop?.players.id ?? null,
            toIr: irChoice?.owner === ownerKey ? irChoice.value : null,
            toTaxi: taxiChoice?.owner === ownerKey ? taxiChoice.value : null,
        })
    }, [draftOwner, ownerKey, confirmed, bidInput, selectedDrop, irChoice, taxiChoice])
    const [submittingOwner, setSubmittingOwner] = useState<{ key: string } | null>(null)
    const submittingRef = useRef<{ key: string } | null>(null)
    const { viewportWidth, viewportHeight } = useWebViewport()
    const isCompactLandscape = viewportWidth > viewportHeight && viewportHeight < 520
    const { padX, usableWidth } = usePageMetrics()

    const { canRead, capture, isCurrent, canAct, markReady, blockActions, epoch } = useModalActivity(userId && memberId && leagueId && playerId ? ownerKey : null)
    const [loadAttempt, setLoadAttempt] = useState(0)
    const ownerRef = useRef({ key: ownerKey })
    if (ownerRef.current.key !== ownerKey) ownerRef.current = { key: ownerKey }
    const submitting = submittingOwner === ownerRef.current
    useEffect(() => () => { ownerRef.current = { key: ownerRef.current.key } }, [])
    const loads = useScope(ownerKey)

    useEffect(() => {
        const cached = readPersistentCache<ClaimSnapshot>(cacheKey)
        setLoading(!cached)
        setLoadError(null)
        setPlayer(cached?.player ?? null)
        setMyRoster(cached?.roster ?? [])
        setTaxiExitIds(new Set(cached?.taxiExitIds ?? []))
        setPriority(cached?.priority ?? null)
        setTransactionState(cached?.transactionState ?? null)
        setClearsAt(cached?.clearsAt ?? null)
        setSelectedDrop(null)
        setBidInput('0')
        setConfirmedOwner(null)
    }, [ownerKey, cacheKey])

    useEffect(() => {
        if (!canRead()) return
        const generation = capture()
        const ticket = loads.latest(() => isCurrent(generation))
        setLoading(true)
        setLoadError(null)
        setOpenedOnSaved(false)
        blockActions()
        function show(view: ClaimEditorView, fromServer: boolean) {
            const seasonId = view.context.seasonId
            setPlayer(view.player)
            setClearsAt(view.clearsAt)
            setMyRoster(view.roster)
            setTaxiExitIds(new Set(view.taxiExitIds))
            setPriority(view.priority)
            setTransactionState(view.transactionState)
            setSelectedDrop(previous => previous ? view.roster.find(row => row.id === previous.id) ?? null : null)
            const claim = claimId ? view.claims.find(item => item.id === claimId && item.playerId === playerId && item.status === 'pending') : null
            if (claimId && !claim) throw new Error('This pending claim is no longer available.')
            if (!seasonId) throw new Error('No active season is available.')
            setSavedProcessDate(claim?.processDate ?? null)
            const scope = JSON.stringify([userId, leagueId, seasonId, memberId, playerId, claimId ?? null, ...(dropPlayerId ? [dropPlayerId, destination] : [])])
            if (initializedForm.current === scope) return
            const draft = readEditorDraft('claim', scope, isClaimDraft)
            setBidInput(draft?.bid ?? String(claim?.bidAmount ?? 0))
            const drop = view.roster.find(row => row.players.id === (draft ? draft.dropPlayerId : claim?.dropPlayerId ?? dropPlayerId)) ?? null
            if (dropPlayerId && !draft && !claim && !drop) throw new Error('The selected drop player is no longer on your roster.')
            setSelectedDrop(drop)
            const toIr = draft ? draft.toIr : claim ? Boolean(claim.toIr) : dropPlayerId ? destination === 'ir' : null
            const toTaxi = draft ? draft.toTaxi : claim ? Boolean(claim.toTaxi) : dropPlayerId ? destination === 'taxi' : null
            setIRChoice(toIr === null ? null : { owner: ownerKey, value: toIr })
            setTaxiChoice(toTaxi === null ? null : { owner: ownerKey, value: toTaxi })
            setDraftOwner({ key: ownerKey, scope, seasonId })
            // A saved view only fills the form in. The server's answer starts it again, so a drop it no longer has is reported.
            if (fromServer) initializedForm.current = scope
        }
        async function load() {
            if (!memberId || !userId || !playerId || !leagueId) {
                ticket.commit(() => setLoading(false))
                return
            }
            const scope = screenScope('claim-editor', leagueId, memberId, { playerId, claimId }, userId)
            // A new claim fills in from a clean saved view, often the one its button just read, and starts its trade-hold check
            // on it. Its controls and Submit still wait for a server read, because an injury, a passed deadline or a late live
            // change can leave the saved view marked clean. An edit fills in only once its own terms are read.
            const saved = !claimId && loadAttempt === 0 ? cleanSavedClaim(scope) : undefined
            if (saved) {
                try {
                    show(saved, false)
                    setOpenedOnSaved(true)
                } catch {
                    // The read below decides.
                }
            }
            try {
                const view = await readScreenView<ClaimEditorView>(scope, { force: !claimId || loadAttempt > 0 })
                ticket.commit(() => {
                    if (!view.members.some(member => member.id === memberId && member.user_id === userId)) {
                        setLoadError('You no longer belong to this league.')
                        return
                    }
                    writePersistentCache<ClaimSnapshot>(cacheKey, { player: view.player, roster: view.roster, priority: view.priority, clearsAt: view.clearsAt, transactionState: view.transactionState, taxiExitIds: view.taxiExitIds })
                    show(view, true)
                    setConfirmedOwner(ownerKey)
                    markReady(generation)
                })
            } catch (e) {
                ticket.commit(() => {
                    console.error(e)
                    setLoadError(CLAIM_REFRESH_ERROR)
                })
            } finally {
                ticket.commit(() => {
                    setLoading(false)
                    setOpenedOnSaved(false)
                })
            }
        }
        void load()
        return loads.supersede
    }, [loads, leagueId, memberId, playerId, claimId, dropPlayerId, destination, ownerKey, userId, canRead, capture, isCurrent, markReady, blockActions, epoch, loadAttempt, cacheKey, limits?.taxiSlots])

    useEffect(() => {
        if (!userId || !memberId || !leagueId || !playerId) return
        const scope = screenScope('claim-editor', leagueId, memberId, { playerId, claimId }, userId)
        return subscribeScreenView(scope, () => { if (cachedScreenView(scope)?.dirty) setLoadAttempt(value => value + 1) })
    }, [userId, memberId, leagueId, playerId, claimId])

    const refreshTransactionState = useCallback(() => {
        blockActions()
        setLoadAttempt(value => value + 1)
    }, [blockActions])

    const activeRoster = partitionRoster(myRoster).active
    const rosterFull = rosterSize != null && activeRoster.length >= rosterSize
    const destinations = player && limits ? pickupDestinations(player, myRoster, {
        rosterSize: limits.rosterSize, taxiSlots: limits.taxiSlots, irSlots: limits.irSlots,
        allowIR: currentLeague?.status !== 'offseason',
    }, taxiExitIds, selectedDrop) : { active: false, taxi: false, ir: false }
    const irEligible = destinations.ir
    const taxiEligible = destinations.taxi
    const toIr = irEligible && (irChoice?.owner === ownerKey ? irChoice.value : true)
    const toTaxi = !toIr && taxiEligible && (taxiChoice?.owner === ownerKey ? taxiChoice.value : rosterFull)
    const needsDrop = limits != null && (toIr ? partitionRoster(myRoster).ir.length >= limits.irSlots
        : toTaxi && partitionRoster(myRoster).taxi.length >= limits.taxiSlots)
    // A claim to a full active roster needs no drop up front: the nightly waiver run moves
    // Out players to IR and completes trades first, and the claim fails then if room is still short.
    const activeFull = limits != null && !toIr && !toTaxi && rosterFull
    const inactiveDrop = selectedDrop ? rosterLocation(selectedDrop) !== 'active' : false
    const placementBlocked = !toIr && !toTaxi && !destinations.active && selectedDrop !== null
    const rosterLegality = useRosterLegality({ memberId, leagueId, limits, allowIR: currentLeague?.status !== 'offseason', onChanged: refreshTransactionState })
    const faab = currentLeague?.waiver_mode === 'faab'
    const balanceUnknown = faab && transactionState == null
    const { addBlockedReason, explainBlock } = useAddLimitGate({ transactionState, refresh: refreshTransactionState })
    const claimReady = online && canAct() && !loading && !loadError && !!player && !!limits
    const holdCheck = useRosterHoldCheck({
        memberId,
        ownerKey,
        addPlayerId: playerId,
        dropPlayerIds: selectedDrop ? [selectedDrop.players.id] : [],
        toIr,
        toTaxi,
        enabled: claimReady || (openedOnSaved && online && !!limits),
    })
    // The server's first answer can change what the form offers, so nothing is chosen before it.
    const controlsOff = !claimId && !confirmed
    const stalled = !online && !confirmed
    const refreshError = loadError ?? (stalled || holdCheck.failed ? CLAIM_REFRESH_ERROR : null)

    const focusDropChooser = useCallback(() => {
        const id = firstDropIdRef.current
        if (typeof document !== 'undefined' && id) {
            const node = document.getElementById(`claim-drop-${id}`)
            node?.scrollIntoView?.({ block: 'center' })
            node?.focus?.()
            return
        }
        bodyScrollRef.current?.scrollTo({ top: Math.max(spacing.none, (dropSectionRef.current?.offsetTop ?? spacing.none) - spacing.lg), behavior: 'smooth' })
    }, [])

    async function handleSubmit() {
        if (!online || !canAct() || !holdCheck.canSubmit() || submittingRef.current === ownerRef.current) return
        if (!current || !user || !playerId || !currentLeague || !limits) return
        if (loading || !player || loadError) return
        if (balanceUnknown) return
        if (explainBlock()) return
        if (online && claimRosterProblems(myRoster, limits.rosterSize, selectedDrop).length > 0) {
            await rosterLegality.check(myRoster)
            return
        }
        if (placementBlocked) {
            showAlert('Select destination', 'This drop does not free an Active slot. Choose an eligible destination.')
            return
        }
        if (needsDrop && !selectedDrop) {
            showAlert('Select Drop', 'Your roster is full. Select a player to drop.')
            return
        }
        const bidAmount = Math.max(0, parseInt(bidInput || '0', 10) || 0)
        if (faab && transactionState && bidAmount > transactionState.faabBalance) {
            showAlert('Invalid Bid', 'Your bid cannot exceed your available FAAB balance.')
            return
        }

        const owner = ownerRef.current
        const generation = capture()
        submittingRef.current = owner
        setSubmittingOwner(owner)
        try {
            const members = online ? await getLeagueMembers(currentLeague.id) : [{ id: current.id, user_id: user.id }]
            if ((online && !isCurrent(generation)) || ownerRef.current !== owner) return
            if (!members.some(member => member.id === current.id && member.user_id === user.id)) {
                blockActions()
                showAlert('Access changed', 'You no longer belong to this league.')
                return
            }
            if (!sameRosterLimits(limits, limitsRef.current)) {
                const notice = staleRosterLimitsNotice(limitsRef.current)
                showAlert(notice.title, notice.message)
                return
            }
            if (!holdCheck.canSubmit()) return
            if (claimId) {
                await editWaiverClaim(claimId, current.id, {
                    dropPlayerId: selectedDrop?.players.id ?? null,
                    bidAmount, toIr, toTaxi,
                }, currentLeague.id)
            } else {
                await submitWaiverClaim(current.id, currentLeague.id, playerId, selectedDrop?.players.id, { bidAmount, ...(irEligible ? { toIr } : {}), ...(taxiEligible ? { toTaxi } : {}) })
            }
            if (ownerRef.current !== owner) return
            submittedForm.current = ownerKey
            recoveryReady.current = false
            if (draftOwnerRef.current) clearEditorDraft('claim', draftOwnerRef.current.scope)
            showSuccess(
                claimId ? 'Claim Updated' : 'Claim Submitted',
                `Your claim processes ${savedProcessDate ? scheduledClaimLabel(savedProcessDate, currentLeague?.timezone) : claimProcessTimeLabel(clearsAt, new Date(), currentLeague?.timezone)}.`,
            )
            goBack()
        } catch (e) {
            if (ownerRef.current === owner && !await rosterLegality.report(e)) {
                // A full refresh already checks the hold against the refreshed roster.
                let refreshing = false
                reportPickupError(e, { refresh: () => {
                    refreshing = true
                    refreshTransactionState()
                } })
                if (!refreshing) void holdCheck.recheck()
            }
        } finally {
            if (submittingRef.current === owner) submittingRef.current = null
            if (ownerRef.current === owner) setSubmittingOwner(null)
        }
    }

    const phone = viewportWidth < breakpoints.phone || (isCompactLandscape && viewportWidth < breakpoints.desktop)
    const clock = new Date(Date.now() + (phone ? serverClockOffset() : 0))
    const processDateStr = savedProcessDate ? scheduledClaimLabel(savedProcessDate, currentLeague?.timezone)
        : phone && (!serverClockKnown() || claimId || (clearsAt !== null && !Number.isFinite(Date.parse(clearsAt)))) ? 'unconfirmed'
        : claimProcessDateLabel(clearsAt, clock, currentLeague?.timezone)
    const limitsPendingReason = player && !limits && !loadError ? staleRosterLimitsNotice(null).message : null
    const selectedDropLocks = readAssetLocks(selectedDrop).filter(lock => lock.sourceId !== claimId)
    const submitDisabled = submitting || !claimReady || balanceUnknown || (needsDrop && !selectedDrop) || selectedDropLocks.length > 0 || placementBlocked || !holdCheck.canSubmit()
    const compactDropMode = isCompactLandscape && (needsDrop || activeFull)

    const twoColumn = (needsDrop || activeFull) && !isCompactLandscape && usableWidth >= TWO_COLUMN_MIN
    const rank = `${faab ? 'Tiebreak' : 'Priority'} #${priority ?? '—'}`
    const adds = transactionState && transactionState.weeklyAddLimit !== undefined && Number.isInteger(transactionState.weeklyAddCount)
        ? `Adds ${transactionState.weeklyAddCount}/${transactionState.weeklyAddLimit ?? '∞'}` : null
    const claimFacts = phone ? <span className={styles.phoneFacts}>
        <span>Processes {processDateStr}</span>
        {adds && <span>{adds}</span>}
        <span>{rank}</span>
    </span> : [`Processes ${processDateStr}`, adds, rank].filter(Boolean).join(' · ')

    const week = phone && userId && leagueId && memberId && draftOwner?.key === ownerKey ? (
        <ClaimWeek key={draftOwner.scope} accountId={userId} leagueId={leagueId} memberId={memberId} seasonId={draftOwner.seasonId}
            playerId={playerId} claimId={claimId} dropId={selectedDrop?.players.id ?? null} destination={toIr ? 'ir' : toTaxi ? 'taxi' : 'active'}
            ready={claimReady} epoch={epoch} bid={bidInput} returnTarget={weekReturn} />
    ) : null

    function setBid(value: string) {
        if (!controlsOff && /^\d*$/.test(value)) setBidInput(value)
    }

    function renderAddLimitNotice() {
        if (!addBlockedReason) return null
        return (
            <div className={styles.limitCard} aria-live="polite" role="status" data-testid="add-limit-notice">
                <span className={styles.limitBody}>{addBlockedReason}</span>
                <span className={styles.limitMeta}>{addLimitSummary(transactionState, Date.now(), currentLeague?.timezone)}</span>
            </div>
        )
    }

    function renderSubmitButton() {
        const blocked = blockedActionProps(addBlockedReason ?? limitsPendingReason, submitDisabled)
        return (
            <button
                type="button"
                className={submitDisabled || addBlockedReason != null ? styles.submitButtonDisabled : styles.submitButton}
                onClick={handleSubmit}
                aria-label={claimId ? "Save waiver claim" : "Submit waiver claim"}
                aria-description={blocked['aria-description']}
                aria-disabled={blocked['aria-disabled']}
                disabled={submitDisabled}
            >
                <span className={styles.submitButtonText}>{claimId ? 'Save Claim' : usableWidth < NARROW_HEADER ? 'Submit' : 'Submit Claim'}</span>
            </button>
        )
    }

    function renderScreenHeader() {
        return (
            <PageHeader
                title="Waiver Claim"
                showTitle
                onBack={goBack}
                backLabel="Back"
                actions={renderSubmitButton()}
            />
        )
    }

    function renderIRChoice() {
        return <>
        {irEligible ? (
            <SwitchRow aria-label="Place on IR" value={toIr} disabled={submitting || controlsOff}
                onValueChange={value => { setIRChoice({ owner: ownerKey, value }); if (value) { setTaxiChoice({ owner: ownerKey, value: false }); if (selectedDrop && rosterLocation(selectedDrop) === 'active') setSelectedDrop(null) } }}>
                <div className={styles.claimPlayerCopy}>
                    <span className={styles.bidLabel}>Place on IR</span>
                    <span className={styles.claimMeta}>{inactiveDrop ? 'The claim fails if IR becomes unavailable or the pickup loses eligibility.' : 'Needs active roster space if IR becomes unavailable.'}</span>
                </div>
            </SwitchRow>
        ) : null}
        {taxiEligible ? <SwitchRow aria-label="Place on taxi" value={toTaxi} disabled={submitting || controlsOff}
            onValueChange={value => { setTaxiChoice({ owner: ownerKey, value }); if (value) { setIRChoice({ owner: ownerKey, value: false }); if (selectedDrop && rosterLocation(selectedDrop) === 'active') setSelectedDrop(null) } }}>
            <div className={styles.claimPlayerCopy}>
                <span className={styles.bidLabel}>Place on taxi</span>
                <span className={styles.claimMeta}>{inactiveDrop ? 'The claim fails if Taxi becomes unavailable or the pickup loses eligibility.' : 'Needs active roster space if taxi becomes unavailable.'}</span>
            </div>
        </SwitchRow> : null}
        </>
    }

    function renderHoldWarning() {
        return <RosterHoldWarning conflicts={holdCheck.conflicts} onPickDrop={myRoster.length > 0 ? focusDropChooser : undefined}
            onUndoAcceptance={holdCheck.undoAcceptance} undoingTradeId={holdCheck.undoingTradeId} notice={holdCheck.undoNotice} />
    }

    function renderClaimSummary() {
        return (
            <Card style={CLAIM_CARD}>
                <div className={styles.claimPlayerRow}>
                    <PlayerRowContent locks={readAssetLocks(myRoster.find(row => row.players.id === player?.id))} name={player?.display_name ?? '—'} nbaId={player?.nba_id} team={player?.nba_team}
                        positions={player?.eligible_positions?.length ? player.eligible_positions : player?.position ? [player.position] : []}
                        birthdate={player?.birthdate} yearsExp={player?.years_exp} careerGames={player?.career_regular_season_games} injuryStatus={player?.injury_status} />
                </div>
                <span className={styles.claimFacts}>{claimFacts}</span>
                {renderIRChoice()}
                {renderHoldWarning()}
                {placementBlocked ? <span className={styles.claimMeta}>This drop does not free an Active slot. Choose an eligible destination.</span> : null}
                {faab ? (
                    <div className={styles.bidRow}>
                        <span className={styles.bidLabel}>FAAB bid</span>
                        <div className={styles.bidField}>
                            <span className={styles.bidCurrency}>$</span>
                            <TextField
                                className={styles.bidInput}
                                value={bidInput}
                                onChange={setBid}
                                readOnly={controlsOff}
                                inputMode="numeric"
                                selectTextOnFocus
                                aria-label="FAAB bid amount"
                            />
                        </div>
                        <span className={styles.bidBalance}>{transactionState ? `of $${transactionState.faabBalance}` : 'Balance unavailable'}</span>
                    </div>
                ) : null}
                {week}
            </Card>
        )
    }

    function renderDropSection() {
        firstDropIdRef.current = null
        if (myRoster.length === 0) {
            return (
                <div className={styles.spaceNote}>
                    <span className={styles.spaceNoteText}>{toIr ? 'Place on IR. No drop required.' : toTaxi ? 'Place on taxi. No drop required.' : 'You have roster space. No drop required.'}</span>
                </div>
            )
        }
        return (
            <div ref={dropSectionRef} className={styles.dropSection}>
                <div className={styles.dropHeading}>
                    <span className={styles.sectionTitle}>
                        {!needsDrop ? 'DROP A PLAYER (optional)' : compactDropMode ? 'DROP A PLAYER FOR CLAIM' : 'DROP A PLAYER (required)'}
                    </span>
                    {activeFull && !selectedDrop ? <span className={styles.claimMeta} data-testid="claim-full-roster-note">Your active roster is full. Without a drop, this claim goes through only if a spot opens before it processes.</span> : null}
                </div>
                {groupRosterOptions(myRoster).map(group => <Card key={group.label} padding="none" elevated="none" style={DROP_GROUP}>
                    <SectionBand label={group.label} />
                    <div className={styles.rosterList}>{renderRosterDropRows(group.players)}</div>
                </Card>)}
            </div>
        )
    }

    function renderRosterDropRows(rows: RosterPlayer[]) {
        return rows.map((item, index) => {
            const isSelected = selectedDrop?.id === item.id
            const locks = readAssetLocks(item).filter(lock => lock.sourceId !== claimId)
            const available = player && limits ? pickupDestinations(player,myRoster,{
                rosterSize: limits.rosterSize,taxiSlots: limits.taxiSlots,irSlots: limits.irSlots,
                allowIR:currentLeague?.status !== 'offseason',
            },taxiExitIds,item) : null
            const noRoom = !isSelected && available != null && !available.active && !available.taxi && !available.ir
            const noRoomReason = noRoom ? `Dropping ${item.players.display_name} does not make room for ${player?.display_name ?? 'this player'}.` : undefined
            if (firstDropIdRef.current === null && !noRoom && locks.length === 0) firstDropIdRef.current = item.id
            return (
                <div key={item.id} className={styles.view}><AssetSelectionRow locks={locks}
                    id={`claim-drop-${item.id}`}
                    className={cx(styles.rosterRow, index > 0 && styles.rosterRowDivider, isSelected && styles.rosterRowSelected, noRoom && styles.rosterRowNoRoom)}
                    onClick={() => {
                        if (noRoomReason) {
                            showAlert('No room', noRoomReason)
                            return
                        }
                        setSelectedDrop(isSelected ? null : item)
                        if (!isSelected && available && rosterLocation(item) !== 'active') {
                            setIRChoice({ owner:ownerKey,value:rosterLocation(item) === 'ir' && available.ir })
                            setTaxiChoice({ owner:ownerKey,value:rosterLocation(item) === 'taxi' && available.taxi })
                        } else if (!isSelected) {
                            setIRChoice({ owner:ownerKey,value:false })
                            setTaxiChoice({ owner:ownerKey,value:false })
                        }
                    }}
                    label={`Select ${item.players.display_name} to drop`}
                    aria-selected={isSelected} aria-pressed={phone ? isSelected : undefined} aria-disabled={controlsOff || locks.length > 0}
                    disabled={controlsOff || locks.length > 0}
                    aria-description={assetLockReason(locks) ?? noRoomReason}
                >
                    <PlayerRowContent locks={locks} name={item.players.display_name} nbaId={item.players.nba_id} team={item.players.nba_team}
                        positions={item.players.eligible_positions?.length ? item.players.eligible_positions : item.players.position ? [item.players.position] : []}
                        metadata={<span className={styles.rosterMeta}>{rosterSlotLabel(item)}</span>} birthdate={item.players.birthdate} yearsExp={item.players.years_exp} careerGames={item.players.career_regular_season_games} injuryStatus={item.players.injury_status} />
                    <div className={isSelected ? styles.checkSelected : styles.check}>
                        {isSelected && <MaterialIcons name="check" size={layout.claim.checkIcon} color={colors.onAccent} />}
                    </div>
                </AssetSelectionRow></div>
            )
        })
    }

    if (!playerId) {
        return (
            <ScreenFrame className={styles.container}>
                {renderScreenHeader()}
                <EmptyState icon="person-off" message="Couldn't load this player" />
            </ScreenFrame>
        )
    }

    const bidFooter = faab && compactDropMode ? (
        <div className={styles.footer} style={{ paddingLeft: padX, paddingRight: padX }}>
            <div className={styles.footerBidControl}>
                <span className={styles.footerBidLabel}>FAAB</span>
                <TextField
                    className={styles.footerBidInput}
                    value={bidInput}
                    onChange={setBid}
                    readOnly={controlsOff}
                    inputMode="numeric"
                    selectTextOnFocus
                    aria-label="FAAB bid amount"
                />
            </div>
        </div>
    ) : null

    return (
        <>
            <ScreenFrame className={styles.container}>
                <div className={styles.flex1} aria-busy={loading && !stalled}>
                {renderScreenHeader()}
                {refreshError ? (
                    <button type="button" onClick={() => loadError || stalled ? setLoadAttempt(value => value + 1) : void holdCheck.recheck()} aria-label="Retry waiver claim load" className={styles.loadRetry}>
                        <span role="alert" className={styles.retryText}>{refreshError} Tap to retry.</span>
                    </button>
                ) : null}
                {balanceUnknown && !loading ? (
                    <button type="button" onClick={refreshTransactionState} aria-label="Retry FAAB balance" className={styles.loadRetry}>
                        <span role="alert" className={styles.retryText}>Could not load your FAAB balance. Tap to retry.</span>
                    </button>
                ) : null}
                {limitsPendingReason ? (
                    <span role="status" aria-live="polite" data-testid="claim-limits-loading" className={styles.limitsPending}>{limitsPendingReason}</span>
                ) : null}

                {loading && !stalled && !player ? <LoadingState /> : !player ? (
                    <EmptyState
                        icon="person-off"
                        message="Couldn't load this player"
                        description="Check your connection, then try again."
                        actionLabel="Try Again"
                        onAction={() => setLoadAttempt(value => value + 1)}
                    />
                ) : twoColumn ? (
                    <ScrollArea ref={bodyScrollRef} style={FILL} contentClassName={styles.bodyContentWide} contentStyle={{ paddingInline: padX }}>
                        <div className={styles.columns}>
                            <div className={styles.sideColumn}>
                                {renderAddLimitNotice()}
                                {renderClaimSummary()}
                            </div>
                            <div className={styles.mainColumn}>{renderDropSection()}</div>
                        </div>
                    </ScrollArea>
                ) : (
                    <>
                        <ScrollArea ref={bodyScrollRef} style={FILL} contentClassName={styles.bodyContent} contentStyle={{ paddingInline: padX }}>
                            {renderAddLimitNotice()}
                            {!compactDropMode ? renderClaimSummary() : <>
                                {renderIRChoice()}{renderHoldWarning()}
                                {week && <span className={styles.claimFacts}>{claimFacts}</span>}
                                {week}
                            </>}
                            {renderDropSection()}
                        </ScrollArea>
                        {week && <div ref={weekReturn} />}
                        {bidFooter}
                    </>
                )}
                </div>
            </ScreenFrame>
            {rosterLegality.modalProps.visible ? <IRResolutionModal {...rosterLegality.modalProps} /> : null}
        </>
    )
}


const TWO_COLUMN_MIN = 900
const NARROW_HEADER = 360
