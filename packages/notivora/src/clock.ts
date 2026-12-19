export interface Clock {
  now(): Date
}

export const systemClock: Clock = {
  now() {
    return new Date()
  },
}

export function isoNow(clock: Clock = systemClock): string {
  return clock.now().toISOString()
}
