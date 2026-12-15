import type { Clock } from "./clock.ts";
import type { AnyPair, History } from "./market.ts";
import { finite, record as isRecord } from "./storage.ts";

// Today's rates for a Random round, from Frankfurter, else the bundled history's newest row. Given the app's clock, its
// fetch, the history, whether the app has stopped (a reply after a stop settles nothing) and its activity log.
export function createRates({ clock, fetchRates, history, isStopped, log }: { clock: Clock; fetchRates: typeof globalThis.fetch; history: History; isStopped: () => boolean; log: (who: string | null, ev: string, fields?: Record<string, unknown>) => void }) {
  // Today's real rates for live rounds (ADR 0085): fetched again when a Random round is set up and the last fetch is
  // ten minutes old, so a refresh brings the latest; a failed fetch is tried again after a minute rather than an hour.
  // Without them, the newest ECB row in the bundled history.
  let today: { date: string; rates: Record<string, unknown> } | null = null;
  let fetched = 0;
  let failed = 0;
  let refreshing: Promise<void> | null = null;
  const FRESH_MS = 600_000;
  const RETRY_MS = 60_000;
  function refreshToday(): Promise<void> {
    if (refreshing) return refreshing;
    if (clock.now() - fetched < FRESH_MS || clock.now() - failed < RETRY_MS) return Promise.resolve();
    refreshing = (async () => {
      try {
        const res = await fetchRates("https://api.frankfurter.dev/v1/latest?base=EUR&symbols=USD,JPY,GBP,CHF,AUD,CNY", { signal: AbortSignal.timeout(5_000) });
        if (!res.ok) throw new Error(`rates returned HTTP ${res.status}`);
        const data: unknown = await res.json();
        if (isStopped()) return;
        if (!isRecord(data) || !isRecord(data.rates) || typeof data.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(data.date)) {
          throw new Error("Invalid latest-rate response");
        }
        today = { date: data.date, rates: { ...data.rates, EUR: 1 } };
        fetched = clock.now();
        log(null, "rates", { date: data.date });
      } catch (error) {
        if (isStopped()) return;
        failed = clock.now();
        console.error("could not fetch today's rates:", error);
      }
    })().finally(() => { refreshing = null; });
    return refreshing;
  }
  function todayRate(pair: AnyPair): { rate: number; date: string; source: string } {
    const [base, quote] = pair.split("/");
    if (today) {
      const from = today.rates[base];
      const to = today.rates[quote];
      if (finite(from) && from > 0 && finite(to) && to > 0) {
        const rate = to / from;
        if (finite(rate) && rate > 0) return { rate, date: today.date, source: "Frankfurter (ECB and central banks)" };
      }
    }
    const day = history.latest(pair);
    return { rate: day.rate, date: day.date, source: "ECB, bundled" };
  }
  return { refreshToday, todayRate };
}
