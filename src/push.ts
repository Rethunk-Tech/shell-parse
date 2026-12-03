import type { Call, Word } from './shellNodes.ts'
import { gitVerb, isLongOpt } from './shellWords.ts'

// Flags whose next word is their value, so a `-h` or `-n` there is data (`-o -n`).
const VALUE_LONG = ['push-option', 'receive-pack', 'exec', 'repo', 'message']
const BUNDLE = /^-[A-Za-z]+$/u

// The letters of a bundled short flag (`-fn`) up to the first one that takes a value, which swallows the rest.
const bundled = (v: string | undefined): string[] => {
  if (v === undefined || !BUNDLE.test(v)) {
    return []
  }
  const letters = [...v.slice(1)]
  const stop = letters.findIndex((l) => l === 'o' || l === 'm')
  return stop < 0 ? letters : letters.slice(0, stop)
}

// Whether `v` takes the next word as its value: a long value flag (or a prefix of one), or a bundle
// whose letters end on `o` or `m` (`-uo`).
const takesValue = (v: string | undefined): boolean =>
  v !== undefined &&
  !v.includes('=') &&
  (VALUE_LONG.some((n) => isLongOpt(v, n)) || (BUNDLE.test(v) && /[om]$/u.test(v)))

const named = (call: Call, bin: string) => call.name === bin || call.name.endsWith(`/${bin}`)

// The words after a call's push verb, when it runs one: `git push`, `rgit push`, `git-push`,
// `git send-pack`, `git-send-pack` and `git subtree push` all send commits.
const pushArgs = (call: Call): Word[] | undefined => {
  if (named(call, 'git-push') || named(call, 'git-send-pack')) {
    return call.argv.slice(1)
  }
  const g = gitVerb(call)
  if (g?.verb === 'push' || g?.verb === 'send-pack') {
    return call.argv.slice(g.at + 1)
  }
  if (call.name === 'git' && g?.verb === 'subtree') {
    const args = call.argv.slice(g.at + 1)
    const sub = args.findIndex((w) => !(w.value ?? '').startsWith('-'))
    return args[sub]?.value === 'push' ? args : undefined
  }
  return undefined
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
