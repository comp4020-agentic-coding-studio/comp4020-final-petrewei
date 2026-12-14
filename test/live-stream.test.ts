import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createApp } from "../src/app.ts";
import { Feed, SLOT_MS } from "../src/feed.ts";
import { News } from "../src/news.ts";
import { listen, type Event } from "../spec/sse.ts";
import { spark } from "./yahoo-fake.ts";

// ADR 0101: Live sends a page its whole state once, then what changed, as Rewind and Random do. An idle page is not sent
// the chart's prices, the feed, the pair list or the desk again while they stand; a new close comes as the prices from
// the first one that moved; a pair switch, whose chart is another pair's, starts again from the first price.
it("sends an open Live page only what changed after its first whole state", async () => {
  const dir = mkdtempSync(join(tmpdir(), "losscut-live-stream-"));
  // a fixed quote source, struck now, with a day of closes behind it, so Live has a chart at any hour
  const quotes = new Feed(async () => {
    const now = Date.now() / 1000;
    return spark(now, Array.from({ length: 96 }, (_, i) => now - (96 - i) * (SLOT_MS / 1000)));
  });
  const news = new News(async () => "[]");
  news.banks = async () => [];
  const app = createApp({ dataDir: dir, quotes, news, env: { LIVE_NEWS: "off" } });
  const streams: AbortController[] = [];
  try {
    const base = await app.start(0, "127.0.0.1");
    const visitor = async () => (await fetch(`${base}/api/state`)).headers.get("set-cookie")!.match(/v=[^;]+/)![0];
    const open = async (cookie: string, mode: string) => {
      const c = new AbortController();
      streams.push(c);
      const res = await fetch(`${base}/api/events?mode=${mode}`, { headers: { cookie }, signal: c.signal });
      return listen(res.body!);
    };
    const me = await visitor();
    const page = await open(me, "live");
    const whole = (await page.next((e) => e.mode === "live" && e.from === 0 && (e.prices as number[]).length > 0, 10_000))!;
    expect(whole, "a whole state with the chart").not.toBeNull();
    for (const k of ["pairs", "currencies", "feed", "desk"]) expect(whole, `the whole state carries ${k}`).toHaveProperty(k);

    // another person opening a tab sends every Live page an update; nothing it does not change comes again. What came
    // before it, such as the state sent before the chart had loaded, is read off first.
    while (await page.next(() => true, 300));
    await open(await visitor(), "rewind");
    const after = (await page.next((e) => e.mode === "live", 5_000)) as Event;
    expect(after, "an update").not.toBeNull();
    for (const k of ["pairs", "currencies", "feed", "desk"]) expect(after, `${k} is not sent again while it stands`).not.toHaveProperty(k);
    const shown = (whole.prices as number[]).length;
    expect(after.from as number, "the prices start from the first that moved, not from the beginning").toBeGreaterThan(0);
    expect((after.from as number) + (after.prices as number[]).length, "and reach the newest").toBeGreaterThanOrEqual(shown);

    // a pair switch sends the new pair's chart from its first price
    expect((await fetch(`${base}/api/act`, { method: "POST", headers: { "content-type": "application/json", cookie: me }, body: JSON.stringify({ kind: "pair", mode: "live", pair: "EUR/JPY" }) })).status).toBe(200);
    const switched = (await page.next((e) => e.mode === "live" && e.pair === "EUR/JPY", 5_000)) as Event;
    expect(switched, "the switch reaches the page").not.toBeNull();
    expect(switched.from, "the new pair's chart starts over").toBe(0);
    expect((switched.prices as number[]).length).toBe(shown);
  } finally {
    for (const c of streams) c.abort();
    // the server logs each page's leaving as its stream closes; let it, before the folder goes
    await new Promise((r) => setTimeout(r, 200));
    await app.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

// Applied as the page's transport applies them, the updates rebuild the whole state: each cuts the chart at `from` and
// adds its prices, and a field left out keeps its last value. The newest close moves on every poll, so the updates carry
// prices; once it stops, the rebuilt chart and fields are the whole state the server answers for the same visitor.
it("rebuilds Live's whole state from its updates while the newest price moves", async () => {
  const dir = mkdtempSync(join(tmpdir(), "losscut-live-rebuild-"));
  let moves = 0, moving = true;
  const quotes = new Feed(async () => {
    const now = Date.now() / 1000;
    const times = Array.from({ length: 96 }, (_, i) => now - (96 - i) * (SLOT_MS / 1000));
    if (moving) moves++;
    return spark(now, times, (_s, p, t) => (t === times.at(-1) ? p * (1 + moves * 1e-4) : p));
  });
  const news = new News(async () => "[]");
  news.banks = async () => [];
  const app = createApp({ dataDir: dir, quotes, news, env: { LIVE_NEWS: "off", LIVE_POLL_MS: "150" } });
  const c = new AbortController();
  try {
    const base = await app.start(0, "127.0.0.1");
    const me = (await fetch(`${base}/api/state`)).headers.get("set-cookie")!.match(/v=[^;]+/)![0];
    const page = listen((await fetch(`${base}/api/events?mode=live`, { headers: { cookie: me }, signal: c.signal })).body!);
    const KEPT = ["feed", "desk", "pairs", "currencies"];
    let prices: number[] = [];
    let kept: Record<string, unknown> = {};
    let rebuilt: Record<string, unknown> = {};
    let carried = 0;
    const apply = (m: Event) => {
      const from = m.from as number;
      expect(from, "an update never starts past the chart the page has").toBeLessThanOrEqual(prices.length);
      prices.length = from;
      prices.push(...(m.prices as number[]));
      if (from > 0 && (m.prices as number[]).length) carried++;
      for (const k of KEPT) if (m[k] !== undefined) kept[k] = m[k];
      rebuilt = { ...m, ...kept, prices: [...prices], from: 0 };
      expect(prices.length, "the rebuilt chart is as long as the state says").toBe((m.total as number) + 1);
    };
    const read = async (ms: number) => {
      for (const until = Date.now() + ms; Date.now() < until; ) {
        const m = await page.next((e) => e.mode === "live", until - Date.now());
        if (m) apply(m);
      }
    };
    await read(2000);
    expect(carried, "updates carried the moving price from past the first").toBeGreaterThan(0);
    moving = false;
    await read(1000);
    const whole = (await (await fetch(`${base}/api/state?mode=live`, { headers: { cookie: me } })).json()) as Record<string, unknown>;
    expect(rebuilt.prices, "the rebuilt chart is the whole state's").toEqual(whole.prices);
    for (const k of KEPT) expect(rebuilt[k], `the rebuilt ${k} is the whole state's`).toEqual(whole[k]);
    expect(rebuilt.pair).toBe(whole.pair);
  } finally {
    c.abort();
    await new Promise((r) => setTimeout(r, 200));
    await app.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
