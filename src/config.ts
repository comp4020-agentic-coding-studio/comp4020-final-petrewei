import { join } from "node:path";
import { RULES } from "./fx.ts";
import { EVENTS } from "./market.ts";

// The server's settings: the data files, from the options or the environment, and the clock's and the rounds' numbers,
// some of which the environment may set for checks (TICK_MS, COUNTDOWN_TICKS and the rest). createApp destructures them,
// so the code that uses each reads it by the same name as before.
export function configFrom(env: NodeJS.ProcessEnv, dataDir?: string) {
  const PORT = Number(env.PORT ?? 8080);
  const DATA_DIR = dataDir ?? env.DATA_DIR ?? "/data";
  const ROOT = join(import.meta.dirname, "..");
  const CAREER_FILE = join(DATA_DIR, "career.json");
  const NAMES_FILE = join(DATA_DIR, "names.json");
  const FACES_FILE = join(DATA_DIR, "faces.json");
  const ACTIVITY = join(DATA_DIR, "activity.log");
  // Half a second a tick: five days of 96 ticks is 481 ticks, four minutes at 1×, two at 2× (ADR 0085).
  const TICK_MS = Number(env.TICK_MS ?? 500);
  // The feed's line as a round opens, by where its prices come from; a bridged rewind says its moves are simulated.
  const OPENING = { simulation: "random-round", minutes: "rewind-round", bridged: "rewind-bridged-round" } as const;
  // A pop lasts about four seconds on the wire; a busy room keeps 40.
  const POP_TICKS = 8;
  const POPS_MAX = 40;
  // The broker's numbers a page is told with every state, and which never change while it runs.
  const DESK = { ...RULES, ticksPerMinute: Math.round(60_000 / TICK_MS) };
  // Rewind's plots by number and pair, for its lobby's choice; the number is all that names one.
  const REWIND_PLOTS = EVENTS.map((e, i) => ({ n: i + 1, pair: e.pair }));
  // The least time between one person's choices of round in the lobby.
  const CHOOSE_MS = Number(env.CHOOSE_MS ?? 250);
  // The chart marks a trader's fills, as many as the window can show before they crowd it.
  const MARKS_MAX = 120;
  // Which fills get a face on the chart: a trader's own decisions and the broker's cut, not a margin call.
  const MARKED = new Set(["open", "add", "close", "stop", "take", "stopout", "zerocut"]);
  // The bell shows for twenty seconds; anyone on the tab may close it or
  // hold it thirty more, up to five minutes in all (ADR 0022).
  const BREAK_TICKS = 40;
  const HOLD_TICKS = Math.round(30_000 / TICK_MS);
  const BREAK_MAX = Math.round(300_000 / TICK_MS);
  // After Start, five seconds for others on the tab to join, and to place
  // an order at the opening price, before the price moves.
  const COUNTDOWN_TICKS = Number(env.COUNTDOWN_TICKS ?? 10);
  // A pause halts the price and the orders for everyone; anyone on the tab
  // may pause or resume, and a pause ends by itself after a minute so
  // nobody can hold a room (ADR 0024). An ironman round cannot pause.
  const PAUSE_TICKS = Number(env.PAUSE_TICKS ?? Math.round(60_000 / TICK_MS));
  // A bet this big, 300× on the ladder and up, is the room's business: a red feed line and a bubble.
  const WILD = 200;
  // The first year of the ECB's rates, so the first a rewind can be from.
  const FIRST_YEAR = 1999;
  return { PORT, DATA_DIR, ROOT, CAREER_FILE, NAMES_FILE, FACES_FILE, ACTIVITY, TICK_MS, OPENING, POP_TICKS, POPS_MAX, DESK, REWIND_PLOTS, CHOOSE_MS, MARKS_MAX, MARKED, BREAK_TICKS, HOLD_TICKS, BREAK_MAX, COUNTDOWN_TICKS, PAUSE_TICKS, WILD, FIRST_YEAR };
}
