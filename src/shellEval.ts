// Text a shell evaluates as code: arithmetic, a test, a declared name and `${x@P}` run the `$(...)` they hold,
// even when it sits in single quotes or in a variable.

import {
  type Call,
  DYN,
  many,
  type Node,
  one,
  rawOp,
  str,
  type Word,
  walkNodes,
} from './shellNodes.ts'
import type { Ctx, W } from './shellWords.ts'

export const EVALED = /\$\(|`/u
const IDENT = /[A-Za-z_]\w*/gu
const evalTexts = (ctx: Ctx, node: Node): string[] => {
  const value = str(node, 'Value') ?? ''
  if (node.Type === 'SglQuoted') {
    return [value]
  }
  // `${#x}` is a length: nothing x holds runs.
  if (node.Type === 'ParamExp' && !node.Length) {
    return heldTexts(ctx, str(one(node, 'Param'), 'Value') ?? '')
  }
  if (node.Type !== 'Lit') {
    return []
  }
  const plain = value.replace(ESCAPED, '$1')
  return [...(plain === value ? [] : [plain]), ...namedTexts(ctx, plain)]
}
const ESCAPED = /\\(.)/gsu
// The code a here-string or heredoc `read` stored, under an env key no shell name can spell.
export const HELD = '\0held:'
const POSITIONAL_NAME = /^[1-9]\d*$/u
// What `name` holds, and what the names written in that hold, as arithmetic follows them.
const heldTexts = (ctx: Ctx, name: string, seen = new Set<string>()): string[] => {
  if (seen.has(name)) {
    return []
  }
  seen.add(name)
  const own = POSITIONAL_NAME.test(name)
    ? ctx.scope.positional?.[Number(name) - 1]
    : ctx.scope.env.get(name)
  const texts = [own, ctx.scope.env.get(HELD + name)].filter((t) => t !== undefined)
  return texts.flatMap((t) => [t, ...namedTexts(ctx, t, seen)])
}
const namedTexts = (ctx: Ctx, text: string, seen = new Set<string>()): string[] =>
  (text.match(IDENT) ?? []).flatMap((x) => heldTexts(ctx, x, seen))
// The variable's value is unknown from here on.
export const forget = (ctx: Ctx, name: string) => {
  const target = ctx.scope.env.get(REF + name)
  for (const n of target === undefined ? [name] : [name, target]) {
    ctx.scope.env.set(n, DYN)
    ctx.scope.arrays?.delete(n)
  }
}
// Text the walk could not read ran in this shell: it may have set any variable, function or alias. HOME and PATH
// are kept, since nearly every command depends on them and code that is sourced seldom replaces them.
const OUTLIVES = new Set(['HOME', 'PATH', '0', 'BASH_SOURCE'])
export const UNREAD = '\0unread'
export const forgetAll = (ctx: Ctx) => {
  const { env, arrays } = ctx.scope
  const fixed = (name: string) =>
    name.startsWith('\0') || OUTLIVES.has(name) || env.get(ATTR + name)?.includes('r') === true
  for (const name of [...env.keys()]) {
    if (!fixed(name)) {
      env.set(name, DYN)
    }
  }
  for (const name of [...(arrays?.keys() ?? [])]) {
    if (!fixed(name)) {
      arrays?.delete(name)
    }
  }
  ctx.scope.positional = undefined
  env.set(UNREAD, '1')
}
// Env keys no shell name can spell, so namerefs and attributes are cloned and keyed with the values: what a
// nameref points to, and the -i, -l, -r or -u a name was given.
const REF = '\0ref:'
const ATTR = '\0attr:'
const INTEGER = /^\d+$/u
const SUBSCRIPT = /\[.*$/u
const unchanged = (attr: string, value: string) =>
  !value.includes(DYN) &&
  (!attr.includes('i') || INTEGER.test(value)) &&
  (!attr.includes('l') || value === value.toLowerCase()) &&
  (!attr.includes('u') || value === value.toUpperCase())
// After an assignment: a nameref wrote its target, and an attribute may have changed the value.
export const rewritten = (ctx: Ctx, names: Iterable<string>, w?: W) => {
  for (const name of names) {
    const attr = ctx.scope.env.get(ATTR + name)
    const value = ctx.scope.env.get(name)
    // Under -i the value is arithmetic, which runs what it holds.
    if (attr?.includes('i') && value !== undefined && EVALED.test(value)) {
      w?.nest(ctx, value)
    }
    const changed = attr !== undefined && !unchanged(attr, value ?? DYN)
    if (ctx.scope.env.get(REF + name) === '' && value !== undefined && !value.includes(DYN)) {
      ctx.scope.env.set(REF + name, value)
      forget(ctx, name)
    } else if (changed || ctx.scope.env.has(REF + name)) {
      forget(ctx, name)
    }
  }
}
// The target as the shell holds it; with none yet, the next value assigned names it.
const declareRef = (ctx: Ctx, name: string, target: string | undefined) => {
  const held = target === undefined ? '' : (ctx.scope.env.get(name) ?? target)
  if (held.includes(DYN)) {
    forgetAll(ctx)
  }
  ctx.scope.env.set(REF + name, held.replace(SUBSCRIPT, ''))
  if (target !== undefined) {
    forget(ctx, name)
  }
}
// What a declaration's -n, -i, -l and -u flags make of the names it declares; `targets` holds what each is given.
export const declaredAttributes = (
  ctx: Ctx,
  flags: string[],
  targets: [string, string | undefined][],
  w?: W,
) => {
  const letters = flags.filter((f) => f.startsWith('-')).join('')
  const attr = letters.replace(/[^ilru]/gu, '')
  for (const [name, target] of targets) {
    if (letters.includes('n')) {
      declareRef(ctx, name, target)
    } else if (attr) {
      ctx.scope.env.set(ATTR + name, attr)
      if (target !== undefined) {
        rewritten(ctx, [name], w)
      }
    }
  }
}
// The word naming what `printf -v NAME` or `-vNAME` writes.
export const printfTarget = (args: Word[]): Word[] => {
  const [first, second] = args
  if (!first?.value?.startsWith('-v')) {
    return []
  }
  const attached = first.value.slice(2)
  if (attached) {
    return [{ ...first, value: attached }]
  }
  return second ? [second] : []
}
const ASSIGNS = /^(?:[-+*/%&|^]|<<|>>|&&|\|\||\^\^|\*\*)?=$/u
// An assignment written in text: `A=1`, `a[0]+=1`, `A++`, `--A`.
const TEXT_ASSIGN =
  /(?:\+\+|--)\s*([A-Za-z_]\w*)|([A-Za-z_]\w*)(?:\[[^\]]*\])?\s*(?:\+\+|--|(?:[-+*/%&|^]|<<|>>)?=(?!=))/gu
const nameIn = (word: Node | undefined) => {
  const [part] = many(word, 'Parts')
  const node = part?.Type === 'ParamExp' ? one(part, 'Param') : part
  return str(node, 'Value')?.match(LEADING_NAME)?.[0]
}
const LEADING_NAME = /^[A-Za-z_]\w*/u
// Forgets the variable one node of arithmetic, or a `:=` or `=` expansion, assigns.
export const noteAssigned = (ctx: Ctx, node: Node) => {
  const { Type: type, Op: op } = node
  let name: string | undefined
  if (type === 'BinaryArithm' && ASSIGNS.test(String(op))) {
    name = nameIn(one(node, 'X'))
  } else if (type === 'UnaryArithm' && (op === '++' || op === '--')) {
    name = nameIn(one(node, 'X'))
  } else if (type === 'ParamExp') {
    const assign = one(node, 'Exp')?.Op
    name = assign === ':=' || assign === '=' ? str(one(node, 'Param'), 'Value') : undefined
  }
  if (name !== undefined) {
    forget(ctx, name)
  }
}
export const evaluated = (w: W, ctx: Ctx, n: unknown) =>
  walkNodes(n, (node) => {
    noteAssigned(ctx, node)
    for (const t of evalTexts(ctx, node)) {
      if (EVALED.test(t)) {
        w.nest(ctx, t)
      }
    }
    return false
  })

// In `[[ ]]` only the operands of the arithmetic comparisons (-eq -ne -le -ge -lt -gt) and of -v are evaluated as
// code; a string comparison or `=~` reads its operands as text.
const ARITH_TESTS = new Set(['-eq', '-ne', '-le', '-ge', '-lt', '-gt'])
const VAR_TEST = '-v'
const evaluatedTest = (w: W, ctx: Ctx, t: Node | undefined) => {
  const op = rawOp(t)
  if (t?.Type === 'BinaryTest') {
    const each = ARITH_TESTS.has(op) ? evaluated : evaluatedTest
    each(w, ctx, one(t, 'X'))
    each(w, ctx, one(t, 'Y'))
  } else if (t?.Type === 'UnaryTest') {
    ;(op === VAR_TEST ? evaluated : evaluatedTest)(w, ctx, one(t, 'X'))
  } else if (t?.Type === 'ParenTest') {
    evaluatedTest(w, ctx, one(t, 'X'))
  }
}

const INTEGER_FLAG = /^-\w*i/u
const PLAIN_ASSIGN = /^[A-Za-z_]\w*\+?=/u
const leadText = (word: Node | undefined): string => {
  const [part] = many(word, 'Parts')
  return part?.Type === 'DblQuoted' ? leadText(part) : (str(part, 'Value') ?? '')
}
// What a declaration evaluates: subscripts, words naming what they declare only once expanded, and under -i the
// values. Any other value is stored as text.
export const evaluatedDecl = (w: W, ctx: Ctx, args: Node[]) => {
  const integer = args.some((a) => INTEGER_FLAG.test(leadText(one(a, 'Value'))) && a.Naked === true)
  for (const a of args) {
    evaluated(w, ctx, one(a, 'Index'))
    const value = one(a, 'Value')
    const word = a.Naked === true && !PLAIN_ASSIGN.test(leadText(value))
    if (integer || word) {
      evaluated(w, ctx, [value, a.Array])
    }
  }
}
// Arithmetic also assigns what is written in quotes (`let "A=2"`) or held in a variable (`e=A=2; ((e))`).
export const evaluatedArithm = (w: W, ctx: Ctx, n: Node) => {
  walkNodes(n, (node) => {
    const quoted = node.Type === 'DblQuoted' ? many(node, 'Parts') : []
    for (const t of [...evalTexts(ctx, node), ...quoted.map((p) => str(p, 'Value') ?? '')]) {
      for (const [, prefixed, name] of t.matchAll(TEXT_ASSIGN)) {
        forget(ctx, prefixed ?? name ?? '')
      }
    }
    return false
  })
  evaluated(w, ctx, n)
}
// Arithmetic, `let` or `[[ ]]`: the code it evaluates.
export const evaluatedClause = (w: W, ctx: Ctx, node: Node) =>
  node.Type === 'TestClause' ? evaluatedTest(w, ctx, one(node, 'X')) : evaluatedArithm(w, ctx, node)

export const READS = new Set(['read', 'mapfile', 'readarray'])
// The option letters that take a value; `read -a` takes a name, so its value reads as an operand.
const MAPFILE_VALUES = 'CcdnOsu'
const VALUE_LETTERS: Record<string, string> = {
  read: 'dinNptu',
  mapfile: MAPFILE_VALUES,
  readarray: MAPFILE_VALUES,
}
// The words naming what read and mapfile assign, past their option clusters.
export const readTargets = (name: string, args: Word[]) => {
  const valued = VALUE_LETTERS[name] ?? ''
  const out: Word[] = []
  let options = true
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i] as Word
    const value = a.value ?? ''
    if (!(options && value.length > 1 && value.startsWith('-'))) {
      out.push(a)
    } else if (value === '--') {
      options = false
    } else {
      const at = [...value].findIndex((c, k) => k > 0 && valued.includes(c))
      // A value letter that ends its cluster takes the next word.
      i += at === value.length - 1 ? 1 : 0
      const attached = value.startsWith('-a') ? value.slice(2) : ''
      if (attached) {
        out.push({ ...a, value: attached })
      }
    }
  }
  return out
}
const nameOperands = (call: Call, args: Word[]) => {
  if (call.name === 'compgen') {
    return args.filter((_, i) => args[i - 1]?.value === '-W')
  }
  if (call.name === 'printf') {
    return printfTarget(args)
  }
  if (call.name === 'unset') {
    return args
  }
  if (call.name === 'test' || call.name === '[') {
    return args.filter((_, i) => args[i - 1]?.value === '-v')
  }
  return READS.has(call.name) ? readTargets(call.name, args) : []
}
// The names read, printf -v, unset and test -v take are evaluated for the subscripts they hold.
export const evaluatedNames = (w: W, ctx: Ctx, call: Call) => {
  const args = call.argv.slice(1)
  const targets = nameOperands(call, args)
  for (const t of targets) {
    const value = t.value ?? ''
    const subscript = SUBSCRIPT.exec(value)?.[0]
    for (const text of [value, ...(subscript ? namedTexts(ctx, subscript) : [])]) {
      if (EVALED.test(text)) {
        w.nest(ctx, text)
      }
    }
  }
}
