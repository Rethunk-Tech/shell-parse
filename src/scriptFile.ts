// The script file a call runs from disk: `bash x.sh` and `source x`, a call named by a path (`./ship.sh`)
// whose shebang names an sh-family shell (or that has none, which sh runs), or a task runner's recipe
// (`make ship`, `npm run ship`, `just ship`) the caller read from the Makefile, package.json or justfile.
import { BUN_VALUE_FLAGS } from './inlineCode.ts'
import { longOptName } from './longOpt.ts'
import { SHELLS, scriptFileOf } from './shellCall.ts'
import { type Call, type Dialect, DYN, type Piece } from './shellNodes.ts'
import { dirName } from './shellPath.ts'
import { baseName, joinPath, type W } from './shellWords.ts'
import { isString, readJson } from './util.ts'
import { noteRead } from './walkMemo.ts'

const SH_SHEBANG = new RegExp(
  `^#![ \\t]*(?:\\S*\\/)?(?:env[ \\t]+(?:-\\S+[ \\t]+)*)?(?:busybox[ \\t]+)?(?:${[...SHELLS].filter((name) => name !== 'fish').join('|')})(?:[ \\t].*)?$`,
  'u',
)
// A file with no `#!` is run by the shell that was asked to run it, unless it is a binary: bash calls it one
// when a NUL comes before its first newline.
const isBinary = (text: string) => text.split('\n', 1)[0]?.includes('\u0000') === true

// `uv run x.py` runs the file with Python, whatever its text holds.
const PYTHON_FILE = /\.pyw?$/u
// The file a call named by a path runs, as an absolute path.
export const execFileOf = (call: Call, cwd: string | undefined) => {
  const name = call.argv[0]?.value
  if (name !== undefined && PYTHON_FILE.test(name) && call.wrappers.some((w) => w.name === 'uv')) {
    return
  }
  return name?.includes('/') === true && !SHELLS.has(call.name)
    ? joinPath(call.cwd ?? cwd, name)
    : undefined
}
export const isShShebang = (text: string) => SH_SHEBANG.test(text.split('\n', 1)[0] ?? '')
export const isShScript = (text: string) =>
  isShShebang(text) || !(text.startsWith('#!') || isBinary(text))

