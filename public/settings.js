import { SHARES } from "/ticket.js";
import { lineOf, setZone, zoneLines } from "/format.js";

// The theme, the settings, sound and music, given how the page words things, its state and leverage ladder through
// getters, the order choice it shapes, and how it redraws. Called where this code stood, so its listeners are added in
// the same order. The file's one top-level name is the factory, since the unit harness runs every module in one
// global scope with the page.
export function createSettings({ t, getState, getLadder, choice, mark, ticket, render, draw }) {
  const $ = (id) => document.getElementById(id);
  // Light or dark: the system's choice until the toggle is used, then the
  // toggle's, remembered in this browser. The chart reads its colours from
  // the theme, so it is redrawn at once.
  const dark = matchMedia("(prefers-color-scheme: dark)");
  const theme = () => document.documentElement.dataset.theme ?? (dark.matches ? "dark" : "light");
  // The button shows the sun in dark mode and the moon in light: what a
  // click switches to. Its name, for screen readers and the tooltip, says so.
  function label() {
    document.documentElement.dataset.modeShown = theme();
    const name = theme() === "dark" ? t("toLight") : t("toDark");
    for (const id of ["theme", "n-theme"]) {
      $(id).dataset.tip = theme() === "dark" ? "toLight" : "toDark";
      $(id).setAttribute("aria-label", name);
    }
  }
  const switchTheme = () => {
    const next = theme() === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try {
      localStorage.setItem("theme", next);
    } catch {
      // a private window: the choice lasts this visit
    }
    label();
    if (getState()) draw(getState());
  };
  $("theme").onclick = $("n-theme").onclick = switchTheme;
  dark.addEventListener("change", () => {
    label();
    if (getState()) draw(getState());
  });
  // Settings (ADR 0083, 0085), each kept in this browser: sound effects, off until chosen, made in the page with no
  // files, and a calm screen, the page's own reduced-motion rules on demand. Music and the theme keep their own buttons.
  const prefs = (() => {
    try {
      return { sound: false, calm: false, cvd: false, confirm: false, players: false, margin: 0.25, leverage: 30, zone: "", ...JSON.parse(localStorage.getItem("prefs") ?? "{}") };
    } catch {
      return { sound: false, calm: false, cvd: false, confirm: false, players: false, margin: 0.25, leverage: 30, zone: "" };
    }
  })();
  const savePrefs = () => {
    try {
      localStorage.setItem("prefs", JSON.stringify(prefs));
    } catch {
      // a private window: the choice lasts this visit
    }
  };
  // Settings offers every zone the browser knows by its time: the browser's own, then UTC+0 and east to +14 and west to -12,
  // each city under its offset. The offsets are as they are now, so a zone with summer time sits where its clock does.
  (() => {
    const select = $("set-zone");
    const browser = select.querySelector('option[value=""]');
    const lines = zoneLines().map((l) => Object.assign(document.createElement("option"), { value: l.value, textContent: `${l.offset} · ${l.cities.join(", ")}` }));
    select.replaceChildren(...(browser ? [browser] : []), ...lines);
  })();
  const showPrefs = () => {
    $("set-sound").setAttribute("aria-checked", String(prefs.sound));
    $("set-calm").setAttribute("aria-checked", String(prefs.calm));
    $("set-cvd").setAttribute("aria-checked", String(prefs.cvd));
    $("set-confirm").setAttribute("aria-checked", String(prefs.confirm));
    $("set-margin").value = String(prefs.margin);
    $("set-leverage").value = String(prefs.leverage);
    // a zone saved before the list was merged (Europe/Berlin) is no line's own zone, so the select shows the line it is on
    // now, and the choice itself is kept as it was, so the clock does not move
    const zoneSelect = $("set-zone");
    zoneSelect.value = prefs.zone;
    if (prefs.zone && zoneSelect.value !== prefs.zone) {
      const line = lineOf(Date.now(), prefs.zone);
      zoneSelect.value = [...zoneSelect.options].find((o) => o.textContent.startsWith(`${line} ·`))?.value ?? "";
    }
    setZone(prefs.zone);
    document.documentElement.classList.toggle("calm", prefs.calm);
    document.documentElement.classList.toggle("cvd", prefs.cvd);
  };
  showPrefs();
  for (const k of ["sound", "calm", "cvd", "confirm"]) $(`set-${k}`).onclick = () => {
    prefs[k] = !prefs[k];
    savePrefs();
    showPrefs();
    if (k === "sound" && prefs.sound) sound("fill");
    if (k === "cvd" && getState()) draw(getState());
  };
  // Where a new order starts, kept for this viewer: a margin the slider holds and a rung of the leverage ladder. It
  // applies at once to an order not yet shaped, and to every sit-down after.
  $("set-margin").onchange = () => {
    prefs.margin = Number($("set-margin").value);
    savePrefs();
    if (SHARES.includes(prefs.margin)) (choice.share = prefs.margin, mark(), getState() && ticket(getState()));
  };
  $("set-leverage").onchange = () => {
    prefs.leverage = Number($("set-leverage").value);
    savePrefs();
    if (getLadder().includes(prefs.leverage)) (choice.leverage = prefs.leverage, mark(), getState() && ticket(getState()));
  };
  // The time zone every time is shown in: the browser's own, or one chosen here, applied at once to the whole page.
  $("set-zone").onchange = () => {
    prefs.zone = $("set-zone").value;
    savePrefs();
    setZone(prefs.zone);
    if (getState()) render(getState());
  };
  $("settings-btn").onclick = () => $("settings").showModal();
  $("settings-close").onclick = () => $("settings").close();
  // A short tone for a moment: a click for a fill, a two-note chime for a profit, a low thud for a forced cut, a buzz
  // for a margin call. Made with the page's own audio, so nothing is fetched, and only once a player has turned it on.
  let audio = null;
  const TONES = { fill: [[880, 0.05]], win: [[660, 0.08], [990, 0.12]], cut: [[110, 0.35]], call: [[220, 0.12], [220, 0.12]] };
  // A wipe-out falls, from a low note to a lower one over half a second, rather than one flat thud: enough to feel the
  // floor give way, short and quiet, never a siren.
  const FALLS = { cut: [196, 55, 0.55] };
  function sound(kind) {
    if (!prefs.sound) return;
    try {
      audio ??= new AudioContext();
      let at = audio.currentTime;
      if (FALLS[kind]) {
        const [from, to, len] = FALLS[kind];
        const osc = audio.createOscillator();
        const gain = audio.createGain();
        osc.type = "triangle";
        osc.frequency.setValueAtTime(from, at);
        osc.frequency.exponentialRampToValueAtTime(to, at + len);
        gain.gain.setValueAtTime(0.14, at);
        gain.gain.exponentialRampToValueAtTime(0.001, at + len);
        osc.connect(gain).connect(audio.destination);
        osc.start(at);
        osc.stop(at + len);
        return;
      }
      for (const [freq, len] of TONES[kind]) {
        const osc = audio.createOscillator();
        const gain = audio.createGain();
        osc.type = kind === "cut" ? "triangle" : "sine";
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.12, at);
        gain.gain.exponentialRampToValueAtTime(0.001, at + len);
        osc.connect(gain).connect(audio.destination);
        osc.start(at);
        osc.stop(at + len);
        at += len + 0.03;
      }
    } catch {
      // no audio here; the game is the same without it
    }
  }

  // Optional background music (ADR 0020): off until the player turns it on,
  // and only then is the track fetched. The choice is remembered, but a
  // browser lets sound start only from a click, so a returning player who
  // left it on hears it from their first click anywhere on the page.
  const bgm = $("bgm");
  bgm.volume = 0.35;
  // In a margin call the music sinks behind a low-pass filter, muffled as if underwater, and opens again on recovery:
  // fear you hear, not see. The track is routed through the page's audio the first time it plays (a browser allows that
  // only after a click); if that fails the music plays as it always did, unfiltered. Calm screen leaves it alone.
  let lowpass = null;
  function routeMusic() {
    if (lowpass) return;
    try {
      audio ??= new AudioContext();
      lowpass = audio.createBiquadFilter();
      lowpass.type = "lowpass";
      lowpass.frequency.value = 20000;
      audio.createMediaElementSource(bgm).connect(lowpass).connect(audio.destination);
    } catch {
      lowpass = null;
    }
  }
  let afraid = false;
  function fear(on) {
    on = on && !prefs.calm;
    if (on === afraid || !lowpass || !audio) return;
    afraid = on;
    const f = lowpass.frequency;
    f.cancelScheduledValues(audio.currentTime);
    f.setValueAtTime(f.value, audio.currentTime);
    f.exponentialRampToValueAtTime(on ? 600 : 20000, audio.currentTime + 1.5);
    // the page marks the music as afraid, so a check (and a curious player's dev tools) can see the filter engage
    bgm.dataset.fear = String(on);
  }
  const musicLabel = () => {
    const on = !bgm.paused;
    for (const id of ["music", "n-music"]) {
      $(id).setAttribute("aria-pressed", String(on));
      $(id).dataset.tip = on ? "musicOff" : "musicOn";
      $(id).setAttribute("aria-label", t(on ? "musicOff" : "musicOn"));
    }
  };
  const remember = (on) => {
    try {
      localStorage.setItem("music", on ? "on" : "off");
    } catch {
      // a private window: the choice lasts this visit
    }
  };
  const toggleMusic = async () => {
    if (bgm.paused) {
      try {
        await bgm.play();
        remember(true);
      } catch {
        // the browser refused; the button stays off
      }
    } else {
      bgm.pause();
      remember(false);
    }
    musicLabel();
  };
  $("music").onclick = $("n-music").onclick = toggleMusic;
  bgm.addEventListener("play", () => {
    routeMusic();
    audio?.resume?.();
    musicLabel();
  });
  bgm.addEventListener("pause", musicLabel);
  try {
    if (localStorage.getItem("music") === "on") {
      addEventListener("pointerdown", function resume(e) {
        removeEventListener("pointerdown", resume, true);
        if (bgm.paused && !e.target.closest?.("#music, #n-music")) bgm.play().catch(() => {});
      }, true);
    }
  } catch {
    // no storage: music stays off
  }
  return { prefs, savePrefs, sound, fear, label };
}
