// A Bash command as shfmt (mvdan/sh) parses it, read as the calls a shell would run.
// It spawns nothing: the caller runs `shfmt --to-json` and passes each parse in.
// biome-ignore lint/style/noExcessiveLinesPerFile: Branch evaluation belongs with the walk.
import { ansiC } from './ansi.ts'
import { callFunction, textId } from './callWalk.ts'
import { containerRun } from './containers.ts'
import { closeUnwritten, forgetSince, type Recorded, recorded, recordFileOps } from './fileOps.ts'
import { readsJobFiles } from './launcherScripts.ts'
import { markSplit, nthArg, splitAt } from './positionals.ts'
import { runnerPieces } from './runners.ts'
import {
  expandingHas,
  MAX_DEPTH,
  MAX_FUNCTION_DEPTH,
  noteFunctionDepth,
  noteTextDepth,
  peek,
  touchedName,
  trackedMap,
  trackedSet,
} from './scopeReads.ts'
import { fileScriptOf } from './scriptFile.ts'
import { aliasText, defineAliases } from './shellAlias.ts'
import {
  gitCommand,
  gitConfigOf,
  gitVerb,
  noteStdin,
  readsStdin,
  SHELLS,
  shellFlags,
} from './shellCall.ts'
import { completing, plainTree } from './shellComplete.ts'
import {
  declaredAttributes,
  EVALED,
  evaluatedDecl,
  evaluatedNames,
  forget,
  forgetAll,
  HELD,
  printfTarget,
  READS,
  readTargets,
  rewritten,
} from './shellEval.ts'
import {
  bindNames,
  declareFunction,
  dropUncalled,
  isDefinitionCall,
  noteExportedFunctions,
  noteFollowed,
  noteUnread,
  setsOption,
  unwalked,
} from './shellExport.ts'
import { braceExpand, fieldsOf } from './shellFields.ts'
import {
  BODY_LISTS,
  CALLS_CUT,
  type Call,
  type CallList,
  type Dialect,
  DYN,
  fromNestedKey,
  MAX_CALLS,
  many,
  type Node,
  nestedKey,
  one,
  opName,
  type Piece,
  pipelineStages,
  type Redirect,
  type Repeat,
  type Script,
  type ShellEnv,
  str,
  type ToolRule,
  unquotedPart,
  type WalkOptions,
  type Word,
  walkNodes,
} from './shellNodes.ts'
import { cdTo, isCdFlag, joinPath } from './shellPath.ts'
import {
  bindScope,
  callOf,
  feedOf,
  readsScript,
  scriptArgs,
  scriptRuns,
  shellFromPipe,
  shellFromRedirect,
  shellParams,
  stdinOf,
} from './shellPieces.ts'
import {
  anyIn,
  assignsOf,
  type Ctx,
  cloneScope,
  declaredWord,
  homeOf,
  literalOf,
  MAYBE,
  peel,
  range,
  redirect,
  type Scope,
  srcOf,
  UNKNOWN_MARK,
  type W,
  word,
  ZSH_PREFIXES,
} from './shellWords.ts'
import { listOf, MAX_EXPANSIONS, memoWalk, noteRead, walkedFile } from './walkMemo.ts'
import {
  type Answer,
  aside,
  drain,
  driveAsync,
  overSlice,
  tick,
  type Wait,
  type Walking,
  YIELD_EVERY,
} from './walkSteps.ts'
import { known } from './zshTypes.ts'