export type Runner = 'make' | 'npm' | 'just'
export type Recipe = {
  runner: Runner
  // The Makefile, package.json or justfile the recipe is read from, and the key its text is kept under in
  // Script.files: `<file>#<target>`, an empty target meaning the default one.
  file: string
  target: string
  // The make variables the command line sets (`*` when -e lets the environment override the Makefile).
  vars: string[]
  // The file names the runner tries in `dir` (make: GNUmakefile, makefile, Makefile), and whether it then
  // tries each parent directory (npm and just do).
  names: string[]
  dir: string
  up: boolean
  // The directory the runner runs in, which an included makefile's relative path is read from.
  cwd: string
  // Text make reads before any file (--eval).
  evals: string[]
  // The workspace a package manager's -w / --filter names (a package name or path), whose package.json holds the script.
  workspace?: string
  // Every makefile of a command giving several -f, read as one under the first.
  makefiles?: string[]
  // The words just is given before this one: its target, or an argument of one of them.
  after?: string[]
  // The command asks for the target by name, so a file without it was not read whole.
  named: boolean
  key: string
}
export const MAKES = new Set(['make', 'gmake'])
export const NPMS = new Set(['npm', 'bun', 'pnpm', 'yarn'])
const NPM_LIFECYCLE = new Set(['test', 't', 'tst', 'start', 'stop', 'restart'])
const recipe = (
  runner: Runner,
  file: string,
  target: string,
  where: Partial<Recipe> = {},
): Recipe => {
  const { vars = [], evals = [] } = where
  const { makefiles = [] } = where
  const extra = [
    ...vars,
    ...evals.map((e) => `--eval=${e}`),
    ...makefiles.filter((f) => f !== file).map((f) => `-f=${f}`),
    // `-f Makefile` reads that file even where make alone would pick another.
    ...(makefiles.length === 1 && dirName(file) === where.cwd && MAKE_NAMES.includes(baseName(file))
      ? ['-f']
      : []),
  ]
  const dir = where.dir ?? dirName(file)
  return {
    runner,
    file,
    target,
    vars,
    names: where.names ?? [baseName(file)],
    dir,
    up: where.up ?? false,
    cwd: where.cwd ?? dir,
    evals,
    named: where.named ?? target !== '',
    ...(makefiles.length > 1 ? { makefiles } : {}),
    ...(where.after === undefined ? {} : { after: where.after }),
    ...(where.workspace === undefined ? {} : { workspace: where.workspace }),
    key: `${file}#${target}${extra.length > 0 ? `#${extra.join(',')}` : ''}${where.workspace === undefined ? '' : `@${where.workspace}`}`,
  }
}
const MAKE_VAR_WORD = /^(?<name>[A-Za-z_][\w.-]*)=/u
const MAKE_ENV_FLAG = /^-[^-]*e|^--environment-overrides$/u
const MAKE_NAMES = ['GNUmakefile', 'makefile', 'Makefile']
// Flags whose value is the next word (or attached: -Cdir, --file=x), and those whose number is optional.
const MAKE_FLAG_VALUES: Record<string, string[]> = {
  C: ['-C', '--directory'],
  f: ['-f', '--file', '--makefile'],
  E: ['-E', '--eval'],
  skip: [
    '-o',
    '--old-file',
    '--assume-old',
    '-W',
    '--what-if',
    '--new-file',
    '--assume-new',
    '-I',
    '--include-dir',
  ],
}
// Every long option make has, for resolving an abbreviation (`--dir` is `--directory`) as getopt_long does.
const MAKE_LONGS = [
  '--always-make',
  '--assume-new',
  '--assume-old',
  '--check-symlink-times',
  '--debug',
  '--directory',
  '--dry-run',
  '--environment-overrides',
  '--eval',
  '--file',
  '--help',
  '--ignore-errors',
  '--include-dir',
  '--jobs',
  '--jobserver-style',
  '--just-print',
  '--keep-going',
  '--load-average',
  '--makefile',
  '--max-load',
  '--new-file',
  '--no-builtin-rules',
  '--no-builtin-variables',
  '--no-keep-going',
  '--no-print-directory',
  '--no-silent',
  '--old-file',
  '--output-sync',
  '--print-data-base',
  '--print-directory',
  '--question',
  '--quiet',
  '--recon',
  '--shuffle',
  '--silent',
  '--stop',
  '--touch',
  '--trace',
  '--version',
  '--warn-undefined-variables',
  '--what-if',
]
const MAKE_OPTIONAL_NUMBER = new Set(['-j', '--jobs', '-l', '--load-average', '--max-load'])
const DIGITS = /^\d/u
// Short make flags that take a value, and the value-less ones -sC and -kf bundle ahead of them.
const MAKE_SHORT: Record<string, string> = {
  C: 'C',
  f: 'f',
  E: 'E',
  o: 'skip',
  W: 'skip',
  I: 'skip',
}
// The make flag a word is: its kind (C, f, E or skip), its value, and whether the value was the next word.
const makeFlag = (word: string, next: string) => {
  if (!word.startsWith('--')) {
    if (!word.startsWith('-') || word === '-') {
      return
    }
    for (let k = 1; k < word.length; k++) {
      const kind = MAKE_SHORT[word[k] ?? '']
      if (kind !== undefined) {
        return k + 1 < word.length
          ? { kind, value: word.slice(k + 1), used: 0 }
          : { kind, value: next, used: 1 }
      }
    }
    return
  }
  const v = `${longOptName(word, MAKE_LONGS) ?? word.split('=')[0]}${word.includes('=') ? word.slice(word.indexOf('=')) : ''}`
  for (const [kind, names] of Object.entries(MAKE_FLAG_VALUES)) {
    for (const n of names.filter((x) => x.startsWith('--'))) {
      if (v === n) {
        return { kind, value: next, used: 1 }
      }
      if (v.startsWith(`${n}=`)) {
        return { kind, value: v.slice(n.length + 1), used: 0 }
      }
    }
  }
  return
}
// A make word that is no flag: a variable it sets (`*` for -e), or a target.
const makeWord = (v: string) => {
  if (MAKE_ENV_FLAG.test(v)) {
    return { vars: ['*'], targets: [] as string[] }
  }
  if (MAKE_VAR_WORD.test(v)) {
    return { vars: [MAKE_VAR_WORD.exec(v)?.groups?.name ?? ''], targets: [] }
  }
  return v.startsWith('-') || v.includes('=')
    ? { vars: [], targets: [] }
    : { vars: [], targets: [v] }
}
// What a make command line says: the directory, makefiles, --eval texts, variables and targets.
const makeCommandLine = (words: string[], dir: string) => {
  let where = dir
  const files: string[] = []
  const evals: string[] = []
  const targets: string[] = []
  const vars: string[] = []
  for (let i = 0; i < words.length; i++) {
    const given = words[i] ?? ''
    const next = words[i + 1] ?? ''
    const flag = makeFlag(given, next)
    const v = (!given.includes('=') && longOptName(given, MAKE_LONGS)) || given
    if (flag?.kind === 'C') {
      where = joinPath(where, flag.value) ?? where
    }
    if (flag?.kind === 'f') {
      files.push(flag.value)
    }
    if (flag?.kind === 'E') {
      evals.push(flag.value)
    }
    const word = flag ? { vars: [], targets: [] } : makeWord(v)
    targets.push(...word.targets)
    vars.push(...word.vars)
    i += flag?.used ?? (MAKE_OPTIONAL_NUMBER.has(v) && DIGITS.test(next) ? 1 : 0)
  }
  return { where, files, evals, targets, vars }
}
const makeRecipes = (words: string[], dir: string): Recipe[] => {
  const { where, files, evals, targets, vars } = makeCommandLine(words, dir)
  const makefiles = files.filter((f) => f !== DYN).flatMap((f) => joinPath(where, f) ?? [])
  return (files.length > 0 ? files : [undefined]).flatMap((file) => {
    const source = joinPath(where, file ?? 'Makefile')
    const named = file === undefined ? undefined : source
    return source === undefined
      ? []
      : (targets.length > 0 ? targets : ['']).map((t) =>
          recipe('make', source, t, {
            vars,
            evals,
            names: named === undefined ? MAKE_NAMES : [baseName(named)],
            dir: named === undefined ? where : dirName(named),
            cwd: where,
            makefiles,
          }),
        )
  })
}
const JUST_NAMES = ['justfile', 'Justfile', '.justfile']
const justRecipes = (words: string[], dir: string): Recipe[] => {
  let file: string | undefined
  const targets: string[] = []
  for (let i = 0; i < words.length; i++) {
    const v = words[i] ?? ''
    if (v.startsWith('--justfile=')) {
      file = v.slice('--justfile='.length)
    } else if (v.startsWith('-f') && !v.startsWith('--') && v.length > 2) {
      file = v.slice(v.startsWith('-f=') ? 3 : 2)
    } else if (v === '-f' || v === '--justfile') {
      file = words[i + 1] ?? file
      i += 1
    } else if (v === '-d' || v === '--working-directory') {
      i += 1
    } else if (!(v.startsWith('-') || v.includes('='))) {
      targets.push(v)
    }
  }
  const source = joinPath(dir, file ?? 'justfile')
  return source === undefined
    ? []
    : (targets.length > 0 ? targets : ['']).map((t, i) =>
        recipe('just', source, t, {
          after: targets.slice(0, i),
          names: file === undefined ? JUST_NAMES : [baseName(file)],
          dir: file === undefined ? dir : dirName(source),
          up: file === undefined,
        }),
      )
}
// Each package manager's options that take the next word, and the ones that name the directory it runs in.
const NPM_VALUE_FLAGS: Record<string, string[]> & { npm: string[] } = {
  npm: ['--prefix', '-C', '--workspace', '-w', '--userconfig', '--cache', '--registry'],
  pnpm: ['-C', '--dir', '--filter', '-F', '--workspace-dir', '--config'],
  yarn: ['--cwd', '--cache-folder', '--registry'],
  bun: [...BUN_VALUE_FLAGS],
}
// Every npm long option, value or boolean: nopt resolves an abbreviation against all of them, so `--pre` is
// ambiguous (prefix, prefer-offline, preid) and names none.
const NPM_LONGS =
  `access all allow-directory allow-file allow-git allow-remote allow-same-version allow-scripts
allow-scripts-pending allow-scripts-pin also audit audit-level auth-type before bin-links browser ca cache cache-max
cache-min cafile call cert cidr color commit-hooks cpu dangerously-allow-all-scripts depth description dev diff
diff-dst-prefix diff-ignore-all-space diff-name-only diff-no-prefix diff-src-prefix diff-text diff-unified dry-run
editor engine-strict expect-result-count expect-results expires fetch-retries fetch-retry-factor
fetch-retry-maxtimeout fetch-retry-mintimeout fetch-timeout force foreground-scripts format-package-lock fund git
git-tag-version global global-style globalconfig heading https-proxy if-present ignore-scripts include
include-attestations include-staged include-workspace-root init-author-email init-author-name init-author-url
init-license init-module init-private init-type init-version install-links install-strategy json key legacy-bundling
legacy-peer-deps libc link local-address local-prefix location lockfile-version loglevel logs-dir logs-max long
maxsockets message min-release-age min-release-age-exclude name node-gyp node-options noproxy npm-version offline
omit omit-lockfile-registry-resolved only optional orgs orgs-permission os otp pack-destination package
package-lock package-lock-only packages packages-all packages-and-scopes-permission parseable password
prefer-dedupe prefer-offline prefer-online prefix preid production progress provenance provenance-file proxy
read-only rebuild-bundle registry replace-registry-host save save-bundle save-dev save-exact save-optional
save-peer save-prefix save-prod sbom-format sbom-type scope scopes script-shell searchexclude searchlimit
searchopts searchstaleness shell shrinkwrap sign-git-commit sign-git-tag strict-allow-scripts strict-peer-deps
strict-ssl tag tag-version-prefix timing token-description umask unicode update-notifier usage user-agent
userconfig version versions viewer which workspace workspaces workspaces-update yes`
    .split(/\s+/u)
    .map((n) => `--${n}`)
