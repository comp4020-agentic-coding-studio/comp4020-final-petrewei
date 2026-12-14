import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { T } from "../public/i18n.js";
import { LESSONS } from "../src/tutorial.ts";

type Lang = "en" | "ja" | "zh";
const baseURL = "http://localhost:8187";
const lessonTitle = (lang: Lang, id: string): string => T[lang].lessons[id]?.title ?? LESSONS.find((l) => l.id === id)!.title;
async function join(page: Page, lang: Lang, tutorial = false) {
  const name = `Player${randomUUID().slice(0, 8)}`;
  await page.goto(`${baseURL}${lang === "en" ? "/" : `/${lang}/`}`);
  await expect(page.locator("#name-box")).toBeVisible();
  await page.locator("#name-input").fill(name);
  await page.locator(tutorial ? "#name-learn" : "#name-free").click();
  await expect(page.locator("#name-box")).not.toBeVisible();
  return name;
}

test("a newcomer learns to buy with the keyboard and can reach Close on a phone", async ({ page }, info) => {
  const lang = info.project.metadata.lang as Lang;
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await join(page, lang, true);
  const hint = page.locator("#step-hint");
  const play = page.locator("#lesson-play");
  const lessonCard = page.locator("#lesson");
  await expect(page.locator("#lesson-title")).toHaveText(lessonTitle(lang, "welcome"));
  // Opened, the tutorial waits stopped: nothing counts down, and only Play and the shape of the card say so.
  await expect(lessonCard).toHaveAttribute("data-transport", "stopped");
  await expect(hint).not.toBeVisible();
  await expect(page.locator("#lesson-task")).toHaveText(T[lang].ui.pressPlay);
  await expect(page.locator("#lesson-back")).toBeDisabled();
  await expect(page.locator("#lesson-skip")).toBeDisabled();
  await expect(page.locator("#lesson-stop")).toBeDisabled();
  await expect(play).toBeEnabled();
  await expect(page.locator(".transport button")).toHaveCount(4);
  // Play starts it, and the same key is now Pause, drawn differently
  await play.click();
  await expect(lessonCard).toHaveAttribute("data-transport", "playing");
  await expect(hint).toContainText(/9s|9秒/);
  await expect(play).toHaveAttribute("aria-label", T[lang].ui.tutorialPause);
  await expect(page.locator("#lesson-play .i-pause")).toBeVisible();
  await expect(page.locator("#lesson-play .i-play")).not.toBeVisible();
  const before = await hint.boundingBox();
  // Pause holds it, with the seconds still shown and the hint not moving
  await play.click();
  await expect(lessonCard).toHaveAttribute("data-transport", "paused");
  await expect(hint).toContainText(/\d+s|\d+秒/);
  expect((await hint.boundingBox())!.width).toBe(before!.width);
  await expect(page.locator("#lesson-task")).toHaveText(T[lang].ui.pausedTask);
  await expect(play).toHaveAttribute("aria-label", T[lang].ui.tutorialContinue);
  // the count does not move while paused
  const held = await hint.textContent();
  await page.waitForTimeout(2500);
  expect(await hint.textContent(), "the countdown is held while paused").toBe(held);
  // the keyboard: Space plays on, Escape stops and waits, from the page and not only from a button
  await page.locator("#chart").click({ position: { x: 5, y: 5 }, force: true });
  await page.keyboard.press("Space");
  await expect(lessonCard).toHaveAttribute("data-transport", "playing");
  await page.keyboard.press("Escape");
  await expect(lessonCard).toHaveAttribute("data-transport", "stopped");
  await expect(hint).not.toBeVisible();
  await expect(page.locator("#lesson-task")).toHaveText(T[lang].ui.pressPlay);
  await page.keyboard.press("Space");
  await expect(lessonCard).toHaveAttribute("data-transport", "playing");
  await page.locator("#lesson-skip").click();
  await expect(page.locator("#lesson-title")).toHaveText(lessonTitle(lang, "buy"));
  const leverage = page.getByRole("slider", { name: T[lang].ui.leverage, exact: true });
  await leverage.press("Home");
  await leverage.press("ArrowRight");
  await expect(page.locator("#lev-out")).toHaveText("3×");
  await leverage.press("ArrowLeft");
  await expect(page.locator("#lev-out")).toHaveText("1×");
  await page.locator("#buy").click();
  await expect(page.locator("#pos-row")).toBeVisible();
  await expect(page.locator("#lesson-title")).toHaveText(lessonTitle(lang, "take-profit"));
  const phone = info.project.name.endsWith("phone");
  if (phone) {
    await page.locator("footer").scrollIntoViewIfNeeded();
    const bar = page.locator("#position-bar");
    await expect(bar).toBeVisible();
    const bounds = await bar.boundingBox();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(844);
    await expect(page.locator("#mobile-close")).toBeEnabled();
  } else {
    await expect(page.locator("#position-bar")).not.toBeVisible();
  }
  await page.locator(phone ? "#mobile-close" : "#close").click();
  await expect(page.locator("#pos-row")).not.toBeVisible();
  // a close is a bubble and a sound to a sighted player; a screen reader hears it from a polite live region
  const said = page.locator("#announce");
  await expect(said).toHaveAttribute("aria-live", "polite");
  await expect(said, "the close is said aloud, with its money").toHaveText(/\d/);
  await expect(page.locator("#position-bar")).not.toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()!.width);
  await page.goto(baseURL + (lang === "en" ? "" : "/" + lang) + "/about");
  await expect(page.locator("header.top")).toBeVisible();
  await expect(page.locator("footer")).toBeVisible();
  const themeBefore = await page.locator("html").getAttribute("data-theme");
  await page.locator("#theme").click();
  expect(await page.locator("html").getAttribute("data-theme")).not.toBe(themeBefore);
  expect(errors).toEqual([]);
});

