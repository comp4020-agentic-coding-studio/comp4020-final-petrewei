# Plan: Split `src/app.ts`

Status: done, 15 December 2026, in six commits; revised after a review in a fresh context and approved by Peter before any code. `src/app.ts` went from 1,991 lines to 722. A refactor only (CLAUDE.md §12): no behaviour, route, saved file, log line or message changes, so no ADR.

## 1 Why

`src/app.ts` is 1,991 lines. Almost all of it is one `createApp` closure (lines 65 to 1990): identity, the activity log, careers and the hall of fame, today's rates, the round `Market` class (lines 569 to 1291, 720 lines), Live and the tutorial's wiring, static pages, the debug console and the HTTP router (`handle`, 265 lines). Each part reaches the others through the closure, so a change to one means reading all of it.

## 2 Coupling the First Draft Missed

The review read the code against the first draft and found, among others:

- **Identity and careers are one tangle, not a one-way dependency.** `heldDraws`, `onRecord`, `named` and `taken` (167–235) read `career`; `rename` writes `career[k].name` and `.draw` and calls `saveCareer` and `rank` (260–265); `record` and `hallRows` use `keepFace`, `nameOf`, `drawOf` and `faceAt` (485, 515–516); and `saveCareer` resets identity's cache, `held = null` (413). They move together.
- **The activity log names people.** `log` uses `bot`, `short` and `nameOf` (355–357) and identity calls `log`, so `log` takes a namer function rather than identity itself.
- **Shared mutable state:** `stopped` (read by `repeat`, `defer` and `refreshToday`), `saving` (read by `stop()`), `disposeMarket`, `held` (written from two places), and `career`, `chosen` and `faces`, objects mutated in place that must never be reassigned (debug's `reset-fame` deletes from `career`, 1566–1569). `today` and `failed` stay private to the rates code, which `Market` reaches only through `todayRate`.
- **Timers and creation order are behaviour.** Every timer goes through `createApp`'s `repeat` and `defer`, so `stop()` and the startup-failure path (1984–1989) release it; a module calling `clock.every` itself would leak. Timers due together run in the order they were registered (the 5 s career save, 411, and the 5 s heartbeat, 1938), and creation side effects keep their order: `mkdirSync` (121) before any store opens, `trimActivity()` (333) before `recent` (335), then `HALL_MARK`, `AUD_MARK` and the points backfill (380–398), the bot careers' removal (474) and `rank()` (482).
- **One `requests` store per app.** The `AsyncLocalStorage` that tags log lines with a request ID is shared by `log`, the server's `requests.run` (1929) and `handle`'s re-entry (1775–1778).
- **`log` stamps lines with `new Date()`, not the clock** (357). It stays so: a "fix" here would change the activity log.
- **`src/pages.ts` already exists**, and the local `type News` (564) shadows the `News` imported from `./news.ts`.
- **What `Market` reaches beyond the first draft's list:** `clock`, `headCounts` (defined after the class), `sseData`, `career`, `record`, `award`, `hallRows`, `hallFor`, `youOn`, `RECENT`, `START` and fifteen constants. `award(m: Market, …)` (524) and `Debrief`'s `Market["whatIf"]` (566) need `import type` to avoid a cycle.

## 3 Steps

One move per commit, in this order, each moving code verbatim and adding only the wiring in `createApp`. Nothing is renamed: constants are destructured where they were used, so `Market`'s 720 lines read `TICK_MS` as before.

1. **`src/config.ts`**: the constants read from `env` and options, from `configFrom(env, options)`, destructured in `createApp`. `CONTROLS` and `FIRST_YEAR` (537–552) go here too.
2. **`src/rates.ts`**: `refreshToday` and `todayRate`, given `clock`, `fetch`, `history`, a `stopped()` getter and a `log` callback.
3. **`src/static.ts`**: the static pages, their headers, the content policy and `send` (1491–1558, 1619–1675). Not `pages.ts`, which exists.
4. **`src/activity.ts`**: the activity file's reading, trimming and writing, and `log`, given the file, the shared `requests` store and a namer `(who) => { short, name }`.
5. **`src/people.ts`**: identity and careers together: draws, names, faces, `key`, `short`, `nameOf`, `named`, `rename`, `reface`, `suggestion`, `held`, the career store and its migrations, `saveCareer`, `writeCareer`, `fame`, `rank`, `hallRows`, `hallFor`, `youOn`, `record` and `award`. What it needs from the rounds (`listeners` for `taken`) comes as a function. Its timers go through the `repeat` and `defer` it is given, in the order they were registered before.
6. **`src/rounds.ts`**: the `Market` class and its types, given one `RoundContext` of the config, `clock`, people, activity, rates, `history`, `minutes`, `rnd`, `listeners`, `sseData` and a `headCounts()` getter.

The debug console stays in `src/app.ts`: it is small and reaches everything. So do the router, Live's and the tutorial's wiring, and the server's start and stop. Expected end: `src/app.ts` about 650 to 750 lines.

## 4 How Each Step Is Checked

- **Baseline, before step 1:** `pnpm typecheck`; `pnpm check` against a freshly started throwaway server; the full browser suite, saving the list of test names and results, not only the counts (last: 141 passed, 15 skipped).
- **After each step:**
  - restart the throwaway server, so `spec/` tests the new code and not the last step's;
  - `pnpm typecheck` and `pnpm check` (583 tests), with no test changed except an import path;
  - the full browser suite in the background, its test names and results the same as the baseline's;
  - `git diff --color-moved=zebra --color-moved-ws=ignore-all-space`, to see that the move is verbatim and only the wiring is new;
  - `grep` that `clock.every` and `clock.defer` appear only in `repeat` and `defer`.
- **Migrations, once after step 5:** start the app on a copy of a data directory with old-format files, as the migration tests do, and compare the saved files with those the unmoved code writes from the same copy.
- **After pushing:** CI green, then `APP_URL=https://petrewei-market.fly.dev pnpm check` against the deploy, and a look at the deployed app's logs for the same line format.
- **`docs/architecture.md`** names the new modules in the last step.

## 5 Out of Scope

Splitting `public/app.js` (a separate plan), moving the debug console or the router, renaming anything, changing the clock `log` uses, and any fix found on the way, which is noted and done in its own commit.

## 6 What the Build Found

- **A name can resolve silently to a browser global.** The project's types include the DOM's, so `history`, left out of `Market`'s context by mistake, typechecked as `window.history`. A check of every `createApp` name `src/rounds.ts` uses against its context caught it and `short`, where the typecheck caught only `short`.
- **Step 5 changed one start-up order:** the activity file is trimmed before the names and faces files are read, since the log now comes first and reaches people's namers through wrappers. They are separate files with no timer between them, and the hourly trim stays registered before the career save. Old-format data folders, started on the step 4 code and on this, left identical files.
- **Imports used only in a comment, or only as a spread, fool a word count.** Each step's unused imports were checked with comments stripped and then by the typecheck; `hall`, unused since step 5, went in step 6, with `Pair`, which was unused before the split.
