// A walk that can hand the event loop back: the walk is a generator that yields once it has run a time slice.
// A sync caller drains it (the yields change nothing); an async one waits a macrotask at each, so timers and
// message events (a host's heartbeat) run however long the script is.

import { parkFrames } from './scopeReads.ts'
import type { Node } from './shellNodes.ts'
import { reading } from './walkMemo.ts'

// What a completing driver sends back for a key: the text's tree, undefined when it does not parse.
export type Answer = { tree: Node | undefined }
// Yields undefined to hand the loop back, or the key of a text not parsed yet, which a completing driver answers
// with its tree (any other driver answers nothing, and the walk lists the text as missing).
export type Walking<T = void> = Generator<string | undefined, T, unknown>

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

// How a waiting walk hands the loop back. A host with no global timer (a sandboxed hooks worker) passes its own
// sleep; without either, a resolved promise is the fallback, which lets no I/O or timer run.
const timer = (globalThis as { setTimeout?: (run: () => void, ms: number) => unknown }).setTimeout
/** What a walk waits on when it hands the loop back. */
export type Wait = () => Promise<unknown>
let yielder: Wait = timer
  ? () => new Promise<void>((resolve) => timer(resolve, 0))
  : () => Promise.resolve()
export const setYielder = (wait: Wait) => {
  yielder = wait
}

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
export const tick = async (wait: Wait = yielder) => {
  yields += 1
  await aside(wait)
}
export const aside = async <T>(wait: () => Promise<T>): Promise<T> => {
  const parked = parkFrames()
  const kept = reading.splice(0)
  try {
    return await wait()
  } finally {
    reading.splice(0)
    reading.push(...kept)
    parked()
    sliceFrom = performance.now()
  }
}

export const driveAsync = async <T>(walk: Walking<T>, wait?: Wait): Promise<T> => {
  while (true) {
    const step = walk.next()
    if (step.done) {
      return step.value
    }
    if (step.value === undefined) {
      await tick(wait)
    }
  }
}
