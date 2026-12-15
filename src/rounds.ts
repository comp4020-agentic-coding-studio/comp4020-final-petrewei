import type { ServerResponse } from "node:http";
import { aud, quoted } from "../public/format.js";
import { clueDates, news, T } from "../public/i18n.js";
import type { RoundState, Sent } from "../public/protocol.js";
import { pipOf } from "../public/ticket.js";
import type { createActivity } from "./activity.ts";
import { type Action, BOTS } from "./bots.ts";
import type { Clock } from "./clock.ts";
import type { configFrom } from "./config.ts";
import { FEATS, fromBell, fromCredit, fromFill } from "./feats.ts";
import { atLeverage, CAP, Desk, type Fill, LEVERAGES, quote, START, STEP, type Trade } from "./fx.ts";
import { ALL_PAIRS, BACK_AFTER, CANDLE, DAY_TICKS, EVENTS, type History, isPair, type Minutes, PAIRS, replayRound, type Round, simulation, storyOf } from "./market.ts";
import type { createPeople, Draw } from "./people.ts";
import type { createRates } from "./rates.ts";
import { guessBonus, MIN_ROUNDS, score, scoreBreakdown } from "./score.ts";

// What a round reaches of its app: the settings, people and careers, today's rates, the log, the clock and the open pages.
export type RoundContext = Pick<ReturnType<typeof configFrom>, "BREAK_MAX" | "BREAK_TICKS" | "CHOOSE_MS" | "COUNTDOWN_TICKS" | "DESK" | "HOLD_TICKS" | "MARKED" | "MARKS_MAX" | "OPENING" | "PAUSE_TICKS" | "POPS_MAX" | "POP_TICKS" | "REWIND_PLOTS" | "TICK_MS" | "WILD">
  & Pick<ReturnType<typeof createPeople>, "RECENT" | "award" | "bot" | "career" | "drawOf" | "faceOf" | "hallFor" | "hallRows" | "key" | "short" | "nameOf" | "record" | "writeCareer" | "youOn">
  & Pick<ReturnType<typeof createRates>, "refreshToday" | "todayRate">
  & { log: ReturnType<typeof createActivity>["log"]; clock: Clock; history: History; minutes: Minutes; rnd: () => number; listeners: Set<Listener>; headCounts: () => Record<string, number>; sseData: (view: unknown) => string };

// The two markets a visitor can pick between by tab. Each is a room of
// its own, with its own round, desk, bots, feed and bell, and both run
// all the time: Rewind plays real days with the date hidden, Random
// starts from today's real rate and simulates a random market (ADR 0027).
export const MODES = ["rewind", "random"] as const;
export type Mode = (typeof MODES)[number];
// `feedSeen` is the version of its round's feed a page was last sent, so a delta resends the feed only when it moved.
// live: what this page was last sent of Live, so an update carries only what moved (ADR 0101)
export type Listener = { res: ServerResponse; who: string; mode: Mode | "tutorial" | "live"; feedSeen?: number; live?: LiveSent };
export type LiveSent = { pair: string; prices: number[]; fixed: Record<string, string> };
export type News = { text: string; kind: string; key: string; args: Record<string, string | number>; when?: number };
export type Facts = { pair: string; simulated: boolean; from: string; to: string; event: { date: string; title: string; note: string } | null; source?: string; situation?: string };
export type Debrief = ReturnType<typeof scoreBreakdown> & { whatIf: ReturnType<Market["whatIf"]>; beforeFees: number; financing: number; interest: number; balance: number; debt: number; net: number; cuts: number; bonus: number; score: number };

