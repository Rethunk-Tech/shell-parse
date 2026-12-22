// The directories git checks files out into: a clone, a new worktree, and where its -C options move it.

import { operandWords, type Words } from './outputWords.ts'
import { gitVerb } from './shellCall.ts'
import type { Call } from './shellNodes.ts'
import { joinPath } from './shellPath.ts'

// The directory git's leading -C options move to, or ''.
export const gitDir = (c: Call) => {
  const end = c.name === 'git' ? (gitVerb(c)?.at ?? 0) : 0
  let dir = ''
  for (let i = 1; i < end; i++) {
    const next = c.argv[i + 1]
    if (c.argv[i]?.value === '-C' && next !== undefined) {
      dir = dir === '' || next.text.startsWith('/') ? next.text : `${dir}/${next.text}`
    }
  }
  return dir
}
const HOMED = /^[/~]/u
export const movedTo = (dir: string, path: string) =>
  dir === '' || HOMED.test(path) ? path : `${dir}/${path}`
const CLONE_VALUES = new Set(
  '-b --branch -c --config -j --jobs -o --origin -u --upload-pack --bundle-uri --depth --filter --reference --reference-if-able --ref-format --revision --separate-git-dir --server-option --shallow-exclude --shallow-since --template'.split(
    ' ',
  ),
)
const WORKTREE_VALUES = new Set(['-b', '-B', '--reason'])
const REPO_NAME = /([^/:]+?)(?:\.git)?\/*$/u
const clonedInto = (args: Words) => {
  const [repo, dir] = operandWords(args, CLONE_VALUES)
  return dir?.value ?? REPO_NAME.exec(repo?.value ?? '')?.[1]
}
// The directory git clone makes and fills.
export const clonedDir = (c: Call) => {
  const values = c.argv.map((a) => a.value)
  if (c.name === 'gh' && values[1] === 'repo' && values[2] === 'clone') {
    return clonedInto(c.argv.slice(3))
  }
  const found = gitVerb(c)
  const dir = found?.verb === 'clone' ? clonedInto(c.argv.slice(found.at + 1)) : undefined
  return dir === undefined ? undefined : movedTo(gitDir(c), dir)
}
/** The worktree a `git worktree add` makes, and the directory git runs in, whose checkout has the same files. */
export const worktreeMade = (c: Call) => {
  const found = gitVerb(c)
  const [verb, ...rest] = c.argv.slice((found?.at ?? 0) + 1)
  if (found?.verb !== 'worktree' || verb?.value !== 'add') {
    return []
  }
  const named = operandWords(rest, WORKTREE_VALUES)[0]?.value
  const repo = joinPath(c.cwd, gitDir(c) || '.')
  const dir = named === undefined ? undefined : joinPath(repo, named)
  return dir === undefined || repo === undefined ? [] : [{ dir, repo }]
}