test("two independent players see orders, recover from offline and receive their own round results", async ({ page, browser }, info) => {
  const lang = info.project.metadata.lang as Lang;
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const name = await join(page, lang);
  const other = await browser.newContext({ viewport: page.viewportSize()! });
  try {
    const observer = await other.newPage();
    observer.on("pageerror", (error) => errors.push(error.message));
    await join(observer, lang);
    // Round selection lives beside the quote and is shared by both people.
    const state = async () => (await (await page.request.get(`${baseURL}/api/state`)).json());
    const replayPair = page.locator(".quote #rewind-pair");
    await expect(replayPair).toBeVisible();
    const initial = await state();
    expect(initial.rewindPlots.length).toBeGreaterThanOrEqual(19);
    await expect(replayPair.locator("option")).toHaveCount(initial.rewindPlots.length);
    // the menu lists every plot; three of them, first, middle and last, carry a choice to the other person, since
    // test/rounds.test.ts already chooses each one through the server
    const plots = initial.rewindPlots as { n: number }[];
    for (const plot of [plots[0], plots[Math.floor(plots.length / 2)], plots.at(-1)!]) {
      await page.waitForTimeout(300);
      await replayPair.selectOption(String(plot.n));
      await expect.poll(async () => (await state()).rewindPlot).toBe(plot.n);
      await expect(observer.locator("#rewind-pair")).toHaveValue(String(plot.n));
    }
    const raw = (await state()).prices.at(-1);
    await expect(page.locator("#price")).toHaveText(raw.toPrecision(5));
    expect((await replayPair.boundingBox())!.width).toBeLessThan(100);
    const clock = page.locator("#clock");
    expect((await clock.boundingBox())!.width).toBeLessThan(90);
    await page.locator('[data-mode="random"]').click();
    await observer.locator('[data-mode="random"]').click();
    const base = page.locator(".quote #pair-base");
    const quote = page.locator(".quote #pair-quote");
    await expect(base).toBeVisible();
    expect((await base.boundingBox())!.width).toBeLessThan(65);
    await expect(quote).toBeVisible();
    for (const [currency, select] of [["GBP", base], ["CHF", quote]] as const) {
      await page.waitForTimeout(300);
      await select.selectOption(currency);
      await expect.poll(async () => (await (await page.request.get(`${baseURL}/api/state?mode=random`)).json()).pair).toContain(currency);
    }
    await expect(observer.locator("#pair-base")).toHaveValue("GBP");
    await expect(observer.locator("#pair-quote")).toHaveValue("CHF");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()!.width);
    await page.locator('[data-mode="rewind"]').click();
    await observer.locator('[data-mode="rewind"]').click();
    await page.locator("#start").click();
    await expect(page.locator("#buy")).toBeEnabled();
    await expect(replayPair).toBeDisabled();
    await expect(page.locator("#lobby")).toHaveClass(/counting/);
    const popup = await page.locator("#lobby").boundingBox();
    const chart = await page.locator("#chart").boundingBox();
    expect(Math.abs(popup!.y + popup!.height / 2 - chart!.y - chart!.height / 2)).toBeLessThan(3);
    await expect(clock).toHaveAttribute("aria-label", /.+/);
    await page.locator("#leverage").press("Home");
    await page.locator("#buy").click();
    // ADR 0079: while trading, the clock names its units, a day and an hour, in the page's own language
    const units = { en: /^Day \d+\/\d+ \d+h$/, ja: /^\d+\/\d+日 \d+時$/, zh: /^\d+\/\d+天 \d+时$/ }[lang];
    await expect(clock).toHaveText(units);
    // ADR 0085: each exit's switch, name and distance share one line, over the track, not stacked under it
    const track = (await page.locator("#exits .exit-track").boundingBox())!;
    for (const k of ["sl", "tp"]) {
      const sw = (await page.locator(`#${k}-on .track`).boundingBox())!;
      const pct = (await page.locator(`#${k}-pct`).boundingBox())!;
      expect(Math.abs(pct.y + pct.height / 2 - (sw.y + sw.height / 2)), `${k} distance on its switch's line`).toBeLessThan(6);
      expect(pct.y + pct.height, `${k} above the track`).toBeLessThanOrEqual(track.y + 1);
    }
    const row = observer.locator("#traders li").filter({ hasText: name });
    await expect(row).toContainText("▲ 1×", { timeout: 1000 });
    // ADR 0078: each page lists its own trader first, then the other people, then the house traders
    for (const p of [page, observer]) {
      const kinds = await p.locator("#traders li").evaluateAll((rows) => rows.map((r) => (r.classList.contains("you") ? "you" : r.querySelector(".badge") && r.textContent!.includes("🤖") ? "bot" : "person")));
      expect(kinds[0]).toBe("you");
      // from the first house trader on, every row is one: no person is listed after a bot
      const firstBot = kinds.indexOf("bot");
      if (firstBot !== -1) expect(kinds.slice(firstBot).every((k) => k === "bot"), kinds.join(",")).toBe(true);
    }

    const chartTop = (await page.locator("#chart").boundingBox())!.y;
    await page.context().setOffline(true);
    const notice = page.locator("#connection");
    await expect(notice).toHaveText(T[lang].ui.connectionOffline);
    await expect(notice).toBeVisible();
    expect((await page.locator("#chart").boundingBox())!.y).toBe(chartTop);
    await expect(page.locator("#buy")).toBeDisabled();
    await expect(page.locator("#close")).toBeDisabled();
    await expect(page.locator("#mobile-close")).toBeDisabled();
    await expect(notice).toBeHidden({ timeout: 1500 });
    await expect(page.locator("#buy")).toBeDisabled();
    expect((await page.locator("#chart").boundingBox())!.y).toBe(chartTop);
    await page.context().setOffline(false);
    // the page shows this notice for one second, so asking for its text and then its visibility in two steps can
    // straddle its own timer on a busy machine; one retried check reads both at the same moment
    await expect.poll(async () => ({ shown: await notice.isVisible(), text: await notice.textContent() }), { intervals: [25], timeout: 5000 }).toEqual({ shown: true, text: T[lang].ui.connectionRestored });
    await expect(page.locator("#close")).toBeEnabled();
    await expect(notice).toBeHidden({ timeout: 1500 });
    await expect(row).toContainText("▲ 1×");
    // A returning connection kept the same account and the one order.
    const account = (await (await page.request.get(`${baseURL}/api/state`)).json()).you;
    expect(account.pos.leverage).toBe(1);
    // a new order puts in a quarter of the A$10,000 account by default
    expect(account.pos.margin).toBe(2_500);
    // Pause holds the shared chart; Resume works for another visitor too.
    await page.locator("#pause").click();
    await expect(page.locator("#paused")).toBeVisible();
    await expect(observer.locator("#paused")).toBeVisible();
    await expect(page.locator("#buy")).toBeDisabled();
    await observer.locator("#resume").click();
    await expect(page.locator("#paused")).toBeHidden();
    await expect(page.locator("#close")).toBeEnabled();
    // Finishing while paused must remove the pause popup for both visitors.
    await page.locator("#pause").click();
    await expect(page.locator("#paused")).toBeVisible();
    await expect(page.locator("#finish")).toBeVisible();
    page.once("dialog", (dialog) => dialog.accept());
    await page.locator("#finish").click();
    await expect(page.locator("#debrief")).toBeVisible();
    // the test server's bell lasts 4 s, too short for the checks below on a busy machine: they once outlived it, and
    // scrolling to a Dismiss already gone waited out the test. Hold keeps the bell open 30 s more, as a player would.
    await page.locator("#hold").click();
    await expect(page.locator("#debrief")).not.toHaveAttribute("open");
    await page.locator("#debrief summary").click();
    await expect(page.locator("#debrief-lines")).toBeVisible();
    await expect(page.locator("#debrief-lines")).toContainText(T[lang].ui.financingPaid);
    // the bell closes on a line in the show's voice, for a round you traded in, one of the language's own for how it went
    const quip = page.locator("#bell-quip");
    await expect(quip).toBeVisible();
    const all = Object.values(T[lang].bellLines).flat();
    expect(all, "one of the language's own closing lines").toContain((await quip.textContent())!.trim());
    // and the buttons under it are still reached, on a phone as on a desktop
    for (const id of ["#hold", "#dismiss"]) {
      await page.locator(id).scrollIntoViewIfNeeded();
      const box = (await page.locator(id).boundingBox())!;
      expect(box.y + box.height, `${id} is on screen`).toBeLessThanOrEqual(page.viewportSize()!.height);
    }
    await expect(observer.locator("#bell")).toBeVisible();
    await expect(page.locator("#paused")).toBeHidden();
    await expect(observer.locator("#paused")).toBeHidden();
    await expect(observer.locator("#debrief")).not.toBeVisible();
    const bell = (await (await page.request.get(`${baseURL}/api/state`)).json()).result;
    const mine = bell.ranking.find((r: { you: boolean }) => r.you);
    expect(bell.debrief.net).toBe(mine.balance);
    expect(bell.debrief.score).toBe(mine.score);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()!.width);
    await page.locator("#dismiss").click();
    await expect(page.locator("#start")).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await page.context().setOffline(false);
    await other.close();
  }
});

