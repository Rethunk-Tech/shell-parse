<h1 align="center">shell-parse</h1>

<div align="center">

[![npm](https://img.shields.io/npm/v/@rethunk/shell-parse)](https://www.npmjs.com/package/@rethunk/shell-parse)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

</div>

---

Reads a Bash command as the calls a shell would run: each call's program, arguments and redirects,
seen through `sudo`, `env`, `bash -c`, substitutions, functions and git aliases.

## Quick start

```bash
pnpm add @rethunk/shell-parse
```

It needs [shfmt and Node or Bun](HUMANS.md#requirements). A worked example and the limits of what is read: [HUMANS.md](HUMANS.md).

## Features

- Calls, arguments and redirects, seen through wrappers such as `sudo`, `env` and `bash -c`.
- Opt-in rules for `rgit` and `gate`.
- The paths a command writes (`@rethunk/shell-parse/writes`).
- Script files, sourced files and make, npm and just recipes, read through a reader you supply.

## Documentation

| Doc                                | Audience                         |
| ---------------------------------- | -------------------------------- |
| [HUMANS.md](HUMANS.md)             | Installing and using the package |
| [AGENTS.md](AGENTS.md)             | Internals and invariants         |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Commits, gate and exports        |
| [CHANGELOG.md](CHANGELOG.md)       | Release notes                    |

## License

[MIT](LICENSE) © Rethunk.Tech, LLC
