declare const seasonYearBrand: unique symbol
declare const draftYearBrand: unique symbol

export type SeasonYear = number & { readonly [seasonYearBrand]: true }
export type DraftYear = number & { readonly [draftYearBrand]: true }

export const leagueSeasonYear = (year: number) => year as SeasonYear
export const storedDraftYear = (year: number) => year as DraftYear
export const draftYearForSeason = (season: SeasonYear) => (season - 1) as DraftYear
export const lastFutureDraftYear = (season: SeasonYear, futurePickYears: number) => (season + futurePickYears - 1) as DraftYear

export function pickLabel(year: DraftYear, round: number): string {
    return `${year} Round ${round}`
}

export type PickSlots = { round: number; projectedSlot?: number | null; draftSlot?: number | null }
type PickSlot = { text: string; spoken: string }

// The draft order's slot wins once it is set; until then the daily projection stands in, marked "proj." on its label.
function shownSlot(pick: Omit<PickSlots, 'round'>): { slot: number; real: boolean } | null {
    const real = pick.draftSlot != null && pick.draftSlot >= 1 ? pick.draftSlot : null
    const slot = real ?? (pick.projectedSlot != null && pick.projectedSlot >= 1 ? pick.projectedSlot : null)
    return slot == null ? null : { slot, real: real != null }
}

export function pickSlot(pick: PickSlots): PickSlot | null {
    const shown = shownSlot(pick)
    if (!shown) return null
    const number = `${pick.round}.${String(shown.slot).padStart(2, '0')}`
    // A no-break space keeps "(proj. 1.04)" one word, so a narrow label that wraps moves the whole slot to its next line.
    return shown.real
        ? { text: `(${number})`, spoken: `pick ${shown.slot} of round ${pick.round}` }
        : { text: `(proj.\u00a0${number})`, spoken: `projected pick ${shown.slot} of round ${pick.round}` }
}

// A list ordered by this number reads in the order of the slots its labels show.
export function pickSlotNumber(pick: Omit<PickSlots, 'round'>): number | null {
    return shownSlot(pick)?.slot ?? null
}

type PickPlace = Partial<PickSlots> & { seasonYear?: number }

// Every list of picks reads by draft year, then round, then the slot its label shows.
// A pick with no slot yet follows the slotted picks of its round; a missing year or round sorts last.
export function comparePickPlaces(a: PickPlace, b: PickPlace): number {
    const slotOrder = (pick: PickPlace) => pickSlotNumber(pick) ?? Number.MAX_SAFE_INTEGER
    return (a.seasonYear ?? Infinity) - (b.seasonYear ?? Infinity) || (a.round ?? Infinity) - (b.round ?? Infinity)
        || slotOrder(a) - slotOrder(b)
}

export function pickSpokenLabel(pick: PickSlots & { seasonYear: DraftYear }): string {
    const slot = pickSlot(pick)
    return slot ? `${pickLabel(pick.seasonYear, pick.round)} (${slot.spoken})` : pickLabel(pick.seasonYear, pick.round)
}
