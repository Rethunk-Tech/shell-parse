// The `gate` command runner as a tool rule: pass it as `scriptOf`'s fourth argument, `{ tools: [gate] }`, to read the command gate runs.
import { handedRaw } from '../runners.ts'
import type { Piece, ToolRule, Word } from '../shellNodes.ts'

// gate's flags that take the next word, and the words it claims as its own rather than a command.
const GATE_VALUE_FLAG = /^--?(?:log|tail|timeout|budget|mem|jobs|j|skip|result)$/u
const GATE_VERBS = new Set([
  'actions-allowed',
  'completion',
  'man',
  'doctor',
  'fix',
  'limits',
  'record',
  'run',
  'quick',
])
// `gate [-C dir] [flags] CMD...` runs CMD; a verb of gate's own, or no command, runs nothing.
const pieces = (args: Word[]): Piece[] => {
  let i = 0
  let dir: Word | undefined
  const handed = (from: number): Piece[] => [
    { ...handedRaw(args.slice(from)), ...(dir && { dir }) },
  ]
  while (i < args.length) {
    const v = args[i]?.value ?? ''
    if (v === '--') {
      return handed(i + 1)
    }
    if (!v.startsWith('-')) {
      return GATE_VERBS.has(v) ? [] : handed(i)
    }
    if (v === '-C') {
      dir = args[i + 1]
    }
    i += v === '-C' || GATE_VALUE_FLAG.test(v) ? 2 : 1
  }
  return []
}

export const gate: ToolRule = { name: 'gate', pieces }
