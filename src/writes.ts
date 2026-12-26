// Which words of a call it writes to: redirect targets, a writer's paths, a copier's destination, an
// in-place editor's files, an interpreter's inline script, an output flag's value. It over-reports rather than
// misses: a writer's option words (`tee -a`) are listed with its paths, so match the result against guarded paths.

import { clonedDir, gitDir, movedTo } from './checkouts.ts'
import { curlWords, OWNING, withoutMode } from './fileWords.ts'
import {
  ADJOINING_LITERALS,
  awkWrites,
  heredocWrites,
  plainReads,
  sedWrites,
  writesComputed,
} from './heredocWrites.ts'
import {
  AWK,
  heredocText,
  INTERPRETER,
  inlineCode,
  pythonModuleOf,
  scriptOperand,
} from './inlineCode.ts'
import {
  archiveWrites,
  CURL_OUT,
  CURL_REMOTE_NAME,
  CURL_TAKES,
  curlTakesNext,
  downloaded,
  flagValues,
  GH_DIR,
  GH_TAKES,
  ghDefaultDir,
  gitOutputs,
  inside,
  operandWords,
  valueAt,
  type Words,
  withText,
} from './outputWords.ts'
import { RUN_FLAG } from './runners.ts'
import { gitVerb } from './shellCall.ts'
import { type Call, DYN, type Word, writesRedirect } from './shellNodes.ts'
import { joinPath } from './shellPath.ts'
import { baseName } from './shellWords.ts'
import { WRAPPERS } from './wrappers.ts'

// Commands that write every path they name.
const WRITERS = new Set([
  'chgrp',
  'chmod',
  'chown',
  'ed',
  'emacs',
  'ex',
  'mkdir',
  'mv',
  'nano',
  'nvim',
  'patch',
  'rm',
  'shred',
  'sponge',
  'tee',
  'touch',
  'truncate',
  'unlink',
  'vi',
  'vim',
])
// Commands that write the destination their last operand, or `-t DIR`, names.
const DEST_COPIERS = new Set(['cp', 'install', 'rsync', 'scp'])
const IN_PLACE_EDITORS = new Set(['sed', 'perl', 'ruby', 'awk', 'gawk', 'mawk', 'yq'])
const IN_PLACE_LONG = /^--in-place(?:=|$)/u
const INPLACE_AWK = /^(?:-i|--include=)?inplace$/u
// The short letters of each editor that take a value, ending a cluster; `-i` takes its suffix.
const EDITOR_TAKES: Record<string, string> = {
  sed: 'efl',
  awk: 'fvFeEi',
  gawk: 'fvFeEi',
  mawk: 'fvFW',
  perl: 'eEFIMmxCdDV',
  ruby: 'eIrCEFKTWx',
  yq: 'Iop',
}
// The letters among them whose value is the program.
const SCRIPT_LETTERS: Record<string, string> = {
  sed: 'ef',
  awk: 'feE',
  gawk: 'feE',
  mawk: 'f',
  perl: 'eE',
  ruby: 'e',
}
// Whether an editor call rewrites its files. awk edits in place only through gawk's inplace extension.
const editsInPlace = (c: Call, args: Words) => {
  if (args.some((a) => INPLACE_AWK.test(a.value ?? ''))) {
    return true
  }
  if (AWK.test(c.name)) {
    return false
  }
  const takes = `i${EDITOR_TAKES[c.name] ?? ''}`
  return args.some((a) => {
    const v = a.value ?? a.text
    return IN_PLACE_LONG.test(v) || valueAt(v, takes)?.letter === 'i'
  })
}
const DOWNLOADERS = new Set(['aria2c', 'curl', 'wget'])
// curl's positional operands are URLs: with -o/--output naming the file (and no -O), none of them is a write.
const withoutFetchedUrls = (c: Call, args: Word[]) => {
  const named = flagValues(args, CURL_OUT, CURL_TAKES, true).length > 0
  if (c.name !== 'curl' || !named || args.some((a) => CURL_REMOTE_NAME.test(a.value ?? ''))) {
    return args
  }
  const kept: Word[] = []
  let valued = false
  let url = false
  let ended = false
  for (const a of args) {
    const v = a.value ?? ''
    if (valued) {
      valued = false
      if (!url) {
        kept.push(a)
      }
    } else if (!ended && v === '--') {
      ended = true
      kept.push(a)
    } else if (!ended && v.startsWith('-') && v !== '-') {
      kept.push(a)
      valued = curlTakesNext(v)
      url = v === '--url'
    }
  }
  return kept
}
const FIND_WRITE = /^-(?:fprint0?|fprintf|fls)$/u
const withoutReadOnlyOpens = (python: boolean) => (a: Word) => {
  const text = a.text.replace(plainReads(a.text, python), 'open()')
  return text === a.text ? a : withText(a, text)
}
const runsInline = (c: Call) => INTERPRETER.test(c.name) && inlineCode(c)
// The code an interpreter is fed: its heredocs, and a pipe when it names no script of its own.
const scriptTexts = (c: Call) => {
  const piped = c.fed !== undefined && !(scriptOperand(c) || pythonModuleOf(c) || inlineCode(c))
  return [...heredocText(c), ...(piped && c.fed ? [c.fed.text] : [])]
}
/** An interpreter running inline code, or a script that writes a computed path: it can write any file, so no
 * write list is complete. */
