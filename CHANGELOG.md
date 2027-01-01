# Changelog

## [Unreleased]

### Added

- `FileReader.show`, optional: with it, a script in a worktree the command adds is read from the commit checked out there.
- A variable's name in an expansion (`$start`, `${start}`, `$((start))`) is no longer counted as a run of the function it shares it with.
- `Read.wait`: what one script's async walks wait on when they hand the event loop back, so a host with several walks in flight can pause or drop one alone.
- `${1:-d}` of a known argument, and `${x:?message}` and `${x?message}` of a known value.

### Changed

- `rtk` is no longer read as a wrapper.

- A function is dropped as never called when only functions that never run name it, or hold the unreadable call that could run it.
- A script file's function is walked at its definition only where a run may reach the function other than by a call the walk follows, so its calls are no longer listed twice and unused functions cost nothing.
- A call name only the run knows, in a script file, may run only the functions that file's shell declared; a quoted one that ends in a file name (`"$x/install.sh"`) only a function named so.
- A `case` on a known argument walks only the arms it can take, with a `*` or glob arm among them and for `${1:-word}` too.

### Fixed

- A curl operand on `localhost`, an IP address or a host with a port and a path is a URL without `http://`, so no write of a file.
- A brace list is found as bash finds it (`{/a,{x}}`, `{x{a,b}`, `{x},y}`), and the tilde of `name=~` is the home directory. `mayBraceExpand` in `shellFields` answers the question for a host.
- `parseJson` refuses a syntax tree nested more than 1000 levels (`depthRefusal` says so), and a word of thousands of nested brace lists no longer overflows the stack.
- A python `open()` whose path is joined with `+` or passed through `os.path.expanduser` is read as a read, not a write.
- A script the command writes and runs by a path only the run knows is reported by `unreadScripts`.
- A trap handler is also read with the values, directory and positionals its shell ends with; what a signal or `DEBUG` handler changes is unknown afterwards.
- A `local -n r=$1` or later-bound nameref writes its target, and `env -u` / `env -i` empty the names for the shell they start.
- `read x[0]`, `xpg_echo`, `lastpipe`, `set -o posix`, `BASH_ALIASES`, `BASH_CMDS` and `time -- A=1 cmd` are read as bash reads them.
- Code that arithmetic reaches through `${!x}`, a chain of names, a positional parameter, an escape, `declare -i`, `read` or a `printf -v` subscript is listed.
- The commands of `jobs -x`, `compgen -C` and `compgen -W` are listed.
- An unquoted expansion taken as a wrapper's option value or duration (`timeout $T 5 cmd`) leaves the program unknown: empty, it shifts the words.
- Under `nocasematch` (`shopt` or `bash -O`), a known word that differs only in case no longer rules a branch out.
- `cd` and `pushd` to an unquoted glob leave the directory unknown; `env -C/a` and `env -iC /a` change it, and a later `-C` replaces an earlier one.
- A `for` over written-out words whose body may `break`, `continue` outward or `return` no longer reports the last word as certain.
- A name set on both sides of `||`, or in one of `if`/`else` or separate `case` arms, is unknown after them; a later branch no longer sees what an earlier one set, and `${x:-d}` of a name set only on a path that may not have run is unknown.
- A shell script named without a slash and not in the current directory is read from the first copy on `PATH`, under `fileCap`, instead of being reported unread or ignored.
- `FileReader.show` may answer null for a committed file it cannot read, which leaves the script unread instead of reading the checked-out copy.
- Python's `open(path, errors="replace")` with no write mode is a read, as it already was with `encoding=`.
- A script's function that holds a call only the run knows (`"$x"`), beside a function nothing calls, no longer keeps the walk going until the stack runs out.
- A function name that a builtin `echo`, `printf`, `[`, `test` or `read` only prints, tests or reads into no longer counts as a run of the function, unless the call's output can be read back.
- `rsync -e "ssh …"` no longer reads the identity and known-hosts files ssh only reads as scripts.

