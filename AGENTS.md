# Instructions for agents working in this repository

Read [CONTRIBUTING.md](CONTRIBUTING.md) and the
[public repository policy](docs/public-repository-policy.md) first. These rules
repeat the parts that agents most often miss.

## Commits

- Commit with the author identity already configured in this checkout. Do not
  change `user.name` or `user.email`.
- Do not add `Co-Authored-By` or any other attribution trailer. The CLA gate
  rejects them.
- Never commit secrets, tokens, keys, `.env` files or credentials.
- This repository is public. Do not write private host names, local machine
  paths, private network addresses, personal or customer project names, or live
  usage data into code, tests, docs or commit messages. Use neutral examples
  such as `/workspace/report.md` or `https://example.com`.

## Branches

- Base work on `next`. Work on your own branch, for example `work/<short-name>`.
- Do not push to `main` or `next`, and do not merge, tag, publish or deploy.
  Those are the owner's decisions.

## Before you say the work is ready

Run, and report the results of:

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm lint
pnpm test
```

Also run `pnpm test:db` when you change the server or database, with
`TEST_DATABASE_URL` pointing at a database whose name starts with
`synauta_test`; each run creates its own database beside it and drops it
afterwards. If a check cannot run on your computer, say which one and why.

## Writing

Code, comments, documentation, commit messages and product text are in English.
Keep changes focused on the work item; note anything else you notice instead of
changing it.
