// The shell text a task runner runs for a target, read from its Makefile, package.json or justfile, so the walk sees
// the calls a `make ship` or `npm run ship` makes. Make and just variables are left as unknown shell variables, and a
// recipe that names another is followed. A make variable assigned once as a plain literal reads as that literal; `$@`,
// `$<` and `$^` read as the target and the prerequisites the rule names. No engine imports.

import { isShShebang } from './scriptFile.ts'
import { isString, readJson } from './util.ts'

type Runner = 'make' | 'npm' | 'just'
type Rule = {
  names: string[]
  deps: string[]
  // Prerequisites after `|`: run like the others, but not part of `$^`.
  orderOnly: string[]
  lines: string[]
  // How a line of the rule reads once its target is known.
  render: (line: string, target: string, rule: Rule) => string
}
const DEPTH = 8

const npmBody = (source: string, target: string) => {
  const raw = (readJson(source) as { scripts?: Record<string, unknown> } | null)?.scripts
  const scripts = Object.fromEntries(
    Object.entries(raw ?? {}).filter((kv): kv is [string, string] => isString(kv[1])),
  )
  const parts = [`pre${target}`, target, `post${target}`].flatMap((k) => scripts[k] ?? [])
  if (!Object.hasOwn(scripts, target) && parts.length === 0) {
    return null
  }
  return parts.join('\n')
}

// A recipe line as the shell sees it after make or just: escapes, prefixes and variables resolved to what the
// shell will treat as unknown.
const DOLLAR = '\u0000'
const LINE_PREFIX = /^[@+-]+/u
const MAKE_SELF = /\$[({]MAKE[)}]/gu
const MAKE_VAR = /\$[({]([A-Za-z_]\w*)[)}]/gu
const MAKE_FUNCTION = /\$\((?!shell )[^()]*\)/gu
const MAKE_SHELL = /\$\(shell ([^()]*)\)/gu
const MAKE_AUTO = /\$[@<^*?%]/gu
const JUST_VAR = /\{\{[^}]*\}\}/gu
const unknown = (name: string) => `\${${name}}`
// What a rule line's variables read as: the literal make variables, and the rule's target and prerequisites.
type MakeContext = {
  vars: ReadonlyMap<string, string>
  target: string
  // Undefined when a prerequisite is not written out.
  deps: string[] | undefined
}
const autoWord = (word: string, { target, deps }: MakeContext) => {
  if (word === '@') {
    return target
  }
  if (deps === undefined || (word !== '<' && word !== '^')) {
    return unknown('MAKEVAR_auto')
  }
  return word === '<' ? (deps[0] ?? '') : [...new Set(deps)].join(' ')
}
const makeLine = (line: string, ctx: MakeContext) =>
  line
    .replace(LINE_PREFIX, '')
    .replaceAll('$$', DOLLAR)
    .replace(MAKE_SELF, 'make')
    .replace(MAKE_VAR, (_, name: string) => ctx.vars.get(name) ?? unknown(`MAKEVAR_${name}`))
    .replace(MAKE_FUNCTION, () => unknown('MAKEFN'))
    .replace(MAKE_AUTO, (m) => autoWord(m.slice(1), ctx))
    .replace(MAKE_SHELL, '$($1)')
    .replaceAll(DOLLAR, '$')
const justLine = (line: string) =>
  line.replace(LINE_PREFIX, '').replace(JUST_VAR, () => unknown('JUSTVAR'))

