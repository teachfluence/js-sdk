# Changelog

All notable changes to `@teachfluence/cli` are documented here. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the
package follows [Semantic Versioning](https://semver.org/).

## [0.4.0]

### Added

- `teachfluence site history --org <slug> [--limit <n>] [--json]`: one line per
  deployed version, newest first, with its state, when it was created, who made
  it (a team member, "former member", "API key <name>", "MCP <client>" or
  "GitHub <sha>") and the server's summary of what changed from the version
  before it. A summary that is not ready yet reads "summary pending".
- `teachfluence site diff <a> <b> --org <slug> [--json]`: the summary, the
  added, changed and removed counts, and every file that differs from version
  `<a>` to version `<b>` with its size before and after. `<a>` and `<b>` are
  version numbers (`7` or `v7`) or version ids. A comparison the server has not
  made yet is printed as such and exits 0.

Both read `TEACHFLUENCE_SECRET_KEY`, which needs permission to view the site.

- `teachfluence site pull <version|live> --org <slug> [--folder <dir>] [--branch <name>]`:
  brings a version into a new branch of the repository, without touching the
  current branch, and records it in `teachfluence-site.json`.
- `teachfluence site sync --org <slug>` and the GitHub Actions template
  `teachfluence-sync.yml`: keep one pull request open that brings the live
  version into the repository while the repository lacks it.
- `deploy` sends the commit, the branch and the live versions that commit
  contains, so the server can tell when a deploy would remove somebody else's
  published work. `--overwrite <versions>` removes it on purpose.
- `deploy --source` stores a private zip of the files git tracks with the
  version, after a check for secrets. `site pull` brings it back.
- `teachfluence site merge <version> --org <slug>`: a new draft that holds a
  version and the live changes it lacks. Files both changed are listed until
  `--take-live` or `--take-mine` names a side.

### Changed

- `deploy` stops in a git repository with uncommitted changes or a commit that
  is not pushed. `--allow-dirty` deploys anyway and marks the version.
- `deploy` says so when the same files are already live, instead of publishing
  a second version.
- The deploy template checks out the whole history.
- `site history` labels a version that is archived but still served
  "archived", the same as the admin panel.
- `site history` shows "summary unavailable" for a version whose comparison
  fails, instead of stopping the whole command.
- `site history` and `site diff` drop control characters, C1 included, from
  every field they print: actor names, summaries, paths and routes.
- The GitHub Actions deploy template pins `@teachfluence/cli@0.4.0` and pins
  `actions/checkout` and `actions/setup-node` to commit SHAs.
