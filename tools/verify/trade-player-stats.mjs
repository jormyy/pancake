#!/usr/bin/env node
import assert from 'node:assert/strict'
import { readFile, writeFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { assertTradeProof, assertTradeSenderStates, beginTradeProof, reserveTradeCapture, tradeProofReceiptName } from './trade-proof.mjs'

const [dirArg, ...options] = process.argv.slice(2)
const dir = path.resolve(dirArg)
const run = JSON.parse(await readFile(path.join(dir, 'run.json'), 'utf8'))
assert.equal(run.dir, dir)
assert.equal(run.repo, path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'))
assert.match(run.id, /^pancake-verify-[a-z0-9-]+$/)
assert.ok(!run.cleanedAt)
const attemptId = await beginTradeProof(dir)
const fixture = JSON.parse(await readFile(path.join(dir, 'fixture.json'), 'utf8'))
const { port } = JSON.parse(await readFile(path.join(dir, 'webkit-port.json'), 'utf8'))
const receipts = []
const controlState = controls => [...controls].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const command = async (command, ...values) => {
  const response = await fetch(`http://127.0.0.1:${port}`, { method: 'POST', body: JSON.stringify({ command, values }) }).then(response => response.json())
  assert.ok(!response.error, response.error)
  return response.result
}
const snapshot = () => command('snapshot')
const click = target => command('click', JSON.stringify(typeof target === 'string' ? { name: target } : target))
const fill = (selector, value) => command('fill', JSON.stringify({ selector, value }))
const wait = async check => {
  for (let attempt = 0; attempt < 150; attempt++) {
    const text = await snapshot()
    if (check(text)) return text
    await pause(100)
  }
  throw new Error('Visible expected state did not arrive')
}
const hasDialog = text => /- dialog(?: "[^"]*")?:/.test(text)
const buttons = text => [...text.matchAll(/- button "([^"]+)"/g)].map(match => match[1])
const matchingButton = async pattern => {
  const text = await wait(text => buttons(text).some(name => pattern.test(name)))
  return buttons(text).find(name => pattern.test(name))
}
let width
const database = async label => {
  const result = JSON.parse(execFileSync(process.execPath, [fileURLToPath(new URL('./observe.mjs', import.meta.url)), dir], { encoding: 'utf8' }))
  await writeFile(path.join(dir, `trade-player-stats-${width}-${label}-database.json`), JSON.stringify(result, null, 2))
  return result
}
const captureKeys = new Set()
const capture = label => {
  reserveTradeCapture(captureKeys, width, label)
  return command('capture', `trade-player-stats-${width}-${label}`)
}
const probe = async (label, name, target = { name: `View ${name} stats` }, empty = false, key) => {
  await wait(text => text.includes(name))
  const sendersBefore = await readSenderControls()
  await command('scroll', JSON.stringify(target))
  if (key) await command('focus', JSON.stringify(target))
  await capture(label + '-before')
  const before = await command('observe')
  assert.equal(before.inputMode, width < 960 ? 'touch' : 'mouse', 'Use touch input at phone sizes and desktop input at desktop size')
  if (label === 'sent-card' && width < 960) assert.ok(before.scroll.some(view => view.top > 0), 'Scroll to the sent offer before opening its player')
  if (label === 'league-completed-activity' && width < 960) assert.ok(before.scroll.some(view => view.top > 0), 'Open a player below the first screen of Activity')
  if (label === 'picker-search') {
    assert.equal(before.controls.find(control => control.placeholder === 'Search players')?.value, 'Player0')
    assert.ok(before.scroll.at(-1)?.top > 0, 'The filtered picker has scrolled before opening the profile')
    assert.ok(!before.controls.some(control => control.label?.startsWith('FAAB sent by ')))
    assert.equal(before.controls.find(control => control.placeholder === 'Add a message to your trade offer...')?.value, `Keep these choices ${width}`)
    assert.equal(before.controls.find(control => control.label === 'Trade offer expiration in days')?.value, '5')
    for (const asset of ['E2E Team 2', 'E2E Player003', 'E2E Player023', '$7 FAAB to E2E Team 2']) {
      assert.ok(before.selectionLabels.includes(`Remove ${asset} from trade`), asset + ' is in the draft')
    }
    assert.ok(before.selectionLabels.some(label => /^Remove .* pick via E2E Team 1 from trade$/.test(label)))
  }
  if (key) await command('key', key)
  else await click(target)
  await wait(text => text.includes(`heading "${name}" [level=1]`) && !hasDialog(text))
  const stats = await command('observe')
  assert.ok(fixture.playerIdsByName[name], 'Player identity fixture must exist')
  assert.equal(new URL(stats.url).pathname, `/player/${fixture.playerIdsByName[name]}`)
  if (empty) {
    assert.equal(new URL(stats.url).pathname, `/player/${fixture.noStatsPlayerId}`)
    await wait(text => text.includes('No games yet'))
  }
  await capture(label + '-stats')
  await click('Back')
  await wait(asyncText => !asyncText.includes(`heading "${name}" [level=1]`))
  let after
  const restored = () => after.url === before.url && JSON.stringify(controlState(after.controls)) === JSON.stringify(controlState(before.controls)) &&
    JSON.stringify(after.scroll) === JSON.stringify(before.scroll) && JSON.stringify([...after.selectionLabels].sort()) === JSON.stringify([...before.selectionLabels].sort())
  for (let attempt = 0; attempt < 50; attempt++) {
    after = await command('observe')
    if (restored() && await command('shown', JSON.stringify(target))) break
    await pause(100)
  }
  assert.equal(after.url, before.url, label + ' returns to the same trade route')
  assert.deepEqual(controlState(after.controls), controlState(before.controls), label + ' preserves visible trade state')
  assert.deepEqual([...after.selectionLabels].sort(), [...before.selectionLabels].sort(), label + ' preserves selected players, picks, and participants')
  assert.deepEqual(after.scroll, before.scroll, label + ' preserves scroll position')
  assert.equal(after.overflow, false, label + ' fits the viewport')
  assert.deepEqual(after.nested, [], label + ' has no nested interactive targets')
  await capture(label + '-back')
  assert.ok(await command('shown', JSON.stringify(target)), label + ' restores the original player control')
  after = await command('observe')
  assert.ok(restored(), label + ' remains restored after layout settles')
  const sendersAfter = await readSenderControls()
  assertTradeSenderStates(sendersBefore, sendersAfter)
  await writeFile(path.join(dir, `trade-player-stats-${width}-${label}-state.json`), JSON.stringify({ attemptId, before, after, sendersBefore, sendersAfter }, null, 2))
  receipts.push({ kind: 'player', width, label, name, playerUrl: stats.url, stateRestored: true, scrollRestored: true, controlOrderChanged: JSON.stringify(after.controls) !== JSON.stringify(before.controls) })
  console.log(`PASS ${width} ${label}`)
}
const trades = async () => {
  const text = await snapshot()
  if (text.includes('Cancel trade proposal')) {
    await click('Cancel trade proposal')
    const next = await snapshot()
    if (next.includes('Discard this trade?')) await click('Discard')
  }
  // The pending count can arrive between the accessibility snapshot and the click.
  await wait(text => /- link "Trades(, 1 offer to answer)?"/.test(text))
  await click({ selector: '[role="navigation"][aria-label="Primary"] :is(a[href="/trades"],[role="link"]):is([aria-label="Trades"],[aria-label="Trades, 1 offer to answer"])' })
  await wait(text => text.includes('Trade sections'))
  if (!(await wait(text => text.includes('tab "Offers, 1 offer to answer"'))).includes('tab "Offers, 1 offer to answer" [selected]')) await click({ role: 'tab', name: 'Offers, 1 offer to answer' })
  await wait(text => text.includes('heading "Incoming"'))
}
const cancel = async () => {
  await click('Cancel trade proposal')
  if ((await snapshot()).includes('Discard this trade?')) await click('Discard')
  await wait(text => text.includes('Trade sections'))
}
const card = tradeId => `div:has(> div > [data-testid="trade-details-${tradeId}"])`
const cardTarget = (tradeId, name) => ({ selector: `${card(tradeId)} [aria-label="View ${name} stats"]` })
const add = name => click(`Add ${name} to trade`)
const builderTarget = (memberId, name) => ({ selector: `div:has(> [aria-label="View ${name} stats"]):has(> [data-testid="trade-remove-${memberId}-player-${fixture.playerIdsByName[name]}"]) > [aria-label="View ${name} stats"]` })
const openAssets = async memberId => {
  await pause(400)
  await click({ selector: `[data-testid="trade-add-assets-${memberId}"]` })
  await wait(text => hasDialog(text) && /button "(Add|Remove) [^"]+ (to|from) trade"/.test(text))
}
const closeSheet = async () => {
  await command('key', 'Escape')
  await wait(text => !hasDialog(text))
}
const choosePartner = async teamName => {
  const text = await wait(text => text.includes('Choose a team to trade with') || text.includes('Add another team to this trade'))
  await click(text.includes('Choose a team to trade with') ? 'Choose a team to trade with' : 'Add another team to this trade')
  await click(`Trade with ${teamName}`)
  await wait(text => !hasDialog(text) && buttons(text).includes(`Remove ${teamName} from trade`))
}
const exerciseColumnSelection = async label => {
  const name = 'E2E Player003'
  const id = `trade-${fixture.memberId}-player-${fixture.playerIdsByName[name]}`
  const target = { selector: `[data-testid="${id}"]` }
  await wait(text => text.includes('Trade offer expiration in days') && text.includes('from your team'))
  const proposalBefore = await command('observe')
  await openAssets(fixture.memberId)
  await command('scroll', JSON.stringify(target))
  const sendersBefore = await readSenderControls(label + '-column-before')
  await capture(label + '-column-selection-before')
  const before = await command('observe')
  assert.equal(before.targets.find(target => target.testID === id)?.selected, 'false')
  await click(target)
  await wait(text => hasDialog(text) && text.includes(`Remove ${name} from trade`))
  const added = await command('observe')
  assert.equal(added.url, before.url, label + ' Add does not navigate')
  assert.equal(added.targets.find(target => target.testID === id)?.selected, 'true', label + ' Add keeps the picker open and marks the player added')
  const unrelated = state => controlState(state.controls.filter(control => !control.label?.includes(name)))
  assert.deepEqual(unrelated(added), unrelated(before), label + ' Add preserves other draft state')
  const sendersAdded = await readSenderControls(label + '-column-added')
  assertTradeSenderStates(sendersBefore, sendersAdded, name)
  await capture(label + '-column-selection-added')
  await command('scroll', JSON.stringify(target))
  await click(target)
  await wait(text => hasDialog(text) && text.includes(`Add ${name} to trade`))
  const restored = await command('observe')
  assert.equal(restored.url, before.url, label + ' Remove does not navigate')
  assert.deepEqual(controlState(restored.controls), controlState(before.controls), label + ' Remove restores draft state')
  assert.deepEqual([...restored.selectionLabels].sort(), [...before.selectionLabels].sort())
  const sendersRestored = await readSenderControls(label + '-column-restored')
  assertTradeSenderStates(sendersBefore, sendersRestored)
  await capture(label + '-column-selection-restored')
  await writeFile(path.join(dir, `trade-player-stats-${width}-${label}-column-selection-state.json`), JSON.stringify({ attemptId, before, added, restored, sendersBefore, sendersAdded, sendersRestored }, null, 2))
  receipts.push({ kind: 'selection', width, label: label + '-column-add-remove', remainingStatePreserved: true, restored: true })
  await closeSheet()
  assert.deepEqual(unrelated(await command('observe')), unrelated(proposalBefore), label + ' closing picker preserves other proposal state')
}
const readSenderControls = async captureLabel => {
  if (captureLabel) await capture(captureLabel + '-all-senders')
  const state = await command('observe')
  return [{ sender: 'all', url: state.url, controls: state.controls, selectionLabels: state.selectionLabels }]
}
const review = async () => { await click('Review trade proposal'); await wait(text => text.includes('Valid roster')) }
const valueDetails = async () => {
  await wait(text => text.includes('Show trade value details') || text.includes('Hide trade value details'))
  if ((await snapshot()).includes('Show trade value details')) await click('Show trade value details')
  await wait(text => text.includes('Estimate breakdown') && text.includes('Source'))
}
const selection = async () => {
  await wait(text => text.split('\n').some(line => line.includes('button "Add E2E Player003 to trade"') && !line.includes('[disabled]')))
  const target = { name: 'View E2E Player003 stats' }
  await command('key', 'Tab')
  await command('focus', JSON.stringify(target))
  const before = await command('observe')
  assert.notEqual(before.focusOutline.style, 'none')
  assert.notEqual(before.focusOutline.width, '0px')
  await command('key', 'Tab')
  let state = await command('observe')
  assert.equal(state.focus, 'Add E2E Player003 to trade')
  assert.notEqual(state.focusOutline.style, 'none')
  const touch = state.targets.find(target => target.label === state.focus)
  assert.ok(touch.width >= 44 && touch.height >= 44)
  await command('key', 'Space')
  await wait(text => hasDialog(text) && text.includes('Remove E2E Player003 from trade'))
  assert.equal((await command('observe')).url, before.url)
  const toggleId = `trade-${fixture.memberId}-player-${fixture.playerIdsByName['E2E Player003']}`
  await command('focus', JSON.stringify({ selector: `[data-testid="${toggleId}"]` }))
  state = await command('observe')
  assert.equal(state.targets.find(target => target.testID === toggleId).selected, 'true')
  const prefix = `trade-${fixture.memberId}-player-`
  const controls = state.targets.filter(target => target.testID?.startsWith(prefix))
  assert.ok(controls.some(target => target.label.startsWith('Add ')) && controls.some(target => target.label.startsWith('Remove ')))
  assert.ok(controls.every(target => target.width === touch.width && target.height >= 44), 'Add and Remove have one fixed width and retain minimum touch targets')
  const order = state.targets.filter(target => target.label.startsWith('View ') && target.selectionId?.startsWith(prefix)).slice(0, fixture.tradePlayerOrder.length).map(target => target.label)
  assert.deepEqual(order, fixture.tradePlayerOrder.map(player => `View ${player.name} stats`), 'The builder retains the merged descending dynasty order')
  await capture('integrated-controls')
  await writeFile(path.join(dir, `trade-player-stats-${width}-integrated-controls.json`), JSON.stringify({ attemptId, url: state.url, width, controls, expectedOrder: fixture.tradePlayerOrder, observedOrder: order }, null, 2))
  await command('key', 'Enter')
  await wait(text => text.includes('Add E2E Player003 to trade'))
  assert.equal((await command('observe')).url, before.url)
  await probe('keyboard-space', 'E2E Player003', target, true, 'Space')
  await probe('keyboard-enter', 'E2E Player003', target, false, 'Enter')
}
const proposal = async () => {
  await trades()
  await click('Propose trade')
  await choosePartner('E2E Team 2')
  await openAssets(fixture.memberId)
  await selection()
  await add('E2E Player003')
  await wait(text => hasDialog(text) && text.includes('Remove E2E Player003 from trade'))
  const pick = await matchingButton(/^Select .* pick via E2E Team 1 for trade$/)
  await click(pick)
  await fill('[aria-label="FAAB sent by E2E Team 1 to E2E Team 2"]', '7')
  await closeSheet()
  await fill('[placeholder="Add a message to your trade offer..."]', `Keep these choices ${width}`)
  await probe('propose-name', 'E2E Player003', { selector: builderTarget(fixture.memberId, 'E2E Player003').selector + ' [data-testid="player-name-line"]' }, true)
  await probe('propose-photo', 'E2E Player003', { selector: builderTarget(fixture.memberId, 'E2E Player003').selector + ' [data-testid="player-row-avatar"]' })
  await openAssets(fixture.otherMemberId)
  await add('E2E Player023')
  await wait(text => hasDialog(text) && text.includes('Remove E2E Player023 from trade'))
  await closeSheet()
  await fill('[aria-label="Trade offer expiration in days"]', '5')
  await probe('propose-partner', 'E2E Player023', builderTarget(fixture.otherMemberId, 'E2E Player023'))
  await openAssets(fixture.otherMemberId)
  await fill('[placeholder="Search players"]', 'Player0')
  await probe('picker-search', 'E2E Player034', { selector: '[role="dialog"] [aria-label="View E2E Player034 stats"]' })
  await closeSheet()
  await valueDetails()
  await probe('propose-value', 'E2E Player003', { selector: '[aria-label="Dynasty trade analysis"] [aria-label="View E2E Player003 stats"]' })
  await review()
  await probe('proposal-review', 'E2E Player003')
  await probe('proposal-roster-plan', 'E2E Player004', { name: 'Open E2E Player004' })
  await click('Close trade review')
  await cancel()
}
const existingOffers = async () => {
  await trades()
  await probe('received-card', 'E2E Player022', cardTarget(fixture.receivedTradeId, 'E2E Player022'))
  await command('scroll', JSON.stringify({ selector: `[data-testid="trade-details-${fixture.sentTradeId}"]` }))
  await probe('sent-card', 'E2E Player001', cardTarget(fixture.sentTradeId, 'E2E Player001'))
  await click({ selector: `[data-testid="trade-details-${fixture.sentTradeId}"]` })
  await wait(text => text.includes('Proposed by'))
  await probe('sent-details', 'E2E Player001', { name: 'View E2E Player001 stats' })
  await click('Back to trades')
  await click({ selector: `[data-testid="trade-details-${fixture.receivedTradeId}"]` })
  await wait(text => text.includes('Proposed by'))
  await probe('received-details', 'E2E Player022', { name: 'View E2E Player022 stats' })
  await click('Back to trades')
  await click({ name: 'Accept trade with E2E Team 2', index: 0 })
  await wait(text => hasDialog(text) && text.includes('Valid roster'))
  await click({ role: 'radio', name: 'Drop E2E Player004 at completion' })
  await probe('accept-review', 'E2E Player022', { selector: '[role="dialog"] [aria-label="View E2E Player022 stats"]' })
  await probe('accept-roster-plan', 'E2E Player004', { selector: '[role="dialog"] [aria-label="Open E2E Player004"]' })
  await click('Close trade review')
  await click({ name: 'Edit trade with E2E Team 2', index: 0 })
  await wait(text => text.includes('Cancel trade proposal') && text.includes('E2E Player001'))
  await fill('[placeholder="Add a message to your trade offer..."]', 'Edited choices')
  await probe('edit', 'E2E Player001', builderTarget(fixture.memberId, 'E2E Player001'))
  await exerciseColumnSelection('edit')
  await cancel()
  await click({ name: 'Counter trade with E2E Team 2', index: 0 })
  await wait(text => text.includes('Cancel trade proposal') && text.includes('E2E Player002'))
  await fill('[placeholder="Add a message to your trade offer..."]', 'Counter choices')
  await probe('counter', 'E2E Player002', builderTarget(fixture.memberId, 'E2E Player002'))
  await exerciseColumnSelection('counter')
  await cancel()
  await click({ role: 'tab', name: 'History' })
  await wait(text => text.includes('Completed'))
  await probe('history-card', 'E2E Player011', cardTarget(fixture.completedTradeId, 'E2E Player011'))
  await click({ selector: `[data-testid="trade-details-${fixture.completedTradeId}"]` })
  await wait(text => text.includes('Proposed by'))
  await probe('history-details', 'E2E Player031', { name: 'View E2E Player031 stats' })
  await click('Back to trades')
  const pickTarget = { selector: `${card(fixture.pickTradeId)} [aria-label^="Show trade details for"]`, index: 0 }
  await command('scroll', JSON.stringify(pickTarget))
  await capture('pick-details-before')
  await click(pickTarget)
  await wait(text => text.includes('Verification completed pick trade stats'))
  assert.equal(new URL((await command('observe')).url).searchParams.get('tradeId'), fixture.pickTradeId)
  await capture('pick-details-after')
  receipts.push({ kind: 'pick', width, label: 'pick-card-details', tradeId: fixture.pickTradeId })
  await click('Back to trades')
  await probe('multi-history-card', 'E2E Player013', cardTarget(fixture.multiTradeId, 'E2E Player013'))
  await click({ selector: `[data-testid="trade-details-${fixture.multiTradeId}"]` })
  await wait(text => text.includes('Verification completed multi-team stats'))
  await probe('multi-history-details', 'E2E Player013', { name: 'View E2E Player013 stats' })
  await click('Back to trades')
}
const multi = async () => {
  await trades()
  await click('Propose trade')
  await choosePartner('E2E Team 2')
  await choosePartner(fixture.thirdTeamName)
  await exerciseColumnSelection('multi')
  await openAssets(fixture.memberId)
  await add('E2E Player003')
  await wait(text => hasDialog(text) && text.includes('Remove E2E Player003 from trade'))
  await closeSheet()
  await click(await matchingButton(/^Choose who receives E2E Player003\./))
  await click(`Route E2E Player003 to ${fixture.thirdTeamName}`)
  await wait(text => !hasDialog(text))
  await openAssets(fixture.memberId)
  await fill('[aria-label="FAAB sent by E2E Team 1 to E2E Team 2"]', '9')
  await closeSheet()
  await fill('[placeholder="Add a message to your trade offer..."]', 'Keep multi-team routes')
  await probe('selected-routes', 'E2E Player003', builderTarget(fixture.memberId, 'E2E Player003'))
  await openAssets(fixture.otherMemberId)
  await add('E2E Player023')
  await wait(text => hasDialog(text) && text.includes('Remove E2E Player023 from trade'))
  await closeSheet()
  const thirdAssets = (await command('observe')).targets.find(target => target.testID?.startsWith('trade-add-assets-') &&
    ![`trade-add-assets-${fixture.memberId}`, `trade-add-assets-${fixture.otherMemberId}`].includes(target.testID))
  assert.ok(thirdAssets, 'The third team has its own card')
  const openThird = async () => {
    await click({ selector: `[data-testid="${thirdAssets.testID}"]` })
    await wait(text => hasDialog(text))
  }
  await openThird()
  await add('E2E Player041')
  await wait(text => hasDialog(text) && text.includes('Remove E2E Player041 from trade'))
  await closeSheet()
  await probe('multi-builder', 'E2E Player003', builderTarget(fixture.memberId, 'E2E Player003'))
  const sendersBefore = await readSenderControls('multi-remove-before')
  assert.ok(buttons(await snapshot()).includes('Edit $9 FAAB sent by E2E Team 1 to E2E Team 2'))
  assert.ok(buttons(await snapshot()).some(name => name === `Choose who receives E2E Player003. Now to ${fixture.thirdTeamName}`))
  await capture('multi-remove-before')
  const before = await command('observe')
  const remove = 'Remove E2E Player041 from trade'
  assert.ok(buttons(await snapshot()).includes(remove))
  await click(remove)
  await wait(text => !text.includes(remove))
  const after = await command('observe')
  const unrelated = state => controlState(state.controls.filter(control => !control.label?.includes('E2E Player041')))
  assert.equal(after.url, before.url, 'Card removal does not navigate')
  assert.deepEqual(unrelated(after), unrelated(before), 'Card removal preserves other assets, routes, notes and FAAB')
  assert.deepEqual([...after.selectionLabels].sort(), before.selectionLabels.filter(label => !label.includes('E2E Player041')).sort())
  const sendersAfter = await readSenderControls('multi-remove-after')
  assertTradeSenderStates(sendersBefore, sendersAfter, 'E2E Player041')
  await capture('multi-remove-after')
  await openThird()
  await add('E2E Player041')
  await wait(text => hasDialog(text) && text.includes('Remove E2E Player041 from trade'))
  await closeSheet()
  await wait(text => text.includes(remove))
  const restored = await command('observe')
  assert.deepEqual(controlState(restored.controls), controlState(before.controls), 'Adding back restores the exact prior trade state')
  assert.deepEqual([...restored.selectionLabels].sort(), [...before.selectionLabels].sort())
  const sendersRestored = await readSenderControls('multi-remove-restored')
  assertTradeSenderStates(sendersBefore, sendersRestored)
  await capture('multi-remove-restored')
  await writeFile(path.join(dir, `trade-player-stats-${width}-multi-remove-state.json`), JSON.stringify({ attemptId, before, after, restored, sendersBefore, sendersAfter, sendersRestored }, null, 2))
  receipts.push({ kind: 'selection', width, label: 'multi-card-remove', remainingStatePreserved: true, restored: true })
  await review()
  await probe('multi-review', 'E2E Player003')
  await click('Close trade review')
  await cancel()
}
const analyzer = async () => {
  await trades()
  await click('Revalue trade from E2E Team 1 with current inputs')
  await wait(text => text.includes('Revalue trade analysis') && text.includes('View E2E Player001 stats') && text.includes('View E2E Player021 stats'))
  await probe('analyzer-prefill', 'E2E Player001', { name: 'View E2E Player001 stats', index: 0 })
  await probe('analyzer-values', 'E2E Player021', { selector: '[aria-label="Dynasty trade analysis"] [aria-label="View E2E Player021 stats"]' })
  await click('Back to trades')
  await wait(text => text.includes('Trade sections'))
}
const block = async () => {
  await trades()
  await click({ role: 'tab', name: 'Block' })
  await wait(text => text.includes('List E2E Player003 on trade block') || text.includes('Remove E2E Player003 from trade block'))
  if ((await snapshot()).includes('Remove E2E Player003 from trade block')) await click('Remove E2E Player003 from trade block')
  await wait(text => text.includes('List E2E Player003 on trade block'))
  await probe('block-roster', 'E2E Player003')
  const before = await database('block-before')
  assert.ok(!before.trade_block_items.some(item => item.player_id === fixture.noStatsPlayerId))
  await click('List E2E Player003 on trade block')
  await wait(text => text.includes('Remove E2E Player003 from trade block'))
  const listed = await database('block-listed')
  assert.ok(listed.trade_block_items.some(item => item.player_id === fixture.noStatsPlayerId && item.member_id === fixture.memberId))
  await probe('block-own-listing', 'E2E Player003', { name: 'View E2E Player003 stats', index: 0 })
  await command('login', '1')
  await trades()
  await probe('second-manager-received', 'E2E Player001', cardTarget(fixture.sentTradeId, 'E2E Player001'))
  await click({ role: 'tab', name: 'Block' })
  await wait(text => text.includes('Offer for E2E Player003'))
  await probe('block-other-listing', 'E2E Player003')
  await click('Offer for E2E Player003')
  await wait(text => text.includes('Cancel trade proposal'))
  await probe('block-offer', 'E2E Player003', builderTarget(fixture.memberId, 'E2E Player003'))
  await cancel()
  await command('login', '0')
  await trades()
  await click({ role: 'tab', name: 'Block' })
  await wait(text => text.includes('Remove E2E Player003 from trade block'))
  await click('Remove E2E Player003 from trade block')
  await wait(text => !text.includes('Remove E2E Player003 from trade block'))
  const removed = await database('block-removed')
  assert.ok(!removed.trade_block_items.some(item => item.player_id === fixture.noStatsPlayerId))
}

const activity = async () => {
  await click({ role: 'link', name: 'League' })
  await wait(text => text.includes('Activity'))
  await click('Activity')
  await matchingButton(/^View E2E Player0(?:11|31|13|33|45) stats$/)
  const links = await command('links')
  const individual = links.find(link => /^View E2E Player0(?:11|31|13|33|45) stats$/.test(link.label) && !link.ancestors.some(id => id.startsWith('trade-activity-')))
  assert.ok(individual, 'Individual trade activity contains a player stats control')
  await probe('league-trade-activity', individual.label.slice(5, -6), { name: individual.label, index: links.filter(link => link.label === individual.label).indexOf(individual) })
  // The first completed trade can fit above the fold even when returning resets the list to the top.
  const grouped = (await command('links')).findLast(link => link.ancestors.some(id => id.startsWith('trade-activity-')))
  assert.ok(grouped, 'Completed trade activity contains a player stats control')
  await probe('league-completed-activity', grouped.label.slice(5, -6), { selector: `[data-testid^="trade-activity-"] [aria-label="${grouped.label}"]`, index: -1 })
}
const onlyFlags = options.filter(option => option.startsWith('--only='))
assert.ok(onlyFlags.length <= 1 && onlyFlags.every(option => option.length > 7), 'Unknown journey filter: supply one nonempty --only value')
const selected = onlyFlags[0]?.slice(7)
const widthFlags = options.filter(option => option.startsWith('--width='))
assert.ok(widthFlags.length <= 1, 'Supply one --width value')
const widths = widthFlags[0]?.slice(8).split(',').map(Number) ?? [390, 375, 1440]
const journeys = { proposal, offers: existingOffers, multi, analyzer, block, activity }
assert.ok(selected === undefined || Object.hasOwn(journeys, selected), `Unknown journey: ${selected}`)
assert.ok(new Set(widths).size === widths.length && widths.length > 0 && widths.every(width => [390, 375, 1440].includes(width)), 'Choose supported verification widths')
assert.ok(options.every(option => option.startsWith('--only=') || option.startsWith('--width=')), 'Unknown journey option')
try {
  for (width of widths) {
    await command('viewport', String(width), String(width === 375 ? 812 : width === 390 ? 844 : 1000))
    await command('login', '0')
    await wait(text => text.includes('navigation "Primary"'))
    for (const [name, journey] of Object.entries(journeys)) if (!selected || selected === name) await journey()
  }
  assert.ok(receipts.some(receipt => receipt.kind === 'player'), 'A successful journey must contain visible stats round trips')
  assertTradeProof(receipts, widths, selected)
  const captures = (await readdir(dir)).filter(file => /^webkit-trade-player-stats-.*\.(png|txt)$/.test(file)).sort()
  const receiptName = tradeProofReceiptName(selected, widths)
  await writeFile(path.join(dir, receiptName), JSON.stringify({ engine: 'WebKit', attemptId, widths, journeys: selected ? [selected] : Object.keys(journeys), captures, requiredFiles: [...captures, receiptName], receipts }, null, 2) + '\n')
} catch (error) {
  await capture('failure').catch(() => {})
  await writeFile(path.join(dir, 'trade-player-stats-failure.json'), JSON.stringify({ engine: 'WebKit', attemptId, receipts, error: error.message }, null, 2) + '\n')
  throw error
}
