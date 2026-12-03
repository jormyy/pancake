type LeaseHeartbeat = {
  stop: () => void
  readonly lost: boolean
}

export function startLeaseHeartbeat(
  renew: () => Promise<boolean>,
  intervalMs: number,
  onLost: (error?: unknown) => void = () => {},
): LeaseHeartbeat {
  let lost = false
  let stopped = false
  let inFlight: Promise<void> | null = null
  const tick = () => {
    if (stopped || lost || inFlight) return
    inFlight = renew()
      .then((held) => {
        if (stopped) return
        if (!held && !lost) { lost = true; onLost() }
      })
      .catch((error) => {
        if (stopped) return
        if (!lost) { lost = true; onLost(error) }
      })
      .finally(() => { inFlight = null; if (lost) clearInterval(timer) })
  }
  const timer = setInterval(tick, Math.max(intervalMs, 1))
  return {
    stop: () => { stopped = true; clearInterval(timer) },
    get lost() { return lost },
  }
}
