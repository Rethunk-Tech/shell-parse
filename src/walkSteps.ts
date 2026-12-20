// A walk that can hand the event loop back: the walk is a generator that yields once it has run a time slice.
// A sync caller drains it (the yields change nothing); an async one waits a macrotask at each, so timers and
// message events (a host's heartbeat) run however long the script is.

import { parkFrames } from './scopeReads.ts'
import { reading } from './walkMemo.ts'

// The input type is unknown so a walk can be delegated to from a generator that is also sent parses.
export type Walking<T = void> = Generator<undefined, T, unknown>

// Statements between looks at the clock.
export const YIELD_EVERY = 16

// A walk yields once it has run this long since it last did: statements differ a hundredfold in cost (a replayed
// function body copies thousands of calls), so a count of statements alone leaves gaps of hundreds of ms.
let sliceMs = 10
export const setYieldSlice = (ms: number) => {
  sliceMs = ms
}
let sliceFrom = performance.now()
export const overSlice = () => performance.now() - sliceFrom >= sliceMs

let yields = 0
/** How many times an async walk handed control back (the test seam that pins a long walk's yields). */
export const yieldsRun = () => yields

export const drain = <T>(walk: Walking<T>): T => {
  while (true) {
    const step = walk.next()
    if (step.done) {
      return step.value
    }
  }
}

// A macrotask, never a microtask: only a macrotask lets I/O and timers run. Another walk may start while this one
// waits, so the walk-wide read stacks it is inside are set aside and put back.
export const tick = async () => {
  yields += 1
  const parked = parkFrames()
  const kept = reading.splice(0)
  await new Promise((resolve) => setTimeout(resolve, 0))
  reading.splice(0)
  reading.push(...kept)
  parked()
  sliceFrom = performance.now()
}

export const driveAsync = async <T>(walk: Walking<T>): Promise<T> => {
  while (true) {
    const step = walk.next()
    if (step.done) {
      return step.value
    }
    await tick()
  }
}