// The header has to hold at every zoom: 100% on a 1920 screen is 1920 css px, 125% is 1536, 150% is 1280
// and Edge's window at 150% is about 1263. Brand, tabs, who you are and the tools sit on one row, in that
// order, from 1010px up, the tabs in the exact middle of the header and who you are on the right, against
// the tools; only below that do the tabs drop to a row of their own. The tabs never lose their room, nothing
// runs over anything else, and a name too long for its place is cut with an ellipsis, in full on hover.
test("keeps the header on one row in order until it cannot fit, with the longest name", async ({ page }, info) => {
  const lang = info.project.metadata.lang as Lang;
  if (info.project.name.endsWith("phone")) test.skip(true, "the phone has its own layout");
  const kana = "あいうえおかきくけこさしすせそたちつてと";
  const longest = lang === "en" ? "W".repeat(16) + randomUUID().slice(0, 2) : lang === "ja" ? Array.from({ length: 9 }, () => kana[Math.floor(Math.random() * kana.length)]).join("") : "龙".repeat(7) + randomUUID().slice(0, 2);
  await page.setViewportSize({ width: 1536, height: 800 });
  await page.goto(`${baseURL}${lang === "en" ? "/" : `/${lang}/`}`);
  await page.locator("#name-input").fill(longest);
  await page.locator("#name-free").click();
  await expect(page.locator("#name-box")).not.toBeVisible();
  for (const width of [960, 1009, 1010, 1100, 1263, 1280, 1536, 1920]) {
    await page.setViewportSize({ width, height: 800 });
    const m = await page.evaluate(() => {
      const box = (s: string) => document.querySelector(s)!.getBoundingClientRect();
      const meets = (a: DOMRect, b: DOMRect) => a.left < b.right - 0.5 && a.right > b.left + 0.5 && a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5;
      const brand = box(".brand"), tabs = box(".tabs"), who = box("#whoami"), tools = box(".tools");
      return {
        oneRow: tabs.top < brand.bottom,
        inOrder: brand.right <= tabs.left + 0.5 && tabs.right <= who.left + 0.5 && who.right <= tools.left + 0.5,
        // the middle of the tabs is the middle of the window, and who you are ends where the tools begin
        centred: Math.abs((tabs.left + tabs.right) / 2 - innerWidth / 2) <= 1,
        whoAgainstTools: tools.left - who.right <= 20,
        overlap: [[brand, tabs], [tabs, who], [who, tools], [brand, tools]].some(([a, b]) => meets(a, b)),
        tabsCut: [...document.querySelectorAll(".tabs button")].some((b) => b.scrollWidth > b.clientWidth),
        logoCut: (document.querySelector(".logo") as HTMLElement).getBoundingClientRect().right > brand.right + 1,
        sideways: document.documentElement.scrollWidth > innerWidth,
      };
    });
    expect(m.overlap, `${width}: something runs over something else`).toBe(false);
    expect(m.tabsCut, `${width}: a tab is cut short`).toBe(false);
    expect(m.logoCut, `${width}: the logo is cut`).toBe(false);
    expect(m.sideways, `${width}: the page scrolls sideways`).toBe(false);
    if (width >= 1010) {
      expect(m.oneRow, `${width}: the tabs went to a row of their own with room for one row`).toBe(true);
      expect(m.inOrder, `${width}: the order is not brand, tabs, who you are, tools`).toBe(true);
      expect(m.centred, `${width}: the tabs are not in the middle of the header`).toBe(true);
      expect(m.whoAgainstTools, `${width}: who you are is not on the right, beside the tools`).toBe(true);
    } else expect(m.oneRow, `${width}: too narrow for one row, so the tabs go below`).toBe(false);
  }
});

// ADR 0040, 0043: on a phone who you are shares the first row with the logo and the tools, the tabs have the
// second, and the subtitle goes on a narrow phone so the name always shows.
test("keeps who you are on the first row of a phone, with the tabs below", async ({ page }, info) => {
  if (!info.project.name.endsWith("phone")) test.skip(true, "the desktop has its own header");
  const lang = info.project.metadata.lang as Lang;
  await join(page, lang);
  const m = await page.evaluate(() => {
    const box = (s: string) => document.querySelector(s)!.getBoundingClientRect();
    const brand = box(".brand"), who = box("#whoami"), tools = box(".tools"), tabs = box(".tabs");
    const sub = document.querySelector(".sub") as HTMLElement;
    return { sameRow: who.top < brand.bottom && tools.top < brand.bottom, tabsBelow: tabs.top >= Math.max(brand.bottom, who.bottom, tools.bottom) - 1, whoBeforeTools: who.right <= tools.left + 0.5, subShown: getComputedStyle(sub).display !== "none", wide: innerWidth, sideways: document.documentElement.scrollWidth > innerWidth };
  });
  expect(m.sameRow, "who you are and the tools share the logo's row").toBe(true);
  expect(m.whoBeforeTools, "who you are is beside the tools, not over them").toBe(true);
  expect(m.tabsBelow, "the tabs have the second row").toBe(true);
  expect(m.sideways, "the page scrolls sideways").toBe(false);
  if (m.wide <= 419) expect(m.subShown, "the subtitle goes on a narrow phone").toBe(false);
});

// ADR 0087: four tabs, each label whole in every language and on a phone, whichever is chosen; and Live's board
// shows on Live alone, the room's list on the others.
test("shows every tab's whole label, and Live's board only on Live", async ({ page }, info) => {
  const lang = info.project.metadata.lang as Lang;
  await join(page, lang);
  for (const m of ["rewind", "random", "live", "tutorial"]) {
    await page.locator(`[data-mode="${m}"]`).click();
    await expect(page.locator(`[data-mode="${m}"]`)).toHaveAttribute("aria-selected", "true");
    // a label cut inside its tab, or a tab run past the bar around them
    const cut = await page.evaluate(() => {
      const bar = document.querySelector(".tabs")!;
      const edge = bar.getBoundingClientRect();
      return [...bar.querySelectorAll("[role=tab]")].filter((t) => t.scrollWidth > t.clientWidth + 1 || t.getBoundingClientRect().right > edge.right + 0.5).map((t) => (t as HTMLElement).dataset.mode);
    });
    expect(cut, `labels cut on ${m}`).toEqual([]);
    if (m === "live") await expect(page.locator("#board")).toBeVisible();
    else await expect(page.locator("#board")).toBeHidden();
  }
});

// ADR 0088: each tab's player-facing name in the address opens it, and Live, once Simulation's first name, opens the
// real-prices tab it now names.
test("opens a tab from its name in the address", async ({ page }, info) => {
  const lang = info.project.metadata.lang as Lang;
  await join(page, lang);
  for (const [hash, mode] of [["rewind", "rewind"], ["flashback", "rewind"], ["random", "random"], ["sandbox", "random"], ["live", "live"]]) {
    await page.evaluate((h) => { location.hash = h; }, hash);
    await expect(page.locator(`[data-mode="${mode}"]`), `#${hash}`).toHaveAttribute("aria-selected", "true");
  }
});

