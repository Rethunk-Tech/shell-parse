import { gitVerb } from './shellCall.ts'
import type { Call, Word } from './shellNodes.ts'
import { isLongOpt } from './shellWords.ts'

// Flags whose next word is their value, so a `-h` or `-n` there is data (`-o -n`).
const VALUE_LONG = ['push-option', 'receive-pack', 'exec', 'repo', 'message', 'recurse-submodules']
// A bundle whose first value letter is its last (`-uo`): an attached value (`-oci.skip`) is no next-word value.
const ENDS_VALUE_LETTER = /^-[A-Za-lnp-z]*[om]$/u
const BUNDLE = /^-[A-Za-z]+$/u

// The letters of a bundled short flag (`-fn`) up to the first one that takes a value, which swallows the rest.
export const bundled = (v: string | undefined): string[] => {
  if (v === undefined || !BUNDLE.test(v)) {
    return []
  }
  const letters = [...v.slice(1)]
  const stop = letters.findIndex((l) => l === 'o' || l === 'm')
  return stop < 0 ? letters : letters.slice(0, stop)
}

// Whether `v` takes the next word as its value: a long value flag (or a prefix of one), or a bundle
// whose letters end on `o` or `m` (`-uo`).
export const takesValue = (v: string | undefined): boolean =>
  v !== undefined &&
  !v.includes('=') &&
  (VALUE_LONG.some((n) => isLongOpt(v, n)) || (BUNDLE.test(v) && ENDS_VALUE_LETTER.test(v)))

const SUBTREE_VALUE_BUNDLE = /^-[A-OQ-Zac-ln-z]*[Pbm]$/
const SUBTREE_VALUE = ['prefix', 'annotate', 'branch', 'onto', 'message']

// Whether a word of `git subtree` is an option taking the next word as its value (`-P lib`, `--prefix lib`).
export const subtreeTakesValue = (v: string | undefined): boolean =>
  v !== undefined &&
  (SUBTREE_VALUE_BUNDLE.test(v) || (!v.includes('=') && SUBTREE_VALUE.some((n) => isLongOpt(v, n))))

// The index of `git subtree`'s subcommand among its words: its own options come first and `-P lib` / `--prefix lib`
// take a value, so the first plain word is not always the subcommand.
export const subtreeAt = (args: Word[]): number => {
  for (let i = 0; i < args.length; i++) {
    const v = args[i]?.value ?? ''
    if (subtreeTakesValue(v)) {
      i += 1
    } else if (!v.startsWith('-')) {
      return i
    }
  }
  return -1
}

export type PushForm = 'push' | 'send' | 'subtree'

/** Which push verb a call runs: `git push`, a git front end's push verb (`rgit land`), `git send-pack` or `git subtree push`. */
export const pushForm = (call: Call): PushForm | undefined => {
  const g = gitVerb(call)
  const pushVerbs = call.tool?.gitLike?.pushVerbs
  if (call.name !== 'git' && call.tool?.gitLike !== undefined) {
    return g?.verb !== undefined && pushVerbs?.has(g.verb) === true ? 'push' : undefined
  }
  if (g?.verb === 'push') {
    return 'push'
  }
  if (g?.verb === 'send-pack') {
    return 'send'
  }
  if (call.name === 'git' && g?.verb === 'subtree') {
    const args = call.argv.slice(g.at + 1)
    return args[subtreeAt(args)]?.value === 'push' ? 'subtree' : undefined
  }
  return undefined
}

// The words after a call's push verb.
const pushArgs = (call: Call): Word[] | undefined => {
  const form = pushForm(call)
  const g = gitVerb(call)
  if (form === undefined || g === undefined) {
    return undefined
  }
  const args = call.argv.slice(g.at + 1)
  return form === 'subtree' ? args.slice(subtreeAt(args) + 1) : args
}

/**
 * Whether a call sends commits: a push, not `-h`/`--help` (which print help) or a dry run (`-n`, `--dry-run`,
 * bundled `-fn`; as in git the last of it and `--no-dry-run` decides). Reading stops at `--`.
 */
export const isPush = (call: Call): boolean => {
  const args = pushArgs(call)
  if (args === undefined) {
    return false
  }
  let dry = false
  for (const [i, { value: v }] of args.entries()) {
    if (v === '--') {
      break
    }
    if (takesValue(args[i - 1]?.value)) {
      continue
    }
    const letters = bundled(v)
    if ((v !== undefined && isLongOpt(v, 'help')) || letters.includes('h')) {
      return false
    }
    if ((v !== undefined && isLongOpt(v, 'dry-run')) || letters.includes('n')) {
      dry = true
    } else if (v !== undefined && isLongOpt(v, 'no-dry-run')) {
      dry = false
    }
  }
  return !dry
}