const NPM_DIR_FLAGS = new Set(['--prefix', '-C', '--dir', '--cwd'])
const NPM_WORKSPACE_FLAGS = new Set(['-w', '--workspace', '--filter', '-F'])
const NPM_RUN = new Set(['run', 'run-script', 'rum', 'urn'])
// The scripts a package manager runs besides the one named, for the verbs that run a package's lifecycle.
const NPM_LIFECYCLE_VERBS: Record<string, string[]> = {
  install: ['install', 'prepare'],
  pack: ['pack', 'prepare'],
  publish: ['publish', 'prepublishOnly', 'pack', 'prepare'],
  version: ['version'],
  rebuild: ['install', 'prepare'],
}
const NPM_VERB_ALIASES: Record<string, string> = {
  i: 'install',
  in: 'install',
  ins: 'install',
  inst: 'install',
  insta: 'install',
  instal: 'install',
  add: 'install',
  ci: 'install',
  ic: 'install',
  'clean-install': 'install',
  it: 'install',
  'install-test': 'install',
  update: 'install',
  up: 'install',
  upgrade: 'install',
  link: 'install',
  ln: 'install',
  rb: 'rebuild',
  'install-ci-test': 'install',
  cit: 'install',
}
// Bun's own commands: any other first word is a package.json script.
const BUN_COMMANDS = new Set(
  'run x install i add a remove rm update upgrade test build init create c link unlink pm repl publish outdated why audit info patch exec completions help feedback'.split(
    ' ',
  ),
)
// The value option a word is for `name` (npm abbreviates long ones): its full name and attached value.
const npmFlag = (name: string, word: string) => {
  const [head = '', attached] = word.split('=')
  const flag = name === 'npm' ? (longOptName(head, NPM_LONGS) ?? head) : head
  return { flag, attached, valued: (NPM_VALUE_FLAGS[name] ?? []).includes(flag) }
}
// A package manager's options: where they point it, and the words from its command on. npm also reads
// options after its command; the others hand those to the script.
const npmOptions = (name: string, words: string[], dir: string) => {
  let where = dir
  const workspaces: string[] = []
  const read = (k: number) => {
    const { flag, attached, valued } = npmFlag(name, words[k] ?? '')
    if (!valued) {
      return 1
    }
    const value = attached ?? words[k + 1]
    if (NPM_WORKSPACE_FLAGS.has(flag) && value !== undefined) {
      workspaces.push(value)
    }
    where = NPM_DIR_FLAGS.has(flag) ? (joinPath(where, value ?? '') ?? where) : where
    return attached === undefined ? 2 : 1
  }
  let i = 0
  while (i < words.length && words[i]?.startsWith('-')) {
    i += read(i)
  }
  if (name === 'npm') {
    const end = words.indexOf('--', i)
    for (let k = i + 1; k < (end < 0 ? words.length : end); ) {
      k += read(k)
    }
  }
  return { where, workspaces, words: words.slice(i) }
}
// The scripts a package manager command runs.
const npmTargets = (name: string, [head, ...rest]: string[]) => {
  const lifecycle = NPM_LIFECYCLE_VERBS[NPM_VERB_ALIASES[head ?? ''] ?? head ?? '']
  if (head === undefined) {
    return []
  }
  if (NPM_RUN.has(head)) {
    const at = rest.findIndex(
      (w, k) => !(w.startsWith('-') || npmFlag(name, rest[k - 1] ?? '').valued),
    )
    const script = rest[at] ?? ''
    return at < 0 || script.includes(`${DYN}/`) ? [] : [script]
  }
  if (lifecycle !== undefined) {
    return lifecycle
  }
  if (name === 'npm') {
    if (head === DYN) {
      return [DYN]
    }
    return NPM_LIFECYCLE.has(head) ? [head === 't' || head === 'tst' ? 'test' : head] : []
  }
  // Without `run`, a word only the run knows is a file or a binary.
  return head.includes(DYN) ||
    (name === 'bun' && (BUN_COMMANDS.has(head) || head.includes('/') || head.includes('.')))
    ? []
    : [head]
}
const npmRecipes = (name: string, words: string[], dir: string): Recipe[] => {
  const opts = npmOptions(name, words, dir)
  // `yarn workspace NAME SCRIPT` names the workspace like -w does.
  if (name === 'yarn' && opts.words[0] === 'workspace' && opts.words[1] !== undefined) {
    opts.workspaces.push(opts.words[1])
    opts.words = opts.words.slice(2)
  }
  const source = joinPath(opts.where, 'package.json')
  // Only `run` names a script: a lifecycle verb or a bare word may have none. bun also runs a path.
  const named = (t: string) =>
    NPM_RUN.has(opts.words[0] ?? '') &&
    !opts.words.includes('--if-present') &&
    !(name === 'bun' && (t.includes('/') || t.includes('.')))
  return source === undefined
    ? []
    : [...new Set(npmTargets(name, opts.words))].flatMap((t) =>
        (opts.workspaces.length > 0 ? opts.workspaces : [undefined]).map((workspace) =>
          recipe('npm', source, t, { up: true, workspace, named: named(t) }),
        ),
      )
}
const ASSIGNED = /^-{0,2}[A-Za-z_][\w.-]*=/u
const EXPANSIONS = /\$\{[^}]*\}|\$\([^)]*\)|\$\w+/gu
// A directory or a file ending in a word's literal part.
const PATH_SHAPE = /\/|\.[A-Za-z]\w*$/u
// A word only the run knows reads as DYN, a `/` after it when what is written shows a path; an assignment or
// option keeps its name.
const runWord = ({ value, text }: { value?: string | undefined; text: string }) => {
  if (value !== undefined) {
    return value
  }
  const name = ASSIGNED.exec(text)?.[0] ?? ''
  const path = PATH_SHAPE.test(text.slice(name.length).replace(EXPANSIONS, ''))
  return `${name}${DYN}${path ? '/' : ''}`
}
const RUNNER_FILES: Record<Runner, string> = {
  make: 'Makefile',
  just: 'justfile',
  npm: 'package.json',
}
const runnerRecipes = (name: string, words: string[], dir: string): Recipe[] => {
  if (MAKES.has(name)) {
    return makeRecipes(words, dir)
  }
  if (name === 'just') {
    return justRecipes(words, dir)
  }
  return NPMS.has(name) ? npmRecipes(name, words, dir) : []
}
// The recipes a task runner call runs, by the target words it names. A DYN target stands for one only the run
// knows: its file cannot be read for it. Known targets beside it are kept.
export const recipesOf = (call: Call, cwd: string | undefined): Recipe[] => {
  const dir = call.cwd ?? cwd
  if (dir === undefined) {
    return []
  }
  // Only a package manager tells a script name from a path; make and just compare a target with DYN alone.
  const words = call.argv
    .slice(1)
    .map(runWord)
    .map((w) => (NPMS.has(call.name) || !w.endsWith(`${DYN}/`) ? w : w.slice(0, -1)))
  const found = runnerRecipes(call.name, words, dir)
  // A directory or file only the run knows: the one here stands for it.
  const placed = found.map((r) => {
    if (!r.file.includes(DYN)) {
      return r
    }
    const file = joinPath(dir, RUNNER_FILES[r.runner]) as string
    return recipe(r.runner, file, DYN)
  })
  const known = placed.filter((r) => r.target !== DYN)
  return known.length > 0 && !found.some((r) => r.file.includes(DYN)) ? known : placed
}