// A popup closes from its top-right corner with a cross and from its bottom-right with Done, where a hand expects them;
// Done at the bottom-left, as it was, is where nothing is. Both close it, and Escape still does. Placed by the page's
// own styles, so it is measured in a real browser.
for (const [name, open, dialog] of [["Settings", "#settings-btn", "#settings"], ["Join on a phone", "#join-btn", "#join-box"], ["Medals", "#feats-mine", "#feats"]] as const) {
  test(`${name} closes from a cross at its top right and Done at its bottom right`, async ({ page }, info) => {
    const lang = info.project.metadata.lang as Lang;
    await join(page, lang);
    await page.evaluate(() => document.querySelectorAll(".panel.folded").forEach((p) => p.classList.remove("folded")));
    const box = page.locator(dialog);
    await page.locator(open).first().click();
    await expect(box).toBeVisible();
    const card = (await box.boundingBox())!;
    const cross = (await box.locator(".dialog-x").boundingBox())!;
    const done = (await box.locator('button[id$="-close"]').boundingBox())!;
    // the cross sits in the top-right corner of the card, the Done button in the bottom-right
    expect(cross.x + cross.width, "the cross is at the right").toBeGreaterThan(card.x + card.width - 48);
    expect(cross.y, "the cross is at the top").toBeLessThan(card.y + 48);
    expect(done.x + done.width, "Done is at the right").toBeGreaterThan(card.x + card.width - 48);
    expect(done.y + done.height, "Done is at the bottom").toBeGreaterThan(card.y + card.height - 48);
    // the cross is not the Done button, and the two do not overlap
    expect(cross.y + cross.height, "the cross is above Done").toBeLessThan(done.y);
    await expect(box.locator(".dialog-x")).toHaveAccessibleName(T[lang].ui.featsDone);
    await box.locator(".dialog-x").click();
    await expect(box).toBeHidden();
    await page.locator(open).first().click();
    await expect(box).toBeVisible();
    await box.locator('button[id$="-close"]').click();
    await expect(box).toBeHidden();
    await page.locator(open).first().click();
    await page.keyboard.press("Escape");
    await expect(box).toBeHidden();
  });
}

// Up and down in blue and orange, for a viewer who cannot tell green from red: one Settings switch, kept in this browser.
test("colour-blind colours turn the market's green and red to blue and orange, and stay", async ({ page }, info) => {
  const lang = info.project.metadata.lang as Lang;
  await join(page, lang);
  const buy = page.locator(".side.buy");
  const colour = () => buy.evaluate((el) => getComputedStyle(el).backgroundColor);
  const before = await colour();
  await page.locator("#settings-btn").click();
  await page.locator("#set-cvd").click();
  await expect(page.locator("#set-cvd")).toHaveAttribute("aria-checked", "true");
  const after = await colour();
  const [r, , b] = after.match(/\d+/g)!.map(Number);
  expect(after, "Buy changed colour").not.toBe(before);
  expect(b, "Buy is blue, not green").toBeGreaterThan(r);
  await page.reload();
  await expect(page.locator("html")).toHaveClass(/cvd/);
});

// The lesson number is a list of every lesson: a player who knows the basics goes straight to the one they want, and
// back, without stepping through the rest.
test("goes straight to any lesson from the lesson list, and back", async ({ page }, info) => {
  const lang = info.project.metadata.lang as Lang;
  await join(page, lang, true);
  const pick = page.locator("#lesson-n");
  await expect(pick, "it waits for Play, like the other track keys").toBeDisabled();
  await page.locator("#lesson-play").click();
  await expect(pick).toBeEnabled();
  await expect(pick.locator("option")).toHaveCount(LESSONS.length);
  await pick.selectOption("4");
  await expect(page.locator("#lesson-title")).toHaveText(lessonTitle(lang, LESSONS[4].id));
  await expect(pick).toHaveValue("4");
  await pick.selectOption("1");
  await expect(page.locator("#lesson-title")).toHaveText(lessonTitle(lang, LESSONS[1].id));
  // a keyboard arrows to a lesson without moving there, and goes with Enter
  await pick.focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(page.locator("#lesson-title"), "arrowing does not move").toHaveText(lessonTitle(lang, LESSONS[1].id));
  await page.keyboard.press("Enter");
  await expect(page.locator("#lesson-title")).toHaveText(lessonTitle(lang, LESSONS[3].id));
  await expect(page.locator("#error")).toHaveText("");
});

// ADR 0099: the language is chosen in Settings, not in the header; the choice is kept in a cookie the server reads, so the
// bare address then opens in it; and a language's own address always shows that language.
test("chooses the language in Settings, and the bare address then follows it", async ({ page, context }, info) => {
  const lang = info.project.metadata.lang as Lang;
  await join(page, lang);
  await expect(page.locator("header #lang, .tools #lang"), "the header no longer holds the language").toHaveCount(0);
  await page.locator("#settings-btn").click();
  const choose = page.locator("#settings #set-lang");
  await expect(choose, "Settings holds it").toBeVisible();
  await expect(choose, "set to the language the page is in").toHaveValue(lang);
  // each language chooses another, so across the three, English is chosen too: the case only the cookie can serve, as a
  // browser that asks for Japanese and is given English asked for it
  const target: Lang = { en: "ja", ja: "zh", zh: "en" }[lang] as Lang;
  const htmlLang = (l: Lang) => (l === "zh" ? "zh-CN" : l);
  await choose.selectOption(target);
  await page.waitForURL(baseURL + (target === "en" ? "/" : `/${target}/`));
  await expect(page.locator("html")).toHaveAttribute("lang", htmlLang(target));
  const saved = (await context.cookies()).find((c) => c.name === "lang");
  expect(saved?.value, "the choice is kept in the lang cookie").toBe(target);
  // the bare address opens in the chosen language
  await page.goto(baseURL + "/");
  await expect(page.locator("html")).toHaveAttribute("lang", htmlLang(target));
  // /ja/ and /zh/ are their language whatever is saved: a link means what it says. English has no such address, as its
  // own is the bare one, which follows the choice; English is chosen back in Settings, which saves it
  for (const own of ["ja", "zh"] as const) {
    await page.goto(baseURL + `/${own}/`);
    await expect(page.locator("html"), `/${own}/ ignores the saved ${target}`).toHaveAttribute("lang", htmlLang(own));
  }
});

// A popup focuses its first control when it opens, and a select takes the arrow keys: with the language first, one press
// of an arrow in a freshly opened Settings changed the language and loaded another page. Language is not the first control,
// so what a stray key does there is harmless.
test("a key pressed in a freshly opened Settings does not change the language", async ({ page }, info) => {
  const lang = info.project.metadata.lang as Lang;
  await join(page, lang);
  await page.locator("#settings-btn").click();
  await expect(page.locator("#settings")).toBeVisible();
  const first = await page.evaluate(() => document.activeElement?.id);
  expect(first, "the language is not what is focused on opening").not.toBe("set-lang");
  const path = new URL(page.url()).pathname;
  for (const key of ["ArrowDown", "ArrowUp", "ArrowRight", "ArrowLeft", "Space"]) await page.keyboard.press(key);
  await page.waitForTimeout(800);
  expect(new URL(page.url()).pathname, "still on the same address").toBe(path);
  await expect(page.locator("html")).toHaveAttribute("lang", lang === "zh" ? "zh-CN" : lang);
});