// The rounds of Rewind and Random: one Market a tab, each its own room with its round, desk, bots, feed and bell. A
// class made per app, so two apps in one process (as the tests run) share nothing; given what it reaches of the app.
export function createRounds(ctx: RoundContext) {
  const { BREAK_MAX, BREAK_TICKS, CHOOSE_MS, COUNTDOWN_TICKS, DESK, HOLD_TICKS, MARKED, MARKS_MAX, OPENING, PAUSE_TICKS, POPS_MAX, POP_TICKS, REWIND_PLOTS, TICK_MS, WILD, RECENT, award, bot, career, drawOf, faceOf, hallFor, hallRows, key, short, nameOf, record, writeCareer, youOn, refreshToday, todayRate, log, clock, history, minutes, rnd, listeners, headCounts, sseData } = ctx;

  class Market {
    readonly mode: Mode;
    count = 0;
    round!: Round;
    desk!: Desk;
    tick = 0;
    // A market waits in the lobby until someone on its tab presses Start,
    // counts down so others can join, trades, rings the bell, and goes back
    // to the lobby. Nothing moves while nobody has asked to play.
    phase: "lobby" | "countdown" | "trade" | "break" = "lobby";
    breakLeft = 0;
    breakElapsed = 0;
    countdown = 0;
    startedBy: string | null = null;
    // How many ticks the market moves each beat: 1, or 2 when whoever rules the round speeds it up for everyone
    // (ADR 0085); the countdown, a pause and the bell keep to the clock.
    speed = 1;
    ironman = false;
    // The latest Random headline, pinned under the price until the next.
    headline: { situation: string; n: number } | { clue: number; n: number } | { story: number } | { release: Record<string, string | number> } | null = null;
    // Duels (ADR 0095): a challenge from one person to another in the room, by who was challenged, and the pairs who
    // accepted, compared at the bell on the round's own score. Set up again with each round.
    challenges = new Map<string, string>();
    // the rematches asked for at the bell, to whom from whom, and those both asked for, for the next round
    rematches = new Map<string, string>();
    agreed: [string, string][] = [];
    duels: [string, string][] = [];
    // Each trader's guess at a rewind's year, private until the bell.
    guesses = new Map<string, number>();
    // Ticks left in a pause, or 0 when the market runs.
    paused = 0;
    result: { ranking: { key: string; code: string; name: string; draw: Draw | null; face: string; balance: number; score: number; guess: number | null; bonus: number; sat: boolean }[]; reveal: string; facts: Facts ; duels?: { a: string; b: string; winner: string | null; keys: string[] }[]} | null = null;
    private debriefs = new Map<string, Debrief>();
    // The bell's facts, for a page to tell in its own language.
    facts: Facts = { pair: "", simulated: false, from: "", to: "", event: null };
    // What the bell will say, decided when the round starts.
    reveal = "";
    // Each line is English text for the log and for pages without a
    // translation, plus a key and values a page translates from.
    feed: News[] = [];
    prays = new Map<string, number>();
    private pendingNotices = new Map<string, News>();
    // Moves whenever the feed or a private notice changes, so a page is resent the feed only when it is different.
    feedVersion = 0;
    // Moments every page on the tab pops a bubble for: a prayer, a big bet,
    // a banked result, a margin call, a cut, a loan. Numbered so a page
    // shows each once; only the last few seconds are kept, and each names
    // the trader by short code.
    pops: { n: number; at: number; who: string; kind: string; lev?: number; pnl?: number; way?: number }[] = [];
    popCount = 0;
    pop(who: string, kind: string, extra: { lev?: number; pnl?: number; way?: number } = {}): void {
      this.pops.push({ n: ++this.popCount, at: this.tick, who: short(who), kind, ...extra });
      this.pops = this.pops.filter((p) => this.tick - p.at <= POP_TICKS).slice(-POPS_MAX);
    }

    constructor(mode: Mode) {
      this.mode = mode;
    }

    // The moments of this round that the chart marks with a trader's face (ADR 0064): who
    // opened, added, closed or was cut out, on which tick, and which way. They are what the
    // feed already says in words, and no more: never a stop, a take profit or a cookie.
    marks: { tick: number; who: string; face: string; kind: string; side: number; key: string }[] = [];

    // What the lobby chose for the round it shows: a plot's id in Rewind, a pair in Random,
    // or nothing, which is drawn at random (ADR 0064). A choice is for that round only: when it
    // starts, the next is drawn at random again, or the lobby would rewind one plot for ever.
    pick: string | null = null;
    // When each person last chose, so one pressing "next" over and over cannot make every viewer
    // take a whole new round and a full state each time.
    private chose = new Map<string, number>();

    // Someone on the tab changes what the next round is, in the lobby only: Rewind moves to
    // a plot by its number; Random takes a pair. The round behind the lobby is
    // drawn again at once, so everyone's chart shows the new choice.
    choose(who: string, what: unknown): string | null {
      if (this.phase !== "lobby") return "The round is already about to start.";
      if (!this.listeners().some((l) => l.who === who)) return "Open this tab to choose its round.";
      if (clock.now() - (this.chose.get(who) ?? 0) < CHOOSE_MS) return "Slow down. Choose again in a moment.";
      this.chose.set(who, clock.now());
      if (this.mode === "random") {
        if (!isPair(what)) return "No such currency pair.";
        this.pick = what;
      } else {
        // A plot's number names its exact rewind; its title and date stay hidden until the bell.
        const plot = typeof what === "number" ? EVENTS[what - 1] : undefined;
        if (!plot) return "No such plot.";
        this.pick = plot.id;
      }
      log(who, "choose", { mode: this.mode });
      // Choosing the same plot (or Random pair) changes nothing.
      if (this.mode === "random" ? this.round.pair === this.pick : this.round.event?.id === this.pick) return null;
      this.ready();
      this.broadcast(true);
      return null;
    }

    // Draws the next round and parks it, its price still, in the lobby.
    ready(pick = this.pick): void {
      if (this.mode === "random") {
        // the lobby's choice, any of the forty-two; with none, a round drawn at random is one of the twenty-one, as a
        // broker lists them
        const pair = isPair(pick) ? pick : PAIRS[Math.floor(rnd() * PAIRS.length)];
        const now = todayRate(pair);
        this.round = simulation(history, pair, now.rate, rnd);
        const story = T.en.situations[this.round.situation!];
        this.reveal = `That was ${story.name}, simulated from ${pair} on ${now.date} (${now.source}): ${story.note}`;
        this.facts = { pair, simulated: true, from: now.date, to: now.date, event: null, source: now.source, situation: this.round.situation };
      } else {
        const round = replayRound(history, minutes, rnd, pick ?? undefined);
        this.round = round;
        this.reveal = `That was ${round.pair} from ${round.days[0]} to ${round.days.at(-1)}.${round.event ? ` ${round.event.title} (${round.event.date}): ${round.event.note}` : ""}`;
        this.facts = { pair: round.pair, simulated: false, from: round.days[0], to: round.days.at(-1)!, event: round.event ? { date: round.event.date, title: round.event.title, note: round.event.note } : null };
      }
      this.desk = new Desk(this.round.prices[0]);
      // the credit line's interest is by the day, so the desk is told the round's day (ADR 0080)
      this.desk.dayTicks = DAY_TICKS;
      for (const b of BOTS) this.desk.join(b.id);
      for (const l of this.listeners()) this.desk.join(l.who);
      this.tick = 0;
      this.phase = "lobby";
      this.startedBy = null;
      this.speed = 1;
      this.ironman = false;
      this.paused = 0;
      this.headline = null;
      this.guesses.clear();
      this.prays.clear();
      this.pendingNotices.clear();
      this.feedVersion++;
      this.pops = [];
      this.marks = [];
    }

    // Wait for fresh rates before orders are accepted. Keep the lobby's pair,
    // including any choice made while the fetch was pending; never redraw a
    // round another request has already started.
    async refreshLobby(): Promise<void> {
      if (this.mode !== "random" || this.phase !== "lobby") return;
      await refreshToday();
      if (this.phase !== "lobby") return;
      const now = todayRate(this.round.pair);
      if (this.round.prices[0] !== now.rate || this.facts.from !== now.date || this.facts.source !== now.source) this.ready(this.round.pair);
    }

    // Someone on the tab asks to play: the countdown begins.
    request(who: string, ironman = false): string | null {
      if (this.phase === "countdown") return "The round is already about to start.";
      if (this.phase !== "lobby") return "A round is already running.";
      if (!this.listeners().some((l) => l.who === who)) return "Open this tab to start its round.";
      this.phase = "countdown";
      this.countdown = COUNTDOWN_TICKS;
      this.startedBy = who;
      this.ironman = ironman;
      this.result = null;
      this.debriefs.clear();
      this.feed = [];
      this.feedVersion++;
      const secs = Math.max(1, Math.round((COUNTDOWN_TICKS * TICK_MS) / 1000));
      this.say(`${nameOf(who)} pressed Start. Trading opens in ${secs} second${secs === 1 ? "" : "s"}.`, "info", "started", { who: short(who), secs });
      if (ironman) this.say(`Ironman round: nobody can pause it.`, "info", "ironman");
      log(who, "ask", { mode: this.mode, ironman });
      return null;
    }

    // The starter changes their mind before the price moves. Orders placed
    // in the countdown are voided: the round never happened.
    cancel(who: string): string | null {
      if (this.phase !== "countdown") return "There is no countdown to cancel.";
      if (!this.mayRule(who)) return "Only the person who pressed Start can cancel it.";
      log(who, "cancel", { mode: this.mode });
      const by = nameOf(who);
      this.ready();
      this.say(`${by} cancelled the start.`, "info", "cancelled", { who: short(who) });
      return null;
    }

    // The starter rules the round: cancel its countdown, or end it early for
    // everyone. If they have left the tab, anyone still on it may.
    mayRule(who: string): boolean {
      const here = this.listeners();
      if (!here.some((l) => l.who === who)) return false;
      return who === this.startedBy || !here.some((l) => l.who === this.startedBy);
    }

    // Ends the round now for everyone: the bell rings at today's price.
    finish(who: string): string | null {
      if (this.phase !== "trade") return "No round is trading.";
      if (!this.mayRule(who)) return "Only the person who pressed Start can end the round.";
      log(who, "finish", { mode: this.mode, tick: this.tick });
      this.say(`${nameOf(who)} ended the round early.`, "info", "finished", { who: short(who) });
      this.end();
      return null;
    }

    // Name a replay's year (ADR 0030): in the second half of a trading
    // rewind, by anyone on the tab; a later guess replaces an earlier one.
    guess(who: string, year: number): string | null {
      if (this.mode !== "rewind") return "Only a replay has a year to guess.";
      if (this.phase !== "trade") return "No round is trading.";
      if (!this.listeners().some((l) => l.who === who)) return "Open this tab to guess its year.";
      if (this.tick < (this.round.prices.length - 1) / 2) return "Guesses open halfway through the round.";
      this.guesses.set(who, year);
      log(who, "guess", { mode: this.mode, year });
      return null;
    }

    // Speed the market up for everyone, or back to normal: whoever rules the round may (ADR 0085).
    setSpeed(who: string, fast: boolean): string | null {
      if (this.phase !== "trade") return "No round is trading.";
      if (!this.mayRule(who)) return "Only the person who pressed Start can change the speed.";
      this.speed = fast ? 2 : 1;
      this.say(fast ? `${nameOf(who)} sped the round up to 2×.` : `${nameOf(who)} set the round back to 1×.`, "info", fast ? "fast" : "normal", { who: short(who) });
      log(who, "speed", { mode: this.mode, speed: this.speed });
      this.broadcast();
      return null;
    }

    // Halt the market for everyone, or set it going again.
    pause(who: string, on: boolean): string | null {
      if (this.phase !== "trade") return "No round is trading.";
      if (!this.listeners().some((l) => l.who === who)) return "Open this tab to pause its round.";
      if (on && this.ironman) return "This is an ironman round: it cannot be paused.";
      if (on && this.paused) return "The round is already paused.";
      if (!on && !this.paused) return "The round is not paused.";
      this.paused = on ? PAUSE_TICKS : 0;
      this.say(on ? `${nameOf(who)} paused the round.` : `${nameOf(who)} resumed the round.`, "info", on ? "paused" : "resumed", { who: short(who) });
      log(who, on ? "pause" : "resume", { mode: this.mode, tick: this.tick });
      return null;
    }

    // After the bell: close it now, or hold it longer, by anyone on the tab.
    // A person's closed trades this round, by the short code the room shows (ADR 0100): anyone the room lists, on the tab
    // or not, but never a house trader, and only the trade's own fields, never a stop, a take or a margin line.
    tradesOf(code: string): { name: string; trades: Pick<Trade, "side" | "leverage" | "entry" | "exit" | "how" | "pnl" | "pct">[] } | null {
      const row = this.room().traders.find((r) => !r.bot && r.id === code);
      if (!row) return null;
      const trades = (this.desk.account(row.who).trades ?? []).slice(-20).reverse().map(({ side, leverage, entry, exit, how, pnl, pct }) => ({ side, leverage, entry, exit, how, pnl, pct }));
      return { name: row.name, trades };
    }
    // Someone in this room, by the short code it shows, if a person here now; never a house trader.
    private personHere(code: unknown): string | null {
      if (typeof code !== "string") return null;
      const who = this.listeners().map((l) => l.who).find((w) => short(w) === code);
      return who && !bot(who) ? who : null;
    }
    private inDuel(who: string): boolean {
      return this.duels.some(([a, b]) => a === who || b === who);
    }
    // Challenge another person in the room to a duel over this round (ADR 0095), before the bell.
    // At the bell, the only challenge is a rematch: either of two who just duelled, for the next round.
    challenge(who: string, code: unknown): string | null {
      const them = this.personHere(code);
      if (this.phase === "break") {
        const duelled = them && them !== who && this.result?.duels?.some((d) => d.keys.includes(key(who)) && d.keys.includes(key(them)));
        if (!duelled) return "The round is over. Challenge someone in the next.";
        if (this.rematches.get(them) === who) return null;
        // both asked: a rematch is agreed, and is a duel as soon as the next lobby opens
        if (this.rematches.get(who) === them) {
          this.rematches.delete(who);
          this.agreed.push([them, who]);
        } else this.rematches.set(them, who);
        this.say(`${nameOf(who)} wants a rematch with ${nameOf(them)}.`, "info", "rematch", { who: short(who), them: short(them) });
        return null;
      }
      if (!them) return "Challenge someone in this room.";
      if (them === who) return "You cannot challenge yourself.";
      if (this.inDuel(who) || this.inDuel(them)) return "One of you is already in a duel.";
      this.challenges.set(them, who);
      this.say(`${nameOf(who)} challenged ${nameOf(them)} to a duel.`, "info", "challenged", { who: short(who), them: short(them) });
      return null;
    }
    // Accept the challenge someone in the room made you; the two of you are then compared at the bell.
    accept(who: string, code: unknown): string | null {
      const from = this.challenges.get(who);
      if (!from || short(from) !== code) return "No one has challenged you.";
      if (this.phase === "break") return "The round is over. Challenge someone in the next.";
      if (this.inDuel(who) || this.inDuel(from)) return "One of you is already in a duel.";
      this.challenges.delete(who);
      this.duels.push([from, who]);
      this.say(`${nameOf(who)} accepted ${nameOf(from)}'s duel.`, "wild", "accepted", { who: short(who), them: short(from) });
      return null;
    }

    // The bell is over and the room goes back to the lobby: duels were for the round just played, so they go with it
    // (ADR 0095); a duel made in the lobby stays for the round it was made for, however the lobby is redrawn.
    afterBell(): void {
      // a rematch offered at the bell waits in the next lobby, and one both asked for is a duel already; any other
      // challenge goes with the round
      this.challenges = this.rematches;
      this.duels = this.agreed;
      this.rematches = new Map();
      this.agreed = [];
      this.ready();
    }

    bell(who: string, hold: boolean): string | null {
      if (this.phase !== "break") return "The bell isn't showing.";
      if (!this.listeners().some((l) => l.who === who)) return "Open this tab to change its bell.";
      if (hold) this.breakLeft = Math.min(BREAK_MAX - this.breakElapsed, this.breakLeft + HOLD_TICKS);
      else this.afterBell();
      log(who, hold ? "hold" : "dismiss", { mode: this.mode });
      return null;
    }

    start(): void {
      this.debriefs.clear();
      this.count++;
      this.pick = null;
      this.phase = "trade";
      for (const l of this.listeners()) this.desk.join(l.who);
      const opening = OPENING[this.round.source];
      this.say(news("en", { key: opening, args: { pair: this.round.pair }, text: "" }, nameOf), "info", opening, { pair: this.round.pair });
      // The week's calendar (ADR 0085): each release named with its day and hour, as a trader's calendar shows it, and
      // nothing of how it comes out. A unit is four hours, and a release comes at its unit's start.
      for (const n of this.round.news ?? []) {
        if (!n.kind || !n.cur) continue;
        const at = n.day * this.round.unit;
        const args = { kind: n.kind, cur: n.cur, d: Math.floor(at / DAY_TICKS) + 1, h: Math.round(((at % DAY_TICKS) * 24) / DAY_TICKS) };
        this.say(`Calendar: ${n.cur} ${n.kind}, day ${args.d} at ${args.h}h.`, "info", "calendar", args);
      }
      log(null, "start", { mode: this.mode, pair: this.round.pair, from: this.round.days[0], event: this.round.event?.title ?? null, source: this.round.source });
      void refreshToday();
    }

    // The round's releases for the page's pinned calendar: each one's time, and its outcome once it has been told.
    calendarView(): { kind: string; cur: string; d: number; h: number; outcome: string | null }[] {
      if (this.phase !== "trade" && this.phase !== "countdown" && this.phase !== "break") return [];
      const now = this.phase === "countdown" ? -1 : this.tick;
      return (this.round.news ?? []).filter((n) => n.kind && n.cur).map((n) => {
        const at = n.day * this.round.unit;
        const told = now >= at + 1;
        const back = told && n.back && now >= (n.day + BACK_AFTER) * this.round.unit + 1;
        return { kind: n.kind!, cur: n.cur!, d: Math.floor(at / DAY_TICKS) + 1, h: Math.round(((at % DAY_TICKS) * 24) / DAY_TICKS), outcome: back ? "back" : told ? n.outcome! : null };
      });
    }

    listeners(): Listener[] {
      return [...listeners].filter((l) => l.mode === this.mode);
    }

    say(text: string, kind: string, key = "", args: Record<string, string | number> = {}): void {
      // each line is stamped when it is said, so the feed shows when it happened
      this.feed.unshift({ text, kind, key, args, when: clock.now() });
      this.feed.splice(14);
      this.feedVersion++;
    }

    // The bell's "what if" (ADR 0095): the round's biggest trade, by its margin, as it would have gone at 1x, Australia's
    // legal 30x and offshore 1000x, through the prices it was open over. The desk's marks are this round's ticks.
    whatIf(trades: Trade[]): { side: number; leverage: number; pnl: number; at: { leverage: number; pnl: number; stoppedOut: boolean }[] } | null {
      const t = trades.filter((x) => x.margin && x.opened !== undefined && x.closed !== undefined).sort((a, b) => b.margin! - a.margin!)[0];
      if (!t) return null;
      const prices = this.round.prices.slice(t.opened, t.closed! + 1);
      return { side: t.side, leverage: t.leverage, pnl: t.pnl, at: [1, CAP, 1000].map((leverage) => ({ leverage, ...atLeverage(t.side, t.entry, t.exit, t.margin!, leverage, prices) })) };
    }

    // Turn the desk's events into the room's feed. A stop-out is everyone's
    // business; that is the point of trading in the same room.
    report(events: Fill[]): void {
      for (const e of events) {
        if (e.kind === "pending-refused") {
          const reason = e.reason ?? "Refused.";
          this.pendingNotices.set(e.who, { text: `Your pending order could not fill. ${reason}`, kind: "info", key: "pending-refused", args: { reason } });
          this.feedVersion++;
          continue;
        }
        const name = nameOf(e.who);
        // `who` is the short code, so a page can put each trader's name in
        // its own language; `pnl` stays a number for the page to format.
        const a = { who: short(e.who), pnl: Math.round(e.pnl), lev: e.leverage ?? 0, price: quoted(e.price) };
        if (e.kind === "open") this.say(`${name} ${e.side === 1 ? "bought" : "sold"} at ${e.leverage}×`, e.leverage! >= WILD ? "wild" : "trade", e.side === 1 ? "bought" : "sold", a);
        else if (e.kind === "add") this.say(`${name} doubled down. Now ${e.leverage}×`, "wild", "added", a);
        else if (e.kind === "close") this.say(`${name} closed: ${aud(e.pnl)}`, e.pnl >= 0 ? "win" : "loss", "closed", a);
        else if (e.kind === "stop") this.say(`${name}'s stop filled at ${quoted(e.price)}: ${aud(e.pnl)}`, e.pnl >= 0 ? "win" : "loss", "stopped", a);
        else if (e.kind === "take") this.say(`${name} took profit at ${quoted(e.price)}: ${aud(e.pnl)}`, "win", "took", a);
        else if (e.kind === "call") this.say(`MARGIN CALL for ${name}!`, "call", "call", a);
        else if (e.kind === "stopout") this.say(`強制ロスカット! ${name} was stopped out: ${aud(e.pnl)}. Out of the round.`, "bust", "stopout", a);
        else if (e.kind === "zerocut") this.say(`${name} was wiped out and leaves the market.`, "bust", "zerocut", a);
        if (e.kind === "open" && e.leverage! >= WILD) this.pop(e.who, "wild", { lev: e.leverage });
        else if (e.kind === "add") this.pop(e.who, "add", { lev: e.leverage });
        else if (e.kind === "close" || e.kind === "stop" || e.kind === "take") this.pop(e.who, "close", { pnl: Math.round(e.pnl) });
        else if (e.kind === "call" || e.kind === "stopout" || e.kind === "zerocut") this.pop(e.who, e.kind);
        if (e.kind === "stopout" || e.kind === "zerocut") {
          const c = record(e.who);
          if (c) c.busts++;
        }
        award(this, e.who, fromFill(e, !!e.called));
        // `key` joins a mark to its trader in a state, as `you` does in the room; the page never
        // sees it (view() swaps it for a flag), and it is never a cookie.
        if (MARKED.has(e.kind)) {
          this.marks.push({ tick: this.tick, who: short(e.who), face: faceOf(e.who), kind: e.kind, side: e.side ?? 0, key: key(e.who) });
          if (this.marks.length > MARKS_MAX) this.marks.shift();
        }
        log(e.who, e.kind, { mode: this.mode, pair: this.round.pair, price: Number(quoted(e.price)), pnl: Math.round(e.pnl), ...(e.side ? { side: e.side === 1 ? "buy" : "sell", leverage: e.leverage } : {}) });
      }
    }

    end(): void {
      // The bell ends a pause as well as trading; Resume only belongs to a live round.
      this.paused = 0;
      const desk = this.desk;
      const ranking = desk.settle((fill) => award(this, fill.who, fromFill(fill, !!fill.called)));
      // Watchers are on the desk but never ordered, so they get no career.
      // Each trader's score: the % result less the cost of each forced cut and of ending bankrupt (ADR 0029, 0080); the
      // bell ranks by it.
      // A replay's year, named right before the bell, adds its bonus.
      // The year a rewind is "from": its plot's.
      const year = this.mode === "rewind" ? Number(this.round.event!.date.slice(0, 4)) : 0;
      const bonus = (who: string): number => (year ? guessBonus(this.guesses.get(who) ?? null, year) : 0);
      const points = (who: string): number => {
        const a = desk.account(who);
        return score({ start: START, net: a.balance - a.debt, cuts: a.cuts }) + bonus(who);
      };
      ranking.sort((a, b) => points(b.who) - points(a.who));
      const humans = ranking.filter((r) => !bot(r.who) && desk.account(r.who).traded);
      for (const r of humans) {
        const a = desk.account(r.who);
        const financing = Math.round(a.financing);
        const interest = Math.round(a.interest);
        this.debriefs.set(key(r.who), {
          // The result before financing and interest includes spread and zero-cut protection.
          // Use whole dollars consistently so the displayed money reconciles exactly.
          beforeFees: r.net - START + financing + interest, financing, interest,
          balance: a.balance, debt: a.debt, net: r.net, cuts: a.cuts,
          ...scoreBreakdown({ start: START, net: r.net, cuts: a.cuts }),
          bonus: bonus(r.who), score: Math.round(points(r.who) * 10) / 10,
          whatIf: this.whatIf(a.trades),
        });
        award(this, r.who, fromBell({ rewind: this.mode === "rewind", net: r.net, start: START, yearRight: !!year && this.guesses.get(r.who) === year }));
        const c = record(r.who)!;
        c.rounds++;
        c.profit += r.net - START;
        c.points += points(r.who);
        c.recent = [...(c.recent ?? []), Math.round(points(r.who) * 10) / 10].slice(-RECENT);
        c.best = Math.max(c.best, r.net - START);
        if (r === humans[0] && humans.length > 1) c.wins++;
      }
      // The bell's result is final and is shown at once, so it is on disk
      // before any page can see it: a crash after the bell keeps it.
      if (humans.length) writeCareer();
      // The bell ranks the bots and everyone who traded, then lists, unranked,
      // everyone still on the tab when it rang who sat the round out; a
      // passer-by who left is not named.
      const here = new Set(this.listeners().map((l) => l.who));
      const sat = (who: string): boolean => !bot(who) && !desk.account(who).traded;
      const aside = (who: string): number => Number(sat(who));
      const shown = ranking.filter((r) => !sat(r.who) || here.has(r.who)).sort((a, b) => aside(a.who) - aside(b.who));
      this.result = { ranking: shown.map((r) => ({ key: key(r.who), code: short(r.who), name: nameOf(r.who), draw: drawOf(r.who), face: faceOf(r.who), balance: r.net, score: Math.round(points(r.who) * 10) / 10, guess: this.guesses.get(r.who) ?? null, bonus: bonus(r.who), sat: sat(r.who) })), reveal: this.reveal, facts: this.facts };
      // each duel decided on the round's score, the higher winning; equal is a draw (ADR 0095)
      const duels = this.duels.map(([a, b]) => {
        const [pa, pb] = [points(a), points(b)];
        const winner = pa === pb ? null : pa > pb ? a : b;
        if (winner) this.say(`${nameOf(winner)} won the duel against ${nameOf(winner === a ? b : a)}.`, "win", "duel-won", { who: short(winner), them: short(winner === a ? b : a) });
        else this.say(`${nameOf(a)} and ${nameOf(b)} drew their duel.`, "info", "duel-drawn", { who: short(a), them: short(b) });
        return { a: short(a), b: short(b), winner: winner && short(winner), keys: [key(a), key(b)] };
      });
      this.result.duels = duels;
      log(null, "end", { mode: this.mode, ranking: ranking.map((r) => [short(r.who), r.net]) });
      this.phase = "break";
      this.rematches = new Map();
      this.agreed = [];
      this.breakLeft = BREAK_TICKS;
      this.breakElapsed = 0;
    }

    // Each tick moves the price, lets the bots act, enforces the rules and
    // sends the new state to everyone on this tab.
    // One beat of the clock. `quiet` holds back a trading step's message, so at 2× the second step sends both prices
    // in one (ADR 0085); the bell, the countdown and a pause always speak.
    step(quiet = false): void {
      if (this.phase === "lobby") return;
      if (this.phase === "countdown") {
        const go = --this.countdown <= 0;
        if (go) this.start();
        return this.broadcast(go);
      }
      if (this.phase === "break") {
        this.breakElapsed++;
        const over = --this.breakLeft <= 0;
        if (over) this.afterBell();
        return this.broadcast(over);
      }
      if (this.paused) {
        // A pause counts down on its own, and the room hears when it ends.
        if (--this.paused <= 0) {
          this.paused = 0;
          this.say("The pause is over.", "info", "unpaused");
          return this.broadcast(true);
        }
        // Pages show the seconds left, so tell them each second.
        if (this.paused % Math.max(1, Math.round(1000 / TICK_MS)) === 0) this.broadcast();
        return;
      }
      this.tick++;
      this.report(this.desk.mark(this.round.prices[this.tick]));
      // Headlines, each on its day: a Random's situation (ADR 0027), or a
      // replay's clues before its famous day (ADR 0030); enough, read with
      // care, to see it coming.
      // headlines and news come on the first tick of a unit: a day for a rewind's clues, a candle for a random's stories
      const unit = this.round.unit;
      if (this.tick % unit === 1) {
        const day = Math.floor((this.tick - 1) / unit);
        const { situation, event } = this.round;
        const words = situation ? T.en.situations[situation].headlines : event ? T.en.clues[event.date] : [];
        this.round.headlines?.forEach((h, i) => {
          if (h.day !== day) return;
          // A rewind's clue goes out by number, not by the date it leads to
          // (ADR 0050): the date is the answer to Name That Year.
          const clue = event ? clueDates("en").indexOf(event.date) : -1;
          const at: Record<string, string | number> = situation ? { situation, n: i } : { clue, n: i };
          this.say(words[i], "news", situation ? "headline" : "clue", at);
          this.headline = situation ? { situation, n: i } : { clue, n: i };
        });
        // A Random round's own news (ADR 0064, 0085): a named release on its day, which the prices then follow, or do not,
        // and a walked-back one told again when it turns. It goes in the feed and is pinned over the chart like a
        // headline. Which way it pushes the pair is never sent; the release, its currency and its outcome are what a
        // trader would read, and the page words them.
        for (const n of this.round.news ?? []) {
          const back = n.back && day === n.day + BACK_AFTER;
          if (n.day !== day && !back) continue;
          if (n.kind && n.cur && n.outcome) {
            const args = { kind: n.kind, cur: n.cur, outcome: back ? "back" : n.outcome };
            this.say(`${n.cur} ${n.kind}: ${args.outcome}`, "news", "release", args);
            this.headline = { release: args };
          } else if (!back) {
            const story = storyOf(n);
            this.say(T.en.stories[story], "news", "story", { n: story });
            this.headline = { story };
          }
        }
      }
      const seen = this.round.prices.slice(0, this.tick + 1);
      for (const b of BOTS) {
        const action = b.act(this.desk, b.id, seen, rnd);
        if (action) this.apply(b.id, action);
      }
      if (this.tick >= this.round.prices.length - 1) {
        this.end();
        return this.broadcast(true);
      }
      if (!quiet) this.broadcast();
    }

    apply(who: string, action: Action): string | null {
      if (this.phase === "lobby") return "The market is closed. Press Start to begin a round.";
      // In the countdown the price stands at the open: a player may place
      // and take back an order, but not pray to or borrow against it.
      if (this.phase === "countdown" && (action.kind === "pray" || action.kind === "borrow" || action.kind === "repay")) return "Trading opens when the countdown ends.";
      if (this.phase !== "trade" && this.phase !== "countdown") return "The market is closed. Next round soon.";
      if (this.paused) return "The round is paused. Orders wait until it resumes.";
      const desk = this.desk;
      desk.join(who);
      if (action.kind === "pray") {
        // Which way, for a rise or for a fall, changes the words and nothing else: the
        // chart never hears it (ADR 0064). Each way is counted on its own, so the first
        // prayer of each is told, whichever came first.
        const way = action.way;
        const n = (this.prays.get(`${who}|${way}`) ?? 0) + 1;
        this.prays.set(`${who}|${way}`, n);
        log(who, "pray", { mode: this.mode, times: n, way: way === 1 ? "rise" : "fall" });
        this.pop(who, "pray", { way });
        if (n === 1 || n % 10 === 0) this.say(`${nameOf(who)} is praying for the chart to ${way === 1 ? "rise" : "fall"} (×${n}). It does nothing.`, "pray", way === 1 ? "prayed-rise" : "prayed-fall", { who: short(who), n });
        return null;
      }
      if (action.kind === "stop" || action.kind === "take") {
        const refused = action.kind === "stop" ? desk.stopAway(who, action.pct) : desk.takeAway(who, action.pct);
        const pos = desk.account(who).pos;
        const at = (action.kind === "stop" ? pos?.stop : pos?.take) ?? null;
        if (!refused) log(who, `${action.kind}-set`, { mode: this.mode, at: at === null ? null : Number(quoted(at)) });
        return refused;
      }
      if (action.kind === "pend" || action.kind === "unpend") {
        const refused = action.kind === "pend" ? desk.pend(who, action) : desk.unpend(who);
        const p = desk.account(who).pending;
        if (!refused && this.pendingNotices.delete(who)) this.feedVersion++;
        if (!refused) log(who, action.kind, { mode: this.mode, ...(p ? { type: p.type, at: Number(quoted(p.at)), leverage: p.leverage, share: p.share } : {}) });
        return refused;
      }
      // Emergency credit (ADR 0080): a step drawn or repaid, said in the feed, since a room sees who is in debt.
      if (action.kind === "borrow" || action.kind === "repay") {
        const refused = action.kind === "borrow" ? desk.borrow(who) : desk.repay(who, action.all === true);
        if (refused) return refused;
        const debt = Math.round(desk.account(who).debt);
        award(this, who, fromCredit(action.kind, debt));
        if (action.kind === "borrow") {
          this.say(`${nameOf(who)} drew ${aud(STEP)} of emergency credit. Owes ${aud(debt)}.`, "wild", "borrowed", { who: short(who), amount: STEP, debt });
          this.pop(who, "borrow");
        } else this.say(`${nameOf(who)} repaid credit. Owes ${aud(debt)}.`, "info", "repaid", { who: short(who), debt });
        log(who, action.kind, { mode: this.mode, debt });
        return null;
      }
      const out = action.kind === "close" ? desk.close(who) : desk.order(who, action.side, action.leverage, action.share, { sl: action.sl, tp: action.tp });
      if (typeof out === "string") return out;
      this.report(out);
      return null;
    }

    // The room is the bots, people with this tab open, and anyone still
    // holding a position; someone who looked in and left is not listed.
    room() {
      const desk = this.desk;
      const open = new Set(this.listeners().map((l) => l.who));
      const traders = desk.players().filter((p) => bot(p) || open.has(p) || desk.account(p).pos).map((p) => {
        const a = desk.account(p);
        return { who: p, id: short(p), name: nameOf(p), draw: drawOf(p), face: faceOf(p), bot: !!bot(p), motto: bot(p)?.motto, equity: Math.round(desk.equity(p) - a.debt), side: a.pos?.side ?? 0, leverage: a.pos?.leverage ?? 0, out: a.out };
      });
      traders.sort((a, b) => b.equity - a.equity);
      // what every view of this broadcast shares, worked out once rather than once per page
      return { traders, hall: hallRows(), here: headCounts(), calendar: this.calendarView(), pops: this.pops.map(({ at: _at, ...p }) => p) };
    }

    // What one visitor sees: the shared chart, everyone's standing, and
    // their own account in full. Other people's positions show side and
    // leverage but not their stops, which would be a gift to the room.
    // Pages are sent the whole price history when they join or a round
    // changes phase, and otherwise only the newest price, from `from` on.
    // A delta (`from` above 0) leaves out what a page already has: the broker's fixed numbers and the lists of plots
    // and pairs, which never change, and the feed unless `withFeed`; the page keeps its last copy of each.
    view(who: string, from = 0, shared = this.room(), withFeed = true) {
      const whole = from === 0;
      const { desk, round, tick } = this;
      const mine = desk.players().includes(who) ? desk.account(who) : null;
      const me = key(who);
      const state = {
        mode: this.mode,
        phase: this.phase,
        countdown: Math.ceil((this.countdown * TICK_MS) / 1000),
        speed: this.speed,
        startedBy: this.startedBy && nameOf(this.startedBy),
        startedCode: this.startedBy && short(this.startedBy),
        // Whether this visitor may cancel or end the round for everyone.
        rules: this.startedBy !== null && this.mayRule(who),
        ironman: this.ironman,
        headline: this.headline,
        // Random's calendar (ADR 0085), every release with its day and hour, and the outcome of those already told;
        // what is still to come says nothing of how it will go
        calendar: shared.calendar,
        // a round's chart: the indicators, and its five days named D1 to D5
        chart: { studies: true, days: "count" as const },
        // the clock for the round's phase; the page counts the day and hour, or the seconds, from the ticks it has
        clock: { key: this.phase === "trade" ? "clockDay" as const : this.phase === "countdown" ? "clockOpens" as const : this.phase === "lobby" ? "clockLobby" as const : "clockClosed" as const },
        // Seconds left in a pause, or null while the market runs.
        paused: this.paused ? Math.ceil((this.paused * TICK_MS) / 1000) : null,
        startedDraw: this.startedBy && drawOf(this.startedBy),
        round: this.count,
        pair: round.pair,
        // Every pair a Random round may start from, for its lobby's choice; Rewind has none.
        pairs: !whole ? undefined : this.mode === "random" ? ALL_PAIRS : null,
        // Rewind's plots, by number and no more: which plot is on show, of how many. What a
        // plot is, and when, stays secret until the bell. Random has none.
        rewindPlots: !whole ? undefined : this.mode === "rewind" ? REWIND_PLOTS : null,
        rewindPlot: this.mode === "rewind" ? EVENTS.findIndex((e) => e.id === round.event?.id) + 1 : null,
        // the size of a pip, which the page reads the spread in (ADR 0094)
        pip: pipOf(round.pair),
        simulated: round.source === "simulation",
        tick,
        total: round.prices.length - 1,
        steps: CANDLE,
        dayTicks: DAY_TICKS,
        start: START,
        from,
        // The market's two days before the open, sent whole with the round's first
        // message and whenever the page asks for everything (ADR 0062).
        history: from === 0 ? round.history : undefined,
        prices: round.prices.slice(from, tick + 1),
        breakLeft: Math.ceil((this.breakLeft * TICK_MS) / 1000),
        you: {
          ...youOn(desk, who),
          // the credit's own rule in apply: a trading round, not its countdown, and not paused
          lending: this.phase === "trade" && !this.paused,
          guess: this.guesses.get(who) ?? null,
          pending: mine?.pending ?? null,
          // the achievements this person has earned, by name, in the order of FEATS (ADR 0082)
          feats: FEATS.filter((f) => career[key(who)]?.feats?.includes(f)),
          // the round's closed trades, newest first, the last 20: a player's own, never anyone else's (ADR 0081)
          trades: (mine?.trades ?? []).slice(-20).reverse(),
        },
        traders: shared.traders.map(({ who: p, ...t }) => ({ ...t, you: p === who })),
        feed: whole || withFeed ? (this.pendingNotices.has(who) ? [this.pendingNotices.get(who)!, ...this.feed] : this.feed) : undefined,
        pops: shared.pops,
        marks: this.marks.map(({ key: k, ...m }) => ({ ...m, you: k === me })),
        // a duel you are in, or a challenge made to you, by short code; never anyone's cookie (ADR 0095)
        duel: (() => {
          const pair = this.duels.find(([x, y]) => x === who || y === who);
          if (pair) return { with: short(pair[0] === who ? pair[1] : pair[0]) };
          const from = this.challenges.get(who);
          return from ? { from: short(from) } : null;
        })(),
        // the rematch you offered at the bell, by the other's short code, so your page shows it sent
        rematch: (() => {
          if (this.phase !== "break") return null;
          const asked = [...this.rematches].find(([, from]) => from === who) ?? this.agreed.find((pair) => pair.includes(who));
          return asked ? short(asked[0] === who ? asked[1] : asked[0]) : null;
        })(),
        result: this.result && { ...this.result, duels: this.result.duels?.map(({ keys, ...d }) => ({ ...d, you: keys.includes(me) })), debrief: this.debriefs.get(me) ?? null, ranking: this.result.ranking.map(({ key: k, ...r }) => ({ ...r, you: k === me })) },
        career: hallFor(me, shared.hall),
        leverages: whole ? LEVERAGES : undefined,
        desk: whole ? DESK : undefined,
        minRounds: whole ? MIN_ROUNDS : undefined,
        ...quote(desk.price),
        // How many people are on each tab, for the tab labels.
        here: shared.here,
      };
      return state satisfies Sent<RoundState>;
    }

    // The room is worked out once per broadcast and shared by every view.
    // During the break nothing moves but the clock, so after the bell's full
    // message the pages are sent only an empty price list.
    // `back` sends that many earlier prices too, the ones a quiet step held back.
    broadcast(full = false, except?: Listener, back = 0): void {
      const shared = this.room();
      const from = full ? 0 : this.phase === "break" ? this.tick + 1 : Math.max(0, this.tick - back);
      for (const l of this.listeners()) {
        if (l === except) continue;
        const withFeed = l.feedSeen !== this.feedVersion;
        l.feedSeen = this.feedVersion;
        l.res.write(sseData(this.view(l.who, from, shared, withFeed)));
      }
    }
  }
  return { Market };
}
export type Market = InstanceType<ReturnType<typeof createRounds>["Market"]>;
