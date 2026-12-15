import { tradeAction } from "./actions.ts";
import type { TutorialState } from "../public/protocol.js";
// Losscut!'s server: two shared markets, Rewind and Random, each traded
// live by everyone on that tab, plus seven house bots in each. The server
// owns the price, fills every order at the price when it arrives, and
// enforces margin calls and stop-outs; pages only show what it sends (ADR
// 0010). A round is about two minutes: Rewind plays real days with the
// date hidden, Random simulates a random market from today's rate. The hall of fame,
// across both, is kept on the volume.
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { MIN_ROUNDS } from "./score.ts";
import { LEVERAGES, quote, START } from "./fx.ts";
import { pipOf } from "../public/ticket.js";
import { LANGS as LANG_LIST, T, news } from "../public/i18n.js";
import { drawn, GIVEN } from "../public/names.js";
import { LANGS, prefix } from "./pages.ts";
import { EVENTS, SWAN_DAY, History, Minutes, isPair, random, simulation } from "./market.ts";
import { LESSONS, type Move, Tutorial } from "./tutorial.ts";
import { Live } from "./live.ts";

import { systemClock, type Clock, type Timer } from "./clock.ts";
import { Feed } from "./feed.ts";
import type { News } from "./news.ts";
import { jsonStorage, type Storage } from "./storage.ts";
import { Mcp } from "./mcp.ts";
import { configFrom } from "./config.ts";
import { createRates } from "./rates.ts";
import { createStatic } from "./static.ts";
import { createActivity } from "./activity.ts";
import { createPeople, type Draw } from "./people.ts";
import { createRounds, MODES, type Listener, type Market, type Mode } from "./rounds.ts";

async function readJson(req: IncomingMessage, limit: number, empty: string): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw new Error("too large");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || empty);
}

function sseData(view: unknown): string {
  return `data: ${JSON.stringify(view)}\n\n`;
}

export type AppOptions = {
  dataDir?: string;
  storage?: Storage;
  clock?: Clock;
  quotes?: Feed;
  news?: News;
  fetch?: typeof globalThis.fetch;
  env?: NodeJS.ProcessEnv;
};