// A function never runs inside itself, so its depth is the number of distinct functions chained: a harness script has dozens.
const MAX_UNROLL = 16
const NAME = /^[A-Za-z_]\w*$/u
const GLOB = /[*?[{]/u
// `$1`, `${1}` or `${1:-word}`, quoted or not.
const POSITIONAL_WORD =
  /^(?<q>"?)\$(?:(?<bare>[1-9])|\{(?<n>[1-9])(?::-(?<or>[a-zA-Z0-9_./-]*))?\})\k<q>$/u
const LITERAL_WORD = /^[a-zA-Z0-9_./-]+$/u

// A name set only on a path that may not have run keeps its value, but a default for it can no longer be settled.
const markMaybe = (to: Scope, name: string) => {
  if (!name.startsWith('\0')) {
    to.env.set(MAYBE + name, '')
  }
}
// Which of two definitions of an alias stands is the run's to say.
const forgetAliases = (to: Scope, after: Scope) => {
  for (const [k, v] of to.aliases) {
    if (after.aliases.has(k) && after.aliases.get(k) !== v) {
      to.aliases.set(k, DYN)
    }
  }
}
const forgetArrays = (to: Scope, after: Scope, keepFresh: boolean) => {
  for (const keys of [to.arrays?.keys() ?? [], after.arrays?.keys() ?? []]) {
    for (const k of keys) {
      const now = JSON.stringify(peek(to.arrays ?? new Map<string, string[]>(), k))
      const was = JSON.stringify(peek(after.arrays ?? new Map<string, string[]>(), k))
      const changed =
        (now !== was || touchedName('arrays', k)) &&
        JSON.stringify(to.arrays?.get(k)) !== JSON.stringify(after.arrays?.get(k))
      if (changed && !(keepFresh && !after.arrays?.has(k))) {
        to.arrays?.delete(k)
        to.env.set(k, DYN)
      }
    }
  }
}
// What a body that may have run (or run again) changed is unknown afterwards.
// A name the body set that nothing held before (`cd d && S=/t; rm $S`) keeps its value for a body that may not
// have run, read as its author wrote it; in a loop it is what the next pass starts with, so it is unknown.
const forgetChanged = (to: Scope, after: Scope, keepFresh: boolean) => {
  // A name in both is visited twice and the second visit changes nothing, so no union set is built.
  // Only a name that differs, or one written since the frame began, is read from `after`: an untouched name is
  // the same in both, whatever its value.
  for (const keys of [to.env.keys(), after.env.keys()]) {
    for (const k of keys) {
      const differs = peek(to.env, k) !== peek(after.env, k)
      if (
        (differs || touchedName('env', k)) &&
        to.env.get(k) !== after.env.get(k) &&
        !(keepFresh && !after.env.has(k))
      ) {
        to.env.set(k, DYN)
      } else if (keepFresh && !after.env.has(k) && to.env.has(k)) {
        markMaybe(to, k)
      }
    }
  }
  forgetAliases(to, after)
  forgetArrays(to, after, keepFresh)
  if (to.cwd !== after.cwd) {
    to.cwd = undefined
  }
  if (to.positional !== after.positional) {
    to.positional = undefined
  }
}
const joinEnv = (to: Scope, other: Scope) => {
  for (const k of new Set([...to.env.keys(), ...other.env.keys()])) {
    const mine = to.env.get(k)
    const theirs = other.env.get(k)
    if (mine === theirs) {
      continue
    }
    if (mine === undefined || theirs === undefined) {
      to.env.set(k, mine ?? theirs ?? DYN)
      markMaybe(to, k)
    } else {
      to.env.set(k, DYN)
    }
  }
  for (const k of new Set([...(to.arrays?.keys() ?? []), ...(other.arrays?.keys() ?? [])])) {
    if (JSON.stringify(to.arrays?.get(k)) !== JSON.stringify(other.arrays?.get(k))) {
      to.arrays?.delete(k)
      to.env.set(k, DYN)
    }
  }
}
// Merges the scope another branch ended in into this one: what differs is one of the two, so unknown, and a name
// only one of them holds keeps its value.
const join = (w: W, to: Scope, other: Scope) => {
  joinEnv(to, other)
  for (const trap of w.traps ?? []) {
    if (trap.ctx.scope === other) {
      trap.ctx = { ...trap.ctx, scope: to }
    }
  }
  for (const [k, v] of other.aliases) {
    to.aliases.set(k, to.aliases.has(k) && to.aliases.get(k) !== v ? DYN : v)
  }
  for (const [k, v] of other.funcs) {
    if (!to.funcs.has(k)) {
      to.funcs.set(k, v)
    }
  }
  for (const k of other.exported) {
    to.exported.add(k)
  }
  to.cwd = to.cwd === other.cwd ? to.cwd : undefined
  if (JSON.stringify(to.positional) !== JSON.stringify(other.positional)) {
    to.positional = undefined
  }
}
// The scope and the files as they stood after a list's first command, which always runs.
type First = { scope: Scope; files: Recorded }
const LEAVES = new Set(['exit', 'return'])
// True for a statement that is one `exit` or `return`: past it, what stood before it did not fail.
const leaves = (s: Node | undefined) => {
  const cmd = s && one(s, 'Cmd')
  const [first] = cmd?.Type === 'CallExpr' ? many(cmd, 'Args') : []
  return first !== undefined && LEAVES.has(literalOf(first) ?? '')
}
const SKIPS = new Set([...LEAVES, 'break', 'continue'])
const firstWord = (s: Node | undefined) => {
  const cmd = s && one(s, 'Cmd')
  const [first] = cmd?.Type === 'CallExpr' ? many(cmd, 'Args') : []
  return first && literalOf(first)
}
const lastStmt = (s: Node | undefined) => {
  const cmd = s && one(s, 'Cmd')
  return cmd?.Type === 'Block' ? many(cmd, 'Stmts').at(-1) : s
}
// Whether what follows the statement is skipped once it runs: it jumps, or calls a function that ends in exit.
const abandons = (ctx: Ctx, s: Node | undefined) => {
  const name = firstWord(lastStmt(s)) ?? ''
  return SKIPS.has(name) || firstWord(lastStmt(ctx.scope.funcs.get(name)?.body)) === 'exit'
}
// What differs from `start` to `end` is unknown in `to`.
const spoil = (to: Scope, start: Scope, end: Scope) => {
  for (const keys of [start.env.keys(), end.env.keys()]) {
    for (const k of keys) {
      if (peek(start.env, k) !== peek(end.env, k)) {
        to.env.set(k, DYN)
        to.arrays?.delete(k)
      }
    }
  }
  to.cwd = start.cwd === end.cwd ? to.cwd : undefined
  to.positional = start.positional === end.positional ? to.positional : undefined
}
// Walks the path taken when what changed from `changed[0]` to `changed[1]` may not have happened (the right of
// ||, else). A path that ends in a jump keeps what it saw to itself: past it, the other path's state stands.
function* failed(
  ctx: Ctx,
  changed: [Scope, Scope],
  last: Node | undefined,
  run: (c: Ctx) => Walking,
): Walking {
  if (!abandons(ctx, last)) {
    spoil(ctx.scope, ...changed)
    yield* run(ctx)
    return
  }
  const scope = cloneScope(ctx.scope)
  spoil(scope, ...changed)
  const start = cloneScope(scope)
  yield* run({ ...ctx, scope })
  spoil(ctx.scope, start, scope)
}
// Walks an && / || list. A write on an && chain is read as made by what follows on that chain; the right side of
// || runs when the left side stopped part way, so nothing written past its first command is certain there.
function* andOr(w: W, ctx: Ctx, cmd: Node): Walking<First> {
  const side = function* (c: Ctx, s: Node | undefined): Walking<First | undefined> {
    const inner = s && one(s, 'Cmd')
    if (s && inner?.Type === 'BinaryCmd' && opName(inner) !== '|' && !many(s, 'Redirs').length) {
      return yield* andOr(w, c, inner)
    }
    yield* stmtsIn(w, c, s ? [s] : [])
    return
  }
  const now = (): First => ({ scope: cloneScope(ctx.scope), files: recorded(w.script) })
  const before = cloneScope(ctx.scope)
  const first = (yield* side(ctx, one(cmd, 'X'))) ?? now()
  const or = opName(cmd) === '||' && !leaves(one(cmd, 'Y'))
  if (or) {
    forgetSince(w.script, first.files)
  }
  const between = recorded(w.script)
  const right = one(cmd, 'Y')
  if (opName(cmd) === '||') {
    const left = cloneScope(ctx.scope)
    yield* failed(ctx, [before, cloneScope(ctx.scope)], right, function* (c) {
      yield* side(c, right)
    })
    // The right side ran only where the left failed: what both set is one of the two.
    forgetChanged(ctx.scope, left, true)
  } else {
    yield* side(ctx, right)
  }
  if (or) {
    forgetSince(w.script, between)
  }
  return first
}
// A body that may not run: what it changed (a variable, the directory, the positional parameters, a file) is
// unknown afterwards.
function* maybe(w: W, ctx: Ctx, run: () => Walking): Walking {
  const before = cloneScope(ctx.scope)
  const files = recorded(w.script)
  yield* run()
  forgetChanged(ctx.scope, before, true)
  forgetSince(w.script, files)
}
// A loop body is walked once for every pass, so a trial walk (its calls dropped) finds what one pass changes
// (a variable, the directory, the positional parameters) and the walk that counts starts without it. A trial
// walk runs the loops inside it once, which keeps nested loops from multiplying the work.
function* loopPass(w: W, ctx: Ctx, run: (c: Ctx) => Walking): Walking {
  if (!ctx.dry) {
    const trial = { ...ctx, scope: cloneScope(ctx.scope), dry: true }
    const kept = w.out.calls.length
    yield* run(trial)
    w.out.calls.length = kept
    forgetChanged(ctx.scope, trial.scope, false)
  }
  yield* run(ctx)
}
const LOOPS = new Set(['ForClause', 'WhileClause'])
// Whether a call `return`s, or `break`s or `continue`s past the `loops` loops inside the statement holding it.
const jumpCall = (args: Node[], loops: number) => {
  const [name, level] = args.map((a) => literalOf(a))
  if (name === 'return') {
    return true
  }
  const count = args.length > 1 ? Number(level) || Number.POSITIVE_INFINITY : 1
  return (name === 'break' || name === 'continue') && count > loops
}
// Whether running `n` can skip what follows it in its list. A subshell, pipeline or declaration keeps its own.
const mayJump = (n: Node | undefined, loops = 0): boolean => {
  if (!n || n.Background === true) {
    return false
  }
  const cmd = one(n, 'Cmd') ?? n
  const inside = LOOPS.has(String(cmd.Type)) ? loops + 1 : loops
  const any = (nodes: (Node | undefined)[]) => nodes.some((x) => mayJump(x, inside))
  switch (cmd.Type) {
    case 'CallExpr':
      return jumpCall(many(cmd, 'Args'), loops)
    case 'BinaryCmd':
      return opName(cmd) !== '|' && any([one(cmd, 'X'), one(cmd, 'Y')])
    case 'CaseClause':
      return any(many(cmd, 'Items').flatMap((i) => many(i, 'Stmts')))
    case 'TimeClause':
      return any([one(cmd, 'Stmt')])
    case 'Subshell':
    case 'FuncDecl':
    case 'CoprocClause':
      return false
    default:
      // A block, loop, if, or an else node, which carries no type.
      return any(BODY_LISTS.flatMap((key) => many(cmd, key))) || mayJump(one(cmd, 'Else'), inside)
  }
}
function* stmtsIn(w: W, ctx: Ctx, stmts: Node[]): Walking {
  for (const [i, s] of stmts.entries()) {
    yield* stmt(w, ctx, s)
    if (i + 1 < stmts.length && mayJump(s)) {
      yield* maybe(w, ctx, () => stmtsIn(w, ctx, stmts.slice(i + 1)))
      return
    }
  }
}
// Whether a call listed after `last` carries the redirect. Read back to `last` itself, not to an index: a function
// call retires its definition's calls, which moves the ones after them.
// Outside a definition, the calls a definition walk made do not count: a call to the function retires them.
const carried = (
  { calls }: W['out'],
  last: Call | undefined,
  r: Redirect,
  defining: boolean | undefined,
) => {
  for (let i = calls.length - 1; i >= 0 && calls[i] !== last; i -= 1) {
    const c = calls[i] as Call
    if (c.redirects.includes(r) && (defining || !isDefinitionCall(c))) {
      return true
    }
  }
  return false
}
function* stmt(w: W, ctx: Ctx, s: Node): Walking<Call | undefined> {
  w.steps += 1
  if (w.steps % YIELD_EVERY === 0 && overSlice()) {
    yield
  }
  if (w.out.calls.length >= MAX_CALLS) {
    // Past the cap the rest of the script is unread, like a text that did not parse.
    w.script.nested.set(CALLS_CUT, undefined)
    return
  }
  const c = s.Background === true ? { ...ctx, background: true, scope: cloneScope(ctx.scope) } : ctx
  const own = many(s, 'Redirs').map((r) => redirect(w, c, r))
  const cmd = one(s, 'Cmd')
  const inner = { ...c, redirects: [...own, ...c.redirects] }
  if (cmd?.Type === 'CallExpr') {
    return yield* callExpr(w, inner, cmd, own)
  }
  const last = w.out.calls.at(-1)
  // A cd inside the compound does not move where its own redirects opened.
  const { cwd } = c.scope
  if (cmd) {
    yield* compound(w, { ...inner, input: stdinOf(own, c) }, cmd)
  }
  // The shell opens a redirect whether or not a command runs under it, so one no call carries is a call with no words.
  if (own[0] && !carried(w.out, last, own[0], c.defining)) {
    const call = callOf(
      inner,
      { argv: [], wrappers: [], tools: w.script.tools },
      new Map(),
      range(c, s),
    )
    w.out.calls.push(call)
    // `> file` alone (or on `[[ a ]]`) still truncates file; an append leaves what is there for the file ops to add to.
    if (own.some((r) => r.op === '>' || r.op === '>|' || r.op === '&>')) {
      noteFileOps(w, call, own, inner)
    }
  } else if (own[0] && !c.defining && !c.remote) {
    closeUnwritten(w, own, cwd)
  }
  return
}

function* pipeline(w: W, ctx: Ctx, cmd: Node): Walking {
  const id = w.out.pipes
  w.out.pipes += 1
  let feed: Piece | undefined
  const stages = pipelineStages(cmd)
  for (const [stage, s] of stages.entries()) {
    const pipes = [...ctx.pipes, { id, stage }]
    const before = w.out.calls.length
    // A later stage reads its pipe, not the stdin of a compound around the pipeline.
    const input = stage > 0 ? undefined : ctx.input
    const scope = cloneScope(ctx.scope)
    const call = yield* stmt(w, { ...ctx, scope, pipes, stdin: feed, input }, s)
    // Under lastpipe the last stage runs in this shell, when job control is off.
    if (stage === stages.length - 1 && ctx.scope.env.has(LASTPIPE)) {
      forgetChanged(ctx.scope, scope, false)
    }
    // A compound stage (`(echo x) | sh`) returns no call: what its calls print is what it writes on.
    feed = echoed(ctx, call, feedOf(call, w.out.calls.slice(before)))
  }
}
// Under xpg_echo, echo reads backslash escapes with no -e.
const echoed = (ctx: Ctx, call: Call | undefined, feed: Piece | undefined): Piece | undefined =>
  feed && call?.name === 'echo' && ctx.scope.env.has(XPG_ECHO)
    ? { text: ansiC(feed.text, 'b'), base: undefined }
    : feed
// The if and case statements of a walk where a known positional ruled a branch out.
const prunedIn = new WeakMap<W, WeakSet<Node>>()
const notePruned = (w: W, n: Node) => {
  const set = prunedIn.get(w) ?? new WeakSet<Node>()
  prunedIn.set(w, set.add(n))
}
const prunedWithin = (w: W, body: Node | Node[]) => {
  let found = false
  walkNodes(body, (n) => {
    found ||= prunedIn.get(w)?.has(n) === true
    return found
  })
  return found
}
// Whether a child shell's text that is already being read gets its one further read.
const rereads = (w: W, key: string, file: Node | undefined) =>
  file !== undefined &&
  w.chain.indexOf(key) === w.chain.lastIndexOf(key) &&
  prunedWithin(w, many(file, 'Stmts'))
// Set in a scope where `shopt -s nocasematch` may be on: a pattern that differs only in case then matches.
const NOCASE = '\0nocasematch'
// The other options that change what a later command reads as, noted the same way.
const XPG_ECHO = '\0xpg_echo'
const LASTPIPE = '\0lastpipe'
const POSIX = '\0posix'
const SHOPTS = new Map([
  ['nocasematch', NOCASE],
  ['xpg_echo', XPG_ECHO],
  ['lastpipe', LASTPIPE],
])
const noteShopts = (ctx: Ctx, args: Word[]) => {
  for (const { value } of args) {
    const mark = SHOPTS.get(value ?? '')
    if (mark !== undefined) {
      ctx.scope.env.set(mark, '')
    }
  }
}
const sameFolded = (a: string, b: string) => a !== b && a.toLowerCase() === b.toLowerCase()
const foldsCase = (ctx: Ctx, cmd: Node, value: string, target: string) =>
  cmd.Type === 'TestClause' && ctx.scope.env.has(NOCASE) && sameFolded(value, target)
const positionalValue = (ctx: Ctx, n: Node | undefined) => {
  const m = n && POSITIONAL_WORD.exec(range(ctx, n).raw)?.groups
  if (!(m && ctx.scope.positional)) {
    return
  }
  const value = nthArg(ctx.scope.positional, Number(m.bare ?? m.n))
  return value.includes(DYN) ? undefined : value || (m.or ?? '')
}
const literalWord = (ctx: Ctx, n: Node | undefined) => {
  if (!n) {
    return
  }
  const raw = range(ctx, n).raw
  return LITERAL_WORD.test(raw) ? raw : undefined
}
const condition = (w: W, ctx: Ctx, stmts: Node[]) => {
  const s = stmts[0]
  if (stmts.length !== 1 || !s || s.Negated || s.Background || many(s, 'Redirs').length) {
    return
  }
  const cmd = one(s, 'Cmd')
  let left: Node | undefined
  let right: Node | undefined
  let op: string | undefined
  if (cmd?.Type === 'TestClause') {
    const expr = one(cmd, 'X')
    if (expr?.Type !== 'BinaryTest') {
      return
    }
    left = one(expr, 'X')
    right = one(expr, 'Y')
    op = str(expr, 'Op')
  } else if (cmd?.Type === 'CallExpr' && many(cmd, 'Assigns').length === 0) {
    const args = many(cmd, 'Args')
    if (
      args.length !== 5 ||
      ctx.scope.funcs.has('[') ||
      ctx.scope.aliases.has('[') ||
      w.script.env?.functions.has('[') ||
      w.script.env?.aliases.has('[') ||
      range(ctx, args[0] ?? {}).raw !== '[' ||
      range(ctx, args[4] ?? {}).raw !== ']'
    ) {
      return
    }
    left = args[1]
    right = args[3]
    op = range(ctx, args[2] ?? {}).raw
    if (!(left && range(ctx, left).raw.startsWith('"'))) {
      return
    }
  }
  const value = positionalValue(ctx, left)
  const target = literalWord(ctx, right)
  if (value === undefined || target === undefined || !['=', '==', '!='].includes(op ?? '')) {
    return
  }
  if (cmd && foldsCase(ctx, cmd, value, target)) {
    return
  }
  return op === '!=' ? value !== target : value === target
}
function* ifClause(w: W, ctx: Ctx, n: Node | undefined): Walking {
  if (n) {
    const cond = many(n, 'Cond')
    const result = cond.length ? condition(w, ctx, cond) : true
    if (cond.length && result !== undefined) {
      notePruned(w, n)
    }
    const before = cloneScope(ctx.scope)
    yield* stmtsIn(w, ctx, cond)
    const tested = cloneScope(ctx.scope)
    const branch = (c: Ctx, run: (c: Ctx) => Walking) =>
      result === undefined ? maybe(w, c, () => run(c)) : run(c)
    // The branch taken when the condition failed: else, or then under `!`.
    const negated = cond.length === 1 && cond[0]?.Negated === true
    const taken = (at: Ctx, fails: boolean, last: Node | undefined, run: (c: Ctx) => Walking) =>
      fails ? failed(at, [before, tested], last, (c) => branch(c, run)) : branch(at, run)
    if (result !== false) {
      const then = many(n, 'Then')
      yield* taken(ctx, negated, then.at(-1), (c) => stmtsIn(w, c, then))
    }
    const other = one(n, 'Else')
    if (result !== true && other) {
      // Where both may run, else starts from what the condition left, not from what then set.
      const alt = result === undefined ? { ...ctx, scope: cloneScope(tested) } : ctx
      yield* taken(alt, !negated, many(other, 'Then').at(-1), (c) => ifClause(w, c, other))
      if (alt !== ctx) {
        join(w, ctx.scope, alt.scope)
      }
    }
  }
} // A loop over written-out words runs its body once per word; otherwise the variable is only known at run.
// A written-out brace list in a for item (`d{1,2}`, never a quoted one) is the words it stands for.
const QUOTED_OR_EXPANDING = /['"\\$`]/u
const braced = (item: Word, home: string | undefined): Word[] => {
  const out = QUOTED_OR_EXPANDING.test(item.raw) ? undefined : braceExpand(item.raw)
  return out
    ? out.map((raw) => {
        const tilde = home !== undefined && (raw === '~' || raw.startsWith('~/'))
        // Another tilde (`~root`, `~+`) names a directory not read here.
        const kept = raw.startsWith('~') ? DYN : raw
        const v = tilde ? home + raw.slice(1) : kept
        const value = v.includes(DYN) ? undefined : v
        return { ...item, raw, text: v, value, script: { text: v, base: undefined } }
      })
    : [item]
}
function* forClause(w: W, ctx: Ctx, cmd: Node): Walking {
  const loop = one(cmd, 'Loop')
  const body = many(cmd, 'Do')
  const name = str(one(loop, 'Name'), 'Value')
  const items = many(loop, 'Items').flatMap((i) =>
    fieldsOf(word(w, ctx, i)).flatMap((f) => braced(f, homeOf(w, ctx))),
  )
  const literal =
    one(loop, 'InPos') !== undefined &&
    items.length > 0 &&
    items.length <= MAX_UNROLL &&
    items.every((i) => i.value !== undefined && !GLOB.test(i.raw) && !GLOB.test(i.value))
  // A for body runs again for every word, so a command in it repeats as a loop's does.
  const bodyCtx = { ...ctx, loop: true, bounded: literal && (!ctx.loop || ctx.bounded === true) }
  // `select` reads the chosen line into REPLY.
  if (cmd.Select === true) {
    forget(ctx, 'REPLY')
  }
  if (loop?.Type !== 'WordIter' || name === undefined) {
    anyIn(w, ctx, loop)
    yield* maybe(w, ctx, () => loopPass(w, bodyCtx, (c) => stmtsIn(w, c, body)))
    return
  }
  const jumps = body.some((s) => mayJump(s))
  const unrolled = function* (c: Ctx): Walking {
    for (const [i, value] of (literal ? items.map((x) => x.value ?? DYN) : [DYN]).entries()) {
      // A pass that may break leaves what it set: the next pass may not run.
      const before = i > 0 && jumps ? cloneScope(c.scope) : undefined
      c.scope.env.set(name, value)
      c.scope.arrays?.delete(name)
      yield* stmtsIn(w, { ...bodyCtx, scope: c.scope, dry: c.dry }, body)
      if (before) {
        forgetChanged(c.scope, before, false)
      }
    }
  }
  // A for over written-out words runs at least once; any other may run no pass.
  if (literal) {
    yield* unrolled(ctx)
  } else {
    yield* maybe(w, ctx, () => loopPass(w, ctx, unrolled))
  }
}
function* caseArms(
  w: W,
  ctx: Ctx,
  {
    items,
    reached,
    sure,
    apart,
  }: { items: Node[]; reached: boolean[]; sure: boolean; apart: boolean },
): Walking {
  const entry = apart ? cloneScope(ctx.scope) : undefined
  let walked = false
  for (const [i, item] of items.entries()) {
    anyIn(w, ctx, item.Patterns)
    if (!reached[i]) {
      continue
    }
    const at = entry && walked ? { ...ctx, scope: cloneScope(entry) } : ctx
    walked = true
    const run = () => stmtsIn(w, at, many(item, 'Stmts'))
    yield* sure ? run() : maybe(w, at, run)
    if (at !== ctx) {
      join(w, ctx.scope, at.scope)
    }
  }
}
function* compound(w: W, ctx: Ctx, cmd: Node): Walking {
  switch (cmd.Type) {
    case 'BinaryCmd':
      if (opName(cmd) === '|') {
        yield* pipeline(w, ctx, cmd)
      } else {
        // The first command always ran; a later one may not have.
        const first = yield* andOr(w, ctx, cmd)
        forgetChanged(ctx.scope, first.scope, true)
        // A chain ending in `||` had its left side settled there.
        forgetSince(w.script, first.files, true)
      }
      break
    case 'Subshell':
      yield* stmtsIn(w, { ...ctx, scope: cloneScope(ctx.scope) }, many(cmd, 'Stmts'))
      break
    case 'Block':
      yield* stmtsIn(w, ctx, many(cmd, 'Stmts'))
      break
    case 'IfClause':
      yield* ifClause(w, ctx, cmd)
      break
    case 'WhileClause':
      yield* maybe(w, ctx, () =>
        loopPass(w, { ...ctx, loop: true, bounded: false }, (c) =>
          stmtsIn(w, c, [...many(cmd, 'Cond'), ...many(cmd, 'Do')]),
        ),
      )
      break
    case 'ForClause':
      yield* forClause(w, ctx, cmd)
      break
    case 'CaseClause': {
      anyIn(w, ctx, one(cmd, 'Word'))
      const items = many(cmd, 'Items')
      const value = positionalValue(ctx, one(cmd, 'Word'))
      const folds = ctx.scope.env.has(NOCASE)
      // Whether a known word takes the arm: undefined when a pattern of it is no plain word and none is the word.
      const takes = (item: Node) => {
        const patterns = many(item, 'Patterns').map((p) =>
          range(ctx, p).raw === '*' ? value : literalWord(ctx, p),
        )
        if (value === undefined || patterns.includes(value)) {
          return value === undefined ? undefined : true
        }
        return patterns.some((p) => p === undefined || (folds && sameFolded(p, value)))
          ? undefined
          : false
      }
      // Under `;&` and `;;&` a later arm runs too.
      const stops = items.every((item) => item.Op === ';;' || item.Op === undefined)
      const arms = items.map((item) => (stops ? takes(item) : undefined))
      const taken = arms.indexOf(true)
      const reached = arms.map((a, i) => a !== false && (taken < 0 || i <= taken))
      const sure = reached.filter(Boolean).length === 1 && taken >= 0
      if (reached.includes(false)) {
        notePruned(w, cmd)
      }
      // Arms that end in `;;` exclude each other: each starts from the state the word left.
      yield* caseArms(w, ctx, { items, reached, sure, apart: stops && !sure })
      break
    }
    case 'FuncDecl':
      yield* declareFunction(w, ctx, cmd)
      break
    case 'TimeClause':
    case 'CoprocClause': {
      // A coproc is a child shell: what it changes stays its own.
      const scope = cmd.Type === 'CoprocClause' ? cloneScope(ctx.scope) : ctx.scope
      yield* stmtsIn(
        w,
        { ...ctx, scope },
        [one(cmd, 'Stmt')].filter((s) => s !== undefined),
      )
      break
    }
    case 'DeclClause': {
      const prefix = assignsOf(w, ctx, many(cmd, 'Assigns'))
      evaluatedDecl(w, ctx, many(cmd, 'Args'))
      const assigns = assignsOf(w, ctx, many(cmd, 'Args'))
      const node = { ...cmd, Args: [...many(cmd, 'Args'), ...namesOnly(cmd, assigns)] }
      bindNames(w, ctx, node, new Map([...keptPrefix(cmd, prefix), ...assigns]))
      listAssigns(w, ctx, cmd, new Map([...prefix, ...assigns]))
      noteExportedFunctions(w, ctx, cmd, w.out.calls.at(-1))
      declareAttributes(w, ctx, cmd)
      rewritten(ctx, assigns.keys(), w)
      break
    }
    default: {
      // A compound shape not named above still runs the statement lists it holds.
      const bodies = BODY_LISTS.flatMap((key) => many(cmd, key))
      if (bodies.length > 0) {
        yield* stmtsIn(w, ctx, bodies)
      } else {
        anyIn(w, ctx, cmd)
      }
    }
  }
}

// `A=1 export A` keeps A=1 after the command, as readonly and local do; declare and typeset keep it only in a function.
const keptPrefix = (cmd: Node, prefix: Map<string, string>) => {
  const keeps = !['declare', 'typeset'].includes(str(one(cmd, 'Variant'), 'Value') ?? '')
  return many(cmd, 'Args').flatMap((a): [string, string][] => {
    const name = str(one(a, 'Name'), 'Value') ?? ''
    const value = prefix.get(name)
    return value === undefined ? [] : [[name, keeps ? value : DYN]]
  })
}
// Stand-in arguments for the names a declaration's quoted words assign, so a local keeps them to its function.
const namesOnly = (cmd: Node, assigns: Map<string, string>): Node[] => {
  const written = new Set(many(cmd, 'Args').map((a) => str(one(a, 'Name'), 'Value')))
  return [...assigns.keys()].flatMap((k) => (written.has(k) ? [] : [{ Name: { Value: k } }]))
}
const DECLARES = new Set(['export', 'declare', 'typeset', 'local', 'readonly'])
const DECLARE_LOOKUP = /^-\w*[fFp]/u
const DECLARE_GLOBAL = /^-\w*g/u
const bareTarget = (n: Node): [string, undefined] => [str(one(n, 'Name'), 'Value') ?? '', undefined]
// `builtin export A=2`,`command local "A=2"`: the shell parses these as plain calls.
const declareCall = (w: W, ctx: Ctx, variant: string, args: Word[]) => {
  const flags = args.map((a) => a.text).filter((t) => t.startsWith('-') || t.startsWith('+'))
  if (flags.some((f) => DECLARE_LOOKUP.test(f))) {
    return
  }
  const assigns = new Map<string, string>()
  const bare: Node[] = []
  for (const { text } of args) {
    declaredWord(ctx, text, assigns)
    if (NAME.test(text)) {
      bare.push({ Naked: true, Name: { Value: text } })
    }
  }
  const global = flags.some((f) => DECLARE_GLOBAL.test(f))
  const node = {
    // `-g` shadows nothing, as readonly does not.
    Variant: { Value: global ? 'readonly' : variant },
    Args: [...bare, ...[...assigns.keys()].map((k) => ({ Name: { Value: k } }))],
  }
  bindNames(w, ctx, node, assigns)
  declaredAttributes(
    ctx,
    readonlyFlags(variant, flags),
    [...assigns, ...bare.map((b) => bareTarget(b))],
    w,
  )
  rewritten(ctx, assigns.keys(), w)
  const marks = flags.some((f) => f.startsWith('-') && f.includes('x'))
  const unmarks = flags.some(
    (f) => (f.startsWith('+') && f.includes('x')) || (variant === 'export' && f.includes('n')),
  )
  for (const k of [...assigns.keys(), ...bare.map((b) => str(one(b, 'Name'), 'Value') ?? '')]) {
    if (unmarks) {
      ctx.scope.exported.delete(k)
    } else if (marks) {
      ctx.scope.exported.add(k)
    }
  }
}
const readonlyFlags = (variant: string | undefined, flags: string[]) =>
  variant === 'readonly' ? [...flags, '-r'] : flags
const declareAttributes = (w: W, ctx: Ctx, cmd: Node) => {
  const flags: string[] = []
  const targets: [string, string | undefined][] = []
  for (const a of many(cmd, 'Args')) {
    const name = str(one(a, 'Name'), 'Value')
    const value = one(a, 'Value')
    if (name !== undefined) {
      const given = a.Naked !== true && value ? range(ctx, value).raw : undefined
      targets.push([name, given])
    } else if (value) {
      flags.push(range(ctx, value).raw)
    }
  }
  const variant = str(one(cmd, 'Variant'), 'Value')
  declaredAttributes(ctx, readonlyFlags(variant, flags), targets, w)
}
const SUBSCRIPT = /\[.*$/u
const listAssigns = (w: W, ctx: Ctx, n: Node, assigns: Map<string, string>): undefined => {
  w.out.calls.push(
    callOf(ctx, { argv: [], wrappers: [], tools: w.script.tools }, assigns, range(ctx, n)),
  )
}
const SPECIAL_BUILTINS = new Set(
  ': . break continue eval exec exit export readonly return set shift source times trap unset'.split(
    ' ',
  ),
)
// Under posix mode the assignments before a special builtin stay.
const keepSpecial = (ctx: Ctx, call: Call, assigns: Map<string, string>) => {
  if (ctx.scope.env.has(POSIX) && SPECIAL_BUILTINS.has(call.name)) {
    for (const [k, v] of assigns) {
      ctx.scope.env.set(k, v)
    }
  }
}
// `BASH_ALIASES[a]=x` defines an alias, and `BASH_CMDS[q]=path` hashes a name, as `alias` and `hash -p` do.
const TABLES = new Set(['BASH_ALIASES', 'BASH_CMDS'])
const tableAssigns = (w: W, ctx: Ctx, cmd: Node) => {
  for (const a of many(cmd, 'Assigns')) {
    const key = one(a, 'Index')
    const value = one(a, 'Value')
    if (TABLES.has(str(one(a, 'Name'), 'Value') ?? '') && key && value) {
      ctx.scope.aliases.set(word(w, ctx, key).text, word(w, ctx, value).text)
    }
  }
}
// An assignment with no command. HOME comes in exported, so a child shell reads what it is set to here.
const bindBare = (w: W, ctx: Ctx, cmd: Node, assigns: Map<string, string>) => {
  bindNames(w, ctx, cmd, assigns)
  rewritten(ctx, assigns.keys(), w)
  if (assigns.has('HOME')) {
    ctx.scope.exported.add('HOME')
  }
}
// A glob in a program name or git verb picks the word at run time.
const UNQUOTED_GLOB = /^[^'"\\]*[*?[][^'"\\]*$/u
// `[` alone is the test program.
const unquotedGlob = (wd: Word) => wd.raw !== '[' && UNQUOTED_GLOB.test(wd.raw)
const runOnly = (wd: Word): Word => ({ ...wd, text: DYN, value: undefined })
// Walks `run` as this shell with the call's prefix assignments set and exported; each comes back after it.
function* bound({ scope }: Ctx, assigns: Map<string, string>, run: () => Walking): Walking {
  const saved = [...assigns].map(([k, v]) => {
    const was = [k, scope.env.get(k), scope.exported.has(k)] as const
    scope.env.set(k, v)
    scope.exported.add(k)
    return was
  })
  yield* run()
  for (const [k, value, exported] of saved) {
    if (value === undefined) {
      scope.env.delete(k)
    } else {
      scope.env.set(k, value)
    }
    if (!exported) {
      scope.exported.delete(k)
    }
  }
}
function* runPieces(
  w: W,
  ctx: Ctx,
  call: Call,
  { input, outer }: { input: Redirect | undefined; outer: string[] },
): Walking {
  // A trap handler and a mapfile callback run in this shell and see its unexported names.
  const sameShell = call.name === 'trap' || call.name === 'mapfile' || call.name === 'readarray'
  for (const piece of runnerPieces(call)) {
    // The handler only runs at the signal: clone so its cd and assignments do not reach later calls.
    const inner = call.name === 'trap' ? { ...ctx, scope: cloneScope(ctx.scope) } : ctx
    const opts = {
      sameShell,
      via: call.name,
      outer,
      cwd: pieceCwd(call.cwd, piece),
      fed: handedOn(PASSES_STDIN.has(call.name), ctx, input),
    }
    const from = w.out.calls.length
    yield* nest(w, inner, piece, opts)
    if (call.name === 'trap') {
      noteTrap(w, ctx, call, {
        inner: inner.scope,
        from,
        run: (at) => nest(w, at, piece, { ...opts, cwd: at.scope.cwd }),
      })
    }
  }
}
function* callExpr(w: W, ctx: Ctx, cmd: Node, own: Redirect[]): Walking<Call | undefined> {
  const assigns = assignsOf(w, ctx, many(cmd, 'Assigns'), many(cmd, 'Args').length === 0)
  const words = many(cmd, 'Args').flatMap((a) => fieldsOf(word(w, ctx, a)))
  tableAssigns(w, ctx, cmd)
  if (words.length === 0) {
    bindBare(w, ctx, cmd, assigns)
    return listAssigns(w, ctx, cmd, assigns)
  }
  const peeled = peel(words)
  for (const [k, v] of peeled.assigns) {
    assigns.set(k, v)
  }
  const [head] = peeled.argv
  if (head && unquotedGlob(head)) {
    peeled.argv[0] = runOnly(head)
  }
  const call = callOf(ctx, { ...peeled, tools: w.script.tools }, assigns, range(ctx, cmd))
  const verb = gitVerb(call)
  const verbWord = verb && call.argv[verb.at]
  if (verbWord && unquotedGlob(verbWord)) {
    call.argv[verb.at] = runOnly(verbWord)
  }
  w.out.calls.push(call)
  noteUnread(ctx, call)
  const input = stdinOf(own, ctx)
  noteStdin(call, input)
  noteFileOps(w, call, own, ctx)
  builtin(w, ctx, call)
  keepSpecial(ctx, call, assigns)
  holdRead(ctx, call, input)
  defineAliases(ctx.scope, call)
  const run = scriptRun(w, call, own, ctx)
  const script = run && call.name === 'zsh' ? { ...run, dialect: 'zsh' as const } : run
  call.opaqueStdin =
    script === undefined &&
    (shellFromPipe(call, own, ctx) || shellFromRedirect(call, input)) &&
    !readsJobFiles(call, w.out.calls)
  const outer = [...ctx.outer, ...call.wrappers.map((x) => x.name)]
  if (script) {
    const args = call.argv.slice(1)
    const { i, dashC } = shellFlags(args)
    if (
      SHELLS.has(call.name) &&
      dashC &&
      args[i]?.value !== undefined &&
      ctx.depth < MAX_DEPTH &&
      w.script.nested.get(nestedKey(script.text, script.dialect)) !== undefined
    ) {
      call.parsedScript = true
    }
    const runs = scriptRuns(call)
    // eval and source run in this shell; every other script runs in a child process.
    const here = call.name === 'eval' || runs === 'source'
    yield* bound(ctx, here ? assigns : new Map(), () =>
      nest(w, ctx, script, {
        sameShell: call.name === 'eval',
        via: ctx.via,
        outer,
        runs,
        args: scriptArgs(call),
        params: SHELLS.has(call.name) && script.file === undefined ? shellParams(call) : undefined,
        unset: envDropped(ctx, call),
        cwd: pieceCwd(call.cwd, script),
        fed: handedOn(SHELLS.has(call.name) && dashC, ctx, input),
        assigns: here ? undefined : assigns,
      }),
    )
  }
  forgetUnread(ctx, call)
  yield* runPieces(w, ctx, call, { input, outer })
  yield* inContainer(w, ctx, call, input)
  const name = words[0]?.value ?? ''
  const isFunction = ctx.scope.funcs.has(name) || w.script.env?.functions.has(name)
  yield* bound(ctx, isFunction ? assigns : new Map(), () =>
    expand(w, { ...ctx, input }, call, words[0]),
  )
  yield* gitAlias(w, ctx, call)
  return call
}

const ENV_UNSET = /^(?:-[iv0]*u|--unset=)(?<name>\w*)$/u
const ENV_EMPTY = /^(?:-|-[v0]*i[iv0]*|--ignore-environment)$/u
const NAMES_WRITTEN = /\$\{?([A-Za-z_]\w*)/gu
// The names `env -u NAME` and `env -i` (every name the script's text reads) keep from the command they run.
const envDropped = (ctx: Ctx, call: Call) =>
  call.wrappers
    .filter((x) => x.name === 'env')
    .flatMap(({ words }) =>
      words.flatMap((x, i) => {
        const v = x.value ?? ''
        if (i > 0 && ENV_EMPTY.test(v)) {
          return [...ctx.src.text.matchAll(NAMES_WRITTEN)].map((m) => m[1] ?? '')
        }
        const name = ENV_UNSET.exec(v)?.groups?.name
        const given = name === '' ? words[i + 1]?.value : name
        return given === undefined ? [] : [given]
      }),
    )
const EXIT_SIGNALS = new Set(['EXIT', 'exit', '0'])
const exitOnly = (call: Call) =>
  call.argv
    .slice(call.argv[1]?.value === '--' ? 3 : 2)
    .every((a) => EXIT_SIGNALS.has(a.value ?? ''))
const shown = (calls: Call[]) =>
  JSON.stringify(calls.map((c) => [c.cwd, c.argv.map((a) => a.text)]))
const noteTrap = (
  w: W,
  ctx: Ctx,
  call: Call,
  { inner, from, run }: { inner: Scope; from: number; run: (at: Ctx) => Walking },
) => {
  // What a signal or DEBUG handler changes may or may not have happened by any later command.
  if (!exitOnly(call)) {
    forgetChanged(ctx.scope, inner, true)
  }
  if (!ctx.dry) {
    w.traps?.push({ ctx, listed: shown(w.out.calls.slice(from)), run })
  }
}
// A handler runs later than its trap line, with what the shell holds by then: it is read again with the state the
// shell ends in, and listed again where that changes its calls.
function* lateTraps(w: W): Walking {
  // A copy: a handler that sets its own trap again would be read for ever.
  for (const { ctx, listed, run } of [...(w.traps ?? [])]) {
    const from = w.out.calls.length
    yield* run({ ...ctx, scope: cloneScope(ctx.scope) })
    if (shown(w.out.calls.slice(from)) === listed) {
      w.out.calls.length = from
    }
  }
}
// A container's shell starts with none of this one's names.
const containerScope = (cwd: string | undefined): Scope => ({
  env: trackedMap('env', [['HOME', DYN]]),
  exported: trackedSet(['HOME']),
  cwd,
  funcs: trackedMap('funcs'),
  aliases: trackedMap('aliases'),
  arrays: trackedMap('arrays'),
})
function* inContainer(w: W, ctx: Ctx, call: Call, input: Redirect | undefined): Walking {
  const run = containerRun(call)
  if (run) {
    const { piece, remote, cwd } = run
    const inner = { ...ctx, scope: containerScope(cwd ?? undefined), remote }
    yield* nest(w, inner, piece, {
      sameShell: false,
      via: call.name,
      cwd,
      fed: { stdin: ctx.stdin, input },
    })
  }
}
const noteFileOps = (w: W, call: Call, own: Redirect[], ctx: Ctx) => {
  if (!ctx.remote) {
    recordFileOps(w, call, own, ctx)
  }
}
const changesPositionals = (args: Word[]) => {
  for (let i = 0; i < args.length; i += 1) {
    const value = args[i]?.value
    if (
      value === '--' ||
      value === undefined ||
      !(value.startsWith('-') || value.startsWith('+'))
    ) {
      return true
    }
    if (value === '-' || value === '+') {
      return i + 1 < args.length
    }
    if (value.includes('o')) {
      i += 1
    }
  }
  return false
}
// The names read, mapfile and printf -v assign are no longer known.
const forgetAssigned = (ctx: Ctx, call: Call, args: Word[]) => {
  if (call.name === 'printf') {
    for (const { value } of printfTarget(args)) {
      forget(ctx, (value ?? '').replace(SUBSCRIPT, ''))
    }
    return
  }
  if (call.name === 'getopts') {
    for (const name of [args[1]?.value ?? '', 'OPTARG', 'OPTIND']) {
      forget(ctx, name)
    }
    return
  }
  const targets = readTargets(call.name, args)
  if (targets.length === 0) {
    forget(ctx, call.name === 'read' ? 'REPLY' : 'MAPFILE')
  }
  for (const { value } of targets) {
    const name = value?.replace(SUBSCRIPT, '')
    if (name !== undefined && NAME.test(name)) {
      forget(ctx, name)
    }
  }
}
// What `read` took from a here-string or heredoc, kept for arithmetic that reaches the name later.
const holdRead = (ctx: Ctx, call: Call, input: Redirect | undefined) => {
  const text = input?.body?.text
  if (call.name === 'read' && text !== undefined && EVALED.test(text)) {
    for (const { value } of readTargets(call.name, call.argv.slice(1))) {
      ctx.scope.env.set(HELD + value, text)
    }
  }
}
// The positional parameters after `shift [N]`; a shift past the last one fails and drops none.
const shifted = (positional: string[] | undefined, args: Word[]) => {
  const n = args.length === 0 ? 1 : Number(args[0]?.value)
  if (positional === undefined || args.length > 1 || !Number.isInteger(n) || n < 0) {
    return
  }
  const at = splitAt(positional)
  // Dropping a word of unknown count leaves none of the rest in a known place.
  if (at !== undefined && n > at) {
    return
  }
  return n <= positional.length
    ? markSplit(positional.slice(n), at === undefined ? undefined : at - n)
    : positional
}
// Where a piece runs: the call's directory, or the one its own `dir` names (null when only the run knows it).
const pieceCwd = (cwd: string | undefined, { dir }: Piece) => {
  if (dir === undefined) {
    return cwd
  }
  return dir.value === undefined ? null : joinPath(cwd, dir.value)
}
const unsetNames = (ctx: Ctx, args: Word[]) => {
  for (const a of args) {
    const name = a.value ?? ''
    if (SUBSCRIPT.test(name)) {
      // One element is gone; which ones remain is not tracked.
      forget(ctx, name.replace(SUBSCRIPT, ''))
    } else {
      ctx.scope.env.delete(name)
      ctx.scope.exported.delete(name)
      ctx.scope.arrays?.delete(name)
    }
  }
}
const PATHNAME_GLOB = /[*?[]/u
// Where cd, pushd and popd leave the shell, with the $PWD and $OLDPWD that follow.
const changeDir = (w: W, ctx: Ctx, call: Call, args: Word[]) => {
  const { scope } = ctx
  const [target] = args.filter((a) => !isCdFlag(a.value))
  let to: string | undefined
  if (target) {
    to = target.value === '-' && call.name === 'cd' ? scope.env.get('OLDPWD') : target.value
  } else if (call.name === 'cd') {
    to = call.assigns.get('HOME') ?? homeOf(w, ctx)
  }
  const from = scope.cwd
  const globbed = target !== undefined && PATHNAME_GLOB.test(unquotedPart(target.raw))
  scope.cwd =
    call.name === 'popd' || to?.includes(DYN) || globbed ? undefined : cdTo(scope, call.assigns, to)
  scope.env.set('OLDPWD', from ?? DYN)
  // An assigned PWD is overwritten, so it reads from cwd again.
  scope.env.delete('PWD')
}
const setBuiltin = (ctx: Ctx, args: Word[]) => {
  const values = args.map((a) => a.value)
  ctx.scope.allexport = setsOption(values, 'a', 'allexport') ?? ctx.scope.allexport
  ctx.scope.noclobber = setsOption(values, 'C', 'noclobber') ?? ctx.scope.noclobber
  if (values.includes('posix')) {
    ctx.scope.env.set(POSIX, '')
  }
  if (args[0]?.value === '--') {
    // `set -- $x` with a known x sets the positional parameters to its words.
    const rest = args.slice(1)
    ctx.scope.positional = rest.every((a) => a.value !== undefined && !unquotedGlob(a))
      ? rest.map((a) => a.value as string)
      : undefined
  } else if (changesPositionals(args)) {
    ctx.scope.positional = undefined
  }
}
// Under env, sudo and the like the word is a program in a child process, which changes nothing here.
const forked = ({ wrappers }: Call) =>
  wrappers.some(({ name }) => name !== 'command' && name !== 'builtin' && !ZSH_PREFIXES.has(name))
// What cd, read and unset change for the rest of the command.
const builtin = (w: W, ctx: Ctx, call: Call) => {
  const args = call.argv.slice(1)
  evaluatedNames(w, ctx, call)
  if (forked(call)) {
    return
  }
  if (call.name === 'cd' || call.name === 'pushd' || call.name === 'popd') {
    changeDir(w, ctx, call, args)
  } else if (READS.has(call.name) || call.name === 'printf' || call.name === 'getopts') {
    forgetAssigned(ctx, call, args)
  } else if (DECLARES.has(call.name)) {
    declareCall(w, ctx, call.name, args)
  } else if (call.name === 'shopt') {
    noteShopts(ctx, args)
  } else if (call.name === 'set') {
    setBuiltin(ctx, args)
  } else if (call.name === 'shift') {
    ctx.scope.positional = shifted(ctx.scope.positional, args)
  } else if (call.name === 'unset') {
    unsetNames(ctx, args)
  }
}
// `. "$LIB"` and `eval "$X"`: code of this shell that only the run knows. A source of a known path is read, or
// reported unread.
const forgetUnread = (ctx: Ctx, call: Call) => {
  if (runsUnread(call)) {
    forgetAll(ctx)
  }
}
const runsUnread = (call: Call) => {
  const args = call.argv.slice(call.argv[1]?.value === '--' ? 2 : 1)
  if (call.name === 'eval') {
    return args.some((a) => a.value === undefined)
  }
  return scriptRuns(call) === 'source' && args[0] !== undefined && args[0].value === undefined
}
// The script a shell call runs: its -c string, a script file, else its stdin; eval's arguments.
const scriptRun = (w: W, call: Call, own: Redirect[], ctx: Ctx): Piece | undefined => {
  const input = stdinOf(own, ctx)
  // A heredoc or here-string that wins stdin beats any file an earlier redirect names.
  if (input?.body && readsScript(call)) {
    return input.body
  }
  const run = fileScriptOf(w, call)
  if (run) {
    return run
  }
  const args = call.argv.slice(1)
  if (call.name === 'eval') {
    const rest = args[0]?.value === '--' ? args.slice(1) : args
    const [only] = rest
    // eval joins its arguments and runs the result: a word's value, not the quotes that made it one word.
    return rest.length === 1 && only
      ? only.script
      : { text: rest.map((a) => a.value ?? a.raw).join(' '), base: undefined }
  }
  const stdinBody = () => (input ? input.body : ctx.stdin)
  if (readsStdin(call, args)) {
    return stdinBody()
  }
  if (!SHELLS.has(call.name)) {
    return
  }
  const { i, dashC, dashS } = shellFlags(args)
  if (dashC) {
    return args[i]?.script
  }
  // A lone `-` reads the script from stdin, like -s.
  return dashS || i >= args.length || args[i]?.value === '-' ? stdinBody() : undefined
}
// What a sourced file leaves in the shell that read it.
const handBack = (
  to: Scope,
  from: Scope,
  given: string[] | undefined,
  bash: string | undefined,
) => {
  to.cwd = from.cwd
  to.allexport = from.allexport
  to.noclobber = from.noclobber
  // A file given words of its own leaves the caller's in place, unless it replaced or shifted them.
  if (given === to.positional) {
    to.positional = from.positional
  } else if (from.positional !== given) {
    to.positional = undefined
  }
  if (bash === undefined) {
    to.env.delete('BASH_SOURCE')
  } else {
    to.env.set('BASH_SOURCE', bash)
  }
}
const spelledFile = ({ file, spelled = DYN }: Piece) => (file === undefined ? undefined : spelled)
// Has a text not parsed yet parsed where the walk meets it, when the walk is a completing one.
function* askFor(w: W, ctx: Ctx, key: string): Walking {
  if (ctx.depth < MAX_DEPTH && !w.script.nested.has(key)) {
    if (w.script.ready?.has(key)) {
      w.script.nested.set(key, w.script.ready.get(key))
      return
    }
    const answer = (yield key) as Answer | undefined
    if (answer) {
      w.script.nested.set(key, answer.tree)
    }
  }
}
// Programs that hand the command they are given their own stdin.
const PASSES_STDIN = new Set(['ssh', 'flock', 'script', 'su', 'runuser', 'sg'])
const handedOn = (passes: boolean, { stdin }: Ctx, input: Redirect | undefined) =>
  passes ? { stdin, input } : undefined
// What a child's command line gives its state.
// A dropped name is set to nothing: one the walk does not hold reads as inherited.
const childState = (
  scope: Scope,
  {
    args,
    unset = [],
    assigns,
  }: {
    args?: Word[] | undefined
    unset?: string[] | undefined
    assigns?: Map<string, string> | undefined
  },
) => {
  for (const name of unset) {
    if (!assigns?.has(name)) {
      scope.env.set(name, '')
    }
  }
  if (args?.some((a, i) => a.value === 'nocasematch' && args[i - 1]?.value === '-O')) {
    scope.env.set(NOCASE, '')
  }
}
function* nest(
  w: W,
  ctx: Ctx,
  piece: Piece,
  {
    sameShell,
    via,
    outer = ctx.outer,
    runs,
    args,
    params,
    assigns,
    unset,
    cwd = ctx.scope.cwd,
    fed,
  }: {
    sameShell: boolean
    via: string | undefined
    outer?: readonly string[]
    // How the call reads its script file: run as a program or by a shell (own $0), or sourced.
    runs?: 'program' | 'source'
    args?: Word[]
    // $0 and $1.. of a shell's `-c` or stdin text.
    params?: ReturnType<typeof shellParams> | undefined
    // The call's prefix assignments: they reach the child process, unexported names in the parent do not.
    assigns?: Map<string, string>
    // The names `env -u` or `env -i` keeps from the child.
    unset?: string[] | undefined
    // null: the directory is unknown (a computed `gate -C`), where undefined takes this shell's.
    cwd?: string | undefined | null
    // The stdin the text's commands read: the call's own, unless the text itself came from it.
    fed?: Pick<Ctx, 'stdin' | 'input'> | undefined
  },
): Walking {
  // A zsh run's text, and a file it sources or an eval it runs, parses as zsh; a child shell starts over as bash.
  const dialect = piece.dialect ?? (sameShell || runs === 'source' ? ctx.dialect : undefined)
  const text = piece.text.replaceAll(DYN, UNKNOWN_MARK)
  const key = nestedKey(text, dialect)
  yield* askFor(w, ctx, key)
  const file = w.script.nested.get(key)
  // A text that runs itself (a script file naming its own path) repeats what the walk is reading. A child shell
  // is read once more, its positionals unknown, when a known one ruled a branch of the text out.
  const again = w.chain.includes(key)
  if (again && !rereads(w, key, sameShell || runs === 'source' ? undefined : file)) {
    return
  }
  noteTextDepth(ctx.depth)
  // Cut here, or unparsed yet: completion marks the text unparsed instead of reading it as clean.
  if (ctx.depth >= MAX_DEPTH || !file) {
    w.out.missing.add(key)
    return
  }
  // A sourced file runs in this shell's names and directory; the functions and aliases it defines stay its own.
  const sourced = runs === 'source' && !sameShell
  let scope = sameShell ? ctx.scope : cloneScope(ctx.scope, false)
  if (sourced) {
    scope = {
      ...ctx.scope,
      funcs: trackedMap('funcs', ctx.scope.funcs),
      aliases: trackedMap('aliases', ctx.scope.aliases),
    }
  }
  const bash = ctx.scope.env.get('BASH_SOURCE')
  bindScope(scope, ctx.scope, {
    sameShell: sameShell || sourced,
    cwd: cwd ?? undefined,
    assigns,
    file: spelledFile(piece),
    runs,
    args,
    shell: [...w.chain, key].map((t) => textId(w, t)).join(' '),
  })
  childState(scope, { args, unset, assigns })
  if (params) {
    scope.positional = params.positional
    if (params.zero !== undefined) {
      scope.env.set('0', params.zero)
    }
  }
  if (again) {
    scope.positional = undefined
  }
  const inner = {
    ...ctx,
    src: srcOf(text, piece.base),
    depth: ctx.depth + 1,
    scope,
    via,
    outer,
    file: piece.file ?? ctx.file,
    dialect,
    background: ctx.background || piece.background === true,
  }
  const input = sameShell ? ctx.input : undefined
  const run = { ...inner, nested: true, stdin: undefined, redirects: [], input, ...fed }
  const walk = function* (): Walking {
    w.chain.push(key)
    try {
      yield* stmtsIn(w, run, many(file, 'Stmts'))
    } finally {
      w.chain.pop()
    }
  }
  if (sourced) {
    const given = scope.positional
    yield* walk()
    handBack(ctx.scope, scope, given, bash)
    return
  }
  return yield* piece.file === undefined || sameShell ? walk() : walkedFile(w, run, key, walk)
}
// A recursive call is not expanded, unless a known positional ruled a branch of the body out: then the body is
// walked once more with the positionals unknown, as a run that may not happen.
function* recurse(w: W, ctx: Ctx, call: Call, name: string): Walking {
  const fn = ctx.scope.funcs.get(name)
  const again = `again ${name}`
  if (
    !(fn && prunedWithin(w, fn.body)) ||
    expandingHas(ctx.expanding, again) ||
    ctx.fdepth >= MAX_FUNCTION_DEPTH ||
    w.out.expanded >= MAX_EXPANSIONS
  ) {
    return
  }
  w.out.expanded += 1
  expansionRuns += 1
  const deeper = { ...ctx, expanding: new Set([...ctx.expanding, again]), via: name }
  yield* maybe(w, ctx, () =>
    callFunction(
      w,
      { ...deeper, src: { ...fn.src, base: undefined } },
      { body: fn.body, name, argv: call.argv, unknownArgs: true },
    ),
  )
}
// A call to an alias or a function runs what it stands for: a function's body, an alias's words.
function* expand(w: W, ctx: Ctx, call: Call, first: Word | undefined): Walking {
  const name = first?.value
  if (call.wrappers.length > 0 || name === undefined) {
    return
  }
  if (expandingHas(ctx.expanding, name)) {
    yield* recurse(w, ctx, call, name)
    return
  }
  const deeper = { ...ctx, expanding: new Set([...ctx.expanding, name]), via: name }
  const alias =
    first?.raw === name
      ? (ctx.scope.aliases.get(name) ?? w.script.env?.aliases.get(name))
      : undefined
  const fn = ctx.scope.funcs.get(name)
  const shared = w.script.env?.functions.get(name)
  w.out.expanded += fn || shared ? 1 : 0
  expansionRuns += fn || shared ? 1 : 0
  if (alias !== undefined) {
    yield* nest(
      w,
      deeper,
      { text: aliasText(w, ctx, alias, call.argv.slice(1)), base: undefined },
      { sameShell: true, via: name },
    )
  } else if (fn || shared) {
    noteFunctionDepth(ctx.fdepth)
    if (ctx.fdepth >= MAX_FUNCTION_DEPTH) {
      tooDeep(w)
      // The body is not walked, and it may run any word it was given.
      for (const a of call.argv.slice(1)) {
        w.out.missing.add(nestedKey(a.script.text))
      }
    } else if (w.out.expanded > MAX_EXPANSIONS) {
      // The body is not walked: the walk is cut.
      w.script.nested.set(CALLS_CUT, undefined)
      return
    } else if (fn) {
      noteFollowed(call)
      yield* callFunction(
        w,
        { ...deeper, src: { ...fn.src, base: undefined } },
        { body: fn.body, name, argv: call.argv },
      )
    } else if (shared) {
      yield* callFunction(
        w,
        { ...deeper, src: srcOf(shared.text, undefined) },
        { body: shared.body, name, argv: call.argv },
      )
    }
  }
}

// A git alias runs its expansion: git with the alias's words, or a shell (`!`) with its script.
export const SHELL_ALIAS = 'git !'
function* gitAlias(w: W, ctx: Ctx, call: Call): Walking {
  const verb = gitVerb(call)
  const name = verb?.verb?.toLowerCase()
  if (
    !(verb && name) ||
    gitCommand(verb.verb ?? '') ||
    expandingHas(ctx.expanding, `git ${name}`)
  ) {
    return
  }
  const globals = call.argv.slice(0, verb.at)
  const value =
    gitConfigOf(call).get(`alias.${name}`) ??
    gitConfigOf(call).get(`alias.${name}.command`) ??
    ctx.scope.aliases.get(`git alias.${name}`) ??
    w.script.env?.gitAliases?.get(name)
  if (value === undefined) {
    return
  }
  const rest = call.argv.slice(verb.at + 1).map((a) => a.raw)
  const deeper = { ...ctx, expanding: new Set([...ctx.expanding, `git ${name}`]) }
  const shell = value.startsWith('!')
  const text = shell
    ? [value.slice(1), ...rest].join(' ')
    : [...globals.map((g) => g.raw), value, ...rest].join(' ')
  const via = shell ? `${SHELL_ALIAS}${name}` : `git ${name}`
  yield* nest(w, deeper, { text, base: undefined }, { sameShell: !shell, via })
}

// A walk stopped at the call cap holds its final result: nothing read or parsed afterwards is walked.
const cutWalk = (script: Script, calls: readonly unknown[]) =>
  calls.length >= MAX_CALLS && script.nested.has(CALLS_CUT)
const cutAt = new WeakMap<Script, boolean>()
/** Whether the walk that last completed `script` was cut at the call cap (no new walk to tell). */
export const completionCut = (script: Script) => cutAt.get(script) === true

// Past these walks every definition is walked: a chain of such runs would take a walk for each link.
const DEFINITION_WALKS = 3
const EVERY_DEFINITION = { has: () => true }
// Calls nested past the limit: bodies walked from the first definition up are replayed, where a walk down from the
// last call repeats them.
const TOO_DEEP = new Error('calls nest too deep')
const tooDeep = ({ wanted }: W) => {
  if (wanted !== EVERY_DEFINITION) {
    throw TOO_DEEP
  }
}
function* walkOnce(script: Script, opts: WalkOptions, wanted: W['wanted']): Walking<W> {
  const w: W = {
    script,
    opts,
    wanted,
    out: { calls: [], repeats: [], missing: new Set(), pipes: 0, expanded: 0 },
    chain: [],
    traps: [],
    steps: 0,
    // A substitution or eval inside a word is walked to its end: only the statements around it yield.
    stmts: (ctx, stmts) => drain(stmtsIn(w, ctx, stmts)),
    stmt: (ctx, s) => drain(stmt(w, ctx, s)),
    walkStmt: (ctx, s) => stmt(w, ctx, s),
    real: (path) => {
      noteRead(script, path)
      return script.real?.get(path) || undefined
    },
    nest: (ctx, text) =>
      drain(
        nest(w, ctx, { text: `: ${text}`, base: undefined }, { sameShell: false, via: ctx.via }),
      ),
  }
  const env = trackedMap('env', Object.entries(opts.vars ?? {}))
  if (opts.home !== undefined && !env.has('HOME')) {
    env.set('HOME', opts.home)
  }
  const exported = trackedSet(env.keys())
  yield* stmtsIn(
    w,
    {
      src: srcOf(script.text, 0),
      scope: {
        env,
        exported,
        cwd: opts.cwd,
        funcs: trackedMap('funcs'),
        aliases: trackedMap('aliases'),
        arrays: trackedMap('arrays'),
      },
      subst: false,
      loop: false,
      background: false,
      nested: false,
      pipes: [],
      redirects: [],
      stdin: undefined,
      depth: 0,
      fdepth: 0,
      expanding: new Set(),
      outer: [],
      via: undefined,
      file: undefined,
    },
    many(script.file, 'Stmts'),
  )
  yield* lateTraps(w)
  dropUncalled(w)
  return w
}
// A definition is walked only where a run may reach the function other than by a call the walk follows, so a script's
// unused functions cost nothing. Each further walk can meet such a run inside a definition the one before skipped.
// Kept for the script's next walk, once more of its files are read: it reaches the same functions and others.
const wantedIn = new WeakMap<Script, Set<string>>()
function* walkFresh(script: Script, opts: WalkOptions): Walking<W['out']> {
  const wanted = wantedIn.get(script) ?? new Set<string>()
  wantedIn.set(script, wanted)
  try {
    for (let walks = 0; walks < DEFINITION_WALKS; walks += 1) {
      const w = yield* walkOnce(script, opts, new Set(wanted))
      const more = unwalked(w)
      if (more.size === 0) {
        return w.out
      }
      for (const name of more) {
        wanted.add(name)
      }
    }
  } catch (e) {
    if (e !== TOO_DEEP) {
      throw e
    }
  }
  return (yield* walkOnce(script, opts, EVERY_DEFINITION)).out
}

let walkRuns = 0

// Function bodies expanded (a call walks its body again): the test seam that pins a command's expansion cost.
let expansionRuns = 0
export const expansionsRun = () => expansionRuns
// How many walks ran for real (a memo hit is not one): the test seam that pins a command's walks.
export const walksRun = () => walkRuns
const walking = memoWalk(function* (script: Script, opts: WalkOptions) {
  walkRuns += 1
  return yield* walkFresh(script, opts)
})
const walkScript = (script: Script, opts: WalkOptions) => drain(walking(script, opts))

/** Every run in order, as a walk without repeats would list it. */
export const expandRepeats = (list: CallList): Call[] => {
  const out: Call[] = []
  // The repeats that run after each listed call, one inside another first. Spans may overlap: one's run can sit
  // between another and its repeat.
  const due = new Map<number, Repeat[]>()
  const inner = [...list.repeats].sort((x, y) => x.at + x.calls - (y.at + y.calls) || y.at - x.at)
  for (const r of inner) {
    for (const g of r.after) {
      const i = r.at + r.calls - 1 + g
      const at = due.get(i) ?? []
      at.push(r)
      due.set(i, at)
    }
  }
  // A span run again repeats only what lies inside it.
  const emit = (from: number, calls: number, all: boolean) => {
    for (let i = from; i < from + calls; i += 1) {
      out.push(list[i] as Call)
      for (const r of due.get(i) ?? []) {
        if (all || (r.at >= from && r.at + r.calls <= from + calls && r.calls < calls)) {
          emit(r.at, r.calls, false)
        }
      }
    }
  }
  emit(0, list.length, true)
  return out
}
// Every call the command would run, in order: inside substitutions, subshells, loops, conditionals,
// functions, pipelines and the scripts it hands a shell.
export const commandsOf = (script: Script, opts: WalkOptions = {}) => {
  const out = walkScript(script, opts)
  return listOf(out.calls, out.repeats)
}
/** `commandsOf` for a caller that must stay responsive: the walk hands the event loop back every `YIELD_EVERY` statements. */
export const commandsOfAsync = async (script: Script, opts: WalkOptions = {}) => {
  const out = await driveAsync(walking(script, opts), script.wait)
  return listOf(out.calls, out.repeats)
}

// A script text parsed under a dialect; the caller picks the grammar (`shfmt -ln zsh` for 'zsh').
export type Parse = (text: string, dialect?: Dialect) => Node | undefined
export type AsyncParse = (text: string, dialect?: Dialect) => Promise<Node | undefined>
// The walk that finds the texts left to parse reads with the consumer's own options, so it derives the same texts.
const missingWith = (opts?: WalkOptions) =>
  function* (script: Script) {
    const out = yield* walking(script, { ...opts, cwd: opts?.cwd ?? script.cwd })
    const cut = cutWalk(script, out.calls)
    cutAt.set(script, cut)
    return { missing: out.missing, cut }
  }
// A bash text of plain words needs no parser.
const parsed = (text: string, dialect: Dialect) => (dialect === 'zsh' ? undefined : plainTree(text))
const complete = (script: Script, parse: Parse, opts?: WalkOptions) => {
  const run = completing(script, missingWith(opts))
  let step = run.next()
  while (!step.done) {
    if (step.value === undefined) {
      step = run.next()
      continue
    }
    const { text, dialect } = fromNestedKey(step.value)
    step = run.next({ tree: known(parsed(text, dialect) ?? parse(text, dialect), dialect) })
  }
  return step.value
}
export const completeAsync = async (script: Script, parse: AsyncParse, opts?: WalkOptions) => {
  const run = completing(script, missingWith(opts))
  let step = run.next()
  while (!step.done) {
    if (step.value === undefined) {
      await tick(script.wait)
      step = run.next()
      continue
    }
    const { text, dialect } = fromNestedKey(step.value)
    step = run.next({
      tree: known(parsed(text, dialect) ?? (await aside(() => parse(text, dialect))), dialect),
    })
  }
  return step.value
}
export type Read = {
  files?: Map<string, string>
  cwd?: string
  tools?: readonly ToolRule[]
  // The options the consumer will walk with (home, vars, known): completion walks with them too, so it parses the
  // texts that walk derives.
  walk?: WalkOptions
  // What this script's own async walks wait on, in place of the `setYielder` one: a host with several walks in
  // flight can then tell them apart.
  wait?: Wait
}
const scriptWith = (text: string, file: Node, env: ShellEnv | undefined, read?: Read): Script => ({
  text,
  file,
  nested: new Map(),
  env,
  files: read?.files,
  cwd: read?.cwd,
  tools: read?.tools,
  wait: read?.wait,
})
// Parse a command and every script it runs.
export const scriptOf = (text: string, parse: Parse, env?: ShellEnv, read?: Read) => {
  const file = parse(text)
  return file ? complete(scriptWith(text, file, env, read), parse, read?.walk) : undefined
}
export const scriptOfAsync = async (
  text: string,
  parse: AsyncParse,
  env?: ShellEnv,
  read?: Read,
): Promise<Script | undefined> => {
  const file = await parse(text)
  return file ? completeAsync(scriptWith(text, file, env, read), parse, read?.walk) : undefined
}
