# Public repository boundary

This repository is public. Review source, documentation, tests, commit messages, PR bodies, CI output and image build contexts as publishable material.

| Include | Keep local or in a private secret/state system |
| --- | --- |
| Source, tests using synthetic inputs, license, lockfile | API keys, login sessions, bearer tokens, keychains, `.npmrc` credentials |
| Reviewed migrations and schema metadata | Live database rows, dumps, backups and storage volumes |
| ADRs, generalized product specification, public protocol docs | Original private planning notes, chat exports and tool traces |
| Generic Compose and configuration templates | Personal hostnames, home paths, network addresses and deployment topology |
| Redacted verification results and reproducible commands | Account screenshots, private repositories and real participant conversations |

The public specification preserves requirements while generalizing personal examples and deployment details. Do not copy the original planning document or account screenshots into the repository. Use fictional names, synthetic messages and non-functional example credentials in fixtures. `.env.example` contains only non-secret settings.

`pnpm lint` checks tracked and new non-ignored files for prohibited paths, common token patterns and personal home paths. It reports filenames and rule names rather than secret values. These heuristics are not a complete secret scanner: review the staged diff and scan history before publication. `.gitignore` cannot protect a file that was already tracked or force-added.

The Docker build context is an allow-list of server/contracts source, migrations and package metadata. Local secrets, source history, SDK experiments, logs, images and documentation do not enter the build context. Runtime package file lists admit only compiled code and migrations. CI runs without provider credentials and must never upload raw environment dumps or local secret files as artifacts.

Application credentials are read from ignored files in `.local/secrets/`, created with mode `0600` inside a private directory. They are not embedded in Compose or images. The local setup helper preserves existing files. Database state lives in a Docker volume, outside the repository. Exporting a room does not make it public or authorize committing it.