// The cross takes room from a popup's title, and the Medals title (a name and a count) is the tightest: with too much
// kept free for the cross, "My achievements" and "0 of 12" each broke onto two lines on an English phone.
test("the Medals title keeps its name and count on one line each", async ({ page }, info) => {
  const lang = info.project.metadata.lang as Lang;
  // a narrow phone, where the wrap showed: the popup 358 wide, not the 388 of a wider one, which hid it
  await page.setViewportSize({ width: 360, height: 760 });
  await join(page, lang);
  await page.evaluate(() => document.querySelectorAll(".panel.folded").forEach((p) => p.classList.remove("folded")));
  await page.locator("#feats-mine").first().click();
  await expect(page.locator("#feats")).toBeVisible();
  for (const id of ["#feats-who", "#feats-count"]) {
    const lines = await page.locator(id).evaluate((el) => el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight));
    expect(Math.round(lines), `${id} is one line`).toBe(1);
  }
  const count = (await page.locator("#feats-count").boundingBox())!;
  const cross = (await page.locator("#feats .dialog-x").boundingBox())!;
  expect(count.x + count.width, "the count stops short of the cross").toBeLessThanOrEqual(cross.x);
});

// A popup is as wide as the screen allows, and no wider: its content must not push past it, which on a phone showed as
// a sideways scrollbar with the title cut off and the cross scrolled away. The time-zone list holds long names, such as
// America/Argentina/ComodRivadavia, which set the width of its row until the control was allowed to shrink.
test("no popup scrolls sideways", async ({ page }, info) => {
  const lang = info.project.metadata.lang as Lang;
  await join(page, lang);
  await page.evaluate(() => document.querySelectorAll(".panel.folded").forEach((p) => p.classList.remove("folded")));
  for (const [open, dialog] of [["#settings-btn", "#settings"], ["#join-btn", "#join-box"], ["#feats-mine", "#feats"]] as const) {
    await page.locator(open).first().click();
    const box = page.locator(dialog);
    await expect(box).toBeVisible();
    const { client, scroll } = await box.evaluate((d) => ({ client: d.clientWidth, scroll: d.scrollWidth }));
    expect(scroll, `${dialog} content is no wider than the box`).toBeLessThanOrEqual(client);
    await page.keyboard.press("Escape");
    await expect(box).toBeHidden();
  }
});

// The tutorial is one player's own lesson, so it has no room to share: no join code is offered there, and a code made on
// another tab still opens the market it names. Hidden by the page's own styles, so it is read from a real browser.
test("offers no join code in the tutorial, and brings it back on a market", async ({ page }, info) => {
  const lang = info.project.metadata.lang as Lang;
  await join(page, lang);
  const share = page.locator("#join-btn");
  await expect(share).toBeVisible();
  await page.locator('[data-mode="tutorial"]').click();
  await expect(page.locator("body")).toHaveClass(/tutorial/);
  await expect(share).toBeHidden();
  await page.locator('[data-mode="rewind"]').click();
  await expect(share).toBeVisible();
});

test("shares the selected market with a newcomer and supports keyboard tab navigation", async ({ page, browser }, info) => {
  const lang = info.project.metadata.lang as Lang;
  // the QR code's library (52 KB) is fetched only when a room is shared, never on a plain visit
  const fetched: string[] = [];
  page.on("request", (r) => fetched.push(new URL(r.url()).pathname));
  await join(page, lang);
  expect(fetched, "no QR library on load").not.toContain("/qrcode.js");
  const tabs = page.getByRole("tablist");
  const rewind = tabs.locator('[data-mode="rewind"]');
  const random = tabs.locator('[data-mode="random"]');
  const live = tabs.locator('[data-mode="live"]');
  await rewind.focus();
  await page.keyboard.press("End");
  await expect(tabs.locator('[data-mode="tutorial"]')).toBeFocused();
  await expect(rewind).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowRight");
  await expect(random).toBeFocused();
  await expect(rewind).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Enter");
  await expect(random).toHaveAttribute("aria-selected", "true");

  await page.evaluate(() => history.replaceState(null, "", "?from=showcase"));
  await page.locator(".chart-panel > h2").click();
  await expect(page.locator("#chart")).toBeHidden();
  for (const mode of ["random", "live"]) {
    if (mode === "live") await live.click();
    const share = page.locator("#join-btn");
    await expect(share).toBeInViewport();
    await share.focus();
    await page.keyboard.press("Enter");
    const dialog = page.locator("#join-box");
    await expect(dialog).toBeVisible();
    const url = (await dialog.locator("#join-url").textContent())!;
    expect(url).toBe(baseURL + (lang === "en" ? "/" : `/${lang}/`) + "#" + mode);
    await expect(dialog.locator("#join-qr svg")).toBeVisible();
    expect(fetched.filter((f) => f === "/qrcode.js").length, "fetched once, when first shared").toBe(1);
    await page.keyboard.press("Escape");
    await expect(share).toBeFocused();

    const newcomer = await browser.newPage();
    try {
      await newcomer.goto(url);
      await expect(newcomer.locator("#name-box")).toBeVisible();
      await expect(newcomer.locator("#name-box")).toContainText(T[lang].ui.lobbyNote);
      await newcomer.locator("#name-input").fill(`Guest${randomUUID().slice(0, 8)}`);
      await expect(newcomer.locator("#name-free")).toContainText(T[lang].ui[mode]);
      await newcomer.locator("#name-free").click();
      await expect(newcomer.locator("#name-box")).toBeHidden();
      await expect(newcomer.locator(`[data-mode="${mode}"]`)).toHaveAttribute("aria-selected", "true");
    } finally {
      await newcomer.close();
    }
  }
});