// Each instance owns its mutable state and resources. Importing this module starts nothing.
export function createApp(options: AppOptions = {}) {
  const clock = options.clock ?? systemClock;
  const env = { ...process.env, ...options.env };
  const storage = options.storage ?? jsonStorage;
  const fetchRates = options.fetch ?? globalThis.fetch;
  const timers = new Set<Timer>();
  let stopped = false;
  const repeat = (callback: () => void, ms: number): Timer => {
    const timer = clock.every(() => { if (!stopped) callback(); }, ms);
    timers.add(timer);
    return timer;
  };
  const defer = (callback: () => void): void => {
    const timer = clock.defer(() => { timers.delete(timer); if (!stopped) callback(); });
    timers.add(timer);
  };
  let disposeMarket = () => {};
  try {
    const { PORT, DATA_DIR, ROOT, CAREER_FILE, NAMES_FILE, FACES_FILE, ACTIVITY, TICK_MS, OPENING, POP_TICKS, POPS_MAX, DESK, REWIND_PLOTS, CHOOSE_MS, MARKS_MAX, MARKED, BREAK_TICKS, HOLD_TICKS, BREAK_MAX, COUNTDOWN_TICKS, PAUSE_TICKS, WILD, FIRST_YEAR } = configFrom(env, options.dataDir);
    mkdirSync(DATA_DIR, { recursive: true });

    const read = (file: string): string => readFileSync(join(ROOT, file), "utf8");
    const history = new History(read("data/ecb.csv"));
    const minutes = new Minutes(read("data/minutes.csv"));
    // Every story's clues, one a day before its break, checked once here: a story whose clues the table lacks stops the
    // server from starting, which a deploy shows, rather than throwing in the tick that would take every room down.
    for (const e of EVENTS) for (const lang of LANG_LIST) {
      if ((T[lang].clues[e.date]?.length ?? 0) < SWAN_DAY - 1) throw new Error(`${e.id}: ${lang} needs ${SWAN_DAY - 1} clues for ${e.date}`);
    }

    const listeners = new Set<Listener>();
    const { log, recent, requests } = createActivity({ ACTIVITY, repeat, bot: (who) => bot(who), short: (who) => short(who), nameOf: (who) => nameOf(who) });
    const { bot, drawOf, nameOf, faceAt, faceOf, short, key, chosen, named, rename, reface, suggestion, RECENT, career, writeCareer, isSaving, rank, hallRows, hallFor, youOn, record, award } =
      createPeople({ storage, DATA_DIR, FACES_FILE, NAMES_FILE, CAREER_FILE, repeat, defer, log, listeners });

    const seed = clock.now() % 2 ** 31;
    const rnd = random(seed);
    const { refreshToday, todayRate } = createRates({ clock, fetchRates, history, isStopped: () => stopped, log });



    // A round's controls (ADRs 0022, 0024, 0030), by the kind a page sends:
    // each asks the market, which checks the phase and who may.
    const CONTROLS: Record<string, (m: Market, who: string, input: Record<string, unknown>) => string | null> = {
      cancel: (m, who) => m.cancel(who),
      finish: (m, who) => m.finish(who),
      pause: (m, who) => m.pause(who, true),
      resume: (m, who) => m.pause(who, false),
      fast: (m, who) => m.setSpeed(who, true),
      normal: (m, who) => m.setSpeed(who, false),
      hold: (m, who) => m.bell(who, true),
      dismiss: (m, who) => m.bell(who, false),
      guess: (m, who, input) => m.guess(who, input.year as number),
      choose: (m, who, input) => m.choose(who, input.what),
      challenge: (m, who, input) => m.challenge(who, input.code),
      accept: (m, who, input) => m.accept(who, input.code),
    };

    const { Market } = createRounds({ BREAK_MAX, BREAK_TICKS, CHOOSE_MS, COUNTDOWN_TICKS, DESK, HOLD_TICKS, MARKED, MARKS_MAX, OPENING, PAUSE_TICKS, POPS_MAX, POP_TICKS, REWIND_PLOTS, TICK_MS, WILD, RECENT, award, bot, career, drawOf, faceOf, hallFor, hallRows, key, short, nameOf, record, writeCareer, youOn, refreshToday, todayRate, log, clock, history, minutes, rnd, listeners, headCounts: () => headCounts(), sseData });


    const markets = Object.fromEntries(MODES.map((m) => [m, new Market(m)])) as Record<Mode, Market>;
    // Live (ADR 0087): one market on real prices that never closes, its accounts kept on the volume.
    // How many people have a tab open, by tab, however many pages each has; one count for every view.
    const peopleOn = (mode: Listener["mode"]): number => new Set([...listeners].filter((l) => l.mode === mode).map((l) => l.who)).size;
    const headCounts = (): Record<string, number> => ({ ...Object.fromEntries(MODES.map((m) => [m, peopleOn(m)])), live: peopleOn("live") });
    // A person's name and draw from their career key alone, for Live's board after a restart: what they chose, or the
    // draw their cookie's hash gives, whose second byte is the key's third and fourth hex characters.
    const nameAt = (k: string): { name: string; draw: Draw | null } => {
      // a house trader goes by its own name, as in the rounds
      if (bot(k)) return { name: nameOf(k), draw: null };
      const c = chosen[k];
      if (typeof c === "string") return { name: c, draw: null };
      const draw = c ?? Number.parseInt(k.slice(2, 4), 16) % GIVEN.length;
      return { name: drawn("en", draw), draw };
    };
    const liveMarket = new Live(DATA_DIR, { named, key, short, name: nameOf, draw: drawOf, face: faceOf, faceAt, nameAt }, {
      clock, storage, quotes: options.quotes ?? new Feed(undefined, clock.now, env.LIVE_FEED), news: options.news, pollMs: Number(env.LIVE_POLL_MS ?? 5000),
      // an agent playing through MCP has no page open, but Live must keep its prices moving for it
      watching: () => peopleOn("live") + mcp.active(),
      onChange: () => sendLive(),
      log: (who, ev, fields) => log(who, ev, fields),
    });
    disposeMarket = () => liveMarket.dispose();
    // AI agents play Live through MCP at /mcp: each session one new player, named "Agent" and a short code by the same
    // rules as a person's name, trading through Live's own actions (src/mcp.ts)
    const mcp: Mcp = new Mcp({
      join: (who) => {
        liveMarket.agents.add(key(who));
        const named = rename(who, `Agent ${short(who)}`);
        return "error" in named ? `Agent ${short(who)}` : named.name;
      },
      // an agent's look or action wakes Live's price polling, which a page starts on opening the tab
      view: (who) => (liveMarket.wake(), liveMarket.view(who, headCounts()) as unknown as Record<string, unknown>),
      act: (who, input) => {
        liveMarket.wake();
        const refused = liveMarket.act(who, input);
        log(who, refused ? "refused" : "agent", { mode: "live", action: input.kind, ...(refused ? { why: refused } : {}) });
        if (!refused) sendLive();
        return refused;
      },
      isPair,
      now: () => clock.now(),
    });
    function sendLive(except?: Listener): void {
      const here = headCounts();
      for (const l of listeners) if (l.mode === "live" && l !== except) l.res.write(sseData(liveFor(l, here)));
    }
    // A Live page's message (ADR 0101): whole the first time and after a pair switch or a moved window, otherwise the
    // prices from the first that moved, without the fixed fields it already has. The page's transport fills them in.
    const LIVE_FIXED = ["feed", "pairs", "currencies", "desk"] as const;
    function liveFor(l: Listener, here = headCounts()): Record<string, unknown> {
      const whole = liveMarket.view(l.who, here) as unknown as Record<string, unknown> & { pair: string; prices: number[] };
      const sent = l.live;
      const fixed = Object.fromEntries(LIVE_FIXED.map((k) => [k, JSON.stringify(whole[k])]));
      l.live = { pair: whole.pair, prices: whole.prices, fixed };
      if (!sent || sent.pair !== whole.pair) return whole;
      let from = 0;
      while (from < sent.prices.length && from < whole.prices.length && sent.prices[from] === whole.prices[from]) from++;
      if (from === 0) return whole;
      const update: Record<string, unknown> = { ...whole, from, prices: whole.prices.slice(from) };
      for (const k of LIVE_FIXED) if (fixed[k] === sent.fixed[k]) delete update[k];
      return update;
    }
    // The tabs' old ids still lead to them (ADR 0091): replay and simulation, the ids before the tabs were renamed
    // Rewind and Random, history and situation before that, and marathon, Live's id before it was renamed.
    const OLD: Record<string, Mode | "live"> = { replay: "rewind", history: "rewind", simulation: "random", scenario: "random", marathon: "live" };
    // Any mode a page or link asks for, old or new, as the id the server uses now; anything unknown is Rewind.
    const tabOf = (value: unknown): Mode | "live" | "tutorial" => {
      if (value === "live" || value === "tutorial") return value;
      if (typeof value === "string" && Object.hasOwn(OLD, value)) return OLD[value];
      return MODES.includes(value as Mode) ? (value as Mode) : "rewind";
    };
    // the round market a mode names, Rewind when it names Live or the tutorial, which have none
    const modeOf = (value: unknown): Mode => { const tab = tabOf(value); return tab === "live" || tab === "tutorial" ? "rewind" : tab; };

    // The Tutorial tab: each visitor's own private market (src/tutorial.ts),
    // kept in memory, seen by nobody else and never in the hall of fame. One
    // left untouched for an hour is dropped, so the map can't grow forever.
    const tutorials = new Map<string, { t: Tutorial; used: number }>();
    function tutorialOf(who: string): Tutorial {
      let entry = tutorials.get(who);
      if (!entry) {
        entry = { t: new Tutorial(), used: 0 };
        tutorials.set(who, entry);
      }
      entry.used = clock.now();
      return entry.t;
    }
    repeat(() => {
      for (const [who, e] of tutorials) if (clock.now() - e.used > 3_600_000) tutorials.delete(who);
    }, 600_000).unref();

    function tutorialView(who: string) {
      const t = tutorialOf(who);
      const a = t.desk.account("me");
      const l = t.lesson();
      const state = {
        mode: "tutorial" as const,
        phase: t.moving() ? "moving" as const : "waiting" as const,
        round: t.runs,
        pair: "USD/JPY",
        pip: pipOf("USD/JPY"),
        simulated: true,
        from: 0,
        prices: t.prices,
        // The chart fits whatever has played so far, a candle every 4 ticks and a grid line every five candles; the
        // tutorial has no days, so its "day" is only that grid.
        total: Math.max(40, t.prices.length - 1),
        tick: t.prices.length - 1,
        steps: 4,
        dayTicks: 20,
        start: START,
        transport: t.transport,
        clock: { key: "clockTutorial" as const },
        // a beginner's chart: plain, and its grid lines every five candles carry no day
        chart: { studies: false, days: "none" as const },
        lesson: { id: l.id, moves: t.moves, next: l.allow({ kind: "next" }, t) === null, n: Math.min(t.index, LESSONS.length - 1) + 1, of: LESSONS.length, all: LESSONS.map((x) => ({ id: x.id, title: x.title })), title: l.title, text: l.text, task: l.task, plan: l.plan, finished: t.finished() },
        // credit while the price stands still for the player's move; a finished tutorial lends no more, its last lesson
        // leaving the player bankrupt, the credit's teaching done
        you: { ...youOn(t.desk, who, "me"), lending: !t.moving() && !t.finished() },
        traders: [],
        feed: t.feed,
        pops: [],
        result: null,
        // the same hall as a market's, so the page draws it the same way (ADR 0085)
        career: hallFor(key(who)),
        leverages: LEVERAGES,
        desk: DESK,
        minRounds: MIN_ROUNDS,
        ...quote(t.price()),
        here: headCounts(),
      };
      return state satisfies TutorialState;
    }
    function sendTutorial(who: string, except?: Listener): void {
      const watching = [...listeners].filter((l) => l !== except && l.mode === "tutorial" && l.who === who);
      // Building a view marks it as used, so an internal tick must not keep an abandoned tutorial alive.
      if (!watching.length) return;
      const text = sseData(tutorialView(who));
      for (const l of watching) l.res.write(text);
    }

    // Lobby prices stand still, but presence and the right to end a round can
    // change at any time. Tell idle pages on every tab as well as trading ones.
    // What a request needs of a tab, whatever kind of market it is: the visitor's state, what happens when they open
    // its page, and anything after the page has its first state. Routing reads the tab from this table, not by kind.
    type Room = { view: (who: string) => object; enter: (who: string) => void; opened: () => void };
    const roundRoom = (market: Market): Room => ({
      view: (who) => market.view(who),
      enter: (who) => {
        // opening the tab joins the round in progress with a fresh account, and the room hears it
        if (market.phase !== "break" && !market.desk.players().includes(who)) {
          market.desk.join(who);
          market.say(`${nameOf(who)} entered the market.`, "info", "entered", { who: short(who) });
        }
      },
      // a page opened or refreshed on Random's lobby brings the latest rate, without holding the page for the fetch
      // (ADR 0085); refreshLobby redraws the round only if the rate has moved, and the room is sent the new one
      opened: () => {
        if (market.mode === "random" && market.phase === "lobby") void market.refreshLobby().then(() => market.broadcast()).catch(() => {});
      },
    });
    const rooms: Record<Mode | "live" | "tutorial", Room> = {
      rewind: roundRoom(markets.rewind),
      random: roundRoom(markets.random),
      // Live polls for prices only while someone has its tab open (ADR 0087)
      live: { view: (who) => liveMarket.view(who, headCounts()), enter: () => liveMarket.wake(), opened: () => {} },
      tutorial: { view: (who) => tutorialView(who), enter: () => {}, opened: () => {} },
    };

    // Every page on every tab redraws: a person entered, left, or renamed themselves or their face.
    function broadcastAll(except?: Listener): void {
      for (const m of MODES) markets[m].broadcast(false, except);
      const watching = new Set([...listeners].filter((l) => l.mode === "tutorial").map((l) => l.who));
      for (const who of watching) sendTutorial(who, except);
      sendLive(except);
    }

    repeat(() => {
      // a market at 2× takes a second step while it trades and is not paused (ADR 0085)
      for (const m of MODES) {
        const market = markets[m];
        if (market.speed === 2 && market.phase === "trade" && !market.paused) {
          // two steps, one message carrying both prices; a step that rang the bell has already sent its own
          const before = market.tick;
          market.step(true);
          market.step(true);
          if (market.phase === "trade") market.broadcast(false, undefined, market.tick - before - 1);
        } else market.step();
      }
      for (const [who, e] of tutorials) if (e.t.transport === "playing" && e.t.moving()) {
        e.t.step();
        sendTutorial(who);
      }
    }, TICK_MS).unref();

    const { HTML, send, PAGES, pageFor, sendAudio, SHOT, LOG_PAGES } = createStatic({ read, ROOT });


    const json = (res: ServerResponse, status: number, data: unknown): void => {
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(data));
    };

    // An order is a small JSON object; anything else, or over 1 KB, is refused.
    async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
      const value = await readJson(req, 1024, "{}");
      if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("not an object");
      return value as Record<string, unknown>;
    }


    // The activity log names traders by short code next to what they did, so
    // it is the operator's alone: only the holder of STATS_KEY (a Fly secret,
    // never in the repo) may read it, and anyone else gets the 404 of a path
    // that does not exist. With no key set it is shut to everyone.
    const STATS_KEY = env.STATS_KEY ?? "";
    // The market pages a debugger is served with the console added.
    const DEBUG_PAGES = new Set(LANGS.map((l) => `${prefix(l)}/`));
    const DEBUG_JS: [string, string] = [read("public/debug.js"), "text/javascript; charset=utf-8"];
    // What the debug console can do. Each acts on the server, where the
    // rules live, and changes only what it names: the hall, a round's phase,
    // or the debugger's own account. It is logged with the debugger's code.
    async function debugAction(who: string, kind: string, mode: Mode, input: Record<string, unknown> = {}): Promise<{ ok?: true; error?: string; status?: unknown }> {
      const market = markets[mode];
      const desk = market.desk;
      switch (kind) {
        case "status":
          return { ok: true, status: { here: here(), rooms: MODES.map((m) => ({ mode: m, phase: markets[m].phase, round: markets[m].count, pair: markets[m].round.pair, tick: markets[m].tick, of: markets[m].round.prices.length - 1, event: markets[m].round.event?.title ?? null, from: markets[m].round.days[0] })), fame: Object.keys(career).length, names: Object.keys(chosen).length, live: liveMarket.diagnostics() } };
        case "reset-fame":
          for (const k of Object.keys(career)) delete career[k];
          writeCareer();
          rank();
          for (const m of MODES) markets[m].broadcast();
          return { ok: true };
        case "start":
          if (market.phase === "break") market.ready();
          await market.refreshLobby();
          if (market.phase === "trade") return { error: "Already trading." };
          market.result = null;
          market.feed = [];
          market.start();
          market.broadcast(true);
          return { ok: true };
        case "end":
          if (market.phase !== "trade") return { error: "No round is trading." };
          market.end();
          market.broadcast(true);
          return { ok: true };
        case "lobby":
          market.ready();
          market.broadcast(true);
          return { ok: true };
        case "call":
        case "cut":
          if (market.phase !== "trade") return { error: "No round is trading." };
          desk.join(who);
          if (!desk.rebase(who, kind === "call" ? 0.4 : 0.1)) return { error: "Open a position first." };
          market.report(desk.enforce(who));
          market.broadcast();
          return { ok: true };
        case "reset-me":
          desk.reset(who);
          market.broadcast();
          return { ok: true };
        // remove one Live account by the six-letter code the board shows, such as a test account left on it
        case "remove-live": {
          const code = typeof input.code === "string" && /^[0-9a-f]{6}$/.test(input.code) ? input.code : undefined;
          const name = typeof input.name === "string" && input.name.trim() ? input.name.trim() : undefined;
          if (!code && !name) return { error: "Give the account's six-letter code or its name on the board." };
          const done = liveMarket.remove({ code, name });
          if (done === "ambiguous") return { error: "Two players share that name; give the code instead." };
          return done ? { ok: true } : { error: "No Live account has that code or name." };
        }
        default:
          return { error: "Unknown debug action." };
      }
    }

    // The production image is served through Fly's HTTPS proxy.
    const production = env.NODE_ENV === "production";
    const secureCookie = production ? "; Secure" : "";


    const equalSecret = (a: string, b: string): boolean => {
      const x = Buffer.from(a);
      const y = Buffer.from(b);
      return y.length > 0 && x.length === y.length && timingSafeEqual(x, y);
    };
    function operator(url: URL): boolean {
      return equalSecret(url.searchParams.get("key") ?? "", STATS_KEY);
    }

    // The hidden debug mode (ADR 0019), for the operator alone. Opening any
    // page with ?debug=KEY sets a dbg cookie: this visitor's id signed with
    // the key, so it is never the key, works for nobody else, and dies when
    // the key is rotated. With it the page loads /debug.js, a console for
    // testing; without it that script and every debug action are a 404.
    const debugToken = (who: string): string => createHmac("sha256", STATS_KEY).update(`debug:${who}`).digest("hex").slice(0, 32);
    function debugging(req: IncomingMessage, who: string): boolean {
      const given = req.headers.cookie?.match(/(?:^|;\s*)dbg=([0-9a-f]{32})/)?.[1] ?? "";
      return STATS_KEY.length > 0 && equalSecret(given, debugToken(who));
    }
    // Everyone with the page open, however many tabs.
    const ids = (): Set<string> => new Set([...listeners].map((l) => l.who));
    const here = (): number => ids().size;

    async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
      const url = new URL(req.url ?? "/", "http://localhost");
      const path = url.pathname.length > 1 ? url.pathname.replace(/\/$/, "") : url.pathname;
      let who = req.headers.cookie?.match(/(?:^|;\s*)v=([0-9a-f-]{36})/)?.[1] ?? null;
      const cookies: string[] = [];
      if (!who) {
        who = randomUUID();
        cookies.push(`v=${who}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax${secureCookie}`);
      }
      // ?debug=KEY turns debug mode on for this visitor; ?debug=off turns it off.
      let debug = debugging(req, who);
      if (req.method === "GET" && url.searchParams.has("debug")) {
        if (url.searchParams.get("debug") === "off") {
          cookies.push(`dbg=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict${secureCookie}`);
          debug = false;
        } else if (equalSecret(url.searchParams.get("debug") ?? "", STATS_KEY)) {
          cookies.push(`dbg=${debugToken(who)}; Path=/; Max-Age=86400; HttpOnly; SameSite=Strict${secureCookie}`);
          debug = true;
          log(who, "debug", { action: "on" });
        }
      }
      if (cookies.length) res.setHeader("set-cookie", cookies);

      // A language's home is its folder: /ja and /zh move to /ja/ and /zh/,
      // so its relative links and the address bar agree.
      if (req.method === "GET" && (url.pathname === "/ja" || url.pathname === "/zh")) {
        res.writeHead(301, { location: `${url.pathname}/` });
        return void res.end();
      }
      // A debugger's page loads the console too; nobody else's does.
      if (req.method === "GET" && debug && DEBUG_PAGES.has(url.pathname)) return send(res, [pageFor(url.pathname, req, res)![0].replace("</body>", `  <script type="module" src="/debug.js"></script>\n</body>`), HTML]);
      if (req.method === "GET" && path === "/debug.js") return debug ? send(res, DEBUG_JS) : json(res, 404, { error: "Not found." });
      if (path === "/mcp") {
        res.setHeader("cache-control", "no-store");
        const message = req.method === "POST" ? await readJson(req, 64 * 1024, "null").catch(() => undefined) : null;
        if (req.method === "POST" && message === undefined) return json(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error." } });
        const session = req.headers["mcp-session-id"];
        const out = mcp.handle(req.method ?? "GET", typeof session === "string" ? session : undefined, message);
        res.writeHead(out.status, out.headers);
        return void res.end(out.body === null ? undefined : JSON.stringify(out.body));
      }
      if (path === "/api/debug") {
        if (!debug || req.method !== "POST") return json(res, 404, { error: "Not found." });
        const input = await body(req).catch(() => null);
        if (!input) return json(res, 400, { error: "Send JSON." });
        if (typeof input.kind !== "string") return json(res, 400, { error: "Unknown debug action." });
        const out = await debugAction(who, input.kind, modeOf(input.mode), input);
        log(who, "debug", { action: input.kind, mode: modeOf(input.mode), ...(typeof input.code === "string" ? { code: input.code } : {}), ...(typeof input.name === "string" ? { name: input.name } : {}), ...(out.error ? { why: out.error } : {}) });
        return json(res, out.error ? 409 : 200, out);
      }
      if ((req.method === "GET" || req.method === "HEAD") && url.pathname === "/audio/bgm.m4a") return sendAudio(req, res);
      if (req.method === "GET" && url.pathname === "/public/screenshot.png") return void (res.writeHead(200, { "content-type": "image/png", "cache-control": "no-cache" }), res.end(SHOT));
      if (req.method === "GET" && PAGES[url.pathname]) return send(res, pageFor(url.pathname, req, res)!, req);
      if (req.method === "GET" && PAGES[path]) return send(res, PAGES[path], req);
      if (req.method === "GET" && (LOG_PAGES[path] || path === "/api/log") && !operator(url)) {
        return json(res, 404, { error: "Not found." });
      }
      if (req.method === "GET" && LOG_PAGES[path]) return send(res, LOG_PAGES[path]);
      if (req.method === "GET" && path === "/api/log") {
        const rooms = MODES.map((m) => ({ mode: m, round: markets[m].count, pair: markets[m].round.pair, phase: markets[m].phase }));
        return json(res, 200, { here: here(), rooms, recent: recent.slice(-150).toReversed() });
      }

      // Opening a tab opens a stream of its room's state; switching tabs opens a new stream on the other room.
      if (req.method === "GET" && path === "/api/events") {
        const mode = tabOf(url.searchParams.get("mode"));
        const room = rooms[mode];
        res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
        const listener: Listener = { res, who, mode };
        const already = ids().has(who);
        listeners.add(listener);
        log(who, already ? "tab" : "join", { mode, ...(already ? {} : { here: here() }) });
        room.enter(who);
        res.write(sseData(mode === "live" ? liveFor(listener) : room.view(who)));
        // The page's close runs later, outside this request; it keeps the ID
        // of the request that opened it, so its join and leave pair up.
        const opened = requests.getStore();
        req.on("close", () => {
          listeners.delete(listener);
          if (!ids().has(who)) requests.run(opened ?? "------", () => log(who, "leave", { here: here() }));
          broadcastAll();
        });
        broadcastAll(listener);
        room.opened();
        return;
      }

      // Another person's closed trades, asked for by the short code the room or Live's board shows (ADR 0100). A code is six
      // hex digits or it is refused; one not in the room, or not running on the board, is not found; the tutorial has no room.
      if (req.method === "GET" && path === "/api/trades") {
        const code = url.searchParams.get("code") ?? "";
        if (!/^[0-9a-f]{6}$/.test(code)) return json(res, 400, { error: "Give a trader's six-letter code." });
        const tab = tabOf(url.searchParams.get("mode"));
        const found = tab === "tutorial" ? null : tab === "live" ? liveMarket.tradesOf(code) : markets[tab].tradesOf(code);
        if (!found) return json(res, 404, { error: "No such trader in this room." });
        return json(res, 200, found);
      }

      if (req.method === "GET" && path === "/api/state") {
        return json(res, 200, rooms[tabOf(url.searchParams.get("mode"))].view(who));
      }

      // A person's trader name: GET draws one to try, POST chooses one. Every
      // page sees the new name with the next broadcast.
      if (req.method === "GET" && path === "/api/name") return json(res, 200, suggestion(who));
      if (req.method === "POST" && path === "/api/name") {
        const input = await body(req).catch(() => null);
        if (!input) return json(res, 400, { error: "Send JSON." });
        const result = rename(who, input.name);
        if ("error" in result) {
          log(who, "refused", { action: "rename", why: result.error });
          return json(res, result.status, { error: result.error });
        }
        broadcastAll();
        return json(res, 200, result);
      }

      // A person's face: POST chooses one of the plain set; the page draws
      // one to try on from its own copy of them.
      if (req.method === "POST" && path === "/api/face") {
        const input = await body(req).catch(() => null);
        if (!input) return json(res, 400, { error: "Send JSON." });
        const result = reface(who, input.face);
        if ("error" in result) {
          log(who, "refused", { action: "reface", why: result.error });
          return json(res, result.status, { error: result.error });
        }
        broadcastAll();
        return json(res, 200, result);
      }

      if (req.method === "POST" && path === "/api/act") {
        const input = await body(req).catch(() => null);
        if (!input) return json(res, 400, { error: "Send JSON." });
        if (typeof input.kind !== "string") return json(res, 400, { error: "Unknown action." });
        const kind = input.kind;
        // Live's orders go to its own accounts; like every market, the page sends only what the player chose
        const tab = tabOf(input.mode);
        if (tab === "live") {
          const error = liveMarket.act(who, input);
          if (error) {
            log(who, "refused", { mode: "live", action: kind, why: error });
            return json(res, 409, { error });
          }
          sendLive();
          return json(res, 200, { ok: true });
        }
        const action = tradeAction(input);
        if (tab === "tutorial") {
          const t = tutorialOf(who);
          let error: string | null = null;
          // The transport, as on a disc player: play, pause, stop, and the track keys back and skip.
          // Restart, from an older page, is a stop and a play; again starts this lesson over.
          if (kind === "play") t.play();
          else if (kind === "pause") t.pause();
          else if (kind === "stop" && typeof input.pct !== "number") t.stop();
          else if (kind === "restart") {
            t.stop();
            t.play();
          } else if (kind === "again" || kind === "back") {
            error = t.idle();
            if (!error) {
              if (kind === "again") t.restartLesson();
              else t.back();
            }
          } else if (kind === "skip") error = t.skip();
          else if (kind === "lesson") error = t.goTo(input.at as number);
          else if (kind === "next") error = t.act({ kind: "next" });
          else if (action?.kind === "pend" || action?.kind === "unpend") error = "Pending orders aren't part of the tutorial yet. Try one in Rewind, Random or Live.";
          else if (action && action.kind !== "pray") error = t.act(action as Move);
          else if (action) error = "Praying isn't part of the tutorial. It does nothing anyway.";
          else return json(res, 400, { error: "Unknown action." });
          log(who, error ? "refused" : "lesson", { mode: "tutorial", action: kind, lesson: t.lesson().id, ...(error ? { why: error } : {}) });
          sendTutorial(who);
          return json(res, error ? 409 : 200, error ? { error } : { ok: true });
        }
        // only a round market is left here: Live and the tutorial have returned above, so tab is "rewind" or "random"
        const market = markets[tab];
        // A round's controls (ADR 0022): cancel the countdown, end the round,
        // leave it, and close or hold the bell. The market checks who may.
        const control = Object.hasOwn(CONTROLS, kind) ? CONTROLS[kind] : null;
        if (control) {
          // a year must be a whole number the data could hold
          if (kind === "guess" && !(Number.isInteger(input.year) && (input.year as number) >= FIRST_YEAR && (input.year as number) <= new Date().getFullYear())) return json(res, 400, { error: "Name a year from 1999 to now." });
          const error = control(market, who, input);
          if (error) {
            log(who, "refused", { mode: market.mode, action: kind, why: error });
            return json(res, 409, { error });
          }
          // a duel is between two people, so its line names the other by short code (ADR 0095)
          if (kind === "challenge" || kind === "accept") log(who, kind, { mode: market.mode, them: input.code });
          market.broadcast(true);
          return json(res, 200, { ok: true });
        }
        if (kind === "start") {
          // A rejected Start must not redraw the lobby. The request checks
          // membership again after the fetch in case the starter has left.
          if (market.listeners().some((l) => l.who === who)) await market.refreshLobby();
          const error = market.request(who, input.ironman === true);
          if (error) return json(res, 409, { error });
          market.broadcast(true);
          return json(res, 200, { ok: true });
        }
        if (!action) return json(res, 400, { error: "Unknown action." });
        const error = market.apply(who, action);
        if (error) {
          log(who, "refused", { mode: market.mode, action: kind, why: error });
          return json(res, 409, { error });
        }
        market.broadcast();
        return json(res, 200, { ok: true });
      }
      json(res, 404, { error: "Not found." });
    }

    // Every request runs under its own ID. Actions get a request line when
    // they finish, with status, time and who sent them; page loads and the
    // event stream are left out, as noise.
    const http = createServer((req, res) => {
      res.setHeader("referrer-policy", "no-referrer");
      res.setHeader("x-content-type-options", "nosniff");
      res.setHeader("x-frame-options", "DENY");
      const id = randomBytes(3).toString("hex");
      const began = performance.now();
      if (req.method === "POST") {
        res.on("finish", () => {
          const who = req.headers.cookie?.match(/(?:^|;\s*)v=([0-9a-f-]{36})/)?.[1];
          console.log(`[${id}] ${req.method} ${req.url?.split("?")[0]} ${res.statusCode} ${Math.round(performance.now() - began)}ms${who ? ` who=${short(who)}` : ""}`);
        });
      }
      requests.run(id, () => void handle(req, res).catch((error: unknown) => {
        console.error("request failed:", error instanceof Error ? error.message : "unknown error");
        if (!res.headersSent) json(res, 500, { error: "Internal server error." });
        else res.destroy();
      }));
    });

    for (const m of MODES) markets[m].ready();
    // Every page is pinged every 5s so dead connections are found and dropped.
    repeat(() => {
      for (const l of [...listeners]) {
        // A named event keeps the page's liveness clock going even in an idle
        // lobby or tutorial. It carries no market or private account data.
        const ok = l.res.write("event: heartbeat\ndata: {}\n\n");
        if (!ok && l.res.writableLength > 64_000) l.res.destroy();
      }
    }, 5_000).unref();

    let started = false;
    let starting: Promise<void> | null = null;
    let closing: Promise<void> | null = null;
    return {
      async start(port = PORT, host = "0.0.0.0"): Promise<string> {
        if (stopped || started) throw new Error("Application has already started or stopped.");
        started = true;
        starting = new Promise<void>((resolve, reject) => {
          http.once("error", reject);
          http.listen(port, host, () => { http.off("error", reject); resolve(); });
        });
        await starting;
        const address = http.address();
        if (!address || typeof address === "string") throw new Error("Server has no TCP address.");
        console.log(`losscut on :${address.port}, seed ${seed}`);
        return `http://${host === "0.0.0.0" ? "127.0.0.1" : host}:${address.port}`;
      },
      stop(): Promise<void> {
        if (closing) return closing;
        stopped = true;
        for (const timer of timers) timer.cancel();
        timers.clear();
        for (const listener of listeners) listener.res.destroy();
        listeners.clear();
        if (isSaving()) writeCareer();
        liveMarket.dispose();
        closing = (async () => {
          await starting?.catch(() => {});
          if (!http.listening) return;
          await new Promise<void>((resolve, reject) => {
            http.close((error) => error ? reject(error) : resolve());
            http.closeAllConnections();
          });
        })();
        return closing;
      },
    };
  } catch (error) {
    stopped = true;
    for (const timer of timers) timer.cancel();
    timers.clear();
    disposeMarket();
    throw error;
  }
}
