// bank-loader.js — read-only import of the question bank from GitHub.
// Lives next to index.html (ES module). Never throws to the caller: every failure
// is logged with console.warn and the existing local data stays untouched.

export const DATA_BASE_URL =
  'https://raw.githubusercontent.com/amirreza1357b-star/CATTS-2/main/question-bank/';

const GRADE_FA = { 'grade-10': 'دهم', 'grade-11': 'یازدهم', 'grade-12': 'دوازدهم', 'konkur': 'کنکور' };
const LESSON_FA = {
  chemistry: 'شیمی', physics: 'فیزیک', math: 'ریاضی', geometry: 'هندسه',
  discrete: 'گسسته', statistics: 'آمار و احتمال'
};
const LEVELS = ['آسان', 'متوسط', 'سخت'];
const VERSION_KEY = 'remote_bank_version';
const blobCache = new Map();          // image url -> Promise<Blob>

/* ---------- IndexedDB helpers (same database the bank already uses) ---------- */
function req(r) { return new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
function done(tx) { return new Promise((res, rej) => { tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error); }); }

async function getSetting(db, k) {
  const r = await req(db.transaction('settings').objectStore('settings').get(k));
  return r ? r.v : null;
}
async function setSetting(db, k, v) {
  const tx = db.transaction('settings', 'readwrite');
  tx.objectStore('settings').put({ k, v });
  await done(tx);
}

/** Removes every record that came from GitHub (src === 'github'); local records are kept. */
async function removeRemote(db) {
  const tx = db.transaction(['items', 'sections', 'lessons'], 'readwrite');
  for (const name of ['items', 'sections', 'lessons']) {
    const store = tx.objectStore(name);
    await new Promise((res, rej) => {
      const cur = store.openCursor();
      cur.onsuccess = () => {
        const c = cur.result;
        if (!c) return res();
        if (c.value && c.value.src === 'github') c.delete();
        c.continue();
      };
      cur.onerror = () => rej(cur.error);
    });
  }
  await done(tx);
}

/* ---------- network helpers ---------- */
async function fetchJSON(url) {
  const r = await fetch(url, { cache: 'no-cache' });
  if (!r.ok) throw new Error('HTTP ' + r.status + ' for ' + url);
  return r.json();                    // invalid JSON throws here
}

/** Turns one JSON item into a bank item. Returns null (and warns) when unusable. */
function toItem(raw, idx, dir, label) {
  if (!raw || typeof raw !== 'object') { console.warn(`[bank] ${label} item ${idx + 1} skipped: not an object`); return null; }
  const key = Number(raw.key);
  if (!Number.isInteger(key) || key < 1 || key > 4) { console.warn(`[bank] ${label} item ${idx + 1} skipped: key must be 1–4`); return null; }
  const diff = Math.min(3, Math.max(1, Number(raw.diff) || 1));
  return {
    n: idx + 1,                                   // array order; JSON "n" is ignored on purpose
    topic: String(raw.topic || ''),
    level: LEVELS.includes(raw.level) ? raw.level : String(raw.level || ''),
    diff,
    c: key,                                       // correct option (bank field "c")
    summary: String(raw.summary || ''),
    explain: String(raw.explain || ''),
    qUrl: raw.image ? dir + raw.image : '',       // images are fetched lazily, never here
    aUrl: raw.answer_image ? dir + raw.answer_image : '',
    src: 'github'
  };
}

/**
 * Reads manifest.json and rebuilds the GitHub part of the bank when the manifest version changed.
 * Returns { changed, version, chapters, skipped }.
 */
export async function syncBankFromGitHub(db) {
  const result = { changed: false, version: null, chapters: 0, skipped: [] };
  let manifest;
  try {
    manifest = await fetchJSON(DATA_BASE_URL + 'manifest.json');
  } catch (e) {
    console.warn('[bank] manifest.json not loaded; keeping existing data.', e.message);
    result.error = e.message;
    return result;
  }
  const version = String(manifest.version || '');
  result.version = version;
  if ((await getSetting(db, VERSION_KEY)) === version) return result;   // cache hit

  // 1) read everything first, so a broken chapter cannot leave the bank half-written
  const plan = [];
  for (const lesson of manifest.lessons || []) {
    for (const book of lesson.books || []) {
      for (const ch of book.chapters || []) {
        const label = ch.file;
        try {
          const raw = await fetchJSON(DATA_BASE_URL + ch.file);
          if (!Array.isArray(raw)) throw new Error('questions.json is not an array');
          const dir = DATA_BASE_URL + ch.file.replace(/[^/]*$/, '');
          const items = raw.map((r, i) => toItem(r, i, dir, label)).filter(Boolean);
          plan.push({ slug: lesson.slug, grade: GRADE_FA[book.grade] || book.grade, book: book.name, name: ch.name, items });
        } catch (e) {
          console.warn(`[bank] chapter skipped: ${label} (${e.message})`);
          result.skipped.push(label);
        }
      }
    }
  }

  // 2) replace the GitHub part
  await removeRemote(db);
  const lessonIds = new Map();
  for (const c of plan) {
    if (!lessonIds.has(c.slug)) {
      const tx = db.transaction('lessons', 'readwrite');
      const id = await req(tx.objectStore('lessons').add({ name: LESSON_FA[c.slug] || c.slug, src: 'github', slug: c.slug }));
      await done(tx);
      lessonIds.set(c.slug, id);
    }
    const stx = db.transaction('sections', 'readwrite');
    const sectionId = await req(stx.objectStore('sections').add({
      lessonId: lessonIds.get(c.slug), grade: c.grade, book: c.book, name: c.name, src: 'github'
    }));
    await done(stx);
    const itx = db.transaction('items', 'readwrite');
    for (const it of c.items) itx.objectStore('items').add({ ...it, sectionId });
    await done(itx);
  }
  await setSetting(db, VERSION_KEY, version);
  result.changed = true;
  result.chapters = plan.length;
  return result;
}

/* ---------- lazy images: fetched only when the image is shown ---------- */
function getBlob(url) {
  if (!blobCache.has(url)) {
    blobCache.set(url, fetch(url, { cache: 'force-cache' }).then(r => {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.blob();
    }).catch(e => { blobCache.delete(url); throw e; }));
  }
  return blobCache.get(url);
}

async function loadImg(img) {
  const url = img.getAttribute('data-src');
  if (!url) return;
  img.removeAttribute('data-src');
  try {
    const blob = await getBlob(url);
    img.src = URL.createObjectURL(blob);
  } catch (e) {
    console.warn('[bank] image not loaded:', url, e.message);
    img.alt = 'تصویر در دسترس نیست';
  }
}

/** Watches the page: an <img data-src> loads when it becomes visible (opened question/answer). */
export function installLazyImages(root = document) {
  const io = new IntersectionObserver(entries => {
    for (const en of entries) if (en.isIntersecting) { io.unobserve(en.target); loadImg(en.target); }
  }, { rootMargin: '200px' });
  const watch = node => {
    if (node.nodeType !== 1) return;
    if (node.matches && node.matches('img[data-src]')) io.observe(node);
    node.querySelectorAll && node.querySelectorAll('img[data-src]').forEach(n => io.observe(n));
  };
  watch(root.body || root);
  new MutationObserver(ms => ms.forEach(m => m.addedNodes.forEach(watch))).observe(root.body || root, { childList: true, subtree: true });
}
