# Repository instructions

- Work and commit on `main` by default. Only create a branch when explicitly asked.
- Never prefix branch names with `codex/`. Use a prefix such as `feat/` or `fix/`.
- When committing, check previous commit names and follow the same style and conventions.
- Use a gitmoji and plain English for PR titles.
- Bump Pulsify's major version for every major change, especially changes to the transport, wire format, or synchronization semantics. Keep Pulsify package versions and peer dependency ranges aligned, and update the lockfile and relevant protocol documentation and fixtures.

## Formatting

- Bun is the formatter, configured by `[fmt]` in `bunfig.toml`. `bun run format:check` verifies the repository (CI runs it) and `bun run format:fix` formats it. To format only the files you changed, pass them: `bun fmt <files>`.
- Never run Prettier, Biome or another formatter, `bunx prettier` included: they have no configuration here and rewrite whole files.
- `.prettierignore` is the ignore list that `bun fmt` reads. Keep it; it does not mean Prettier is in use.

## Writing

- Never use em dashes ("—") in blog articles.

## Releasing

- Packages are published to npm as unscoped `pulsify-*` names.
- To release, bump every package and publishable Rust crate to the same version, merge to `main`, then push the commit and its version tag: `git push origin main && git tag vX.Y.Z && git push origin vX.Y.Z`. The `Publish` workflow verifies that the tagged commit belongs to `main` and that the tag matches the package and Rust crate versions, then tests and deploys the Cloud API and checks its health before it deploys the website and publishes every version not yet on npm or crates.io. A push to `main` without a version tag only runs checks.
- The website can be deployed on its own, without a version bump, a tag or any package publish: run `bun run deploy:website` (build, then `wrangler deploy`). Run it from a clean checkout of the commit to ship, for example `git worktree add --detach /tmp/pulsify-deploy HEAD` then `bun install --frozen-lockfile` there, so uncommitted changes do not leak into the build.
- The website's Worker (`packages/website/worker.ts`) is the backend of the demos at `/demos`: it opens their rooms on a dedicated Pulsify Cloud project and signs their tokens. It needs the Worker secrets `DEMO_PULSIFY_URL`, `DEMO_PULSIFY_API_KEY` and `DEMO_PULSIFY_TOKEN_SECRET` (`bunx wrangler secret put … -c packages/website/wrangler.jsonc`); without them `/api/demo` answers 503. In development, `bun run dev:website` serves `/api/demo` with a project of the local service.
- Website and Cloud API releases require the `CLOUDFLARE_API_TOKEN` GitHub Actions secret, scoped to the Pulsify account and the `pulsify.cloud` zone. npm and crates.io use trusted publishing (OIDC) and need no registry tokens in GitHub secrets.
- Rust crates publish in dependency order: `pulsify-protocol`, `pulsify-sqlite`, `tauri-plugin-pulsify`, then `pulsify-rocksdb` (which depends only on `pulsify-protocol`). Every publishable crate must trust the GitHub repository `Gin-Quin/pulsify`, workflow `publish.yml`, with no environment restriction on crates.io. Crates with `publish = false` are not released.
- A new package must be published once by hand (`npm publish --access public` in its directory), then trusted with `npx npm@latest trust github <name> --repo Gin-Quin/pulsify --file publish.yml --allow-publish`, and added to the directory list in `.github/workflows/publish.yml`.