// ADR 0095: a duel and an alert go through the page's own buttons to the server, which only a browser shows; the
// server's rules for both are checked in the unit tests.
test("challenges someone to a duel from the room, and sets and cancels a price alert in Live", async ({ page, browser }, info) => {
  const lang = info.project.metadata.lang as Lang;
  test.skip(info.project.name !== `${lang}-desktop`, "one viewport per language carries the clicks");
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await join(page, lang);
  const other = await browser.newContext({ viewport: page.viewportSize()! });
  try {
    const rival = await other.newPage();
    rival.on("pageerror", (error) => errors.push(error.message));
    const rivalName = await join(rival, lang);
    for (const p of [page, rival]) await p.locator('[data-mode="random"]').click();
    // the row is a control a keyboard reaches: focused and sent with Enter, as the rubric's top band tests
    const rivalRow = page.locator("#traders li.challengeable").filter({ hasText: rivalName });
    // the room redraws with every state; focusing can land on a row just replaced, so focus until it holds, and the page
    // then keeps it on that person's row through every redraw
    await expect(async () => {
      await rivalRow.focus();
      await expect(rivalRow).toBeFocused({ timeout: 300 });
    }).toPass({ timeout: 5_000 });
    await page.waitForTimeout(1_000);
    await expect(rivalRow, "still focused after the room has redrawn").toBeFocused();
    // Enter opens the rival's card (ADR 0100): their closed trades, none yet, and a Challenge, reached by Tab
    await page.keyboard.press("Enter");
    await expect(page.locator("#player-card")).toBeVisible();
    await expect(page.locator("#player-name")).toHaveText(rivalName);
    await expect(page.locator("#player-empty"), "no closed trades yet").toBeVisible();
    await expect(page.locator("#player-challenge")).toBeVisible();
    await page.locator("#player-challenge").focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("#player-card")).toBeHidden();
    await expect(rival.locator("#duel")).toBeVisible();
    await expect(rival.locator("#duel-accept")).toBeVisible();
    await rival.locator("#duel-accept").click();
    await expect(page.locator("#duel")).toBeVisible();
    await expect(page.locator("#duel-accept")).toBeHidden();
    await expect(page.locator("#traders li").filter({ hasText: rivalName }).locator(".badge", { hasText: "⚔" })).toBeVisible();
    await expect(page.locator("#error")).toHaveText("");
    // the bell decides it, and offers a rematch for the next round, which the rival accepts from the next lobby
    await page.locator("#start").click();
    await expect(page.locator("#finish")).toBeVisible({ timeout: 15_000 });
    page.once("dialog", (dialog) => dialog.accept());
    await page.locator("#finish").click();
    await expect(page.locator("#duel-result")).toBeVisible();
    await page.locator("#rematch").click();
    await expect(page.locator("#rematch")).toBeHidden();
    await expect(page.locator("#duel-result")).toContainText(rivalName);
    await page.locator("#dismiss").click();
    await expect(rival.locator("#duel-accept")).toBeVisible();
    await expect(page.locator("#error")).toHaveText("");
  } finally {
    await other.close();
  }
  await page.locator('[data-mode="live"]').click();
  await expect(page.locator("#alerts")).toBeVisible();
  // an alert is kept with a Live account, which a first trade opens
  await page.locator("#buy").click();
  await expect(page.locator("#error")).toHaveText("");
  const near = (Number(await page.locator("#alert-at").getAttribute("placeholder")) * 1.01).toPrecision(5);
  await page.locator("#alert-at").fill(near);
  await page.locator("#alert-set").click();
  await expect(page.locator("#alert-list li")).toHaveCount(1);
  await expect(page.locator("#alert-list li")).toContainText(near.slice(0, 4));
  await page.locator("#alert-list li button").click();
  await expect(page.locator("#alert-list li")).toHaveCount(0);
  await expect(page.locator("#error")).toHaveText("");
  expect(errors).toEqual([]);
});

// A slider's note is read whole at any width: on a phone it takes its own line under the label rather than an
// ellipsis, at the leverage's extremes and the whole margin, which only a browser can measure.
test("shows the leverage's and margin's notes whole, at either end of the slider", async ({ page }, info) => {
  const lang = info.project.metadata.lang as Lang;
  await join(page, lang);
  for (const mode of ["rewind", "live"]) {
    await page.locator(`[data-mode="${mode}"]`).click();
    await page.locator("#margin").focus();
    await page.keyboard.press("End");
    for (const key of ["End", "Home"]) {
      await page.locator("#leverage").focus();
      await page.keyboard.press(key);
      for (const id of ["fee-note", "margin-note"]) {
        const note = page.locator(`#${id}`);
        await expect(note).not.toHaveText("");
        expect(await note.evaluate((e) => e.scrollWidth <= e.clientWidth + 1), `${mode} ${key} ${id}: ${await note.textContent()}`).toBe(true);
      }
    }
  }
});

// The lesson list shows every lesson's title; the longer, show-style titles must still sit inside a phone's width.
test("the lesson list fits a phone with the show-style titles", async ({ page }, info) => {
  const lang = info.project.metadata.lang as Lang;
  await join(page, lang, true);
  await page.locator("#lesson-play").click();
  const pick = page.locator("#lesson-n");
  await expect(pick).toBeEnabled();
  const box = (await pick.boundingBox())!;
  expect(box.x + box.width, "the list is inside the viewport").toBeLessThanOrEqual(page.viewportSize()!.width);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()!.width);
  // every title, open in turn, keeps the page from scrolling sideways
  for (let i = 0; i < LESSONS.length; i++) {
    await pick.selectOption(String(i));
    await expect(page.locator("#lesson-title")).toHaveText(lessonTitle(lang, LESSONS[i].id));
    const b = (await pick.boundingBox())!;
    expect(b.x + b.width, `lesson ${i + 1}: the list stays in the viewport`).toBeLessThanOrEqual(page.viewportSize()!.width);
  }
});

// A folded panel shrinks to its heading, but the Closed Trades button sits on that heading's row and is how a player
// reads this round's trades, so folding must not take it away; and an open position can still be closed from a folded
// panel (on a phone, from the bar under the page; on a desktop, the panel opens again with one click).
test("folding the position panel keeps the Closed Trades button, and an open position can still be closed", async ({ page }, info) => {
  const lang = info.project.metadata.lang as Lang;
  const phone = info.project.name.endsWith("phone");
  await join(page, lang);
  await page.locator("#start").click();
  await expect(page.locator("#buy")).toBeEnabled({ timeout: 15_000 });
  try {
  await page.locator("#buy").click();
  await expect(page.locator("#pos-row")).toBeVisible();
  await page.locator(phone ? "#mobile-close" : "#close").click();
  await expect(page.locator("#history")).toBeVisible();
  const panel = page.locator('.panel[data-fold="position"]');
  // a player taps the heading's name, at its left; its middle and right belong to the Closed Trades button and the caret
  await panel.locator("> h2").click({ position: { x: 12, y: 10 } });
  await expect(panel, "the panel is folded").toHaveClass(/folded/);
  await expect(page.locator("#history-btn"), "Closed Trades is still there on the folded heading").toBeVisible();
  await expect(page.locator("#history-btn"), "the button says only its name, with no count beside it").toHaveText(T[lang].ui.historyTitle);
  const box = (await page.locator("#history-btn").boundingBox())!;
  const head = (await panel.locator("> h2").boundingBox())!;
  expect(box.y + box.height, "it sits within the heading's row, not below it").toBeLessThanOrEqual(head.y + head.height + 1);
  await page.locator("#history-btn").click();
  await expect(page.locator("#history-box")).toBeVisible();
  await page.keyboard.press("Escape");
  // a position opened while folded still has a Close within reach
  await page.locator("#buy").click();
  if (phone) {
    await expect(page.locator("#mobile-close")).toBeVisible();
    await expect(page.locator("#mobile-close")).toBeEnabled();
  } else {
    await panel.locator("> h2").click({ position: { x: 12, y: 10 } });
    await expect(page.locator("#close")).toBeVisible();
    await expect(page.locator("#close")).toBeEnabled();
  }
  } finally {
    // end the round for everyone and go back to the lobby, so the next project finds the room as a fresh one. It is sent
    // from the page, with the page's own cookie (the round's starter is the only one who may end it), as its buttons
    // would, since a button may be folded or off screen by now.
    // A round can only be ended once it is trading, and Buy is enabled during the five-second countdown too, so wait
    // for the room itself to say so.
    const act = (kind: string) => page.evaluate((k) => fetch("/api/act", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: k, mode: "rewind" }) }).then((r) => r.status), kind);
    await expect.poll(async () => (await (await page.request.get(`${baseURL}/api/state?mode=rewind`)).json()).phase, { timeout: 15_000 }).not.toBe("countdown");
    await act("finish");
    await act("dismiss");
  }
});

