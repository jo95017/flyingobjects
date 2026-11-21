# Git-bug workflow

This project tracks bugs and maintenance work in [git-bug][git-bug], which keeps
its data *in git itself*: one ref per bug under `refs/bugs/…` and one per
identity under `refs/identities/…`. There is no server and no database file —
`git-bug push` and `git-bug pull` move issue data like any other ref.

[git-bug]: https://github.com/MichaelMure/git-bug

## Issue lifecycle

- `open` — captured work that has not started.
- `in progress` — being worked on. git-bug has no native in-progress state, so
  record it in a comment.
- `blocked` — cannot continue. Record the blocker and the condition for
  resuming in a comment.
- `closed` — finished, closed explicitly with `git-bug bug status close ID`.

Every issue carries a concise title, the symptom or request, the context or
reproduction, and the expected result, plus links to the commits and files that
bear on it. A commit message may reference an issue; a commit never closes one
by itself.

## Commands

```sh
git-bug bug new --title "..." --message "..." --non-interactive
git-bug bug comment new ID --message "..." --non-interactive
git-bug bug                        # list issues
git-bug bug "search terms"         # full-text search
git-bug bug -s open                # filter by status
git-bug bug show ID
git-bug bug status close ID
git-bug push origin
git-bug pull origin
```

Four things about this CLI that cost time to rediscover:

- `git-bug version` is a subcommand. `git-bug --version` fails.
- `bug new` and `bug comment new` open an editor unless `--non-interactive` is
  passed *with* `--message`; without it a subprocess with no terminal hangs.
- `git-bug bug ls` is not a listing. The group takes a free-form query, so this
  searches for the word "ls" and prints nothing. List with `git-bug bug`.
- The commands that write live one level below the summary that
  `git-bug bug --help` prints. Check `git-bug bug comment --help` rather than
  concluding from the parent listing that a command does not exist.

## Identities and clones

git-bug attributes every issue to an identity, and a repository has none until
one is created:

```sh
git-bug user new --name NAME --email EMAIL --non-interactive
git-bug user --format json          # inspect identities; [] when there are none
```

A fresh clone must create or adopt an identity before `git-bug pull` can merge
issue data. A clone that inherits someone else's identity should correct it
before creating issues.

## Where what lives

- **git-bug** — bugs and maintenance issues for this project.
- **`docs/adr/`** — architecture decision records: why the project is like this.
- **`docs/fdr/`** — feature decision records: what each feature does.
- **`CHANGELOG.md`** — timestamped record of changes.
- **encyclo** — reusable lessons that would help in a *different* project.

This file is seeded by `prepdir` when a project has none. It is the project's
own from then on: `prepdir` never overwrites it.
