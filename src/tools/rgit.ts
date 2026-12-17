// `rgit` as a git front end, as a tool rule: pass it as `scriptOf`'s fourth argument, `{ tools: [rgit] }`, to read its verbs as git's.
import type { ToolRule } from '../shellNodes.ts'

// rgit's globals are `--json` and `-C DIR`. `push` is read as a push though rgit has no such verb, so a guard
// refuses the spelling; `land` and `release` push only by their flags, which a consumer reads for itself.
export const rgit: ToolRule = {
  name: 'rgit',
  gitLike: { valueOpts: new Set(['-C']), pushVerbs: new Set(['push']) },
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
