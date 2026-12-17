// Completes a parsed command: parses every script it runs that the first parse did not reach.

import type { Node, Script } from './shellNodes.ts'

const MAX_PASSES = 6

// The loop yields each script text it needs parsed and takes its parse back, so one loop serves a sync and an
// async parser. `missingOf` is the walk that reports the texts not parsed yet.
export function* completing(
  script: Script,
  missingOf: (script: Script) => Set<string>,
): Generator<string, Script, Node | undefined> {
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    // A text already asked for stays as its parse left it (undefined when it did not parse).
    const fresh = [...missingOf(script)].filter((t) => !script.nested.has(t))
    for (const t of fresh) {
      script.nested.set(t, yield t)
    }
    if (fresh.length === 0) {
      break
    }
  }
  // What the walk still wants is unreadable (it did not parse, or the walk cut it at its depth cap), which a
  // consumer should treat as unparsed rather than clean.
  for (const t of missingOf(script)) {
    script.nested.set(t, undefined)
  }
  return script
}
