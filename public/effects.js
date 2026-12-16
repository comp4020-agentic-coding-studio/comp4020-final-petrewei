import { T, clueText, releaseText } from "/i18n.js";
import { ICONS } from "/art.js";

// The page's effects (see below), given how it writes money, its sound and its language. The file's one top-level
// name is the factory, since the unit harness runs every module in one global scope with the page.
export function createEffects({ cash, sound, lang }) {
  const $ = (id) => document.getElementById(id);
  // The last pop shown, by number; the first message's pops are old news.
  let popped = null;
  let lastPrice = null;
  // Effects: speech bubbles over a trader when the room should notice
  // them, a burst of emoji on a prayer, coins on a win, and the price
  // flashing as it moves. They float in a fixed layer above the page and
  // never move its layout; with reduced motion they appear without moving.
  const fx = $("fx");
  // A pop over a control rises above it; one in the room sits on its row,
  // so it never hides the trader above.
  // Floats an element over its target for `ms`; a target off screen gets
  // nothing, and the caller is told, so it can say it another way.
  function float(el, target, ms, onRow = false) {
    const r = target.getBoundingClientRect();
    if (!r.width || r.bottom < 0 || r.top > innerHeight) return false;
    el.style.left = `${Math.min(Math.max(r.left + r.width / 2, 90), innerWidth - 90)}px`;
    el.style.top = `${onRow ? r.top + r.height / 2 : r.top}px`;
    fx.append(el);
    setTimeout(() => el.remove(), ms);
    return true;
  }
  function bubble(target, text, kind) {
    const onRow = !!target.closest("#traders");
    const b = Object.assign(document.createElement("div"), { className: `bubble b-${kind}${onRow ? " row" : ""}`, textContent: text });
    return float(b, onRow ? target.closest("li") : target, 2600, onRow);
  }
  // A house trader whose row is off screen still speaks (ADR 0031): its line
  // goes into the feed, which is always in view, with its face.
  const said = [];
  function sayInFeed(p, text) {
    said.unshift({ who: p.who, text, at: Date.now() });
    said.splice(6);
  }
  function burst(target, glyphs) {
    glyphs.forEach((g, i) => {
      const p = Object.assign(document.createElement("span"), { className: "spark", textContent: g });
      p.style.setProperty("--dx", `${(i - (glyphs.length - 1) / 2) * 26}px`);
      p.style.animationDelay = `${i * 60}ms`;
      float(p, target, 1400);
    });
  }
  const pick = (list) => list[Math.floor(Math.random() * list.length)];
  // A house trader says its own line, in character (ADR 0031): a win or a
  // loss as such, and otherwise the moment the pop marks.
  function botLine(p) {
    const lines = T[lang].lines[p.who];
    if (!lines) return null;
    const moment = p.kind === "close" ? (p.pnl >= 0 ? "win" : "loss") : p.kind;
    if (!lines[moment]) return null;
    // Not the same line twice running, when the bot has another.
    const fresh = lines[moment].filter((l) => l !== lastLine.get(p.who));
    const line = pick(fresh.length ? fresh : lines[moment]);
    lastLine.set(p.who, line);
    return line;
  }
  const lastLine = new Map();
  // Say a line to a screen reader. Lines in one moment are joined, so a margin call is not overwritten by the stop-out
  // after it; a new moment empties the region a frame before it writes, so the same words twice are said twice.
  let saying = [];
  function announce(text) {
    saying.push(text);
    if (saying.length > 1) return;
    $("announce").textContent = "";
    requestAnimationFrame(() => {
      $("announce").textContent = saying.join(" ");
      saying = [];
    });
  }
  function popText(p) {
    const said = botLine(p);
    if (said) return p.kind === "close" ? `${said} ${p.pnl >= 0 ? "+" : ""}${cash(p.pnl)}` : said;
    if (p.kind === "pray") return pick(T[lang].prayers[p.way === -1 ? "fall" : "rise"]);
    if (p.kind === "close") return `${p.pnl >= 0 ? "+" : ""}${cash(p.pnl)}${p.pnl > 0 ? " 💰" : p.pnl < 0 ? " 💸" : ""}`;
    return `${ICONS.pops[p.kind] ?? ""} ${(T[lang].pops[p.kind] ?? "").replaceAll("{lev}", String(p.lev ?? ""))}`.trim();
  }
  // Where a pop shows: over the trader's row in the room, or, for your own,
  // over the control you used, since your row may be off screen.
  function popAt(p, s) {
    if (p.who === s.you.code) {
      if (p.kind === "pray") return $(p.way === -1 ? "pray-fall" : "pray-rise");
      if (p.kind === "close") return $("pnl-box");
      if (p.kind === "call" || p.kind === "stopout" || p.kind === "zerocut") return $("level-box");
      // over the credit block it came from, not the panel's heading
      if (p.kind === "borrow") return $("credit-borrow");
      return $(s.you.pos?.side === -1 ? "sell" : "buy");
    }
    return document.querySelector(`#traders li[data-id="${CSS.escape(p.who)}"] .n`);
  }
  // When each house trader last said something, to space out their prayers.
  const spoke = new Map();
  function effects(s, price) {
    const list = s.pops ?? [];
    if (popped !== null) {
      for (const p of list) {
        if (p.n <= popped) continue;
        // your own moments have a sound, when sound is on (ADR 0083)
        if (p.who === s.you.code) sound(p.kind === "close" ? (p.pnl > 0 ? "win" : "fill") : p.kind === "call" ? "call" : p.kind === "stopout" || p.kind === "zerocut" ? "cut" : "fill");
        if (p.who === s.you.code) announce(popText(p).replace(/[\p{Extended_Pictographic}\uFE0F]/gu, "").trim());
        const at = popAt(p, s);
        if (!at) continue;
        // Your own losscut has the full-screen stamp; a bubble would only cover it.
        if (p.who === s.you.code && (p.kind === "stopout" || p.kind === "zerocut")) continue;
        // A bot speaks at most every few seconds, or a losing one praying
        // every tick would drown the room; a cut or a loan always gets said.
        if (p.who.startsWith("bot:") && p.kind === "pray" && Date.now() - (spoke.get(p.who) ?? 0) < 6000) continue;
        if (p.who.startsWith("bot:")) spoke.set(p.who, Date.now());
        const text = popText(p);
        const shown = bubble(at, text, p.kind === "close" ? (p.pnl >= 0 ? "win" : "loss") : p.kind);
        if (!shown && p.who.startsWith("bot:")) sayInFeed(p, text);
        if (p.who === s.you.code && p.kind === "close" && p.pnl > 0) burst(at, ["💴", "💰", "💴", "✨", "💴"]);
      }
    }
    popped = Math.max(popped ?? 0, ...list.map((p) => p.n));
    // The price ticks green or red as it moves.
    if (lastPrice !== null && price !== lastPrice) {
      const el = $("price");
      el.classList.remove("tick-up", "tick-down");
      void el.offsetWidth;
      el.classList.add(price > lastPrice ? "tick-up" : "tick-down");
    }
    lastPrice = price;
  }

  function headlineText(head) {
    if (!head) return head;
    if (head.source) return `${head.source}: ${head.title}`;
    if (head.release) return releaseText(lang, "release", head.release);
    if (head.story !== undefined) return T[lang].stories[head.story];
    if (head.situation) return T[lang].situations[head.situation]?.headlines[head.n];
    return clueText(lang, head.clue, head.n);
  }
  // A stream starts afresh on a market switch: its first message's pops are old news again.
  const forgetPops = () => { popped = null; };
  return { announce, burst, effects, headlineText, pick, said, forgetPops };
}
