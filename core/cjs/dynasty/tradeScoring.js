"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.TRADE_FORMULA_VERSION = void 0;
exports.curveTradeValue = curveTradeValue;
exports.compareTradeTotals = compareTradeTotals;
exports.scoreTradeSides = scoreTradeSides;
exports.valueDynastyAsset = valueDynastyAsset;
exports.analyzeDynastyTrade = analyzeDynastyTrade;
exports.TRADE_FORMULA_VERSION = 'onenumber-trade-curve-v6';
const TRADE_SCORING = {
    exponent: 5,
    fairnessTolerance: 0.05,
    faabBase: 45,
    faabQuality: 105,
};
const validValue = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const decimal = (value) => Math.round((value + Number.EPSILON * (value < 0 ? -1 : 1)) * 1e6) / 1e6;
function curveTradeValue(value) {
    if (!validValue(value) || value > 1000)
        return 0;
    const r = value * 0.001;
    const r2 = r * r;
    return 1000 * r2 * r2 * r;
}
function compareTradeTotals(totals) {
    let largest = 0;
    let maxVal = -Infinity;
    let minVal = Infinity;
    for (let i = 0; i < totals.length; i++) {
        const v = totals[i];
        const av = v < 0 ? -v : v;
        if (av > largest)
            largest = av;
        if (v > maxVal)
            maxVal = v;
        if (v < minVal)
            minVal = v;
    }
    const gap = totals.length ? maxVal - minVal : 0;
    const gapPercent = largest ? gap / largest * 100 : 0;
    return { gapPercent, fair: gapPercent <= TRADE_SCORING.fairnessTolerance * 100 + 1e-9 };
}
function scoreTradeSides(sent, received, rosterSlotEffect = 0, sentFaab = 0, receivedFaab = 0) {
    let sentTotal = sentFaab;
    for (let i = 0; i < sent.length; i++)
        sentTotal += curveTradeValue(sent[i]);
    const valuesSent = decimal(sentTotal);
    let receivedTotal = receivedFaab;
    for (let i = 0; i < received.length; i++)
        receivedTotal += curveTradeValue(received[i]);
    const valuesReceived = decimal(receivedTotal);
    const adjustedReceived = decimal(valuesReceived + rosterSlotEffect);
    const netValue = decimal(adjustedReceived - valuesSent);
    const comparison = compareTradeTotals([valuesSent, adjustedReceived]);
    return { valuesSent, valuesReceived, adjustedReceived, netValue, packageEffect: 0, ...comparison,
        impact: comparison.fair ? 0 : netValue };
}
function valueDynastyAsset(_context, asset) {
    let value = 0;
    let missing = [];
    let assumptions = [];
    const ranges = {};
    if (asset.kind === 'player') {
        if (validValue(asset.tradeValue) && asset.tradeValue <= 1000)
            value = asset.tradeValue;
        else
            missing = ['imported player value'];
    }
    else if (asset.kind === 'pick') {
        const bands = asset.valueBands;
        if (bands && validValue(bands.early) && bands.early <= 1000 && validValue(bands.mid) && bands.mid <= 1000 && validValue(bands.late) && bands.late <= 1000) {
            const known = asset.slot != null && asset.slot >= 1 && asset.slot <= asset.teams;
            value = !known ? bands.mid : asset.slot <= Math.ceil(asset.teams / 3) ? bands.early
                : asset.slot <= Math.ceil(asset.teams * 2 / 3) ? bands.mid : bands.late;
            if (!known) {
                missing = ['pick slot'];
                const range = { low: bands.late, high: bands.early };
                ranges.overall = range;
                ranges.contend = { low: bands.late, high: bands.early };
                ranges.rebuild = { low: bands.late, high: bands.early };
            }
        }
        else
            missing = ['imported pick value'];
    }
    else if (asset.kind === 'faab') {
        if (Number.isFinite(asset.budget) && asset.budget > 0) {
            const quality = Number.isFinite(asset.freeAgentQuality) ? Math.min(1, Math.max(0, asset.freeAgentQuality)) : 0.5;
            value = Math.round(Math.max(0, asset.amount) / asset.budget * (TRADE_SCORING.faabBase + quality * TRADE_SCORING.faabQuality));
        }
        else
            missing = ['FAAB budget'];
        assumptions = ['FAAB uses amount / budget × (45 + 105 × free-agent quality); a missing budget gives zero value.'];
    }
    if (missing.length && missing[0].startsWith('imported'))
        assumptions.push('Assets without imported values contribute zero; no age, health, rank, or scoring formula replaces them.');
    const values = { overall: value, contend: value, rebuild: value };
    return {
        assetId: asset.id, kind: asset.kind, label: asset.label, values, ranges,
        components: { production: 0, projection: 0, market: value, age: 0, healthMultiplier: 1, movementMultiplier: 1,
            replacement: 0, rosterSlot: 0, package: 0,
            shortTermPoints: asset.kind === 'player' ? asset.productionFantasyPoints ?? asset.projectionFantasyPoints ?? 0 : 0,
            longTermValue: value },
        sources: asset.sources ?? [], confidence: missing.length ? 0.5 : 1, missingInputs: missing, assumptions,
    };
}
function analyzeDynastyTrade(context, strategy, routes) {
    const seen = new Set();
    const memberSet = new Set();
    const assets = new Array(routes.length);
    const sentIndicesByMember = new Map();
    const receivedIndicesByMember = new Map();
    const sentPlayerIdsByMember = new Map();
    for (let i = 0; i < routes.length; i++) {
        const route = routes[i];
        if (!route.fromMemberId || !route.toMemberId || route.fromMemberId === route.toMemberId)
            throw new Error('Each asset must move between two different teams.');
        const identity = `${route.asset.kind}:${route.asset.id}`;
        if (!route.asset.id || seen.has(identity))
            throw new Error('Each trade asset must appear exactly once.');
        seen.add(identity);
        memberSet.add(route.fromMemberId);
        memberSet.add(route.toMemberId);
        assets[i] = valueDynastyAsset(context, route.asset);
        let sentList = sentIndicesByMember.get(route.fromMemberId);
        if (!sentList) {
            sentList = [];
            sentIndicesByMember.set(route.fromMemberId, sentList);
        }
        sentList.push(i);
        let recList = receivedIndicesByMember.get(route.toMemberId);
        if (!recList) {
            recList = [];
            receivedIndicesByMember.set(route.toMemberId, recList);
        }
        recList.push(i);
        if (route.asset.kind === 'player') {
            let sentPlayers = sentPlayerIdsByMember.get(route.fromMemberId);
            if (!sentPlayers) {
                sentPlayers = new Set();
                sentPlayerIdsByMember.set(route.fromMemberId, sentPlayers);
            }
            sentPlayers.add(route.asset.id);
        }
    }
    let rosterByMember = null;
    let playerLocationById = null;
    if (context.rosters && context.rosters.length) {
        rosterByMember = new Map();
        playerLocationById = new Map();
        for (let r = 0; r < context.rosters.length; r++) {
            const team = context.rosters[r];
            rosterByMember.set(team.memberId, team);
            for (let p = 0; p < team.players.length; p++) {
                const pl = team.players[p];
                if (!playerLocationById.has(pl.playerId))
                    playerLocationById.set(pl.playerId, pl.location);
            }
        }
    }
    const sortedMembers = [...memberSet].sort();
    const teams = new Array(sortedMembers.length);
    for (let t = 0; t < sortedMembers.length; t++) {
        const memberId = sortedMembers[t];
        const sentIdx = sentIndicesByMember.get(memberId) ?? [];
        const recIdx = receivedIndicesByMember.get(memberId) ?? [];
        const roster = rosterByMember?.get(memberId);
        let openRosterSpots = 0;
        let cutValue = 0;
        if (roster) {
            const sentPlayers = sentPlayerIdsByMember.get(memberId);
            const activeVals = [];
            const irVals = [];
            const taxiVals = [];
            for (let p = 0; p < roster.players.length; p++) {
                const player = roster.players[p];
                if (sentPlayers?.has(player.playerId))
                    continue;
                const curved = curveTradeValue(player.tradeValue ?? 0);
                if (player.location === 'active')
                    activeVals.push(curved);
                else if (player.location === 'ir')
                    irVals.push(curved);
                else if (player.location === 'taxi')
                    taxiVals.push(curved);
            }
            for (let k = 0; k < recIdx.length; k++) {
                const idx = recIdx[k];
                const route = routes[idx];
                if (route.asset.kind !== 'player')
                    continue;
                const origLoc = playerLocationById?.get(route.asset.id);
                const loc = origLoc === 'taxi' ? 'taxi' : route.destination ?? 'active';
                const curved = curveTradeValue(assets[idx].values.overall);
                if (loc === 'active')
                    activeVals.push(curved);
                else if (loc === 'ir')
                    irVals.push(curved);
                else if (loc === 'taxi')
                    taxiVals.push(curved);
            }
            const activeExcess = activeVals.length - roster.limits.active;
            if (activeExcess > 0) {
                activeVals.sort((a, b) => a - b);
                let s = 0;
                for (let i = 0; i < activeExcess; i++)
                    s += activeVals[i];
                cutValue += decimal(s);
            }
            else {
                openRosterSpots = -activeExcess;
            }
            const irExcess = irVals.length - roster.limits.ir;
            if (irExcess > 0) {
                irVals.sort((a, b) => a - b);
                let s = 0;
                for (let i = 0; i < irExcess; i++)
                    s += irVals[i];
                cutValue += decimal(s);
            }
            const taxiExcess = taxiVals.length - roster.limits.taxi;
            if (taxiExcess > 0) {
                taxiVals.sort((a, b) => a - b);
                let s = 0;
                for (let i = 0; i < taxiExcess; i++)
                    s += taxiVals[i];
                cutValue += decimal(s);
            }
        }
        let sentCurved = 0, sentFaab = 0, sentShortTerm = 0;
        for (let k = 0; k < sentIdx.length; k++) {
            const asset = assets[sentIdx[k]];
            sentShortTerm += asset.components.shortTermPoints;
            if (asset.kind === 'faab')
                sentFaab += asset.values.overall;
            else
                sentCurved += curveTradeValue(asset.values.overall);
        }
        let recCurved = 0, recFaab = 0, recShortTerm = 0;
        for (let k = 0; k < recIdx.length; k++) {
            const asset = assets[recIdx[k]];
            recShortTerm += asset.components.shortTermPoints;
            if (asset.kind === 'faab')
                recFaab += asset.values.overall;
            else
                recCurved += curveTradeValue(asset.values.overall);
        }
        const rosterSlotEffect = decimal(-cutValue);
        const valuesSent = decimal(sentCurved + decimal(sentFaab));
        const valuesReceived = decimal(recCurved + decimal(recFaab));
        const adjustedReceived = decimal(valuesReceived + rosterSlotEffect);
        const netValue = decimal(adjustedReceived - valuesSent);
        const comparison = compareTradeTotals([valuesSent, adjustedReceived]);
        teams[t] = {
            memberId, valuesSent, valuesReceived,
            shortTermPoints: decimal(decimal(recShortTerm) - decimal(sentShortTerm)),
            longTermValue: decimal(valuesReceived - valuesSent), packageEffect: 0,
            replacementEffect: 0, rosterSlotEffect, netValue, adjustedValue: adjustedReceived,
            openRosterSpots, rosterCutValue: cutValue, gapPercent: comparison.gapPercent,
            fair: comparison.fair, impact: comparison.fair ? 0 : netValue,
        };
    }
    if (teams.length === 2) {
        const comparison = compareTradeTotals([teams[0].adjustedValue, teams[1].adjustedValue]);
        for (let i = 0; i < 2; i++) {
            teams[i].gapPercent = comparison.gapPercent;
            teams[i].fair = comparison.fair;
            teams[i].impact = comparison.fair ? 0 : teams[i].netValue;
        }
    }
    let sourceMap = null;
    let missingSet = null;
    let assumptionSet = null;
    let confidenceSum = 0;
    for (let i = 0; i < assets.length; i++) {
        const asset = assets[i];
        confidenceSum += asset.confidence;
        if (asset.sources.length) {
            if (!sourceMap)
                sourceMap = new Map();
            for (let j = 0; j < asset.sources.length; j++) {
                const src = asset.sources[j];
                sourceMap.set(`${src.name}:${src.fetchedAt}`, src);
            }
        }
        if (asset.missingInputs.length) {
            if (!missingSet)
                missingSet = new Set();
            for (let j = 0; j < asset.missingInputs.length; j++)
                missingSet.add(asset.missingInputs[j]);
        }
        if (asset.assumptions.length) {
            if (!assumptionSet)
                assumptionSet = new Set();
            for (let j = 0; j < asset.assumptions.length; j++)
                assumptionSet.add(asset.assumptions[j]);
        }
    }
    const baseAssumptions = [
        `Player and pick totals use 1000 × (source value / 1000)^${TRADE_SCORING.exponent}. FAAB retains its existing value.`,
        'Open roster spots add no value; excess players cost their lowest curved values.',
        `Fair means the adjusted package totals differ by at most ${TRADE_SCORING.fairnessTolerance * 100}% of the larger total.`,
    ];
    if (assumptionSet)
        for (let i = 0; i < baseAssumptions.length; i++)
            assumptionSet.add(baseAssumptions[i]);
    return {
        strategy, teams, assets,
        sources: sourceMap ? [...sourceMap.values()] : [],
        confidence: assets.length ? decimal(decimal(confidenceSum) / assets.length) : 0,
        missingInputs: missingSet ? [...missingSet] : [],
        assumptions: assumptionSet ? [...assumptionSet] : baseAssumptions,
    };
}
