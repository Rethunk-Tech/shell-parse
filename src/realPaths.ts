// Answers the paths a command asks `realpath`, `readlink -f` and `pwd -P` for, through the caller's reader.

import { walkCalls as commandsOf } from './envArray.ts'
import { READ_ONLY_GIT } from './readOnly.ts'
import { realPathAsked } from './realPathAsked.ts'
import { commandsOfAsync } from './shell.ts'
import { gitVerb } from './shellCall.ts'
import { type Call, DYN, type Script, type WalkOptions } from './shellNodes.ts'
import { type WriteOptions, writtenBy, writtenDirs } from './writes.ts'

type Resolver = { realpath?(path: string): Promise<string> }
// Programs that may make, move or remove a symlink their words do not name.
const RELINKS = new Set(['git', 'ln', 'mv', 'rename', 'rm', 'rmdir', 'stow', 'unlink'])
const holds = (dir: string, path: string) =>
  path === dir || path.startsWith(dir.endsWith('/') ? dir : `${dir}/`)
// Whether what the command does before the call that asks may change where the path leads.
const mayRelink = (before: Call[], path: string, writes: WriteOptions | undefined) => {
  const written = before.some(
    (c) => RELINKS.has(c.name) && !READ_ONLY_GIT.has(gitVerb(c)?.verb ?? ''),
  )
    ? undefined
    : writtenBy(before, writes)
  return (
    written === undefined ||
    [...written, ...before.flatMap(writtenDirs)].some((p) => p.includes(DYN) || holds(p, path))
  )
}
// Resolves the paths `realpath` is asked for; true when an answer changed, so the command is walked again.
async function resolveAsked(
  script: Script,
  calls: Call[],
  reader: Resolver,
  writes: WriteOptions | undefined,
) {
  const real = script.real ?? new Map<string, string>()
  let changed = false
  for (const [i, c] of reader.realpath ? calls.entries() : []) {
    const path = realPathAsked(c)
    if (path === undefined || real.get(path) === '') {
      continue
    }
    // Another pass of a loop, or a job beside it, may run what comes later first.
    const before = c.loop || c.background ? calls : calls.slice(0, i)
    const moved = mayRelink(before, path, writes)
    if (moved || !real.has(path)) {
      const found = moved ? '' : await reader.realpath?.(path).catch(() => '')
      real.set(path, found?.startsWith('/') ? found : '')
      changed = true
    }
  }
  script.real = real
  return changed
}

// A container's symlinks are its own.
const hostCalls = (script: Script, walk: WalkOptions) =>
  commandsOf(script, walk).filter((c) => !c.remote)
/** Walks the command until no answer spells another path to ask for, at most `rounds` times more. */
export async function commandsResolved(
  script: Script,
  walk: WalkOptions,
  {
    reader,
    writes,
    rounds,
  }: { reader: Resolver; writes: WriteOptions | undefined; rounds: number },
) {
  await commandsOfAsync(script, walk)
  for (let left = rounds; left > 0; left--) {
    if (!(await resolveAsked(script, hostCalls(script, walk), reader, writes))) {
      return
    }
    await commandsOfAsync(script, walk)
  }
}
