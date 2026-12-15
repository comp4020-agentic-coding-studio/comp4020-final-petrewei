import { createHash, randomInt } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PEOPLE } from "../public/avatars.js";
import { LANGS as LANG_LIST, T } from "../public/i18n.js";
import { drawn, GIVEN } from "../public/names.js";
import { BOTS } from "./bots.ts";
import type { Timer } from "./clock.ts";
import { type Feat, FEATS } from "./feats.ts";
import { type Desk, LIMIT, START } from "./fx.ts";
import { careerValid, facesValid, migrateNames, namesValid } from "./saved.ts";
import { hall } from "./score.ts";
import type { Storage } from "./storage.ts";

// A drawn name is its index in public/names.js.
export type Draw = number;
// What award needs of a round: its feed.
type Market = { say(text: string, kind: string, key?: string, args?: Record<string, string | number>): void };
type PeopleDeps = {
  storage: Storage;
  DATA_DIR: string;
  FACES_FILE: string;
  NAMES_FILE: string;
  CAREER_FILE: string;
  repeat: (callback: () => void, ms: number) => Timer;
  defer: (callback: () => void) => void;
  log: (who: string | null, ev: string, fields?: Record<string, unknown>) => void;
  listeners: Set<{ who: string }>;
};

// Who people are and how they have done: drawn and chosen names, faces, the short code the log and pages show, and the
// careers behind the hall of fame, with the saved files and one-off migrations behind each. Given the data files, the
// app's repeat and defer (so stop() ends their timers), the activity log and who is on a page now.
export function createPeople({ storage, DATA_DIR, FACES_FILE, NAMES_FILE, CAREER_FILE, repeat, defer, log, listeners }: PeopleDeps) {
  // A visitor is their cookie; others see them by a trader name drawn from
  // it, or one they chose (ADR 0017), and the log by a short hash, so no
  // page or log line carries a cookie (ADR 0010). A drawn name is a given
  // name from public/names.js (ADR 0038), sent as its index so each page
  // writes it in its own language; the server speaks English.
  const bot = (who: string) => BOTS.find((b) => b.id === who);
  // Hashed on demand: caching would keep an entry for every cookie ever
  // seen, and a client without cookies gets a new one each request.
  const hash = (who: string): Buffer => createHash("sha256").update(who).digest();
  // A typed name has no draw; a person who never chose has the draw their
  // cookie gives.
  function drawOf(who: string): Draw | null {
    if (bot(who)) return null;
    const h = hash(who);
    const c = chosen[h.toString("hex").slice(0, 16)];
    if (typeof c === "string") return null;
    if (c !== undefined) return c;
    // a newcomer is dealt a free name: from their cookie's place in the list, the next one nobody has chosen, so the
    // name their box opens with is theirs to keep; two bytes spread the starting places evenly over every name
    const held = heldDraws();
    const start = h.readUInt16BE(1) % GIVEN.length;
    for (let i = 0; i < GIVEN.length; i++) {
      const d = (start + i) % GIVEN.length;
      if (!held.has(d)) return d;
    }
    return start;
  }
  // The drawn names somebody has chosen or carries in the hall of fame, which nobody else may be dealt or offered.
  // Built once and kept until a name or a career changes, since every name on every broadcast asks for it.
  let held: Set<Draw> | null = null;
  function heldDraws(): Set<Draw> {
    if (held) return held;
    held = new Set<Draw>();
    for (const c of Object.values(chosen)) if (typeof c === "number") held.add(c);
    for (const c of Object.values(career)) if (typeof c.draw === "number") held.add(c.draw);
    return held;
  }
  function nameOf(who: string): string {
    const b = bot(who);
    if (b) return b.name;
    const d = drawOf(who);
    return d !== null ? drawn("en", d) : (chosen[key(who)] as string);
  }
  // A pixel face (ADR 0021): a house trader's own, or a plain one a person
  // is dealt from their cookie, as their drawn name is.
  // A career's key is the cookie's hash in hex, so a dealt face is read from
  // the same byte, and careers saved before faces have one too. A face the
  // person drew instead is kept under that key.
  const faceStore = storage.open<Record<string, string>>(FACES_FILE, { initial: () => ({}), validate: facesValid });
  const faces = faceStore.read();
  // A face nobody chose is worked out from the career key. The set grew from twelve: a key already on record keeps
  // the face the first twelve gave it, and a newcomer is dealt from every face; a newcomer's face is stored the moment
  // they come on record (`keepFace`), so it never jumps from one rule to the other.
  const FIRST_FACES = 12;
  const onRecord = (k: string): boolean => k in chosen || k in career;
  const faceAt = (k: string): string =>
    // a house trader's face is its own, as in the rounds
    bot(k) ? k : faces[k] ?? `p${onRecord(k) ? Number.parseInt(k.slice(4, 6), 16) % FIRST_FACES : Number.parseInt(k.slice(4, 8), 16) % PEOPLE.length}`;
  // Store a newcomer's dealt face before they come on record, so the face they were shown stays theirs.
  function keepFace(k: string): void {
    if (k in faces || onRecord(k)) return;
    faces[k] = faceAt(k);
    try {
      faceStore.write(faces);
    } catch (error) {
      console.error("could not save the faces:", error);
    }
  }
  const faceOf = (who: string): string => (bot(who) ? who : faceAt(key(who)));
  // Six hex characters tell people apart in the log at a glance; a career
  // is filed under sixteen, so two people's careers never merge.
  const short = (who: string): string => (bot(who) ? who : hash(who).toString("hex").slice(0, 6));
  const key = (who: string): string => (bot(who) ? who : hash(who).toString("hex").slice(0, 16));

  // Names people chose, by career key, kept on the volume so a name
  // outlives a restart. Only the server decides what a name may be: plain
  // letters, numbers, spaces and a little punctuation, up to 20 wide (a
  // Japanese or Chinese character counts as two), never a house trader's
  // and never one someone else holds, whatever its case or spacing.
  // A typed name is kept as text, a drawn one as its draw.
  const nameStore = storage.open<Record<string, string | Draw>>(NAMES_FILE, { initial: () => ({}), validate: namesValid, migrateLegacy: migrateNames });
  const chosen = nameStore.read();
  const NAME_WIDTH = 20;
  const NAMES_MAX = 10_000;
  const same = (name: string): string => name.normalize("NFKC").toLowerCase().replace(/\s+/g, "");
  const width = (text: string): number => [...text].reduce((n, ch) => n + (/[⺀-鿿＀-￯　-〿가-힯]/.test(ch) ? 2 : 1), 0);
  // The house traders in every language, their given names alone, and
  // fan nicknames: 韭留美 for Kurumi, ばなな for Nana (ADRs 0015, 0018).
  const RESERVED = new Set([...Object.values(T).flatMap((l) => Object.values(l.bots).flatMap((b) => [b.name, ...b.name.split(" ").slice(1)])), "Fukuga Kurumi", "Kogane Mochiko", "Takane Yasuko", "Yamashi Mebuki", "Sakata Inago", "Zenba Nana", "Tsukimori Kizuna", "福賀くるみ", "福贺久留美", "小金萌智子", "高根やす子", "高根安子", "山師芽吹", "山师芽吹", "酒田いなご", "酒田稻子", "善波なな", "善波奈奈", "月森きずな", "月森绊", "くるみ", "久留美", "韭留美", "萌智子", "芽吹", "やす子", "安子", "いなご", "稻子", "なな", "奈奈", "ばなな", "きずな", "绊"].map(same));
  // Every language's form of every drawn name, back to its draw.
  const DRAWS = new Map<string, Draw>(GIVEN.flatMap((_, g) => LANG_LIST.map((l) => [same(drawn(l, g)), g] as [string, Draw])));
  // What makes two names the same: a drawn name's draw, whatever language
  // it is written in, or a typed name ignoring case and spacing.
  const identity = (name: string, draw: Draw | null = DRAWS.get(same(name)) ?? null): string => (draw !== null ? `d${draw}` : `t${same(name)}`);
  const identityOf = (who: string): string => identity(nameOf(who), drawOf(who));
  // A visitor with no record has not yet chosen a name or a face, nor played;
  // their page opens the name box for them (ADR 0038).
  const named = (who: string): boolean => bot(who) !== undefined || [chosen, faces, career].some((r) => key(who) in r);
  // Anyone else's name: chosen, in the hall of fame, or on a page now.
  function taken(id: string, who: string): boolean {
    const mine = key(who);
    if (Object.entries(chosen).some(([k, c]) => k !== mine && (typeof c === "string" ? identity(c) : identity("", c)) === id)) return true;
    if (Object.entries(career).some(([k, c]) => k !== mine && identity(c.name, c.draw ?? null) === id)) return true;
    return [...listeners].some((l) => l.who !== who && identityOf(l.who) === id);
  }
  function rename(who: string, input: unknown): { name: string; draw: Draw | null } | { error: string; status: number } {
    if (typeof input !== "string" || !input.trim()) return { error: "Choose a name.", status: 400 };
    const name = input.normalize("NFC").trim().replace(/\s+/g, " ");
    if (width(name) > NAME_WIDTH) return { error: "Names are up to 20 letters, or 10 in Japanese or Chinese.", status: 400 };
    if (!/^[\p{L}\p{N}][\p{L}\p{N} '’.\-_!?&・ー〜~♪]*$/u.test(name)) return { error: "Use letters, numbers, spaces and simple punctuation.", status: 400 };
    if (RESERVED.has(same(name))) return { error: "That name belongs to a house trader.", status: 400 };
    const draw = DRAWS.get(same(name)) ?? null;
    const id = identity(name, draw);
    const k = key(who);
    const before = nameOf(who);
    // A dealt namesake may be present, but cannot displace this name's owner.
    if (k in chosen && id === identityOf(who) && (draw !== null || name === before)) return { name: before, draw };
    if (taken(id, who)) return { error: "Someone already has that name.", status: 409 };
    if (!(k in chosen) && Object.keys(chosen).length >= NAMES_MAX) return { error: "Too many names are taken. Try again later.", status: 409 };
    keepFace(k);
    chosen[k] = draw ?? name;
    held = null;
    try {
      nameStore.write(chosen);
    } catch (error) {
      console.error("could not save the names:", error);
    }
    if (career[k]) {
      career[k].name = nameOf(who);
      career[k].draw = draw;
      saveCareer();
      queueMicrotask(rank);
    }
    log(who, "rename", { from: before });
    return { name: nameOf(who), draw };
  }
  // A face is one of the plain set by name, never a house trader's. Two
  // people may share one: their names tell them apart.
  const FACES_MAX = 10_000;
  function reface(who: string, input: unknown): { face: string } | { error: string; status: number } {
    if (typeof input !== "string" || !/^p(0|[1-9]\d*)$/.test(input) || Number(input.slice(1)) >= PEOPLE.length) return { error: "Choose one of the faces.", status: 400 };
    const k = key(who);
    if (!(k in faces) && Object.keys(faces).length >= FACES_MAX) return { error: "Too many faces are chosen. Try again later.", status: 409 };
    if (faceAt(k) === input) return { face: input };
    faces[k] = input;
    try {
      faceStore.write(faces);
    } catch (error) {
      console.error("could not save the faces:", error);
    }
    log(who, "reface", { face: input });
    return { face: input };
  }

  // A drawn name nobody else holds, to try on; nothing changes until it is chosen. It is drawn from the names still
  // free, so it is never one somebody has, however few are left; with none free it offers the visitor's own again.
  function suggestion(who: string): { name: string; draw: Draw } {
    const now = identityOf(who);
    const free = GIVEN.map((_, g) => g).filter((g) => identity("", g) !== now && !taken(identity("", g), who));
    const draw: Draw = free.length ? free[randomInt(free.length)] : (drawOf(who) ?? 0);
    return { name: drawn("en", draw), draw };
  }

  // Career results across rounds and restarts: the long-term ranking.
  // `points` is the sum of a career's round scores (ADR 0029); careers saved
  // before scores have it worked out from their profit when they load.
  // `recent` is the last RECENT round scores, oldest first, for the hall's chart (ADR 0078); careers saved before it start empty.
  // `feats` is the achievements earned, by name (ADR 0082); careers saved before them start with none.
  type Career = { name: string; draw?: Draw | null; rounds: number; profit: number; wins: number; busts: number; best: number; points: number; recent?: number[]; feats?: Feat[] };
  const RECENT = 20;
  const careerStore = storage.open<Record<string, Career>>(CAREER_FILE, { initial: () => ({}), validate: careerValid });
  const career = careerStore.read();
  // ADR 0038: names became given names alone, and the hall began again, once:
  // a marker beside it says it has. Careers saved after that are kept.
  const HALL_MARK = join(DATA_DIR, "hall-given-names");
  if (!existsSync(HALL_MARK)) {
    for (const k of Object.keys(career)) delete career[k];
    careerStore.write(career);
    writeFileSync(HALL_MARK, "1");
  }
  // ADR 0087: accounts moved from ¥1,000,000 to A$10,000, so a career's money saved in yen is divided by a hundred, once,
  // as a marker beside it records. Scores are percentages and stay as they are.
  const AUD_MARK = join(DATA_DIR, "careers-in-aud");
  if (!existsSync(AUD_MARK)) {
    for (const c of Object.values(career)) {
      c.profit = Math.round(c.profit / 100);
      c.best = Math.round(c.best / 100);
    }
    if (Object.keys(career).length) careerStore.write(career);
    writeFileSync(AUD_MARK, "1");
  }
  // a career saved before scores is scored from its profit, once its profit is in dollars
  for (const c of Object.values(career)) c.points ??= (c.profit / START) * 100;

  // Changes are saved once, just after the code that made them, however
  // many careers changed; a failed write is reported and the game goes on.
  let saving = false;
  function writeCareer(): void {
    try {
      careerStore.write(career);
      saving = false;
    } catch (error) {
      console.error("could not save the hall of fame:", error);
    }
  }
  repeat(() => { if (saving) writeCareer(); }, 5_000).unref();
  function saveCareer(): void {
    held = null;
    if (saving) return;
    saving = true;
    defer(() => saving && writeCareer());
  }

  // Only people who trade have careers, one per person across both modes.
  // A change is saved at once (the file is small), so a bust survives a
  // crash mid-round, and the top ten are worked out again only then.
  let fame: (Career & { key: string; average: number; ranked: boolean })[] = [];
  // The hall is for people: a house trader's row, from an older version or
  // put in by hand, is dropped when the server starts, and never ranked.
  for (const k of Object.keys(career)) if (bot(k)) delete career[k];
  function rank(): void {
    // Ranked by average score over enough rounds, then the newer players,
    // unranked, so the hall still shows who has begun (ADR 0029).
    // a career made only by an achievement, with no round finished and no bust, is not in the hall (ADR 0084)
    const { ranked, unranked } = hall(Object.entries(career).filter(([k, c]) => !bot(k) && (c.rounds > 0 || c.busts > 0)).map(([k, c]) => ({ key: k, ...c })));
    fame = [...ranked.map((r) => ({ ...r, ranked: true })), ...unranked.map((r) => ({ ...r, ranked: false }))].slice(0, 10);
  }
  rank();
  // The hall as a page is sent it, the same on every tab: each listed trader's achievements are public, as the hall
  // is (ADR 0085), only the names earned, and which row is the viewer's.
  const hallRows = () => fame.map(({ key: k, ...c }) => ({ key: k, ...c, recent: c.recent ?? [], feats: FEATS.filter((f) => c.feats?.includes(f)), face: faceAt(k) }));
  const hallFor = (me: string, rows = hallRows()) => rows.map(({ key: k, ...c }) => ({ ...c, you: k === me }));
  // Who a visitor is and what their desk account holds, as a round's page and the tutorial's are sent it. `as` is the
  // account's name on the desk, which is the visitor in a round and "me" in the tutorial; with no account, a fresh one.
  function youOn(desk: Desk, who: string, as = who) {
    const a = desk.players().includes(as) ? desk.account(as) : null;
    return {
      name: nameOf(who),
      draw: drawOf(who),
      named: named(who),
      face: faceOf(who),
      code: short(who),
      balance: a?.balance ?? START,
      equity: Math.round(a ? desk.equity(as) : START),
      pnl: Math.round(a ? desk.pnl(as) : 0),
      level: a?.pos ? Math.round(desk.level(as) * 100) : null,
      out: a?.out ?? false,
      // the credit line (ADR 0080): what is owed now, in whole dollars, and whether net worth is under zero
      debt: Math.round(a?.debt ?? 0),
      credit: Math.max(0, LIMIT - Math.round(a?.debt ?? 0)),
      broke: a ? desk.broke(as) : false,
      bankrupt: a ? desk.bankrupt(as) : false,
      cuts: a?.cuts ?? 0,
      // the margin in use: the one position's in a round, as Live sends the sum of its pairs'
      used: a?.pos?.margin ?? 0,
      pos: a?.pos ? { side: a.pos.side, entry: a.pos.entry, leverage: a.pos.leverage, margin: a.pos.margin, stop: a.pos.stop, take: a.pos.take, called: a.pos.called, pnl: Math.round(desk.pnl(as)), ...desk.lines(as) } : null,
    };
  }
  function record(who: string): Career | null {
    if (bot(who)) return null;
    keepFace(key(who));
    career[key(who)] ??= { name: nameOf(who), draw: drawOf(who), rounds: 0, profit: 0, wins: 0, busts: 0, best: 0, points: 0 };
    saveCareer();
    queueMicrotask(rank);
    return career[key(who)];
  }

  // Award achievements to a person (ADR 0082): each once, kept with their career, and said in the feed of the round
  // that earned it, so a room sees it happen. A house trader earns none.
  function award(m: Market, who: string, feats: Feat[]): void {
    if (bot(who) || !feats.length) return;
    const c = record(who)!;
    const had = new Set(c.feats ?? []);
    const fresh = feats.filter((f) => !had.has(f));
    if (!fresh.length) return;
    c.feats = [...had, ...fresh];
    saveCareer();
    for (const f of fresh) m.say(`${nameOf(who)} unlocked an achievement.`, "info", "feat", { who: short(who), feat: f });
  }
  return { bot, drawOf, nameOf, faceAt, faceOf, short, key, chosen, named, rename, reface, suggestion, RECENT, career, writeCareer, isSaving: () => saving, rank, hallRows, hallFor, youOn, record, award };
}
