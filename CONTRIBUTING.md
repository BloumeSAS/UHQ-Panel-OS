# Contributing to UHQ Panel OS

Thanks for your interest! Bug reports, ideas, documentation fixes, translations and code are all welcome.

## Before you start

- Search the [existing issues](https://github.com/BloumeSAS/UHQ-Panel-OS/issues) first.
- For a large change, open an issue to discuss it before writing code.
- Security problems: **never** in a public issue, see [SECURITY.md](SECURITY.md).
- Add-ons live in their own repositories (`BloumeSAS/UHQ-Addon-*`): open issues and pull requests there.

## Development setup

Requirements: Node.js 22+, PostgreSQL 16 (or `docker compose up -d db`).

```bash
git clone https://github.com/BloumeSAS/UHQ-Panel-OS.git
cd UHQ-Panel-OS
cd api && npm install && npx prisma generate && npm run start:dev   # API :8000 + proxy :990
cd web && npm install && npm run dev                                 # panel :5173
```

## Guidelines

- **TypeScript everywhere**, strict types, no `any` unless unavoidable.
- **Settings** are read through `SettingsService` (`api/src/config/settings.service.ts`), never `process.env` in business code.
- **Auth**: `/api/panel/*` uses JWT, `/api/v1/*` uses the API key. Admin routes use `@Roles('ADMIN')`; user routes filter by owner.
- **Secrets** are never returned in clear text.
- **i18n**: every UI string has a French **and** an English key (`web/src/lib/i18n/fr.ts` and `en.ts`). API messages live in `api/src/common/utils/fr.ts` and `en.ts`.
- **Database**: the schema is applied with `prisma db push` at boot — keep changes backward compatible.
- Keep pull requests focused; one topic per PR.

## Checks before opening a pull request

```bash
cd api && npx tsc --noEmit && npm run build
cd web && npx tsc --noEmit -p tsconfig.json && npm run build
```

## Commit messages

[Conventional Commits](https://www.conventionalcommits.org/) are used: `feat(scope): …`, `fix(scope): …`, `docs: …`, `chore: …`.

## Good first issues

New here? Look for issues labelled
[`good first issue`](https://github.com/search?q=org%3ABloumeSAS+label%3A%22good+first+issue%22+state%3Aopen&type=issues)
or [`help wanted`](https://github.com/search?q=org%3ABloumeSAS+label%3A%22help+wanted%22+state%3Aopen&type=issues)
across all BloumeSAS repositories. Comment on the issue to say you are working on it, and ask questions there.

## Dependencies

- **Dependabot** opens weekly pull requests (minor and patch versions, grouped). They are merged **only when CI is green** — CI is what checks compatibility.
- **Major versions** (NestJS, Vite, React, TypeScript…) are never bumped automatically: a major upgrade is its own pull request, tested by hand.
- Pull requests adding a dependency with a known high / critical vulnerability or a GPL / AGPL license are blocked by the *Dependency review* check.

## Releases

Releases are **automatic**: when code changed since the last version, no pull request is open, no CodeQL alert is open and CI is green, a patch version is published (tag, GitHub release, Docker image). Maintainers can still cut a release by hand.

## Security

Never report a vulnerability in a public issue: see [SECURITY.md](SECURITY.md).

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