export const opaqueWriter = (c: Call): boolean => {
  if (AWK.test(c.name)) {
    return editorScripts(c).some((s) => awkWrites(s).computed)
  }
  return (
    INTERPRETER.test(c.name) &&
    (inlineCode(c) || scriptTexts(c).some((t) => writesComputed(t, c.name)))
  )
}

// The flags whose next word is a value, not a file, for each in-place editor: a script (-e, -f), an awk
// variable (-v x=1) or separator (-F), gawk's -i extension.
const AWK_VALUE_FLAGS: ReadonlySet<string> = new Set([
  '-f',
  '--file',
  '-v',
  '--assign',
  '-F',
  '--field-separator',
  '-i',
  '--include',
])
const SED_VALUE_FLAGS: ReadonlySet<string> = new Set([
  '-e',
  '--expression',
  '-f',
  '--file',
  '-l',
  '--line-length',
])
const EDITOR_VALUE_FLAGS: Record<string, ReadonlySet<string>> = {
  sed: SED_VALUE_FLAGS,
  awk: AWK_VALUE_FLAGS,
  gawk: AWK_VALUE_FLAGS,
  mawk: AWK_VALUE_FLAGS,
  perl: new Set(['-e', '-E', '-I', '-M', '-m']),
  ruby: new Set(['-e', '-I', '-r']),
  yq: new Set(['--expression', '--from-file', '-I', '--indent', '-o', '--output-format']),
}
const SCRIPT_FLAGS = /^(?:-e|-E|-f|--expression|--file|--from-file)$/u
// The flags whose next word is a count or a separator, not a file, for the commands read by their operands.
const OPERAND_VALUE_FLAGS: Record<string, ReadonlySet<string>> = {
  split: new Set(['-a', '-b', '-C', '-l', '-n', '-t', '--suffix-length', '--line-bytes']),
  uniq: new Set(['-f', '--skip-fields', '-s', '--skip-chars', '-w', '--check-chars']),
  xxd: new Set(['-c', '-g', '-l', '-s', '-o', '-cols', '-len', '-seek']),
  zip: new Set(['-n', '-t', '-P', '-b', '-s', '-O', '--out', '-lf', '--logfile-path']),
}
const ZIP_OUT = new Set(['-O', '--out', '--output-file'])
const ZIP_LOG = new Set(['-lf', '--logfile-path'])
// zip writes its archive, or only the --out copy of it.
const zipWrites = (args: Words, words: Words) => {
  const out = flagValues(args, ZIP_OUT, 'nbtPs')
  return (out.length === 0 ? words.slice(0, 1) : out).concat(flagValues(args, ZIP_LOG))
}
// A resize geometry or count among mogrify's words is an option's value, not an image.
const GEOMETRY = /^\d*x?\d+[%!<>^]?$/u
const NO_FILE = /^(?:info|null):/u
const IMAGE_FORMAT = /^[A-Za-z0-9]{2,}:/u
// magick writes its last operand, mogrify every image it is given.
const magickWrites = (args: Words, words: Words) => {
  if (words[0]?.value === 'identify') {
    return []
  }
  if (words[0]?.value === 'mogrify') {
    return words
      .slice(1)
      .filter((w) => !GEOMETRY.test(w.text))
      .concat(flagValues(args, new Set(['-path'])).map(inside))
  }
  const last = words.at(-1)
  return words.length < 2 || last === undefined || NO_FILE.test(last.text)
    ? []
    : [withText(last, last.text.replace(IMAGE_FORMAT, ''))]
}
// The files an in-place editor rewrites: its operands, never its script, so a script that merely names a
// path writes nothing there. With no -e/-f the first operand is the script.
const editedFiles = (args: Words) => {
  const name = args[0]?.value ?? ''
  const valueFlags = EDITOR_VALUE_FLAGS[name] ?? new Set<string>()
  const takes = EDITOR_TAKES[name] ?? ''
  const files: Words = []
  let scripted = false
  let skipValue = false
  for (const a of args.slice(1)) {
    const v = a.value ?? a.text
    // `-i` ends the cluster too: what follows it is the suffix.
    const found = valueAt(v, `i${takes}`)
    const cluster = found && takes.includes(found.letter) ? found : undefined
    if (skipValue) {
      skipValue = false
    } else if (valueFlags.has(v)) {
      scripted ||= SCRIPT_FLAGS.test(v)
      skipValue = true
    } else if (cluster) {
      scripted ||= (SCRIPT_LETTERS[name] ?? '').includes(cluster.letter)
      skipValue = cluster.rest === ''
    } else if (v.startsWith('--') && SCRIPT_FLAGS.test(v.split('=')[0] ?? '')) {
      scripted = true
    } else if (!v.startsWith('-') || v === '-') {
      files.push(a)
    }
  }
  return scripted ? files : files.slice(1)
}
// The programs an in-place editor is given: sed's -e scripts and awk's program, the text that can name a
// file to write (`w out`, `print > "out"`).
const editorScripts = (c: Call) => {
  if (!(c.name === 'sed' || AWK.test(c.name))) {
    return []
  }
  const valueFlags = EDITOR_VALUE_FLAGS[c.name] ?? new Set<string>()
  const takes = EDITOR_TAKES[c.name] ?? ''
  const rest = c.argv.slice(1)
  const scripts: string[] = []
  let fromFile = false
  for (const [i, a] of rest.entries()) {
    const v = a.value ?? a.text
    const found = valueAt(v, `i${takes}`)
    const next = rest[i + 1]?.text
    if (v === '--expression' || (found?.letter === 'e' && found.rest === '')) {
      scripts.push(...(next === undefined ? [] : [next]))
    } else if (v.startsWith('--expression=')) {
      scripts.push(v.slice('--expression='.length))
    } else if (found?.letter === 'e') {
      scripts.push(found.rest)
    }
    fromFile ||= found?.letter === 'f' || v.startsWith('--file')
  }
  if (scripts.length === 0 && !fromFile) {
    const program = rest.find(
      (a, i) => !(valueFlags.has(rest[i - 1]?.value ?? '') || (a.value ?? '').startsWith('-')),
    )
    if (program !== undefined) {
      scripts.push(program.text)
    }
  }
  return scripts
}

