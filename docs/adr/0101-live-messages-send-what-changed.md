# ADR 0101: Live Messages Send What Changed

Status: accepted, 15 December 2026. Extends [ADR 0092](0092-round-messages-send-what-changed.md), which made a round's messages send what changed, to Live. Peter chose the option, from the three below.

## 1 Context

Live sent every open page its whole state each time anything moved: about 7.6 KB, every 4.6 seconds on the deployed app, or about 6 MB an hour for each open tab. Across 30 seconds of an idle Live page, only the page's own account and the board of players changed from one message to the next, about 1 KB. The rest came again unchanged: 468 chart prices (3.2 KB), the feed (1.9 KB), the list of 42 pairs, the currencies and the desk. The page already knew how to take a message with only part of the state, from the rounds of ADR 0092.

## 2 Options

- **The rounds' deltas.** The server remembers, for each open Live page, the prices and the fixed fields it last sent. An update carries the prices from the first one that moved, as `from` and the rest, and leaves out the feed, the pairs, the currencies and the desk while they stand. The page's transport fills them in as it does for a round. About 70% smaller, around 2 KB a message.
- **Every field only when it changed, on every tab.** After the first whole state, any top-level field is left out while it stands, on Live, Rewind, Random and the tutorial. About 85% smaller for Live, and smaller for the rounds too, but the page would merge every field on every tab, and any field the server stops sending, rather than sending it as `null` to clear it, would leave stale state on a page.
- **Send less often.** No new format: Live skips a message identical to the last one a page had, and stops resending to every Live page when someone opens or leaves another tab. Little is saved, since nearly every message differs in the account or the board.

## 3 Decision

Peter chose **the rounds' deltas**, as the larger saving with the risk kept to Live. The protocol is the one the page already reads.

- **The first message on a connection is whole.** Opening the stream resets the page's record, so a page that connects or reconnects first gets everything, as the event stream carrying no state of its own requires.
- **The prices go from the first that moved.** Live's chart is a window of 15-minute closes whose newest one moves, so an update is usually that one price. When the window moves on a slot, or the page switches pair, the first price differs and the update is whole again, `from` 0.
- **The fixed fields come when they change.** The feed, the pairs, the currencies and the desk are left out of an update that would send them unchanged; any other field is sent each time. The page's transport keeps `currencies` with the fields it already kept.
- **A page's recovery is unchanged.** `/api/state` still answers whole, and a page that misses an update asks for it as it does on a round.

## 4 Consequences

- An idle Live page's update falls from about 7.6 KB to about 2 KB, so an open tab costs about 1.6 MB an hour rather than 6.
- The server holds, for each open Live page, the prices and the four fields it last sent, until the page closes.
- The page's account and the board, the largest part left, are still sent with every update, as a round's standings are.
- `test/live-stream.test.ts` holds it: after the whole state, an update leaves the four fields out and starts its prices past the first, and a pair switch starts again from the first price.
