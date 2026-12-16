import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { gzipSync } from "node:zlib";
import { join } from "node:path";
import { ABOUT } from "../public/about.js";
import { T } from "../public/i18n.js";
import { renderMarkdown } from "./markdown.ts";
import { alternates, escape, FONTS, HTMLLANG, headerIn, LANGS, languageFor, type Lang, marketIn, prefix } from "./pages.ts";

// The site's fixed files and pages, read once at start: the market and about pages in each language, the scripts, the
// stylesheet, the README, the music and the operator's log page, with the headers each is sent with (see send).
export function createStatic({ read, ROOT }: { read: (file: string) => string; ROOT: string }) {
  // A page is sent fresh each time, since the server writes its words in. A script, the stylesheet or the icon is
  // the same until the next deploy: it carries a hash of its content, so a reload asks only whether it changed and is
  // told no in a few bytes, and it is sent gzipped, worked out once, to a browser that takes it.
  const packed = new Map<string, { tag: string; gz: Buffer }>();
  const send = (res: ServerResponse, [content, type]: [string, string], req?: IncomingMessage): void => {
    if (type === HTML) res.setHeader("content-security-policy", pagePolicy);
    if (type === HTML || !req) {
      res.writeHead(200, { "content-type": type, "cache-control": "no-store" });
      return void res.end(content);
    }
    let file = packed.get(content);
    if (!file) packed.set(content, (file = { tag: `"${createHash("sha256").update(content).digest("base64url").slice(0, 16)}"`, gz: gzipSync(content) }));
    const headers = { "content-type": type, "cache-control": "no-cache", etag: file.tag, vary: "accept-encoding" };
    if (req.headers["if-none-match"] === file.tag) {
      res.writeHead(304, headers);
      return void res.end();
    }
    if (/\bgzip\b/.test(String(req.headers["accept-encoding"] ?? ""))) {
      res.writeHead(200, { ...headers, "content-encoding": "gzip" });
      return void res.end(file.gz);
    }
    res.writeHead(200, headers);
    res.end(content);
  };

  const HTML = "text/html; charset=utf-8";

  const THEME = `<script>try { const t = localStorage.getItem("theme"); if (t === "light" || t === "dark") document.documentElement.dataset.theme = t; } catch {}</script>`;
  const aboutIn = (lang: Lang): string => {
    const a = ABOUT[lang];
    const body = a.sections.map(([h, ps]) => `<h2>${escape(h)}</h2>${ps.map((p) => `<p>${escape(p)}</p>`).join("")}`).join("");
    const others = LANGS.filter((l) => l !== lang).map((l) => `<a href="${prefix(l)}/about" hreflang="${HTMLLANG[l]}" lang="${HTMLLANG[l]}">${{ en: "English", ja: "日本語", zh: "简体中文" }[l]}</a>`).join(" · ");
    return `<!doctype html><html lang="${HTMLLANG[lang]}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(a.title)}</title>\n${alternates("about")}<link rel="icon" href="/favicon.svg" type="image/svg+xml">${FONTS}<link rel="stylesheet" href="/app.css">${THEME}</head><body class="readme about">${headerIn(lang, false)}<main><p class="logo">${escape(T[lang].ui.logo)}</p><h1>${escape(a.title)}</h1><p class="lead">${escape(a.lead)}</p>${body}<nav class="about-links"><a href="${prefix(lang)}/">${escape(a.back)}</a> · <a href="/readme/">${escape(a.readme)}</a></nav><p class="about-langs">${others}</p></main><footer>${escape(T[lang].ui.footer)}</footer><script type="module" src="/about-controls.js"></script></body></html>`;
  };
  const readme = `<!doctype html><html lang="en-AU"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>About Losscut!</title><link rel="icon" href="/favicon.svg" type="image/svg+xml">${FONTS}<link rel="stylesheet" href="/app.css">${THEME}</head><body class="readme"><main>${renderMarkdown(read("README.md"))}<p><a href="/">Back to the market</a></p></main><footer>${escape(T.en.ui.footer)}</footer></body></html>`;
  // The page's scripts, each served from public/ under its own name; one list, so a new module is one word here.
  const JS = "text/javascript; charset=utf-8";
  const SCRIPTS = ["requests", "dom", "transport", "account", "chart", "tutorial-ui", "effects", "share", "settings", "about-controls", "app", "format", "i18n", "names", "indicators", "avatars", "ticket", "art", "tips", "clauses", "plan", "view", "i18n-long", "qrcode"];
  const PAGES: Record<string, [string, string]> = {
    ...Object.fromEntries(SCRIPTS.map((n) => [`/${n}.js`, [read(`public/${n}.js`), JS]])),
    ...Object.fromEntries(LANGS.flatMap((l) => [[`${prefix(l)}/`, [marketIn(l), HTML]], [`${prefix(l)}/about`, [aboutIn(l), HTML]]])),
    "/app.css": [read("public/app.css"), "text/css; charset=utf-8"],
    "/favicon.svg": [read("public/favicon.svg"), "image/svg+xml"],
    // the README's architecture diagram at its path in the repo, so /readme/ and GitHub show the same image
    "/public/architecture.svg": [read("public/architecture.svg"), "image/svg+xml"],
    "/readme": [readme, HTML],
  };

  // The optional background music (ADR 0020), served as exact bytes, not
  // text, and in ranges, so a browser starts playing before the whole file
  // arrives and can seek. One fixed file: nothing else in the folder, and
  // no path a request names, is ever read.
  const BGM = readFileSync(join(ROOT, "public/audio/bgm.m4a"));
  // the README's screenshot, at its path in the repo, so /readme/ and GitHub show the same image
  const SHOT = readFileSync(join(ROOT, "public/screenshot.png"));
  function sendAudio(req: IncomingMessage, res: ServerResponse): void {
    const total = BGM.length;
    const head = { "content-type": "audio/mp4", "accept-ranges": "bytes", "cache-control": "public, max-age=86400" };
    const range = req.headers.range?.match(/^bytes=(\d*)-(\d*)$/);
    if (!range) {
      res.writeHead(200, { ...head, "content-length": total });
      return void res.end(req.method === "HEAD" ? undefined : BGM);
    }
    // bytes=a-b, bytes=a- (to the end), or bytes=-n (the last n)
    let start = range[1] === "" ? total - Number(range[2]) : Number(range[1]);
    let end = range[1] === "" || range[2] === "" ? total - 1 : Number(range[2]);
    start = Math.max(0, start);
    end = Math.min(end, total - 1);
    if (start > end || start >= total) {
      res.writeHead(416, { ...head, "content-range": `bytes */${total}` });
      return void res.end();
    }
    res.writeHead(206, { ...head, "content-range": `bytes ${start}-${end}/${total}`, "content-length": end - start + 1 });
    res.end(req.method === "HEAD" ? undefined : BGM.subarray(start, end + 1));
  }

  const LOG_PAGES: Record<string, [string, string]> = {
    "/log": [read("public/log.html"), HTML],
    "/log.js": [read("public/log.js"), "text/javascript; charset=utf-8"],
  };
  // Only the theme bootstrap and the log's module loader run inline.
  const scriptHashes = [...LOG_PAGES["/log"][0].matchAll(/<script(?: type="module")?>([\s\S]*?)<\/script>/g)]
    .map(([, script]) => "'sha256-" + createHash("sha256").update(script).digest("base64") + "'");
  const pagePolicy = [
    "default-src 'self'",
    "script-src 'self' " + scriptHashes.join(" "),
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");

  // The page an address serves. The bare address alone adapts (ADR 0099): to the language chosen in Settings, kept in the
  // `lang` cookie, else the browser's; /ja/ and /zh/ always show their own, so a link means what it says. Both are read
  // from the request as untrusted, and a cache is told the page depends on them.
  const pageFor = (pathname: string, req: IncomingMessage, res: ServerResponse): [string, string] | undefined => {
    if (pathname !== "/") return PAGES[pathname];
    res.setHeader("vary", "Accept-Language, Cookie");
    const chosen = req.headers.cookie?.match(/(?:^|;\s*)lang=([^;]*)/)?.[1];
    const lang = languageFor(chosen, req.headers["accept-language"]);
    return PAGES[`${prefix(lang)}/`];
  };
  return { HTML, send, PAGES, pageFor, sendAudio, SHOT, LOG_PAGES };
}