// A zone saved before the list was merged to one line per time (Europe/Berlin, no line's own zone) keeps the player's
// clock, and Settings shows the line it is on now, with the choice itself left as it was.
test("keeps a saved city's clock, and shows the line it is on in Settings", async ({ page }, info) => {
  const lang = info.project.metadata.lang as Lang;
  await page.addInitScript(() => localStorage.setItem("prefs", JSON.stringify({ zone: "Europe/Berlin" })));
  await join(page, lang);
  await page.locator("#settings-btn").click();
  const shown = await page.locator("#set-zone").evaluate((s: HTMLSelectElement) => s.options[s.selectedIndex].textContent);
  expect(shown, "the select shows the line Berlin is on, not browser time").toMatch(/^UTC\+[12] · /);
  expect(shown).toContain("Berlin");
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("prefs")!).zone);
  expect(saved, "the saved choice is left as it was").toBe("Europe/Berlin");
});

// Each panel's heading carries one button of its own (ADR 0100), on the heading's row: Feed, Players only; Hall of Fame,
// My achievements; Emergency Credit, Repay all. Each is a real button beside the heading, never inside it (the heading
// itself is the fold's button), stays when its panel is folded, and leaves the heading's own note readable.
test("puts a button on the Feed, Hall of Fame and Credit headings, beside the heading, kept when folded", async ({ page }, info) => {
  const lang = info.project.metadata.lang as Lang;
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await join(page, lang);
  // Repay all shows only while something is owed: start a round and draw a step
  await page.locator("#start").click();
  await expect.poll(async () => (await (await page.request.get(`${baseURL}/api/state?mode=rewind`)).json()).phase, { timeout: 15_000 }).toBe("trade");
  await page.locator("#credit-borrow").click();
  await expect(page.locator("#credit-repay-all")).toBeVisible();
  for (const [panel, id] of [["feed", "#feed-players"], ["fame", "#feats-mine"], ["credit", "#credit-repay-all"]] as const) {
    const section = page.locator(`.panel[data-fold="${panel}"]`);
    const head = section.locator("> h2");
    const button = page.locator(id);
    await expect(button, `${panel}: its button exists`).toHaveCount(1);
    expect(await button.evaluate((b) => !!b.closest("h2")), `${panel}: the button is not inside the heading`).toBe(false);
    await expect(button, `${panel}: shown`).toBeVisible();
    // both boxes from one layout: measured apart, a live round's feed can grow between them and move the panel
    const [b, h] = await button.evaluate((el, hd) => [el, hd!].map((n) => { const r = n.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; }), await head.elementHandle());
    expect(b.y >= h.y - 1 && b.y + b.height <= h.y + h.height + 1, `${panel}: on the heading's row (button ${JSON.stringify(b)}, heading ${JSON.stringify(h)})`).toBe(true);
    expect(b.x + b.width, `${panel}: inside the page`).toBeLessThanOrEqual(page.viewportSize()!.width);
    // the fold's caret stays at the heading's right end, to the right of the button, as on every other panel
    const caret = await head.evaluate((h) => { const r = h.getBoundingClientRect(); const cs = getComputedStyle(h, "::after"); return r.right - parseFloat(getComputedStyle(h).paddingRight) - parseFloat(cs.width); });
    expect(b.x + b.width, `${panel}: the button ends before the caret`).toBeLessThanOrEqual(caret + 1);
    // the heading's own note, where it has one, is not covered by the button
    const aside = head.locator(".aside");
    // (on a phone the hall's note gives way to its button, so a hidden note is not checked)
    if (await aside.count() && (await aside.first().isVisible())) {
      const a = (await aside.first().boundingBox())!;
      if (a.width > 0) expect(a.x + a.width <= b.x + 1 || a.x >= b.x + b.width - 1, `${panel}: the note and the button do not overlap`).toBe(true);
    }
    // folding the panel keeps the button, and pressing the button does not fold it
    await head.click({ position: { x: 12, y: 10 } });
    await expect(section).toHaveClass(/folded/);
    await expect(button, `${panel}: kept when folded`).toBeVisible();
    await head.click({ position: { x: 12, y: 10 } });
    await expect(section).not.toHaveClass(/folded/);
  }
  // Repay all pays the whole debt in one press, and goes when nothing is owed
  await page.locator("#credit-repay-all").click();
  await expect(page.locator("#credit-repay-all")).toBeHidden();
  // Players only leaves out the news and the house traders, and is kept for the next visit
  await page.locator("#feed-players").click();
  await expect(page.locator("#feed-players")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#feed li.k-news, #feed li.k-said")).toHaveCount(0);
  await page.reload();
  await expect(page.locator("#feed-players")).toHaveAttribute("aria-pressed", "true");
  await page.locator("#feed-players").click();
  // end the round so the next project finds the room fresh
  await page.evaluate(() => fetch("/api/act", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "finish", mode: "rewind" }) }));
  await page.evaluate(() => fetch("/api/act", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "dismiss", mode: "rewind" }) }));
  expect(errors).toEqual([]);
});

// ADR 0100: another person's row opens their card with their closed trades this round, asked for from the server; the
// card shows the trade they closed, with the same columns as your own Closed Trades, and nothing they keep open.
test("opens another player's card from the room, with the trade they closed", async ({ page, browser }, info) => {
  const lang = info.project.metadata.lang as Lang;
  test.skip(info.project.name !== `${lang}-desktop`, "one viewport per language carries the clicks");
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await join(page, lang);
  const other = await browser.newContext({ viewport: page.viewportSize()! });
  try {
    const rival = await other.newPage();
    rival.on("pageerror", (e) => errors.push(e.message));
    const rivalName = await join(rival, lang);
    await rival.locator("#start").click();
    await expect.poll(async () => (await (await rival.request.get(`${baseURL}/api/state?mode=rewind`)).json()).phase, { timeout: 15_000 }).toBe("trade");
    await rival.locator("#buy").click();
    await expect(rival.locator("#pos-row")).toBeVisible();
    await rival.locator("#close").click();
    await expect(rival.locator("#history")).toBeVisible();
    const row = page.locator("#traders li.opens").filter({ hasText: rivalName });
    await row.click();
    await expect(page.locator("#player-card")).toBeVisible();
    await expect(page.locator("#player-name")).toHaveText(rivalName);
    await expect(page.locator("#player-rows tr"), "the one trade the rival closed").toHaveCount(1);
    await expect(page.locator("#player-rows tr td").nth(3)).toHaveText((T[lang].ui.how as unknown as Record<string, string>).close);
    await page.locator("#player-close").click();
    await expect(page.locator("#player-card")).toBeHidden();
    // the round ends for the next project, as the rival started it
    for (const kind of ["finish", "dismiss"]) await rival.evaluate((k) => fetch("/api/act", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: k, mode: "rewind" }) }), kind);
  } finally {
    await other.close();
  }
  expect(errors).toEqual([]);
});