- A script run after an in-place edit that names no file (`sed -i … *.sh`, `"$f"` in a `while read` loop) is reported unread, and so is a globbed or xargs-named run after an edit.
- A script path whose `..` crosses a directory link is read where the kernel opens it, and a write through one spelling of a linked directory is seen by a run through another.
- A writer no longer names words that are no file: curl's option values and the URLs it only fetches, the mode or owner `chmod`, `chown` and `chgrp` take first, and a Python `open(name)` that only reads.
- `chgrp` writes the files it names.
- An escaped backslash at a line end no longer joins the next line to it.
- `open(PATH)` in a script that gives `open` another meaning is a possible write.
- More ways to give `open` another meaning are seen: a namespace held in a name, an f-string that nests its own quote.
- Python's strings are read as python 3.14 reads them, nested f-string quotes and t-strings included.
- A heredoc delimiter split over two lines does not count as quoted.
- `$'..'` reads `\x{..}`, an octal above `\377` and `\c` before a digit, `?` or `\\` as bash does.
- A Python triple-quoted string holding an escaped quote ends where Python ends it.
- A path `realpath` is asked for and the reader cannot resolve no longer walks the command again.
- A script file run from inside a substitution costs no completion pass of its own, so deeply nested runs are read where the pass limit left them unparsed.

## [0.6.0] - 2026-12-23

### Added

- `${x##*/}`, `${x%.ext}`, `${x,,}`, `${x:1:2}`, `${#x}` and `${#a[@]}` of known values, and `$(cat <<EOF)` and `$(cat <<<TEXT)` of known text.
- The walk works out more words from known ones: `$(dirname X)`, `$(basename X [SUF])`, `$(pwd)`, `$(cd -- X && pwd)`, `$(echo X)` and `$(printf FMT X)` with `%s`; `$(command -v NAME)` and `$(which NAME)` as a program name NAME (`Call.name`, with no `value`); arrays grown by `+=(...)`, `${a[@]+"${a[@]}"}`, and literal slices of `$@` and arrays. Fewer unknown program names also means a function nothing calls is listed less often.
- The command `docker`, `podman`, `nerdctl` and compose `run` or `exec`, and `kubectl exec --`, hand a container is listed, with `Call.remote` set: its paths are the container's, and `remote.mounts` says which host paths it sees. A rule about this host skips those calls.
- `$(realpath X)`, `$(readlink -f X)` and `$(pwd -P)` are worked out when the `FileReader` has the new optional `realpath`.
- `commandsOfAsync`, and `readScriptFiles` / `completeAsync` walk as it does: the walk hands the event loop back (a macrotask) every 10 ms of walking, so a host that must answer a heartbeat stays responsive on a long script, with identical calls. `commandsOf` is unchanged.
- `setYielder`: a host with no global timer (a sandboxed hooks worker) passes the sleep an async walk waits on when it hands the event loop back.
- `Call.parsedScript` marks a shell whose written-out `-c` text was read whole, so a guard can judge the calls in it and not the shell.
- `writeTexts` names what archivers, unpackers and other output programs write (`tar`, `unzip`, `tree -o`, `file -C` and their like), and what a piped script, a heredoc, or a sed or awk program writes.

### Changed

- `recipeBody` takes `{ overrides, ruleless }` as its fourth argument, not a list of overrides, and returns `null` for a target the file lacks.
- A file is read only when the reader's `stat` gives `kind: 'file'`; any other is reported unread. `exists` should be false only for a missing path.
- shfmt 3.13 or newer is required: older releases decode only some operators.

### Fixed