const SPACES = /\s+/u
const INDENTED = /^\s/u
const JUST_DEP = /\(?([A-Za-z_][\w-]*)/gu
const MAKE_RULE = /^(?<names>[^\s#:=\t][^:=#]*):{1,2}(?!=)\s*(?<rest>[^#]*)/u
const MAKE_PREFIX = '(?:(?:export|override|private)\\s+)*'
const MAKE_ASSIGN = new RegExp(
  `^${MAKE_PREFIX}(?<name>[A-Za-z_][\\w.-]*)\\s*(?<op>:::=|::=|:=|\\+=|\\?=|!=|=)\\s*(?<value>[^#]*)`,
  'u',
)
const MAKE_TARGET_VAR = new RegExp(
  `^[^\\s#:=][^:=#]*:\\s*${MAKE_PREFIX}(?<name>[A-Za-z_][\\w.-]*)\\s*(?:::?=|\\+=|\\?=|!=|=)`,
  'u',
)
const MAKE_DEFINE = /^\s*define\s+(?<name>[A-Za-z_][\w.-]*)/u
const MAKE_IF = /^\s*(?:ifeq|ifneq|ifdef|ifndef)\b/u
const MAKE_CONDITIONAL = /^ *(?:ifeq|ifneq|ifdef|ifndef|else|endif)\b/u
const LITERAL_OPS = new Set(['=', ':=', '::='])
const MAKE_ENDEF = /^\s*endef\b/u
const MAKE_ENDIF = /^\s*endif\b/u
const logicalLines = (text: string) => text.replace(/\\\r?\n/gu, ' ').split('\n')
// The name a variable line assigns and its text when that is a plain literal, else undefined for the text.
const assignmentOf = (line: string, conditional: boolean) => {
  const targeted = MAKE_TARGET_VAR.exec(line)?.groups?.name
  if (targeted !== undefined) {
    return { name: targeted }
  }
  const assign = MAKE_ASSIGN.exec(line)?.groups
  if (assign?.name === undefined) {
    return
  }
  const value = (assign.value ?? '').trim()
  const literal =
    LITERAL_OPS.has(assign.op ?? '') &&
    !conditional &&
    !value.includes('$') &&
    !value.includes('\\')
  return { name: assign.name, value: literal ? value : undefined }
}
// The variables the Makefile assigns exactly once, at top level, to a text with no `$`: any other assignment
// (appended, conditional, target-specific, defined, computed or repeated) leaves its name unknown.
const makeVars = (text: string, overridden: ReadonlySet<string>) => {
  const seen = new Map<string, string | undefined>()
  const note = (name: string, value?: string) => seen.set(name, seen.has(name) ? undefined : value)
  let depth = 0
  let defining = false
  for (const line of logicalLines(text)) {
    const define = MAKE_DEFINE.exec(line)?.groups?.name
    if (defining) {
      defining = !MAKE_ENDEF.test(line)
    } else if (define !== undefined) {
      note(define)
      defining = true
    } else if (MAKE_IF.test(line)) {
      depth += 1
    } else if (MAKE_ENDIF.test(line)) {
      depth = Math.max(0, depth - 1)
    } else if (!line.startsWith('\t')) {
      const found = assignmentOf(line, depth > 0)
      if (found) {
        note(found.name, found.value)
      }
    }
  }
  return new Map(
    [...seen].filter((e): e is [string, string] => e[1] !== undefined && !overridden.has(e[0])),
  )
}
const expandVars = (word: string, vars: ReadonlyMap<string, string>) =>
  word.replace(MAKE_VAR, (m, name: string) => vars.get(name) ?? m)
// The commands `$(shell ...)` and `VAR != cmd` run while make reads the file, outside any recipe: they run on
// any target, so they read as lines of every one.
const SHELL_OPEN = '$(shell '
const PAREN: Record<string, number> = { '(': 1, ')': -1 }
const MAKE_BANG = /^[A-Za-z_][\w.-]*\s*!=\s*(?<cmd>.*)$/u
const shellCalls = (line: string) => {
  const found: string[] = []
  let at = line.indexOf(SHELL_OPEN)
  while (at >= 0) {
    let depth = 1
    let end = at + SHELL_OPEN.length
    while (end < line.length && depth > 0) {
      depth += PAREN[line[end] ?? ''] ?? 0
      end += 1
    }
    found.push(line.slice(at + SHELL_OPEN.length, depth === 0 ? end - 1 : end))
    at = line.indexOf(SHELL_OPEN, end)
  }
  return found
}
const topLevelShells = (text: string, vars: ReadonlyMap<string, string>) =>
  logicalLines(text)
    .filter((line) => !line.startsWith('\t'))
    .flatMap((line) => [
      ...shellCalls(line),
      ...[MAKE_BANG.exec(line)?.groups?.cmd].filter((cmd) => cmd !== undefined),
    ])
    .map((cmd) => makeLine(cmd, { vars, target: '', deps: [] }))
const MAKE_GOAL = /^\.DEFAULT_GOAL[ \t]*(?::{0,3}|\?)=[ \t]*([^#\n]*)/gmu
// A rule line's names and prerequisites, with the recipe line that follows a `;`.
const headerRule = (
  header: Record<string, string | undefined>,
  vars: ReadonlyMap<string, string>,
  render: Rule['render'],
): Rule => {
  const rest = header.rest ?? ''
  const semi = rest.indexOf(';')
  const deps = semi < 0 ? rest : rest.slice(0, semi)
  const inline = semi < 0 ? undefined : rest.slice(semi + 1)
  const [normal = '', ...after] = deps.split('|')
  const words = (list: string) =>
    list
      .split(SPACES)
      .flatMap((d) => expandVars(d, vars).split(SPACES))
      .filter(Boolean)
  return {
    names: (header.names ?? '')
      .trimEnd()
      .split(SPACES)
      .map((n) => expandVars(n, vars)),
    deps: words(normal),
    orderOnly: words(after.join(' ')),
    lines: inline === undefined ? [] : [inline.trim()],
    render,
  }
}
const makeRules = (text: string, overrides: readonly string[]) => {
  const vars = overrides.includes('*')
    ? new Map<string, string>()
    : makeVars(text, new Set(overrides))
  const render: Rule['render'] = (line, target, rule) => {
    const deps = rule.deps.some((d) => d.includes('$')) ? undefined : rule.deps
    return makeLine(line, { vars, target, deps })
  }
  const rules: Rule[] = []
  let open: Rule | undefined
  for (const line of logicalLines(text)) {
    const header =
      line.startsWith('\t') || MAKE_TARGET_VAR.test(line) || MAKE_ASSIGN.test(line)
        ? undefined
        : MAKE_RULE.exec(line)?.groups
    if (line.startsWith('\t') && open) {
      open.lines.push(line.slice(1))
    } else if (MAKE_CONDITIONAL.test(line)) {
      // A conditional leaves the recipe open; which branch runs is not known, so all of them are kept.
    } else if (header) {
      open = headerRule(header, vars, render)
      rules.push(open)
    } else if (line.trim() !== '' && !line.trimStart().startsWith('#')) {
      open = undefined
    }
  }
  const goals = [...text.matchAll(MAKE_GOAL)].map((m) => expandVars(m[1] ?? '', vars).trim())
  return { rules, pre: topLevelShells(text, vars), goals }
}

const JUST_NAME = /^@?(?<name>[A-Za-z_][\w-]*)/u
// A recipe header is a name, then anything up to the line's first colon, which is not `:=`.
const justHeader = (line: string) => {
  const name = JUST_NAME.exec(line)?.groups?.name
  const colon = line.indexOf(':')
  return name === undefined || colon < 0 || line[colon + 1] === '='
    ? undefined
    : { name, deps: line.slice(colon + 1) }
}
const JUST_ASSIGN = /^(?:export[ \t]+)?[A-Za-z_][\w-]*[ \t]*:=(.*)$/gmu
const BACKTICKS = /`([^`\n]*)`/gu
const JUST_ALIAS = /^alias[ \t]+([A-Za-z_][\w-]*)[ \t]*:=[ \t]*([A-Za-z_][\w-]*)/gmu
const justRules = (text: string) => {
  const rules: Rule[] = []
  let open: Rule | undefined
  for (const line of text.split('\n')) {
    const header = INDENTED.test(line) ? undefined : justHeader(line)
    if (header) {
      open = {
        names: [header.name ?? ''],
        deps: [...(header.deps ?? '').matchAll(JUST_DEP)].map((m) => m[1] ?? ''),
        orderOnly: [],
        lines: [],
        render: (l) => l,
      }
      rules.push(open)
    } else if (INDENTED.test(line) && open && line.trim() !== '') {
      open.lines.push(line.trim())
    } else if (line.trim() !== '' && !INDENTED.test(line)) {
      open = undefined
    }
  }
  for (const [, alias = '', name = ''] of text.matchAll(JUST_ALIAS)) {
    rules.find((r) => r.names[0] === name)?.names.push(alias)
  }
  return {
    rules: rules.map((r) => {
      const shebang = r.lines[0]?.startsWith('#!') === true
      const readable = !shebang || isShShebang(r.lines[0] ?? '')
      return { ...r, lines: readable ? r.lines.map(justLine) : [] }
    }),
    // Backticks in an assignment run when just reads the file, whichever recipe runs.
    pre: [...text.matchAll(JUST_ASSIGN)].flatMap((m) =>
      [...(m[1] ?? '').matchAll(BACKTICKS)].map((b) => b[1] ?? ''),
    ),
    goals: [] as string[],
  }
}

// A pattern rule's name as the stem it makes of a target (`%.done` of `a.done` is `a`).
const stemOf = (pattern: string, target: string) => {
  const at = pattern.indexOf('%')
  const [head, tail] = [pattern.slice(0, at), pattern.slice(at + 1)]
  return at >= 0 &&
    target.length > head.length + tail.length &&
    target.startsWith(head) &&
    target.endsWith(tail)
    ? target.slice(head.length, target.length - tail.length)
    : undefined
}
// Where each name's rules sit, and the pattern rules, which any target may match.
const indexRules = (rules: Rule[]) => {
  const named = new Map<string, number[]>()
  const patterns: number[] = []
  for (const [i, rule] of rules.entries()) {
    for (const name of new Set(rule.names)) {
      const at = named.get(name)
      if (at) {
        at.push(i)
      } else {
        named.set(name, [i])
      }
    }
    if (rule.names.some((n) => n.includes('%'))) {
      patterns.push(i)
    }
  }
  return { rules, named, patterns }
}
type Index = ReturnType<typeof indexRules>
// The rules that make a target, in file order: every one naming it (a double-colon target has several), and the
// pattern rules it matches.
const rulesFor = ({ rules, named, patterns }: Index, target: string): Rule[] =>
  [...new Set([...(named.get(target) ?? []), ...patterns])]
    .sort((a, b) => a - b)
    .flatMap((i) => {
      const r = rules[i] as Rule
      if (r.names.includes(target)) {
        return [r]
      }
      const [stem] = r.names.map((n) => stemOf(n, target)).filter((st) => st !== undefined)
      const stemmed = (d: string) => d.replaceAll('%', stem ?? '')
      return stem === undefined
        ? []
        : [{ ...r, deps: r.deps.map(stemmed), orderOnly: r.orderOnly.map(stemmed) }]
    })

type Walk = { index: Index; seen: Set<string>; cut: boolean; ruleless: string[] }
// The target's own lines after those of its prerequisites, each once; `cut` is set past the depth limit.
const ruleBody = (walk: Walk, target: string, depth: number): string[] => {
  const found = walk.seen.has(target) ? [] : rulesFor(walk.index, target)
  if (found.length === 0) {
    if (!walk.seen.has(target)) {
      walk.ruleless.push(target)
    }
    return []
  }
  if (depth > DEPTH) {
    walk.cut = true
    return []
  }
  walk.seen.add(target)
  return [
    ...found.flatMap((rule) =>
      [...rule.deps, ...rule.orderOnly].flatMap((d) => ruleBody(walk, d, depth + 1)),
    ),
    ...found.flatMap((rule) => rule.lines.map((l) => rule.render(l, target, rule))),
  ]
}

type BodyOptions = {
  // The make variables the command line sets (`*` for -e), which beat the Makefile's own.
  overrides?: readonly string[] | undefined
  // Collects the names the walk meets that no rule makes.
  ruleless?: string[]
}
// Null when the source holds no script or rule for a target that is given, false when it could not be followed
// to its end.
export const recipeBody = (
  runner: Runner,
  source: string,
  target: string,
  { overrides = [], ruleless = [] }: BodyOptions = {},
) => {
  if (runner === 'npm') {
    return npmBody(source, target)
  }
  const { rules, pre, goals } = runner === 'make' ? makeRules(source, overrides) : justRules(source)
  const first = rules.find(
    (r) => !((r.names[0] ?? '.').startsWith('.') || r.names[0]?.includes('%')),
  )
  const index = indexRules(rules)
  if (target !== '' && rulesFor(index, target).length === 0) {
    return null
  }
  // Every value .DEFAULT_GOAL is given: which one holds is not known.
  const bare = goals.length > 0 ? goals : (first?.names.slice(0, 1) ?? [])
  if (target === '' && goals.some((g) => rulesFor(index, g).length === 0)) {
    return false
  }
  const walk: Walk = { index, seen: new Set(), cut: false, ruleless }
  // A bare run of a file with no rule to start from has one somewhere else, or nothing.
  if (target === '' && bare.length === 0) {
    ruleless.push('')
  }
  const lines = (target === '' ? bare : [target]).flatMap((t) => ruleBody(walk, t, 0))
  if (walk.cut) {
    return false
  }
  return lines.length > 0 ? [...pre, ...lines].join('\n') : undefined
}
