import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { expect, it, vi } from 'vitest'
import snapshotJson from './fixtures/pick-slot-snapshot.json'
import type { SlotProjectionSnapshot } from '../src/picks/projectedSlots'

setFlagsFromString('--expose-gc')
const collect = runInNewContext('gc') as () => void

// The shared api isolate keeps serving requests after a pick batch, so no array the simulation made may stay behind.
// Every array is followed by a weak reference: a pool missing from the release stays alive here whatever its size.
it('hands every simulation buffer back once the batch is done', async () => {
    vi.resetModules()
    const { projectPickSlots, releaseSlotScratch, slotScratchBytes } = await import('../src/picks/projectedSlots')
    const made: WeakRef<ArrayBufferView>[] = []
    for (const type of [Float64Array, Int32Array, Int16Array, Uint8Array]) {
        vi.stubGlobal(type.name, new Proxy(type, {
            construct(target, args) {
                const array = Reflect.construct(target, args) as ArrayBufferView
                made.push(new WeakRef(array))
                return array
            },
        }))
    }
    const keptSizes = async () => {
        await new Promise(resolve => setTimeout(resolve))
        collect()
        return made.flatMap(array => array.deref()?.byteLength ?? [])
    }
    const live = snapshotJson as SlotProjectionSnapshot
    const snapshot = { ...live, swaps: [{ year: live.seasonYear, round: 1, holder: 0, counterparty: 1 }] }
    const project = () => projectPickSlots(snapshot).expected.join()

    releaseSlotScratch()
    const first = project()
    const kept = (await keptSizes()).reduce((sum, bytes) => sum + bytes, 0)
    expect(kept).toBeGreaterThan(1_000_000)
    expect(slotScratchBytes()).toBe(kept)

    releaseSlotScratch()
    expect(slotScratchBytes()).toBe(0)
    expect(await keptSizes()).toEqual([])
    expect(project()).toBe(first)
})