// ed's `w FILE`, `W FILE` and `wq FILE`; sqlite3's writefile('FILE', ...), VACUUM INTO, and the dot commands
// that name a file.
const ED_WRITE = /(?<![A-Za-z_\\])[wW]q?[ \t]+(?<file>[^\s!][^\n]*)/gu
const SQL_WRITE =
  /(?:\bwritefile\s*\(|\b[vV][aA][cC][uU][uU][mM]\s+(?:\w+\s+)?[iI][nN][tT][oO])\s*(?<q>['"])(?<file>(?:(?!\k<q>).)+)\k<q>|(?<![\w.])\.(?:once|out(?:put)?|log|save|clone|backup(?:[ \t]+(?:main|temp))?)[ \t]+(?:-\w+[ \t]+)*(?<dot>"[^"]+"|'[^']+'|[^\s;]+)/gu
const SQL_CHANGES = /\b(?:create|insert|update|delete|drop|alter|replace|vacuum)\b/iu
const QUOTED = /^(["'])(.*)\1$/u
const onStdin = (r: Call['redirects'][number]) => r.fd === undefined || r.fd === '0'
// The text a heredoc, here-string or written-out pipe feeds a call's stdin.
const stdinTexts = (c: Call) => [
  ...c.redirects.filter((r) => r.body && onStdin(r)).map((r) => r.body?.text ?? ''),
  ...(c.fed === undefined ? [] : [c.fed.text]),
]
// The files an ed or sqlite3 call writes by the script on its stdin (and sqlite3's SQL words).
const stdinWrites = (c: Call) => {
  if (c.name === 'ed') {
    return stdinTexts(c).flatMap((t) =>
      [...t.matchAll(ED_WRITE)].map((m) => (m.groups?.file ?? '').trim()),
    )
  }
  if (c.name !== 'sqlite3') {
    return []
  }
  const sql = [...stdinTexts(c), ...c.argv.slice(1).map((a) => a.value ?? a.text)]
  const named = sql.flatMap((t) =>
    [...t.matchAll(SQL_WRITE)].map((m) =>
      (m.groups?.file ?? m.groups?.dot ?? '').replace(QUOTED, '$2'),
    ),
  )
  const args = c.argv.slice(1)
  // The first operand is the database, written when the SQL changes it.
  const db = operandWords(args, new Set(['-cmd', '-init', '-separator', '-newline', '-nullvalue']))
  const changes = !args.some((a) => a.value === '-readonly') && sql.some((t) => SQL_CHANGES.test(t))
  return changes ? [...named, ...db.slice(0, 1).map((w) => w.text)] : named
}
const scriptWritten = (c: Call) =>
  editorScripts(c)
    .flatMap((s) => (AWK.test(c.name) ? awkWrites(s).files : sedWrites(s)))
    .concat(stdinWrites(c))

// The words a command writes its output to by flag: sort -o, shuf -o, openssl -out, gpg -o, git's --output.
// `takes` are the other short flags of the program that end a cluster.
const OUTPUT_FLAGS: Record<string, { flags: ReadonlySet<string>; takes?: string }> = {
  gpg: { flags: new Set(['-o', '--output']), takes: 'urRs' },
  openssl: { flags: new Set(['-out']) },
  shuf: { flags: new Set(['-o', '--output']), takes: 'in' },
  sort: { flags: new Set(['-o', '--output']), takes: 'kStT' },
  tree: { flags: new Set(['-o']), takes: 'LPIHT' },
}
const flagSet = (flags: string) => new Set(flags.split(' '))
// The flags of each copier, and of ln, whose next word is a value and so no operand.
const COPY_VALUE_FLAGS: Record<string, ReadonlySet<string>> = {
  cp: flagSet('-S --suffix -t --target-directory'),
  install: flagSet(
    '-g --group -m --mode -o --owner -S --suffix -t --target-directory --strip-program',
  ),
  ln: flagSet('-S --suffix -t --target-directory'),
  rsync: flagSet(
    '-@ -B --block-size -e --rsh -f --filter -M --remote-option -T --temp-dir --exclude --include --exclude-from --include-from --files-from --log-file --log-file-format --backup-dir --suffix --chmod --chown --usermap --groupmap --bwlimit --timeout --port --rsync-path --password-file --partial-dir --compare-dest --copy-dest --link-dest --max-size --min-size --max-delete --out-format --modify-window --skip-compress --compress-level',
  ),
  scp: flagSet('-c -D -F -i -J -l -o -P -S -X'),
}
const INSTALL_DIRS = /^(?:-[a-zA-Z]*d[a-zA-Z]*|--directory)$/u
const copyWords = (c: Call, args: Words) => {
  const target = targetWord(c)
  if (target !== undefined) {
    return [target]
  }
  const operands = operandWords(args, COPY_VALUE_FLAGS[c.name])
  // `install -d` makes every directory it names.
  const dirs = c.name === 'install' && args.some((a) => INSTALL_DIRS.test(a.value ?? ''))
  return dirs ? operands : operands.slice(-1)
}
const TRAILING_SLASHES = /(?<=.)\/+$/u
// ln with one operand and no -t links it under its own name in the call's directory.
const linkWords = (c: Call, args: Words) => {
  const operands = operandWords(args, COPY_VALUE_FLAGS.ln)
  const target = targetWord(c)
  const [only] = operands
  if (target === undefined && operands.length === 1 && only !== undefined) {
    return [withText(only, baseName(only.text.replace(TRAILING_SLASHES, '')))]
  }
  const named = args.filter((a) => !a.text.startsWith('-'))
  return target === undefined || args.includes(target) ? named : [...named, target]
}
const PATCH_OUT = new Set(['-o', '--output', '-r', '--reject-file'])
const PATCH_TAKES = 'BdDFgipVYz'
const GH_OUT = new Set(['-O', '--output'])
// The words a writer of every path names, plus the values attached to its own flags.
const writerWords = (c: Call, args: Words) => {
  let attached: Words = []
  if (c.name === 'mv') {
    const word = targetWord(c)
    attached = word === undefined ? [] : [word]
  } else if (c.name === 'patch') {
    attached = flagValues(args, PATCH_OUT, PATCH_TAKES)
  }
  return args.concat(attached.filter((w) => !args.includes(w)))
}
const GIT_OUTPUT = new Set(['--output'])
const CONFIG_FILE_FLAGS = new Set(['--file', '-f'])
const CONFIG_READS = new Set(['--get', '--get-all', '--get-regexp', '--list', '-l'])
const CONFIG_VALUE_FLAGS = new Set(['--file', '-f', '--type', '--default', '--comment'])
// The words of a git config call that are keys and values: a flag's value is neither.
const configWords = (args: Words) => {
  const words: string[] = []
  let skip = false
  for (const a of args.slice(1)) {
    const v = a.value ?? ''
    if (skip) {
      skip = false
    } else if (CONFIG_VALUE_FLAGS.has(v)) {
      skip = true
    } else if (!v.startsWith('-')) {
      words.push(v)
    }
  }
  return words
}
const CONFIG_READ_VERBS = new Set(['get', 'list'])
// git writes a file the flag names: --output on any read, and config --file when it sets a key.
const gitWrites = (c: Call, args: Words) => {
  if (c.name !== 'git') {
    return []
  }
  const output = [...flagValues(args, GIT_OUTPUT), ...gitOutputs(c, args)]
  const verb = gitVerb(c)
  const keys = verb?.verb === 'config' ? configWords(args.slice(verb.at - 1)) : []
  const sets =
    keys.length >= 2 &&
    !CONFIG_READ_VERBS.has(keys[0] ?? '') &&
    !args.some((a) => CONFIG_READS.has(a.value ?? ''))
  const found = sets ? [...output, ...flagValues(args, CONFIG_FILE_FLAGS)] : output
  const dir = gitDir(c)
  return dir === '' ? found : found.map((w) => withText(w, movedTo(dir, w.text)))
}
const PATCH_DRY = /^--dry-run$/u
const RSYNC_DRY = /^--(?:dry-run|list-only)$/u
const APPLY_CHECKS = /^--(?:check|stat|numstat|summary)$/u
// Whether the call only reports what it would write.
const dryRun = (c: Call) => {
  const args = c.argv.slice(1).map((a) => a.value ?? '')
  if (c.name === 'patch') {
    return args.some((v) => PATCH_DRY.test(v))
  }
  if (c.name === 'rsync') {
    return args.some((v) => RSYNC_DRY.test(v) || valueAt(v, 'nefTBM@')?.letter === 'n')
  }
  return (
    gitVerb(c)?.verb === 'apply' &&
    !args.includes('--apply') &&
    args.some((v) => APPLY_CHECKS.test(v))
  )
}

// The destination directory `-t` or `--target-directory` names for a copier, mover or installer, its text
// the directory alone. rsync's -t is --times and scp has no such flag.
const TARGET_DIR = new Set(['-t', '--target-directory'])
const TARGET_LONG = new Set(['--target-directory'])
const targetWord = (c: Call) => {
  if (c.name === 'scp') {
    return
  }
  const flags = c.name === 'rsync' ? TARGET_LONG : TARGET_DIR
  return flagValues(c.argv.slice(1), flags, c.name === 'install' ? 'Sgmo' : 'S')[0]
}

const MAGIC_FLAGS = new Set(['-m', '--magic-file'])
// `file -C` compiles its magic file, named by -m, into the call's directory.
const compiledMagic = (args: Words) => {
  const flag = args.find(
    (a) => a.value === '--compile' || valueAt(a.value ?? '', 'CmefFP')?.letter === 'C',
  )
  if (flag === undefined) {
    return []
  }
  const sources = flagValues(args, MAGIC_FLAGS, 'efFP')
  return sources.length === 0
    ? [withText(flag, 'magic.mgc')]
    : sources.map((w) => withText(w, `${baseName(w.text)}.mgc`))
}
// The word a command writes as an operand: split's PREFIX (its last), zip's archive (its first), uniq's
// second (its output), and the file xxd -r decodes into.
const operandWrite = (c: Call, args: Words) => {
  // xxd's options do not cluster, so -ps is no -s awaiting a value.
  const read = c.name === 'xxd' ? args.filter((a) => a.value !== '-ps') : args
  const words = operandWords(read, OPERAND_VALUE_FLAGS[c.name])
  const last = words.at(-1)
  switch (c.name) {
    case 'file':
      return compiledMagic(args)
    case 'magick':
    case 'convert':
      return magickWrites(args, words)
    case 'split':
      return words.length < 2 || last === undefined ? [] : [last]
    case 'uniq':
    case 'xxd':
      return words.slice(1, 2)
    case 'zip':
      return zipWrites(args, words)
    default:
      return archiveWrites(c.name, args)
  }
}
// perl/ruby -n and -p run their code over each operand file, reading it: only the code can name a write.
const LOOPS_OVER_FILES = /^(?:perl|ruby)/u
const LOOP_FLAG = /^-[a-zA-Z]*[np][a-zA-Z]*$/u
const CODE_FLAG = /^-[a-zA-Z]*[eE]$/u
const loopCode = (args: Words) => {
  const i = args.findIndex((a) => CODE_FLAG.test(a.value ?? ''))
  const code = i >= 0 ? args[i + 1] : undefined
  return code === undefined ? args : [code]
}
const SUDO_EDIT = /^(?:-[ABEHKNPSbiknsv]*e[A-Za-z]*|--edit)$/u
// find's options that come before its starting points; -D takes the next word.
const FIND_GLOBAL = /^(?:-[HLP]|-O\d*|-D|--)$/u
const FIND_EXPRESSION = /^(?:-.|[(!,)])/u
// What -delete removes and an -exec writer of `{}` writes lies under the starting points (`.` with none).
// -files0-from reads them from a file.
const findStarts = (c: Call, args: Words): Words => {
  const action =
    args.find((a) => a.value === '-delete') ?? (findExecWrites(c) ? c.argv[0] : undefined)
  if (action === undefined) {
    return []
  }
  if (args.some((a) => a.value === '-files0-from')) {
    return [{ ...withText(action, DYN), value: undefined }]
  }
  let i = 0
  while (FIND_GLOBAL.test(args[i]?.value ?? '')) {
    i += args[i]?.value === '-D' ? 2 : 1
  }
  const rest = args.slice(i)
  const end = rest.findIndex((a) => FIND_EXPRESSION.test(a.value ?? ''))
  const starts = rest.slice(0, end < 0 ? undefined : end)
  return starts.length === 0 ? [withText(action, '.')] : starts
}
const IN_PLACE_SUFFIX = /^--in-place=(.*)$/su
// `-i.bak` keeps the file as it was beside it: a `*` in the suffix is the file's name, and one with a slash its path.
const backups = (c: Call, args: Word[], files: Words): Words => {
  const takes = `i${EDITOR_TAKES[c.name] ?? ''}`
  const suffix = args
    .map((a) => a.value ?? a.text)
    .map((v) => {
      const long = IN_PLACE_SUFFIX.exec(v)?.[1]
      const found = v.startsWith('--') ? undefined : valueAt(v, takes)
      return long ?? (found?.letter === 'i' ? found.rest : '')
    })
    .find((s) => s !== '')
  if (!suffix || c.name === 'yq' || AWK.test(c.name)) {
    return []
  }
  return files.map((f) => {
    const path = f.value ?? f.text
    const at = path.lastIndexOf('/') + 1
    const name = suffix.includes('*')
      ? suffix.replaceAll('*', path.slice(at))
      : `${path.slice(at)}${suffix}`
    return withText(f, name.includes('/') ? name : path.slice(0, at) + name)
  })
}
/** The files an in-place edit names, as written (a glob, or DYN where only the run knows), with one DYN when
 * its input appends more. Empty for any other call. */
export const editTargets = (c: Call): string[] => {
  const args = c.argv.slice(1)
  if (!(IN_PLACE_EDITORS.has(c.name) && editsInPlace(c, args)) || dryRun(c)) {
    return []
  }
  const named = editedFiles(c.argv).map((a) => a.value ?? a.text)
  return c.stdinArgs ? [...named, DYN] : named
}
/** The words of a call's arguments that name or feed what it writes. */
export const argWriteWords = (c: Call): Words => {
  const args = c.argv.slice(1)
  if (dryRun(c)) {
    return []
  }
  if (OWNING.has(c.name)) {
    return withoutMode(c.name, args)
  }
  if (WRITERS.has(c.name)) {
    return writerWords(c, args)
  }
  if (IN_PLACE_EDITORS.has(c.name) && editsInPlace(c, args)) {
    const files = editedFiles(c.argv)
    return [...files, ...backups(c, args, files)]
  }
  if (DEST_COPIERS.has(c.name)) {
    return copyWords(c, args)
  }
  if (c.name === 'dd') {
    return args.filter((a) => a.text.startsWith('of='))
  }
  if (DOWNLOADERS.has(c.name)) {
    const words = withoutFetchedUrls(c, args)
    return [...(c.name === 'curl' ? curlWords(words) : words), ...downloaded(c, args)]
  }
  if (c.name === 'ln') {
    return linkWords(c, args)
  }
  if (c.name === 'gh' && args.some((a) => a.value === 'download')) {
    return flagValues(args, GH_DIR, GH_TAKES)
      .map(inside)
      .concat(ghDefaultDir(c, args), flagValues(args, GH_OUT, GH_TAKES))
  }
  // sudoedit mode writes the files it names.
  if (c.name === 'sudo') {
    const edits = args.some((a) => SUDO_EDIT.test(a.value ?? ''))
    return edits ? operandWords(args, new Set(WRAPPERS.get('sudo')?.values)) : []
  }
  if (c.name === 'find') {
    return args
      .flatMap((a, i) =>
        FIND_WRITE.test(a.value ?? '') && args[i + 1] ? [args[i + 1] as Word] : [],
      )
      .concat(findStarts(c, args))
  }
  // An interpreter's inline code can write any file it names, so its own words count.
  if (runsInline(c)) {
    return (
      LOOPS_OVER_FILES.test(c.name) && args.some((a) => LOOP_FLAG.test(a.value ?? ''))
        ? loopCode(args)
        : args
    ).map(withoutReadOnlyOpens(c.name.startsWith('python')))
  }
  const flags = OUTPUT_FLAGS[c.name]
  return [
    ...(flags === undefined ? [] : flagValues(args, flags.flags, flags.takes)),
    ...gitWrites(c, args),
    ...operandWrite(c, args),
  ]
}

// The directory a patch or a tree-writing git verb writes into: the root `git apply --directory=ROOT` or
// `patch -d ROOT` prepends to every path in the patch (the call's own directory when none is named), the
// `--prefix` of checkout-index, and the `--work-tree` a restore or checkout-index writes its files under.
const WORK_TREE_VERBS = new Set(['checkout', 'restore', 'reset', 'switch'])
const treeFlags = (c: Call) => {
  const verb = gitVerb(c)?.verb
  if (c.name === 'patch') {
    return { flags: ['--directory', '-d'], inCwd: true }
  }
  if (verb === 'apply') {
    return { flags: ['--directory'], inCwd: true }
  }
  if (verb === 'checkout-index') {
    return { flags: ['--prefix', '--work-tree'], inCwd: false }
  }
  return {
    flags: verb !== undefined && WORK_TREE_VERBS.has(verb) ? ['--work-tree'] : [],
    inCwd: false,
  }
}
const applyRoot = (c: Call) => {
  const { flags, inCwd } = treeFlags(c)
  const takes = c.name === 'patch' ? 'BDFgioprVYz' : ''
  const found = flagValues(c.argv.slice(1), new Set(flags), takes)[0]
  const moved = gitDir(c)
  const named = found?.value
  const here = moved === '' ? c.cwd : joinPath(c.cwd, moved)
  const unnamed = inCwd ? here : undefined
  const dir = named === undefined ? unnamed : movedTo(moved, named)
  if (dir === undefined || dir === '' || dryRun(c)) {
    return []
  }
  return [dir]
}

// The directories a copier or an unpacker puts files in under names its words do not spell.
const filled = (c: Call) => {
  const args = c.argv.slice(1)
  if (DEST_COPIERS.has(c.name)) {
    return dryRun(c) ? [] : copyWords(c, args).map((w) => w.text)
  }
  if (c.name === 'mv') {
    return [(targetWord(c) ?? operandWords(args, COPY_VALUE_FLAGS.cp).at(-1))?.text ?? '']
  }
  return archiveWrites(c.name, args).flatMap(({ text }) =>
    text.endsWith('/x') ? [text.slice(0, -'x'.length)] : [],
  )
}

/** Directories a call may write throughout, resolved against its working directory. */
export const writtenDirs = (c: Call) =>
  [...applyRoot(c), clonedDir(c) ?? '', ...filled(c)].flatMap((dir) => {
    const path = dir === '' || dir.includes(DYN) ? undefined : joinPath(c.cwd, dir)
    return path === undefined ? [] : [path]
  })

export type WriteOptions = {
  // Directories whose bare quoted mention in interpreter code names no file written: `'~/.ssh/'` alone is
  // a directory, `'~/.ssh/' + n` or `'~/.ssh/id'` a file under it. Default `.ssh` and `.gnupg`.
  bareDirs?: readonly string[]
}
const DEFAULT_BARE_DIRS = ['.ssh', '.gnupg']
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/gu, '\\$&')
const dirOnlyMention = (t: string, dirs: readonly string[]) =>
  t.replace(
    new RegExp(`((?:${dirs.map(escapeRe).join('|')})\\/)(?![\\w.*{$%-]|['"\`]?\\s*[+.%,])`, 'gu'),
    '',
  )
/** The text of every path a call writes: redirect targets, argument words, script and heredoc writes. */
export const writeTexts = (c: Call, opts: WriteOptions = {}) => {
  const texts: string[] = []
  for (const r of c.redirects) {
    if (writesRedirect(r)) {
      texts.push(r.target?.text ?? '')
    }
  }
  for (const a of argWriteWords(c)) {
    texts.push(c.name === 'dd' ? a.text.slice('of='.length) : a.text)
    // Inline code that builds a path from string literals (`'/h/.config/'+'x'`) names the joined path.
    const joined = a.text.replace(ADJOINING_LITERALS, '')
    if (INTERPRETER.test(c.name) && joined !== a.text) {
      texts.push(joined)
    }
  }
  // `git apply --directory=DIR` writes every path of the patch under DIR.
  for (const dir of applyRoot(c)) {
    texts.push(`${dir}/x`)
  }
  texts.push(...scriptWritten(c))
  if (INTERPRETER.test(c.name)) {
    const dirs = opts.bareDirs ?? DEFAULT_BARE_DIRS
    texts.push(
      ...scriptTexts(c)
        .flatMap((t) => heredocWrites(t, c.name))
        .map((t) => dirOnlyMention(t, dirs)),
    )
  }
  return texts
}

// xargs' placeholder (`-I{}`, `-I %`, `-J %`), `{}` when it names none: the words a command writes through it
// are the run's, so no guard can say which file they name. The flags sit on the xargs wrapper, not the call.
const REPLACE_LONG = /^--replace(?:=(?<value>.*))?$/u
// The placeholder xargs was given, or undefined when it appends its words to the command.
const placeholderOf = (c: Call) => {
  const words = c.wrappers.flatMap((w) => (w.name === 'xargs' ? w.words : []))
  for (const [i, a] of words.entries()) {
    const v = a.value ?? ''
    const long = REPLACE_LONG.exec(v)
    if (long) {
      return long.groups?.value || '{}'
    }
    const found = valueAt(v, 'adEeIiJLlnPs')
    if (found?.letter === 'i') {
      return found.rest || '{}'
    }
    if (found?.letter === 'I' || found?.letter === 'J') {
      return found.rest || (words[i + 1]?.text ?? '{}')
    }
  }
  return
}
// Whether words appended to a call name files it writes: a writer of every path, a link, an in-place editor,
// a download, or a copier whose destination is the last word.
const writesAppended = (c: Call) => {
  const args = c.argv.slice(1)
  if (WRITERS.has(c.name) || c.name === 'ln') {
    return true
  }
  if (DEST_COPIERS.has(c.name)) {
    return targetWord(c) === undefined
  }
  if (IN_PLACE_EDITORS.has(c.name)) {
    return editsInPlace(c, args)
  }
  return (
    c.name === 'wget' ||
    c.name === 'aria2c' ||
    (c.name === 'curl' && args.some((a) => CURL_REMOTE_NAME.test(a.value ?? '')))
  )
}
// Whether a find -exec command writes the `{}` it is handed.
const findExecWrites = (c: Call) =>
  c.name === 'find' &&
  c.argv.some((a, i) => {
    if (!RUN_FLAG.has(a.value ?? '')) {
      return false
    }
    const rest = c.argv.slice(i + 1)
    const end = rest.findIndex((b) => b.value === ';' || b.value === '+')
    const argv = rest.slice(0, end < 0 ? undefined : end)
    const run = { ...c, name: argv[0]?.value ?? '', argv, wrappers: [], redirects: [] }
    return argWriteWords(run).some((w) => w.text.includes('{}'))
  })
/** A call xargs or find -exec feeds arguments writes a file only the run names: a writer xargs appends to,
 * or the placeholder in a write word or redirect. False for a call whose writes are all spelled out. A target
 * built from another variable (`>/var/tmp/x-$shard/x`) is not xargs' to fill, so it passes. */
export const unknownWrite = (c: Call) => {
  if (!c.stdinArgs) {
    return findExecWrites(c)
  }
  const given = placeholderOf(c)
  if (given === undefined && writesAppended(c)) {
    return true
  }
  const placeholder = given ?? '{}'
  const unnamed = (text: string) => text.includes(placeholder)
  const redirect = c.redirects.some((r) => writesRedirect(r) && unnamed(r.target?.text ?? ''))
  return redirect || argWriteWords(c).some((a) => unnamed(a.text))
}

/** The paths the calls write, each joined to its call's directory. */
export const namedWrittenBy = (calls: Call[], opts?: WriteOptions) =>
  new Set(calls.flatMap((c) => writeTexts(c, opts).map((t) => joinPath(c.cwd, t) ?? t)))
/** The paths the calls write, or undefined when a call writes somewhere no one can place (inline
 * interpreter code, an xargs placeholder) and so may write any path. */
export const writtenBy = (calls: Call[], opts?: WriteOptions) =>
  calls.some((c) => opaqueWriter(c) || unknownWrite(c)) ? undefined : namedWrittenBy(calls, opts)
