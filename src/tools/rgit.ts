// `rgit` as a git front end, as a tool rule: pass it in `WalkOptions.tools` to read its verbs as git's.
import type { ToolRule } from '../shellNodes.ts'

// rgit's globals are `--json` and `-C DIR`.
export const rgit: ToolRule = { name: 'rgit', gitLike: { valueOpts: new Set(['-C']) } }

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
