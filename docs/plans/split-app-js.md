# Plan: Split `public/app.js`

Status: done, 17 December 2026, in three commits; revised after a review in a fresh context and approved by Peter before any code. `public/app.js` went from 1,957 lines to 1,508. A refactor only (CLAUDE.md §12): nothing a player sees, posts or is sent changes, so no ADR.

## 1 Why

`public/app.js` is 1,957 lines and 103 KB, the page's largest file. Four parts already left it as factories (`transport.js`, `chart.js`, `tutorial-ui.js`, `account.js`), each given what it reads of the page through getters. The rest shares about forty top-level `let`s, so a change to one part means reading all of it. This pass moves the three parts that touch the rest least, about 440 lines, leaving `app.js` near 1,520.

## 2 What the Review Changed

- **Verbatim code cannot pass strict typechecking.** A strict check of the four first-draft sections found 39 to 86 errors in each (possibly-null elements, `.value` on `HTMLElement`, untyped parameters). The new files stay out of `tsconfig.browser.json`; strict typing is a later pass of its own.
- **Effects writes two outer `let`s:** `popped`, which `watch()` also resets (line 1827), and `lastPrice`, which only effects uses. Both move into the module, and `watch()` calls a reset it returns. `fresh` is not a dependency: line 1184 declares a local of that name.
- **The names box does not own `me` or `myFace`:** `render` writes both (1499–1500) and the share card reads `me`. It is left for later, as is the hall chart, whose `famePick` `render` writes (1710).
- **The settings range held other code:** the ironman switch (547–550) and the warning's close button (747) stay in `app.js`, which drops `act` and `closeAsked` from its needs. `fill` was a false match on a string.
- **The unit harness cannot prove wiring.** `test/app.test.ts` evaluates every module as a classic script in one global scope, so a name a module forgot to receive resolves to `app.js`'s own top-level binding and the unit tests stay green while a browser would throw. A new file's top-level `const` would also collide with `app.js`'s (`$`, `TONES`), failing the harness outright.
- **No preload:** each new module is fetched after `app.js` parses, as the four before it are.

## 3 Steps

One module per commit, each moving code verbatim. Each factory is its file's only top-level binding, with its helpers (`$`, `TONES`, `FALLS`) inside it, and is called where its code stood, so listeners and timers are added in the same order. Imports stay on one line, which the harness strips.

1. **`public/effects.js`**: bubbles, bursts and headlines (1137–1265), called at 1137. Given `cash`, `sound`, `lang` (never reassigned, so passed by value); owns `popped` and `lastPrice`; returns `announce`, `burst`, `effects`, `headlineText`, `pick`, `said` (a `const` array changed in place, so sharing it is safe) and `forgetPops`.
2. **`public/share.js`**: the bell's reveal and share card (1861–1957), called beside the other factories (1133–1135), before `render` can need `reveal`. Given `getState`, `getMe`, `lang`, `t`, `pts`; returns `reveal`.
3. **`public/settings.js`**: theme, settings, sound and music (516–546, 552–746), called at 516 so `showPrefs()` still runs before `translate()`, `label()` and `watch()`, and the capture-phase `pointerdown` listener keeps its place. Given `t`, `getState`, `getLadder`, `choice`, `mark`, `ticket`, `render` and `draw` as `(s) => draw(s)`, since `draw` is a `const` declared later (1135); returns `prefs`, `savePrefs`, `sound`, `fear` and `label`. Step 1 is then given `sound` from here.

## 4 The Edits a Move May Make

Beyond moving lines unchanged and the wiring that calls each factory, only these, listed in each commit:

- a bare read of a reassigned outer `let` becomes its getter: `state` (settings 540, 545, 601, 608, 613, 620; share 1944 and its other reads), `ladder` (613) and `me` (share 1890);
- `watch()`'s `popped = null` (1827) becomes `forgetPops()`;
- each new file joins `SCRIPTS` in `src/static.ts` and the module list in `test/app.test.ts`, before `app.js` is evaluated, the only test change.

## 5 How Each Step Is Checked

- **Baseline, before step 1:** `pnpm typecheck`; `pnpm check` against a fresh throwaway server; the full browser suite, saving each test's name and result.
- **After each step:**
  - restart the throwaway server; `pnpm typecheck` and `pnpm check`, with no assertion changed;
  - the full browser suite, its names and results the same as the baseline's: this, not the unit suite, is the evidence that the wiring is whole;
  - a check that every removed line reappears verbatim, apart from the edits in §4;
  - a non-strict `checkJs` pass over the new file that fails on any "Cannot find name" or "used before its declaration", and a hand scan for names the browser declares globally (`name`, `status`, `history`, `top`, `open`, `close`, `event`, `length`, `origin`, `parent`, `self`), which would hide a missing one.
- **Step 1 especially:** the speech-bubble test after switching markets (`test/app.test.ts:194`) depends on the `popped` reset, and the harness would hide a broken one, so a browser check switches markets and sees a new bubble.
- **After the last step:** the page at 1920×1080 and 390×844 on the throwaway server with the console open: the theme toggle, a setting saved and restored on reload, music on and off, and a round's bubbles and bell. Then CI green and `APP_URL=https://petrewei-market.fly.dev pnpm check` after the deploy.

## 6 Out of Scope

The names box, the hall chart, the ticket, Live's board, `render` and the lobby, which read and write the page's state in both directions; strict typing of the new files and of `app.js`; renaming; and any fix found on the way, which gets its own commit.

## 7 What the Build Found

- **The first name check was dead.** Its throwaway tsconfig used `baseUrl`, which TypeScript 6 rejects, so `tsc` stopped on the config and checked nothing, and the check passed a file with `cash` taken away. It now fails on any error outside the moved file's own type complaints, and was shown to catch that missing parameter before it was trusted.
- **Each one-off browser check was first run against a deliberate break:** `forgetPops()` removed (no bubble in the fresh round, pop 20 against Random's 69), `getMe` not passed ("getMe is not a function", no download) and `draw` not passed ("draw is not a function"), so a pass meant the wiring was whole.
- **A getter substitution must skip comments:** "the leverage ladder" in a comment matched `ladder`, which a count check caught before the move was written.