// One button between Random's and Live's two currency menus turns the pair round, CHF/GBP for GBP/CHF, in place of
// choosing both menus again. It is a real button the keyboard reaches, named in the page's language, it sits on the
// menus' row at either width, and the server takes the swap: Random's room shows it, and Live keeps it on a reload.
test("swaps the pair's two currencies with one button, in Random and Live", async ({ page }, info) => {
  const lang = info.project.metadata.lang as Lang;
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // the event stream 300 ms behind the replies, as the deployed app's can be: the reply to the swap then lands before
  // the state that carries it, which locally always comes first
  await page.addInitScript(() => {
    const Real = window.EventSource;
    window.EventSource = class extends Real {
      set onmessage(f: ((e: MessageEvent) => unknown) | null) { super.onmessage = f && ((e: MessageEvent) => void setTimeout(() => f.call(this, e), 300)); }
      get onmessage() { return super.onmessage; }
    };
  });
  await join(page, lang);
  const base = page.locator(".quote #pair-base"), quote = page.locator(".quote #pair-quote"), swap = page.locator(".quote #pair-swap");
  const pairNow = async () => `${await base.inputValue()}/${await quote.inputValue()}`;
  for (const mode of ["random", "live"] as const) {
    await page.locator(`[data-mode="${mode}"]`).click();
    await expect(swap, `${mode}: the swap button is shown`).toBeVisible();
    await expect(swap).toBeEnabled();
    expect(await swap.evaluate((b) => b.tagName), `${mode}: a real button`).toBe("BUTTON");
    await expect(swap).toHaveAttribute("aria-label", /\S/);
    // between the two menus, on their row
    const [b, s, q] = await swap.evaluate((el) => ["pair-base", "pair-swap", "pair-quote"].map((id) => { const r = document.getElementById(id)!.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }));
    expect(b.x + b.w <= s.x && s.x + s.w <= q.x, `${mode}: between the menus (${JSON.stringify([b, s, q])})`).toBe(true);
    expect(Math.abs(s.y + s.h / 2 - (b.y + b.h / 2)), `${mode}: on the menus' row`).toBeLessThan(3);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), `${mode}: no sideways scroll`).toBe(page.viewportSize()!.width);
    const before = await pairNow();
    const [from, to] = before.split("/");
    // every frame's pair from the press on, to catch the menus flashing back to the old pair before the server's
    // state catches up with the swap
    const record = () => page.evaluate(() => {
      const w = window as unknown as { seen: string[]; done: boolean };
      w.seen = []; w.done = false;
      const from = performance.now();
      // 1.5 s of frames: five times the stream's delay
      const look = () => { w.seen.push(`${(document.getElementById("pair-base") as HTMLSelectElement).value}/${(document.getElementById("pair-quote") as HTMLSelectElement).value}`); if (performance.now() - from < 1500) requestAnimationFrame(look); else w.done = true; };
      requestAnimationFrame(look);
    });
    const seen = async () => { await page.waitForFunction(() => (window as unknown as { done: boolean }).done); return page.evaluate(() => (window as unknown as { seen: string[] }).seen); };
    const steady = (frames: string[], was: string, now: string) => frames.slice(frames.indexOf(now)).every((f) => f !== was);
    // by the keyboard: Enter on the focused button
    await swap.focus();
    await record();
    await page.keyboard.press("Enter");
    await expect(base, `${mode}: the base is the old quote`).toHaveValue(to);
    await expect(quote, `${mode}: the quote is the old base`).toHaveValue(from);
    const frames = await seen();
    expect(steady(frames, before, `${to}/${from}`), `${mode}: no flash back to ${before} (${[...new Set(frames)].join(" → ")})`).toBe(true);
    if (mode === "random") await expect.poll(async () => (await (await page.request.get(`${baseURL}/api/state?mode=random`)).json()).pair).toBe(`${to}/${from}`);
    else {
      await page.reload();
      await page.locator('[data-mode="live"]').click();
      await expect(base, "live: the swap is kept on a reload").toHaveValue(to);
      await expect(quote).toHaveValue(from);
    }
    // pressed again, it turns back, as steadily
    await record();
    await swap.click();
    await expect(base).toHaveValue(from);
    await expect(quote).toHaveValue(to);
    const back = await seen();
    expect(steady(back, `${to}/${from}`, before), `${mode}: no flash on the way back (${[...new Set(back)].join(" → ")})`).toBe(true);
  }
  await expect(page.locator("#error")).toHaveText("");
  expect(errors).toEqual([]);
});

// ADR 0101: a Live page is sent its whole state once, then only what moved. Built up from those, after a pair switch and
// back and after going offline and returning, it shows the candles a page just sent the whole state shows; and another
// person's first trade reaches its feed as an update. The browser checks' prices stand still, so no update here carries
// a price: test/live-stream.test.ts rebuilds the state from updates while the newest price moves.
test("keeps Live's chart and feed whole when it is sent only what changed", async ({ page, browser }, info) => {
  const lang = info.project.metadata.lang as Lang;
  test.skip(info.project.name !== `${lang}-desktop`, "one viewport per language carries the two people");
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await join(page, lang);
  await page.locator('[data-mode="live"]').click();
  const base = page.locator(".quote #pair-base"), quote = page.locator(".quote #pair-quote");
  await expect(page.locator("#price")).not.toHaveText("—");
  await expect(base).not.toHaveValue("");
  await expect(quote).not.toHaveValue("");
  // built up from updates: a pair switch and back, then offline and back
  const [from, to] = [await base.inputValue(), await quote.inputValue()];
  await page.locator(".quote #pair-swap").click();
  await expect(base).toHaveValue(to);
  await page.locator(".quote #pair-swap").click();
  await expect(base).toHaveValue(from);
  await page.context().setOffline(true);
  await expect(page.locator("#buy")).toBeDisabled();
  await page.context().setOffline(false);
  await expect(page.locator("#buy")).toBeEnabled();
  const other = await browser.newContext({ viewport: page.viewportSize()! });
  try {
    // another person, on the same pair, from a whole state just sent
    const rival = await other.newPage();
    rival.on("pageerror", (e) => errors.push(e.message));
    const rivalName = await join(rival, lang);
    await rival.locator('[data-mode="live"]').click();
    await expect(rival.locator(".quote #pair-base")).toHaveValue(from);
    await expect(rival.locator(".quote #pair-quote")).toHaveValue(to);
    await expect(rival.locator("#price")).toHaveText((await page.locator("#price").textContent())!);
    // the same candles: the open, high, low and close under the pointer, at the chart's left, middle and right
    const box = (await page.locator("#chart").boundingBox())!;
    for (const at of [0.08, 0.5, 0.9]) {
      const read = async (p: Page) => {
        await p.locator("#chart").hover({ position: { x: box.width * at, y: box.height / 2 }, force: true });
        await expect(p.locator("#ohlc")).toBeVisible();
        return p.locator("#ohlc").textContent();
      };
      expect(await read(page), `the candle at ${at * 100}% of the chart, built from updates, is the whole state's`).toBe(await read(rival));
    }
    // their first trade reaches this page's feed, a field an update leaves out until it changes. (Not the board, which
    // lists the ten longest runs: by the last project, a new account is not among them.)
    await rival.locator("#buy").click();
    await expect(page.locator("#feed li").filter({ hasText: rivalName }), "the other person's trade reaches the feed").toHaveCount(1);
  } finally {
    await other.close();
  }
  await expect(page.locator("#error")).toHaveText("");
  expect(errors).toEqual([]);
});
