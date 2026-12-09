# Modstler

Desktop modpack manager for Minecraft: it inventories, checks, and safely changes
the contents of existing instances. It does not launch Minecraft. Scope and
non-goals: [docs/PRODUCT.md](docs/PRODUCT.md).

Stack: Tauri 2, React + TypeScript (Vite) frontend, Rust backend.

## Setup

- Node 22+ (tests use `--experimental-strip-types`), Rust stable, and the
  [Tauri prerequisites](https://tauri.app/start/prerequisites/) for your OS.
- `npm ci`
- Copy `.env.example` to `.env`. All keys are optional for development.

## Commands

| Task | Command |
|---|---|
| Run the desktop app | `npm run tauri dev` |
| Type-check and build the frontend | `npm run build` |
| All tests | `npm test` |
| Frontend/logic tests (`tests/*.test.mjs`) | `npm run test:health` |
| Rust tests | `npm run test:rust` |
| Lint (Biome + clippy, warnings denied for Rust) | `npm run lint` |
| Format (Biome + rustfmt) | `npm run format` |
| Desktop installer | `npm run tauri build` |

## Layout

- `src/pages/` one file per route; `src/components/<area>/` page parts.
- `src/lib/` pure logic (pack health, change plans, Scout evidence), tested
  from `tests/`. `src/lib/api.ts` wraps the Tauri commands.
- `src/store/` background jobs and their scheduler (`worker-scheduler.ts`).
- `src-tauri/src/commands/` Tauri command handlers, registered in `lib.rs`.
- `src-tauri/src/services/` the real work: scanning, pack truth,
  change plans, crash analysis, community search, providers, database.
- `src-tauri/src/models/` serde types shared with the frontend
  (`rename_all = "camelCase"`, mirrored in `src/lib/types.ts`).

## Rules

- Every pack mutation goes through the change-plan path
  (`services/change_plan.rs`): plan, review, backup, apply, rescan, verify.
- Keep evidence honest: say "possible" or "unknown" when that is what the data
  supports. A pack with no findings is not "safe", and a similar crash report
  is not the cause.
- Keep changes small and in the existing style. Add a test for bug fixes.
- The app version lives in `package.json`, both root entries of
  `package-lock.json`, `src-tauri/Cargo.toml`, the `modpack-manager` entry of
  `src-tauri/Cargo.lock`, and `src-tauri/tauri.conf.json`. Keep them equal.

## Done means

`npm run build` and `npm test` pass, and the change was checked in the
running app when it affects the UI.
