import { T } from "/i18n.js";
import { pct } from "/ticket.js";

// The bell's share card and its reveal, given the page's state and name through getters, its language, and how it
// writes words and points. The file's one top-level name is the factory, since the unit harness runs every module
// in one global scope with the page.
export function createShare({ getState, getMe, lang, t, pts }) {
  const $ = (id) => document.getElementById(id);
  // The bell's reveal in this language: the pair and dates, then the
  // famous day hidden in it, if any. English is the server's own sentence.
  // A picture of the round, saved from the bell (ADR 0083): the result as a share of the start, the score and the rank,
  // what the round was (shown only after the bell, so it gives nothing away), and the account through the round's closed
  // trades as a line. Drawn in the page from what it already has, and saved to the player's own device; nothing is sent.
  function shareCard(s) {
    const r = s.result;
    const d = r.debrief;
    const mine = r.ranking.find((x) => x.you);
    if (!d || !mine) return;
    const css = getComputedStyle(document.documentElement);
    const c = document.createElement("canvas");
    const [W, H] = [720, 420];
    [c.width, c.height] = [W * 2, H * 2];
    const g = c.getContext("2d");
    g.scale(2, 2);
    g.fillStyle = css.getPropertyValue("--panel");
    g.fillRect(0, 0, W, H);
    g.fillStyle = css.getPropertyValue("--pink");
    g.fillRect(0, 0, W, 6);
    const ink = css.getPropertyValue("--ink");
    const muted = css.getPropertyValue("--muted");
    const round = css.getPropertyValue("--round") || "sans-serif";
    const mono = "'JetBrains Mono', ui-monospace, monospace";
    g.fillStyle = css.getPropertyValue("--pink");
    g.font = `800 28px ${round}`;
    g.fillText(t("logo"), 32, 52);
    g.fillStyle = muted;
    g.font = `14px ${round}`;
    g.fillText(`${t("shareTitle")} · ${getMe()}`, 32, 78);
    const change = d.net / s.start - 1;
    g.fillStyle = css.getPropertyValue(change >= 0 ? "--up" : "--down");
    g.font = `800 64px ${mono}`;
    g.fillText(pct(change), 32, 160);
    g.fillStyle = ink;
    g.font = `600 18px ${mono}`;
    g.fillText(`${t("shareScore")} ${pts(d.score)}`, 32, 194);
    g.fillText(t("shareRank", { n: r.ranking.indexOf(mine) + 1, of: r.ranking.length }), 32, 220);
    // the account after each closed trade, from the start, as a line on the right
    const trades = [...(s.you.trades ?? [])].reverse();
    const path = [s.start];
    for (const tr of trades) path.push(path.at(-1) + tr.pnl);
    path.push(d.net);
    const [bx, by, bw, bh] = [380, 100, 300, 130];
    const lo = Math.min(...path, s.start);
    const hi = Math.max(...path, s.start);
    const py = (v) => by + bh - ((v - lo) / (hi - lo || 1)) * bh;
    g.strokeStyle = css.getPropertyValue("--line");
    g.beginPath();
    g.moveTo(bx, py(s.start));
    g.lineTo(bx + bw, py(s.start));
    g.stroke();
    g.strokeStyle = css.getPropertyValue(change >= 0 ? "--up" : "--down");
    g.lineWidth = 3;
    g.beginPath();
    path.forEach((v, i) => (i ? g.lineTo(bx + (i / (path.length - 1)) * bw, py(v)) : g.moveTo(bx, py(v))));
    g.stroke();
    // what the round was, wrapped to the card
    g.fillStyle = ink;
    g.font = `14px ${round}`;
    const words = reveal(r).split(/(?<=\s)|(?<=[、。，．])/);
    let line = "";
    let y = 280;
    for (const w of words) {
      if (g.measureText(line + w).width > W - 64 && line) {
        g.fillText(line.trim(), 32, y);
        line = "";
        y += 20;
        if (y > H - 50) break;
      }
      line += w;
    }
    if (y <= H - 50) g.fillText(line.trim(), 32, y);
    g.fillStyle = muted;
    g.font = `12px ${round}`;
    g.fillText(t("shareFoot"), 32, H - 20);
    c.toBlob((blob) => {
      if (!blob) return;
      const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: `losscut-${s.mode}.png` });
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });
  }
  $("share").onclick = () => getState()?.result && shareCard(getState());

  function reveal(result) {
    if (lang === "en") return result.reveal;
    const f = result.facts;
    // A Situation names its script, and the real market it was modelled on.
    if (f.simulated) {
      const x = f.situation && T[lang].situations[f.situation];
      return x ? t("revealRandom", { name: x.name, pair: f.pair, date: f.from, note: x.note }) : t("revealSim", { pair: f.pair, date: f.from });
    }
    const said = t("revealRewind", { pair: f.pair, from: f.from, to: f.to });
    const e = f.event && T[lang].events[f.event.date];
    return e ? `${said} ${e.title}（${f.event.date}）：${e.note}` : said;
  }
  return { reveal };
}
