import { AsyncLocalStorage } from "node:async_hooks";
import { appendFileSync, closeSync, existsSync, openSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from "node:fs";
import type { Timer } from "./clock.ts";

// The activity log: one JSON line a person's action, kept in the data folder and echoed to stdout, with the request it
// came in on. Given the log file, the app's repeat (so stop() ends its hourly trim) and how to name a visitor.
export function createActivity({ ACTIVITY, repeat, bot, short, nameOf }: { ACTIVITY: string; repeat: (callback: () => void, ms: number) => Timer; bot: (who: string) => unknown; short: (who: string) => string; nameOf: (who: string) => string }) {
  // One structured line per thing a trader does, with their short code and
  // trader name. It goes to stdout, so `flyctl logs` tails it, and is
  // appended to /data/activity.log, so the record outlives restarts: Fly's
  // own buffer keeps about a hundred lines. The operator's /log page reads
  // it back. Past 4 MB the older half is dropped, so it can't fill the volume.
  type Line = { t: string; who: string; ev: string } & Record<string, unknown>;
  const ACTIVITY_MAX = 4_000_000;
  // The log's lines, or only those in its last `tail` bytes: the operator's page shows the last few hundred, so a
  // start reads the end of a file that may be megabytes long, not all of it. A line cut by the tail's start is dropped.
  function readActivity(tail = Infinity): Line[] {
    if (!existsSync(ACTIVITY)) return [];
    const size = statSync(ACTIVITY).size;
    let text: string;
    if (size <= tail) text = readFileSync(ACTIVITY, "utf8");
    else {
      const bytes = Buffer.alloc(tail);
      const fd = openSync(ACTIVITY, "r");
      try { readSync(fd, bytes, 0, tail, size - tail); } finally { closeSync(fd); }
      const read = bytes.toString("utf8");
      text = read.slice(read.indexOf("\n") + 1);
    }
    const lines: Line[] = [];
    for (const line of text.split("\n")) {
      try {
        if (line) lines.push(JSON.parse(line) as Line);
      } catch {
        // a line cut short by a hard kill
      }
    }
    return lines;
  }
  function trimActivity(): void {
    if (!existsSync(ACTIVITY) || statSync(ACTIVITY).size <= ACTIVITY_MAX) return;
    const kept = readActivity();
    writeFileSync(`${ACTIVITY}.tmp`, kept.slice(kept.length >> 1).map((l) => JSON.stringify(l)).join("\n") + "\n");
    renameSync(`${ACTIVITY}.tmp`, ACTIVITY);
  }
  trimActivity();
  repeat(trimActivity, 3_600_000).unref();
  const recent: Line[] = readActivity(256_000).slice(-300);

  // The log records people and rounds. The bots trade every few seconds and
  // would bury two classmates' lines in `flyctl logs`, so they are left out;
  // the room's feed shows their trades, and each round's "end" line their
  // results.
  //
  // Each request gets a short random ID, held for as long as the request is
  // handled, so every event it causes carries it and its own request line
  // ties the two together, as in the week 10 lecture. Events the clock
  // causes, such as a stop-out or a round's end, carry none, which tells
  // "they clicked" from "the market moved". stdout gets one readable line
  // per event for narrating from `flyctl logs`; the saved log stays JSON.
  const requests = new AsyncLocalStorage<string>();
  const value = (v: unknown): string => (typeof v === "string" && /[\s"=]/.test(v) ? JSON.stringify(v) : Array.isArray(v) ? JSON.stringify(v) : String(v));
  function readable(line: Line): string {
    const { t: _t, req, ev, ...rest } = line;
    return `[${req ?? "------"}] ${ev} ${Object.entries(rest).map(([k, v]) => `${k}=${value(v)}`).join(" ")}`.trimEnd();
  }
  function log(who: string | null, ev: string, fields: Record<string, unknown> = {}): void {
    if (who !== null && bot(who)) return;
    const req = requests.getStore();
    const line: Line = { t: new Date().toISOString(), ...(req ? { req } : {}), who: who ? short(who) : "server", ...(who ? { name: nameOf(who) } : {}), ev, ...fields };
    const text = JSON.stringify(line);
    console.log(readable(line));
    recent.push(line);
    recent.splice(0, recent.length - 300);
    try {
      appendFileSync(ACTIVITY, `${text}\n`);
    } catch (error) {
      console.error("could not append to the activity log:", error);
    }
  }
  return { log, recent, requests };
}