- `$0` and `$BASH_SOURCE` hold a script's name as its call writes it, so after a `cd` a relative one points where bash looks.
- `cargo watch -- CMD`, `cargo watch -x CMD` and the `cargo-watch` spelling run their command.
- Code sourced or evaluated from a word only the run knows leaves every variable but HOME, PATH and readonly ones unknown.
- `parallel` runs its command once per written-out input, and with an unknown word for any other; `cage` and `gamescope` run their command.
- A command that runs many script files is read in fewer walks: a script text is parsed where the walk meets it, and a function's walk is kept between walks of one script.
- A child shell (`bash -c`, a script run by path) no longer sees its caller's arrays.
- `ip netns exec`, `pasta`, `mutter --`, `rtk` and `cargo watch -s` report the command they run, and a pattern after `rg -e` is not read as `--pre`.
- A script an earlier call in the command rewrites is reported unread, not read as it stood; one reached through a link the command makes is read.
- Text on stdin is followed as bash follows it: the last redirect wins, a compound's reaches the shells inside it, `-s` and `-c` scripts take the words after them, and `su`, `sudo -i`, `chroot`, `script` and `at` read theirs. `cat FILE | at` reads FILE.
- A script the command writes is judged by its text as it ran (`Call.readFile`), not by what a later call may have written, nor by the listing of a function that is also called.
- A script missing from a directory an earlier copy, move, unpack or clone fills is reported unwritten; one in a worktree the command adds is read from the checkout git runs in.
- A write that may not run, or by a program the file records do not model, leaves the file unknown; `cp`, `mv`, `ln`, appends, `set -C`, `printf` and `echo` record what bash leaves in the file.
- Unquoted heredoc bodies, brace ranges and `printf` escapes expand as bash expands them.
- A value is the one that surely holds: `return`, `break` and `continue` end a path, a failed `||` or `if` side leaves nothing behind, and a function's prefix assignments, `shift` and `set` end with it.
- A sourced file takes the words it is given, and `$N` past an unquoted unknown word is unknown.
- A shell run by `bash -c`, `ssh localhost`, `su -c` or `flock -c` reads the stdin of that call; `shopt -s nocasematch` and zsh's `${(L)x}`, `${x:l}` and `${${x}}` are allowed for.
- Two walks at once of one kept parse tree no longer mix their function calls.
- Namerefs, `declare -i/-l/-u`, `export "$NAME=x"`, quoted globs, `${x:-''}` and empty array elements read as bash reads them; what cannot be known is unknown, not stale.
- Makefiles, justfiles and package scripts: globs and skipped includes, several `-f` files, conditional lines, order-only prerequisites, `.DEFAULT_GOAL`, just `&&` dependencies and aliases are read, a recipe runs in the directory its runner uses, and what cannot be read is reported unread.
- npm, pnpm, yarn and bun value options, `exec` forms, `restart` and multi-package selectors are read.
- Wrapper options are read as the programs read them (`env`, `sudo`, `su`, `runuser`, `script`, `fd`, `tmux`, `ssh`, `perf`, `hyperfine`, `gate`), more launchers are known (`setarch`, `fakeroot`, `xvfb-run`), and `command -v` in a cluster runs nothing.
- `rg --pre`, `rg --hostname-bin` and `bat --pager` run their value.
- The command behind more launchers is read (`watchexec`, `entr`, `sg`, `capsh`, and tool runners such as `conda run`, `uv tool run` and `aws-vault exec`), as are the command strings of `csh`, `tcsh`, `nu`, `pwsh` and `concurrently`; a tmux word ending in `;` ends that tmux command.
- `find -execdir` runs in an unknown directory; `find -delete` and an `-exec` that writes `{}` write under the starting points.
- Output flags are read attached, clustered and shortened, `git -C` joins to a git output path, a dry run writes nothing, and a writer fed its paths by `xargs` writes an unknown file.
- `git config alias.NAME.command` binds the alias.
- A sourced path comes only from a value the script surely holds, so a second or conditional assignment no longer picks the wrong file.
- Kept walks no longer replay a cut walk, a run outside the walk, or a walk of other texts.
- Assignments before a declaration (`A=$(git push) export B`), which shfmt 3.15.0 lists apart, are walked: their substitutions are listed as calls and the values are in the declaration's `assigns`.
- A redirect on a compound that no call carries (`[[ -n a ]] > x`, `(( 1 )) > x`, an `if` or `case` whose branch is decided against) is listed as a call with no words, as `> x` alone is, and `>`, `>|` and `&>` record the file as emptied.
- Defining a function records no file writes (a call to it does), and a compound with no call under a descriptor's redirect (`{ echo x; [[ -n a ]] 2>/dev/null; } > f`) no longer empties the outer redirect's file.
- A script-file walk over 16 MB is kept only when its key is walked a second time, so a run nothing repeats holds no more memory than before; a repeated one still collapses (#266).
- `gate -C DIR` runs the command it wraps (and what that runs) in DIR, as `cd DIR &&` would; a computed DIR leaves the directory unknown (#261).
- curl `-o`/`--output` names the file written, so none of its positional operands (URLs, computed or a bare host) is listed as a write, told from option values by curl 8.18.0's value-taking options, and an attached `-ofile` counts; `-O`, `-D`, `-c` and `--output-dir` are unchanged (#261).
- Hot walk sites no longer slow down when the host freezes the built-in prototypes: tracked Map/Set clones, word values without a backslash, node filters, call-list copies and byte totals use loops and skip regex replaces where nothing can match; identical calls.
- File discovery computes each call's script and executable file once, in two passes over the calls with the event loop handed back between them, not eight passes with two computations each; identical results.
- A walk cut at the call cap is final in the walk memo: a later read after the completion parsed its texts is served from it, not walked again (100k calls); a cut script's tail calls can differ from the old re-walk's, which saw the parsed texts.
- A function's definition walk no longer binds the enclosing script's arguments as its `$1`, `$2`: a helper like `pinned()` in a script run with `-x -S style` wrote to `<computed>/-x/-S` instead of an unknown path.
- A walk cut at the call cap ends file discovery: its texts are parsed, but no further round reads files or walks again, so a command past the cap no longer pays the remaining rounds, with identical calls and nested entries.
- A function body is walked once per state it reads, not once per definition and call: a call replays what the same body produced from the same variables, functions, arguments and exported environment, so a script of mutually calling functions (a 1,500-line VM harness) walks its function bodies two to five times less often, with identical calls.
- A kept script-file walk is replayed while the files it read stand as they did, not only while the whole recorded file map is unchanged, so later discovery rounds stop re-walking every file.
- `readScriptFiles` completes with the walk options it walks with, so each state of a script is walked once, not once per option set (a long harness script's guard CPU falls by about a quarter).
- `flock --command=SCRIPT` carries its script name like `flock -c SCRIPT`.
- Bun's `-F` names the workspace for package scripts, and its value-taking options are consistent across readers.
- `rbash` shebangs are recognized as sh-family scripts; `fish` remains excluded.
- Missing scripts under a patch's target directory are reported as unwritten.
- An unbuildable hidden script (`/dev/fd/…`) is reported unread without stopping the rest of the file pass.
- A trap handler is walked on a cloned scope, so its `cd` and assignments do not reach later calls.
- `find -exec` ends a `+` group only when `+` follows `{}`, so a `+` among the command words is kept.
- `buildFiles` indexes writers per `WriteOptions`, so a second read of the same calls with other `bareDirs` is not the first index.
- `unset` drops known arrays as well as env and exported names, so `"${a[@]}"` after `unset a` is not the values it held.
- Workspace patterns `*` and `./*` list the base directory so `npm run -w a` finds a nested package.
- An over-cap Makefile, justfile or other recipe is reported unread instead of being read as empty, so a push inside it is not missed.
- `readCapped` treats a rejected `stat` as unread when the path exists, so an EACCES script is not read as empty.
- `unreadScripts`/`unwrittenScripts` drop stale paths when the same Script is read again and succeeds.

## [0.5.0] - 2026-12-17

### Added

- `gitConfigOf(call)` lists the config pairs a git call sets with `-c`, `--config-env` and `GIT_CONFIG_*`, so a guard can refuse `git -c core.pager=CMD log`; alias resolution reads it too.
- `@rethunk/shell-parse/writes` reads the files a call writes through its arguments (`writeTexts`, `namedWrittenBy`, `writtenBy`, `opaqueWriter`, `unknownWrite`): `dd of=`, `sed -i`, `tee`, `cp`, `mv`, `ln`, `install`, `truncate`, downloaders, inline interpreter code and the like.
- `@rethunk/shell-parse/readFiles` (`scriptOfFiles`, `readScriptFiles`, `unreadScripts`, `unwrittenScripts`, `FileReader`) finds and reads the script files, sourced files and make, npm and just recipes a command runs through an injected reader, so `bash x.sh` reads as the calls `x.sh` makes.
- `ReadFilesOptions.writes` passes `WriteOptions` (`bareDirs`) to the write reader the file loop uses.
- `ReadFilesOptions.inlineRefuses(code)` lets a caller refuse to build a Python file from inline code it does not trust.
- `argWriteWords(call)` is exported from `@rethunk/shell-parse/writes`: the argument words a call writes, before redirects and resolution.

## [0.4.0] - 2026-12-17

### Changed

- **Breaking:** `rgit` and `gate` are no longer built in. Read the script with `scriptOf(text, parse, env, { tools: [rgit, gate] })` (`tools/rgit`, `tools/gate`) to read `rgit` as git and the command `gate` runs; `READ_ONLY_RGIT` moved to `tools/rgit`. A script read without them sees `rgit push` and `gate git push` as plain programs, not pushes. `Script.tools` and `Call.tool` carry the rules, and `ToolRule` lets a consumer add its own.
- The package ships compiled JavaScript and declarations (`dist`, imported as `@rethunk/shell-parse/shell`) beside the TypeScript sources, so a Node consumer installed with pnpm or npm can import it; `@rethunk/shell-parse/src/*.ts` is unchanged.

### Fixed

- Option-only `set` preserves known positional parameters for assignments and branch pruning.
- Known positional comparisons and literal case arms skip impossible branches; unknown tests and patterns remain conservative.
- `set -- $x` with known words sets the positional parameters (`set --` empties them), and a `for` over a written-out brace list (`d in /t/a{1,2}`) runs its body once per word, so `$2` and `$d` name the paths they hold.
- `"$@"` as a program word runs the call-site program when a later argument is only known at run (`t git -C $d status`); `parsesOnly(call)` says a shell was told only to parse (`bash -n FILE`), so a consumer need not treat its script as run.
- `shift [N]` drops the leading positional parameters of a function (`t(){ n=$1; shift; "$@"; }`), so `"$@"` names the call-site program.
- A `while`, `until` or non-literal `for` body stands for every pass: a variable, directory or positional parameter it changes is unknown when the next pass starts (`x=/t; while ..; do rm "$x"; x=/etc/passwd; done` no longer reads only `/t`). What an `if` branch, `case` item or `&&`/`||` operand that may not have run assigns is unknown afterwards (`y=/etc; [ -n "$q" ] && y=/t; rm "$y"`).
- A directory changed by a command that may not have run (after `&&` or `||`, in an `if`, `case` or loop body) is unknown afterwards, and `env cd`, `sudo cd` and the like change nothing: `false && cd /tmp; rm x` no longer reads `/tmp`.
- A walk read with a nested text unparsed is no longer replayed after the text parses; the kept walk now follows which nested texts parsed, and the `tools` array itself (changed in place, reassigned, or a fresh `[rgit, gate]` per read), compared against a snapshot instead of a stringified key, so a repeat walk of a long script file is cheaper.
- The README parse snippet sets `maxBuffer` (the default 1 MiB failed near 4.5 KB of command) and passes the dialect on to shfmt.
- `sudo NAME=value cmd` and `env - cmd` read `cmd` as the command, not `NAME=value` or `-`.
- git aliases are read from `git config alias.X VALUE`, `GIT_CONFIG_COUNT`/`KEY_n`/`VALUE_n` and `--config-env`; `--attr-source` and `--shallow-file` take their value.
- `parallel` skips its value options, and `find -exec`, `parallel`, `git bisect run` and `npx` hand a known variable to the command as its value.
- fish `--command=`, `-C` and `--init-command`, zsh `--emulate`, `rbash`, `su --session-command`, and the wrappers `run0`, `runuser -u`, `ssh-agent`, `sshpass`, `nix develop -c` and `flatpak-spawn` are read. The README states that programs carried by environment variables or git config are not.
- `gate` skips the values of `--skip` and `--result`, so `gate --skip lint git push` reads the push.
- `ToolRule.gitLike` takes `pushVerbs`, the verbs of a git front end that `isPush` reads as pushes (`rgit` lists `push`; `rgit land` and `rgit release` push only by their flags, so a consumer reads them itself).
- A naked declaration argument (`export $(git push)`) runs the substitution it holds.
- A hook function the shell calls itself (`command_not_found_handle`, zsh `precmd`, `TRAPEXIT`) keeps its calls though nothing names it.
- A known-empty unquoted expansion (`X=; $X git push`) is no word; a brace list spanning quoted parts (`{"git",push}`) and an unquoted glob in a program name or git verb are read as run-only.
- `eval -- git push` runs `git push`.
- `echo -e` and `printf %b` read `\0nnn` octal (`echo -e "\0147it"` is `git`), `$'..\0..'` ends at the NUL, and a shell fed from a redirect only the run knows (`sh < <(echo x)`) is `opaqueStdin`.
- A script cut at the walk's depth cap (eight chained functions ending in `eval "$1"`) is marked unparsed in `Script.nested`, not read as clean.
- `scriptOf`, `scriptOfAsync` (a `walk` field of the fourth argument) and `completeAsync` (a third argument) take the `WalkOptions` the consumer reads with, so completion parses the nested texts that walk derives (`eval git -C ~ push` with `home`, `bash -c "$CMD"` with `vars`) instead of leaving them unread.
- Array subscripts, `${v:x}` offsets, `unset` and `test -v` operands are evaluated as arithmetic, so a `$(...)` they hold runs.
- A sourced file runs with the caller's names and directory (its assignments and `cd` carry on), and `printf -v`, `${x:=d}`, `declare -n` and `read -a` forget the names they may rebind.
- A walk records at most 100,000 calls (a 68 KB harness script is 8,000 per run) (`MAX_CALLS`) and then sets `Script.nested` entry `CALLS_CUT` to `undefined`, so a script of nested loops or substitutions no longer multiplies work without bound; array elements and `$(cd .. && pwd)` chains are walked once, not twice.
- A command with non-ASCII whitespace (a no-break space) no longer shifts the byte offsets, which hid a nested `bash -c "git push"`.

## [0.3.0] - 2026-12-15

### Added

- `$PWD`, `${VAR:-d}` / `${VAR-d}` of a name the walk knows, `files="a b"; for f in $files` and `a=(x y); "${a[@]}"` resolve to their literal values; a name the walk never saw, a substitution and a glob stay opaque.
- `perf stat`, `perf record`, `prlimit`, `numactl`, `gdb --args`, `faketime` and `eatmydata` are read as wrappers: the command they carry is an ordinary call. `hyperfine`'s command strings, and its setup, prepare, conclude, cleanup and reference commands, are read as `sh -c` bodies.

### Changed

- The kept walks of script files are bounded by an estimate of bytes (16 MB) instead of 400,000 calls, a walk over that is not kept, and consecutive calls whose environment did not change share one `env` Map (read it, never write it). A 30,000-call expansion leaves 2 MB of live heap, not 70 MB.
- A script file run again from the same state (text, arguments, exported names, directory, place in the command) is walked once: a loop, a second mention and a later walk of the command replay its calls. An edited file, or a change to the files the command reads and writes, walks it again.

### Fixed

- `bash -s < file` and `bash - < file` name the file as the script they run, as `bash < file` already did, so its calls are read; the operands after `-s` or `-` stay positional parameters.
- A command substitution of `cd PATH` calls then `pwd` (as in `root=$(cd "$(dirname "$0")/.." && pwd)`) has the directory reached as its value; an unknown target, `cd -` or CDPATH keeps it computed.
- A function no word of the run names adds no calls; a call name only the run knows, eval, an unreadable sourced script or an exported function still keeps every body.
- A script file run by a shell or by path binds its `$1`.. and `"$@"` to the call's words; a sourced file or eval keeps the caller's.
- A trap handler and a mapfile or readarray callback are read in the shell that sets them, so they see its unexported names.
- `bun run` of a JS or TS file is read as code, not as a command found on PATH.
- The release workflow grants its gate the `actions: write` the CI job asks for; without it a tag's release run failed at startup.

## [0.2.0] - 2026-12-05

### Fixed

- In `[[ ]]`, only the operands of `-eq`, `-ne`, `-lt`, `-le`, `-gt`, `-ge` and `-v` are walked as code; a string comparison or `=~` reads its operands as text, so a regex variable holding a backtick no longer leaves the script unreadable.

## [0.1.0] - 2026-11-23

### Fixed

- A `local`, or a `declare` or `typeset` without `-g`, inside a function holds its value for that call only: the caller gets its own value back when the function returns, so a function's `local IFS=,` no longer keeps a later `$x` from splitting.
- An `IFS` in `opts.vars` splits an unquoted variable only where its value holds a character IFS names; the default IFS no longer turns every expansion unknown.
- `npx`, `bunx`, `npm exec` and `npm x` keep a call of their own named for the runner, as `pnpm exec` does, so a guard that reads the package from the call (`npx -y pkg@2 stop`, `npx --yes kill-port@2 4780`) sees it; the command after the runner's words is still walked.
- Appending (`>>`, `tee -a`) to a file whose body is not recorded leaves the file unread rather than unknown, so a caller reads it from disk and `bash file` walks what it finds plus the appended text.
- `scriptOfAsync` takes the same `read` files and `cwd` as `scriptOf`, so an async completion walks the script files the caller supplied.
- `>>` and `tee -a` add to the body already recorded for a file instead of replacing it, so a later `bash file` walks both bodies.
- `npm exec`, `npm x`, `npx` and `bunx` are read as running the command after their own options, as `pnpm exec` and `yarn exec` already were; `npm`'s own verbs still run nothing.
- `parallel -j4` with no command runs nothing, instead of reading its last flag as the command.
- A script file edited in place is walked again: the walk key holds the file contents, not just how many entries the maps have.
- `set +a` and `set +o allexport` turn allexport off, and `set -- -a` names positional parameters rather than turning it on.
- A shell a command runs in a child process sees the exported names and the call's own prefix assignments, not the parent's unexported variables.
- A redirect with no command (`> file`) empties the recorded file, so a later `bash file` no longer walks the body it used to hold.
- `&> FILE` and `>& FILE` record the file they write as `> FILE` does, so a later `bash FILE` is walked.
- A `$'\U...'` escape past the last code point keeps its text instead of throwing out of the walk.
- `bash -c "$CMD"` and `eval "$CMD"` run the value the variable holds, not the source word: a known variable's command is walked, and a multi-word `eval` joins the words' values.
- A compound pipeline stage (`(echo CMD) | sh`, `{ printf ...; } | bash`) feeds its written-out output to the next stage, so the shell's script is walked.
- A shell's `--rcfile FILE` / `--init-file FILE` (`--rcfile=FILE`) takes its value, so `bash --rcfile x -c CMD` runs CMD instead of reading the rc file as its script.
- An unquoted brace list or range (`{git,stash}`) and an unquoted variable that holds a blank, or any variable once IFS is set, read as a word only the run knows, since the shell expands them into several words.
- `env -S'git stash'` and `env -vS'git stash'`, with the script attached to the flag, are read as the script they run.
- An alias that ends in a blank hands the next word to alias expansion; an alias whose value only the run knows reads as a program no one can name; `hash -p PATH NAME` binds NAME as an alias does.
- git's own programs (`/usr/libexec/git-core/git-reset`, `git-stash`) read as `git reset`, `git stash`.
- Text that arithmetic, `let`, `[[ ]]`, `declare`, `printf -v`, `read` or `${x@P}` evaluates is walked for the `$(...)` it holds.
- `commandsOf` keeps its last 48 walks across scripts, keyed by command text, script file contents, alias and function snapshot and options, so a repeat guard of an unchanged 108 KB script is a lookup; an edited file is walked again.
- A script whose functions call each other in a tree no longer walks every call's body again without limit: past 10,000 expansions a body is walked once, where it is declared. A 100 KB script of such helpers took 22 s to walk.
- A command tmux starts (`new-session`, `new-window`, `split-window`, `send-keys`, and `run-shell` or `if-shell` with `-b`) is read as detached, so its calls carry `background`.
- bwrap's three-word `--overlay RWSRC WORKDIR DEST` and its single-value `--overlay-src`, `--tmp-overlay`, `--ro-overlay`, `--argv0`, `--add-seccomp-fd` and `--userns-block-fd` no longer hide the command bwrap runs.
- `cp`, `mv` and `ln` with more than two operands track each source into `DIR/<name>` of the last one.
- A shell given `-s` or a stdin path (`bash -s ARGS <<EOF`, `bash /dev/stdin`) reads its commands from stdin even when a file of that operand name is on record, so its heredoc is walked.
- `gate push` runs `push` as a program, so it is no longer read as one of gate's own verbs; `actions-allowed` is.

### Added

- A script a command writes with `tee`, `cp`, `mv`, `ln` or `base64 -d` is read as the body it will hold; a file whose content only the run knows is listed in `Script.unknown` and a copy of a file on disk in `Script.copies`.
- `taskset`, `nsenter`, `firejail`, `bwrap`, `systemd-inhibit`, `toolbox run`, `distrobox enter`, `podman unshare` and `screen` run the command after their options; `fish -c`, `tmux new-session|new-window|send-keys` and `nix-shell --run` hand their text to a shell.
- A script read by path binds `$0` and `BASH_SOURCE` (also `${BASH_SOURCE[0]}`) to its own path, so `$(dirname "$0")` resolves. A sourced file binds only `BASH_SOURCE`.
- `printf` and `echo -e` output is decoded (escapes, `%s` and `%b`) before a shell that reads it from a pipe is parsed, and `Call.opaqueStdin` marks a shell fed by any other pipe producer.
