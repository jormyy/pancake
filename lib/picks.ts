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

// The draft order's slot wins once it is set; until then the daily projection stands in, marked "proj.".
export function pickSlot(pick: PickSlots): PickSlot | null {
    const real = pick.draftSlot != null && pick.draftSlot >= 1 ? pick.draftSlot : null
    const slot = real ?? (pick.projectedSlot != null && pick.projectedSlot >= 1 ? pick.projectedSlot : null)
    if (slot == null) return null
    const number = `${pick.round}.${String(slot).padStart(2, '0')}`
    // A no-break space keeps "(proj. 1.04)" one word, so a narrow label that wraps moves the whole slot to its next line.
    return real != null
        ? { text: `(${number})`, spoken: `pick ${slot} of round ${pick.round}` }
        : { text: `(proj.\u00a0${number})`, spoken: `projected pick ${slot} of round ${pick.round}` }
}

export function pickSpokenLabel(pick: PickSlots & { seasonYear: DraftYear }): string {
    const slot = pickSlot(pick)
    return slot ? `${pickLabel(pick.seasonYear, pick.round)} (${slot.spoken})` : pickLabel(pick.seasonYear, pick.round)
}
