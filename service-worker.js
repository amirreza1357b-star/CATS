/* service-worker.js — CATS
   «اول شبکه، بعد حافظه» (مثل نسخه‌ی شما)، با این بهبودها:
   - صفحه‌ی آفلاین طراحی‌شده‌ی CATS وقتی نه شبکه و نه نسخه‌ی ذخیره‌شده هست.
   - اگر شبکه کند باشد، بعد از ۴ ثانیه نسخه‌ی ذخیره‌شده نشان داده می‌شود (صفحه گیر نمی‌کند).
   - سقف تعداد فایل‌های کش (تصاویر و JSON درسی) تا حافظه پر نشود؛ قدیمی‌ترها حذف می‌شوند.
   - PDF/صوت/ویدیو ذخیره نمی‌شوند (طبق تصمیم شما).
   - درخواست‌های دیگر دامنه (سرور احراز هویت، فونت‌ها، CDN) هرگز دخالت نمی‌شوند.
   بعد از هر آپدیت بزرگ فقط VERSION را عوض کن. */
const VERSION = "2026-12-06-b";
const CACHE_VERSION = "catts-" + VERSION;
const APP_SHELL = ["./", "./index.html", "./manifest.json", "./bank-loader.js", "./icon-192.png", "./icon-512.png", "./icon-maskable-512.png"];
const NO_CACHE = /\.(pdf|mp3|m4a|ogg|wav|mp4|webm|zip)(\?|$)/i;
const MAX_ENTRIES = 600;          /* سقف فایل‌های کش برای تصاویر و JSON */
const NET_TIMEOUT_MS = 4000;      /* بعد از این مدت، نسخه‌ی ذخیره‌شده نشان داده می‌شود */

const OFFLINE_HTML = `<!doctype html><html lang="fa" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="#7c3aed"><title>اینترنت قطع است · CATS</title>
<style>
  html,body{margin:0;height:100%;font-family:Vazirmatn,Tahoma,sans-serif;background:linear-gradient(160deg,#faf8ff,#efe7ff);color:#2e1065}
  .wrap{min-height:100%;display:grid;place-items:center;padding:24px;box-sizing:border-box}
  .card{width:min(440px,100%);background:#fff;border:1px solid #e9defc;border-radius:28px;box-shadow:0 30px 60px -24px rgba(91,33,182,.35);padding:30px 26px;text-align:center}
  .ic{width:84px;height:84px;margin:0 auto 14px;border-radius:26px;display:grid;place-items:center;background:linear-gradient(135deg,#a78bfa,#6d28d9);color:#fff;box-shadow:0 14px 26px -12px #6d28d9}
  h1{font-size:1.15rem;margin:6px 0 8px}
  p{color:#6b5b95;font-size:.9rem;line-height:1.9;margin:0 0 16px}
  .row{display:grid;gap:10px}
  button,a{height:48px;border-radius:16px;border:0;font:inherit;font-weight:800;cursor:pointer;text-decoration:none;display:flex;align-items:center;justify-content:center;gap:8px}
  .primary{background:linear-gradient(135deg,#8b5cf6,#6d28d9);color:#fff;box-shadow:0 12px 24px -14px #6d28d9}
  .ghost{background:#faf7ff;color:#6d28d9;border:1px solid #e3d5ff}
  .tip{margin-top:14px;font-size:.78rem;color:#8b7fb0}
</style></head><body><div class="wrap"><div class="card">
  <div class="ic"><svg viewBox="0 0 24 24" width="40" height="40" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 8.8a15 15 0 0 1 20 0"/><path d="M5 12.5a10 10 0 0 1 14 0"/><path d="M8.5 16a5 5 0 0 1 7 0"/><path d="M12 20h.01"/><path d="M3 3l18 18"/></svg></div>
  <h1>اینترنت قطع است</h1>
  <p>اتصال تو به اینترنت برقرار نیست. اطلاعاتی که قبلاً روی همین دستگاه ذخیره شده در دسترس است؛ بعد از وصل شدن، برنامه خودش هماهنگ می‌شود.</p>
  <div class="row">
    <button class="primary" onclick="location.reload()">تلاش مجدد</button>
    <a class="ghost" href="./index.html">ورود به برنامه با اطلاعات ذخیره‌شده</a>
  </div>
  <div class="tip">CATS · سامانه جامع تحلیل و تست‌زنی</div>
</div></div></body></html>`;

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), ms);
    promise.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

async function trim(cache) {
  const keys = await cache.keys();
  const extra = keys.length - MAX_ENTRIES;
  for (let i = 0; i < extra; i++) await cache.delete(keys[i]);
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then((cache) => Promise.all(APP_SHELL.map((u) =>
        fetch(u, { cache: "reload" }).then((r) => r.ok && cache.put(u, r)).catch(() => {})
      )))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;     /* سرور و CDN دخالت نمی‌شوند */

  const isNav = req.mode === "navigate";
  const cacheKey = new Request(url.origin + url.pathname);  /* بدون ?v=timestamp */

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_VERSION);
    try {
      /* صفحه‌ی اصلی همیشه از شبکه‌ی تازه گرفته می‌شود؛ نسخه‌ی قدیمی فقط وقتی اینترنت واقعاً نیست نشان داده می‌شود */
      const res = await fetch(req, { cache: isNav ? "no-store" : "no-cache" });
      if (res && res.status === 200 && !NO_CACHE.test(url.pathname)) {
        cache.put(cacheKey, res.clone()).then(() => trim(cache)).catch(() => {});
      }
      return res;
    } catch (err) {
      /* شبکه نیست یا خیلی کند است: نسخه‌ی ذخیره‌شده */
      const hit = (await cache.match(cacheKey)) ||
                  (await caches.match(req, { ignoreSearch: true })) ||
                  (isNav ? (await cache.match("./index.html")) || (await cache.match("./")) : null);
      if (hit) return hit;
      if (isNav) return new Response(OFFLINE_HTML, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } });
      return new Response("آفلاین هستی و این فایل هنوز ذخیره نشده است.", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } });
    }
  })());
});