// A file's text: what was read or written, or the source a copy or link of it names.
const readOf = (w: W, file: string) => {
  let at = file
  for (let hops = 0; hops < 8; hops++) {
    noteRead(w.script, at)
    const text = w.script.files?.get(at)
    const next = w.script.copies?.get(at)
    if (text !== undefined || next === undefined) {
      return text
    }
    at = next
  }
  return
}
const ZSH_FILE = /(?:^|\/)(?:[^/]+\.zsh|\.zshrc|\.zshenv|\.zprofile|\.zlogin)$/u
const ZSH_SHEBANG = /^#![ \t]*(?:\S*\/)?(?:env[ \t]+(?:-\S+[ \t]+)*)?zsh(?:[ \t]|$)/u
// Left unset (the holder's own dialect, or bash) unless zsh runs the file or its name or shebang says so.
const dialectOf = (call: Call, file: string, text: string): { dialect?: Dialect } =>
  call.name === 'zsh' || ZSH_FILE.test(file) || ZSH_SHEBANG.test(text.split('\n', 1)[0] ?? '')
    ? { dialect: 'zsh' }
    : {}
export const fileScriptOf = (w: W, call: Call): Piece | undefined => {
  const file = scriptFileOf(call, w.opts.cwd)
  const read = file === undefined ? undefined : readOf(w, file)
  if (file !== undefined && read !== undefined) {
    return { text: read, base: undefined, file, ...dialectOf(call, file, read) }
  }
  const exec = execFileOf(call, w.opts.cwd)
  if (exec !== undefined) {
    noteRead(w.script, exec)
  }
  const body = exec === undefined ? undefined : w.script.files?.get(exec)
  if (body !== undefined && isShScript(body)) {
    return { text: body, base: undefined, file: exec, ...dialectOf(call, exec ?? '', body) }
  }
  const found = recipesOf(call, w.opts.cwd)
  const texts = found
    .map((r) => {
      noteRead(w.script, r.key)
      return w.script.files?.get(r.key)
    })
    .filter((t) => t !== undefined && t !== '')
  return texts.length > 0
    ? { text: texts.join('\n'), base: undefined, file: found[0]?.file }
    : undefined
}
// The patterns a workspace root lists: package.json `workspaces` (an array, or `{packages}`) and
// pnpm-workspace.yaml `packages:`. `!` exclusions are dropped.
const PNPM_PACKAGES = /^packages:[ \t]*\n(?<body>(?:[ \t]+-.*\n?|[ \t]*#.*\n?|[ \t]*\n)*)/mu
const PNPM_ITEM = /^[ \t]+-[ \t]*['"]?(?<p>[^'"#\n]+?)['"]?[ \t]*(?:#.*)?$/gmu
export const workspacePatterns = (packageJson: string, pnpmYaml: string): string[] => {
  const parsed = readJson(packageJson)
  const ws = (parsed as { workspaces?: unknown } | null)?.workspaces
  const listed = Array.isArray(ws) ? ws : (ws as { packages?: unknown } | undefined)?.packages
  const fromJson = Array.isArray(listed) ? listed.filter(isString) : []
  const block = PNPM_PACKAGES.exec(pnpmYaml)?.groups?.body ?? ''
  const fromYaml = [...block.matchAll(PNPM_ITEM)].map((m) => m.groups?.p ?? '')
  return [...fromJson, ...fromYaml].filter((p) => p !== '' && !p.startsWith('!'))
}
const SELECTOR_DECOR = /^\.\.\.|\.\.\.$|^\.\/|\/$/gu
const WORKSPACE_GLOB = /[*?[\]{}!]/u
// Whether a package of this name or at this root-relative path is what a -w / --filter selector names.
// `...name` and `name...` (pnpm's dependency selectors) name the package itself; a glob or exclusion names no one.
export const selectsWorkspace = (selector: string, name: string | undefined, relDir: string) => {
  const s = selector.replace(SELECTOR_DECOR, '')
  return s !== '' && !WORKSPACE_GLOB.test(s) && (s === name || s === relDir)
}
