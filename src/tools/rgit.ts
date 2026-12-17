// `rgit` as a git front end, as a tool rule: pass it as `scriptOf`'s fourth argument, `{ tools: [rgit] }`, to read its verbs as git's.
import type { ToolRule } from '../shellNodes.ts'

// rgit's globals are `--json` and `-C DIR`; `land` and `release` push, and rgit has no `push` verb.
export const rgit: ToolRule = {
  name: 'rgit',
  gitLike: { valueOpts: new Set(['-C']), pushVerbs: new Set(['land', 'release']) },
}

// The verbs that only read.
export const READ_ONLY_RGIT = new Set([
  'diff',
  'show',
  'blame',
  'log',
  'context',
  'symbols',
  'find',
])
