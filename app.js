'use strict';

/* =========================================================
   مذاكرتي — تطبيق مذاكرة طبية محلي (PWA)
   كل البيانات على الجهاز: IndexedDB. مفيش أي رفع لأي سيرفر.
   ========================================================= */

const BOXES = [0, 1, 3, 7, 14, 30, 60];
const DB_NAME = 'medstudy';
const DB_VERSION = 3;
const SCHEMA = 6;
const MAX_PDF_BYTES = 80 * 1024 * 1024;

/* ---------------- helpers ---------------- */
const $ = (sel, root) => (root || document).querySelector(sel);
const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[ch]));
}

function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function isoOf(date) {
    const pad = (n) => String(n).padStart(2, '0');
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
}

function todayISO() { return isoOf(new Date()); }

function addDays(iso, days) {
    const date = new Date(iso + 'T00:00:00');
    date.setDate(date.getDate() + days);
    return isoOf(date);
}

function daysFromToday(iso) {
    const a = new Date(todayISO() + 'T00:00:00').getTime();
    const b = new Date(iso + 'T00:00:00').getTime();
    return Math.round((b - a) / 86400000);
}

function toast(message, ms) {
    const node = $('#toast');
    node.textContent = message;
    node.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { node.hidden = true; }, ms || 2600);
}

/* ---------------- storage ---------------- */
let dbPromise = null;

function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, DB_VERSION);
        request.onupgradeneeded = () => {
            const database = request.result;
            if (!database.objectStoreNames.contains('books')) database.createObjectStore('books', { keyPath: 'id' });
            if (!database.objectStoreNames.contains('meta')) database.createObjectStore('meta');
            if (!database.objectStoreNames.contains('images')) database.createObjectStore('images', { keyPath: 'id' });
            if (!database.objectStoreNames.contains('files')) database.createObjectStore('files', { keyPath: 'id' });
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
    return dbPromise;
}

function requestPromise(request) {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

async function allBooks() {
    const database = await openDb();
    return requestPromise(database.transaction('books').objectStore('books').getAll());
}

async function saveBook(book) {
    const database = await openDb();
    const tx = database.transaction('books', 'readwrite');
    tx.objectStore('books').put(book);
    return new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
    });
}

async function removeBook(id) {
    const database = await openDb();
    const tx = database.transaction('books', 'readwrite');
    tx.objectStore('books').delete(id);
    return new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
    });
}

async function putImage(record) {
    const database = await openDb();
    const tx = database.transaction('images', 'readwrite');
    tx.objectStore('images').put(record);
    return new Promise((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); });
}
async function getImage(id) {
    const database = await openDb();
    return requestPromise(database.transaction('images').objectStore('images').get(id));
}
async function putFile(id, blob) {
    const database = await openDb();
    const tx = database.transaction('files', 'readwrite');
    tx.objectStore('files').put({ id, blob });
    return new Promise((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); });
}
async function getFile(id) {
    const database = await openDb();
    const rec = await requestPromise(database.transaction('files').objectStore('files').get(id));
    return rec && rec.blob;
}
async function removeFile(id) {
    const database = await openDb();
    const tx = database.transaction('files', 'readwrite');
    tx.objectStore('files').delete(id);
    return new Promise((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); });
}
async function bookSize(book) {
    let n = (book.pdfBytes || 0) + (book.text || '').length * 2;
    for (const p of (book.practical || [])) {
        try { const r = await getImage(p.imageId); if (r && r.blob) n += r.blob.size; } catch (e) { /* ignore */ }
    }
    return n;
}
function fmtMB(n) { return n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB'; }
async function allImages() {
    const database = await openDb();
    return requestPromise(database.transaction('images').objectStore('images').getAll());
}
async function removeImage(id) {
    const database = await openDb();
    const tx = database.transaction('images', 'readwrite');
    tx.objectStore('images').delete(id);
    return new Promise((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); });
}
function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = () => reject(r.error); r.readAsDataURL(blob); });
}
async function dataUrlToBlob(url) { return (await fetch(url)).blob(); }
async function shrinkImage(file) {
    const bitmap = await createImageBitmap(file);
    const max = 1400;
    const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return new Promise((resolve, reject) => canvas.toBlob((b) => b ? resolve(b) : reject(new Error('image')), 'image/jpeg', 0.82));
}

/* ---------------- difficulty ---------------- */
const LEVELS = ['easy', 'medium', 'hard'];
const LEVEL_LABEL = { easy: 'سهل', medium: 'متوسط', hard: 'صعب' };
function autoLevel(text) {
    const words = String(text || '').trim().split(/\s+/).filter(Boolean).length;
    return words <= 14 ? 'easy' : words <= 24 ? 'medium' : 'hard';
}
function getLevel(item, kind) {
    if (item.level) return item.level;
    if (kind === 'prac') return 'medium';
    if (kind === 'writ') return autoLevel(item.model);
    return autoLevel(kind === 'mcq' ? item.why : item.back);
}
function passLevel(item, kind) {
    return state.level === 'all' || getLevel(item, kind) === state.level;
}
function curLec(bookId) { return state.lecSel && state.lecSel.book === bookId ? state.lecSel.lec : 'all'; }
function lecOk(item, bookId) { return !bookId || curLec(bookId) === 'all' || item.lec === curLec(bookId); }
function lecCount(book, lecId) {
    return ['cards', 'mcqs', 'written', 'practical'].reduce((n, k) => n + (book[k] || []).filter((i) => i.lec === lecId).length, 0);
}
function pass(item, kind, bookId) { if (kind === 'prac' && item.pending) return false; return passLevel(item, kind) && lecOk(item, bookId); }
function lt(t) { return String(t || '').replace(/\s*[.·…]{3,}.*$/, ''); }
function levelChips() {
    const all = [['all', 'الكل']].concat(LEVELS.map((l) => [l, LEVEL_LABEL[l]]));
    return '<div class="chips" role="group" aria-label="الصعوبة">' + all.map(([key, label]) =>
        '<button type="button" class="chip' + (state.level === key ? ' on' : '') + '" data-level="' + key + '">' + label + '</button>').join('') + '</div>';
}
function bindChips() {
    $$('[data-level]').forEach((button) => {
        button.onclick = () => { state.level = button.dataset.level; render(); };
    });
}

async function getMeta(key, fallback) {
    const database = await openDb();
    const value = await requestPromise(database.transaction('meta').objectStore('meta').get(key));
    return value === undefined ? fallback : value;
}

async function setMeta(key, value) {
    const database = await openDb();
    const tx = database.transaction('meta', 'readwrite');
    tx.objectStore('meta').put(value, key);
    return new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
    });
}

/* turn one PDF page's text items into lines, keeping column gaps as " | " so
   lists and tables survive instead of collapsing into one long line */
function pageToText(content) {
    const items = (content.items || []).filter((it) => it && typeof it.str === 'string' && it.str.trim());
    const rows = [];
    items.forEach((it) => {
        const y = Math.round(it.transform[5]);
        const x = it.transform[4];
        let row = null;
        for (let i = rows.length - 1; i >= 0 && i >= rows.length - 6; i -= 1) {
            if (Math.abs(rows[i].y - y) <= 3) { row = rows[i]; break; }
        }
        if (!row) { row = { y, cells: [] }; rows.push(row); }
        row.cells.push({ x, w: it.width || 0, s: it.str });
    });
    rows.sort((a, b) => b.y - a.y);
    return rows.map((row) => {
        row.cells.sort((a, b) => a.x - b.x);
        let out = '';
        let prev = null;
        row.cells.forEach((cell) => {
            if (prev) {
                const gap = cell.x - (prev.x + prev.w);
                out += gap > 14 ? ' | ' : (gap > 1.5 ? ' ' : '');
            }
            out += cell.s;
            prev = cell;
        });
        return out.replace(/[ \t]{2,}/g, ' ').trim();
    }).filter(Boolean).join('\n');
}

/* ---------------- app state ---------------- */
const state = {
    books: [],
    settings: { cardsPerBook: 80, mcqsPerBook: 50, examDate: '' },
    level: 'all',
    lecSel: null,
    session: null,
};

/* ---------------- curated bank ---------------- */
function curatedBooks() {
    const src = typeof CuratedBank !== 'undefined' ? CuratedBank : null;
    return src && Array.isArray(src.books) ? src.books : [];
}

function curatedToBook(entry) {
    return {
        id: 'curated-' + entry.key,
        title: entry.title,
        curated: true,
        curatedVersion: entry.version || 1,
        addedAt: new Date('2026-01-01').toISOString(),
        text: '',
        lectures: (entry.lectures || []).map((l) => ({ id: l.id, title: l.title, page: l.page })),
        cards: [],
        written: [],
        practical: [],
        mcqs: (entry.items || []).map((item) => finishGenerated({
            id: item.id,
            stem: item.stem,
            options: item.options,
            answer: item.answer,
            why: item.why,
            optionWhy: item.optionWhy,
            topic: item.topic,
            lec: item.lec || undefined,
            ref: entry.short + ' — صفحة ' + item.page,
            source: 'curated',
            gen: genVersion(),
        })),
        written: (entry.written || []).map((w) => finishGenerated({
            id: w.id,
            q: w.q,
            model: w.model,
            kind: 'short',
            topic: w.topic,
            lec: w.lec || undefined,
            ref: entry.short + ' — صفحة ' + w.page,
            source: 'curated',
            gen: genVersion(),
        })),
        schema: SCHEMA,
        gen: genVersion(),
    };
}

async function seedCurated() {
    for (const entry of curatedBooks()) {
        const existing = state.books.find((b) => b.id === 'curated-' + entry.key);
        if (!existing) {
            const book = curatedToBook(entry);
            await saveBook(book);
            state.books.push(book);
            continue;
        }
        if ((existing.curatedVersion || 0) !== (entry.version || 1) || !(existing.mcqs || []).length) {
            const fresh = curatedToBook(entry);
            // keep his review history for items that still exist
            const history = new Map((existing.mcqs || []).map((m) => [m.id, m]));
            fresh.mcqs = fresh.mcqs.map((m) => {
                const old = history.get(m.id);
                return old ? Object.assign({}, m, { box: old.box || 0, due: old.due, seen: old.seen || 0, right: old.right || 0, wrong: old.wrong || 0, level: old.level || 'medium' }) : m;
            });
            fresh.addedAt = existing.addedAt;
            await saveBook(fresh);
            state.books = state.books.map((b) => (b.id === fresh.id ? fresh : b));
        }
    }
}

/* ---------------- generation ---------------- */
const STOP = new Set(('the a an and or of in on at to for with by from as is are was were be been being that this these those it its their his her ' +
    'which who whom whose when where why how not no can may might must should would could will shall do does did has have had also such than then there ' +
    'however therefore thus between within during after before above below more most less least other another each every both few many some any all').split(' '));








function shuffle(list) {
    const copy = list.slice();
    for (let i = copy.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
}

function finishGenerated(item) {
    return Object.assign({
        id: uid(), box: 0, due: todayISO(), seen: 0, level: item.level || 'medium', right: 0, wrong: 0,
    }, item);
}

function genVersion() {
    return (typeof StudyQuestions !== 'undefined' && StudyQuestions.version) || 0;
}

function generateForBook(book, settings) {
    const cap = settings || state.settings;
    if (typeof StudyQuestions === 'undefined') return { cards: [], mcqs: [], written: [] };
    const out = StudyQuestions.generate(book.text || '', { ref: book.title || '', due: todayISO() });
    return {
        cards: out.cards.slice(0, cap.cardsPerBook || 80).map(finishGenerated),
        mcqs: out.mcqs.slice(0, cap.mcqsPerBook || 50).map(finishGenerated),
        written: out.written.slice(0, cap.writtenPerBook || 25).map(finishGenerated),
    };
}

/* ---------------- lectures ---------------- */
function splitLectures(text, pageStarts) {
    const total = text.length;
    const re = /(?:^|\n|\s)(Chapter|Lecture|Unit|Section|Week|الفصل|المحاضرة|محاضرة|الباب)\s+(\d{1,3})\b[\s:.\-–—]*([^\n]{0,70})/gi;
    const hits = [];
    let expected = null;
    let match;
    while ((match = re.exec(text)) !== null) {
        const num = parseInt(match[2], 10);
        if (expected === null ? num > 3 : num !== expected) continue;
        expected = num + 1;
        const rest = (match[3] || '').replace(/\s*[.·…]{3,}.*$/, '').split(/\s+/).slice(0, 5).join(' ').replace(/[.:,;]+$/, '');
        hits.push({ idx: match.index + (match[0].match(/^\s/) ? 1 : 0), title: match[1] + ' ' + num + (rest ? ' - ' + rest : '') });
    }
    let parts = [];
    if (hits.length >= 2) {
        if (hits[0].idx > 800) parts.push({ title: 'مقدمة', start: 0, end: hits[0].idx });
        hits.forEach((h, i) => parts.push({ title: h.title, start: h.idx, end: i + 1 < hits.length ? hits[i + 1].idx : total }));
    } else {
        const words = text.split(/\s+/).length;
        if (words > 4500) {
            const chunks = Math.round(words / 2500);
            const size = Math.ceil(total / chunks);
            for (let i = 0; i < chunks; i += 1) parts.push({ title: 'جزء ' + (i + 1), start: i * size, end: Math.min(total, (i + 1) * size) });
        } else {
            parts.push({ title: 'الكتاب كله', start: 0, end: total });
        }
    }
    return parts.map((p) => ({ id: uid(), title: p.title, start: p.start, end: p.end, text: text.slice(p.start, p.end) }));
}

function lecForPage(book, page, pageStarts) {
    if (!pageStarts || !pageStarts.length || !book.lectures) return undefined;
    const offset = pageStarts[Math.min(page, pageStarts.length) - 1] || 0;
    const lec = book.lectures.find((l) => offset >= l.start && offset < l.end) || book.lectures[book.lectures.length - 1];
    return lec && lec.id;
}

function generateAll(book, settings) {
    const lectures = book.lectures && book.lectures.length ? book.lectures : [{ id: 'all', title: 'الكتاب كله', text: book.text }];
    const totalLen = lectures.reduce((n, l) => n + l.text.length, 0) || 1;
    const out = { cards: [], mcqs: [], written: [] };
    lectures.forEach((lec) => {
        const share = lectures.length === 1 ? 1 : Math.max(0.05, lec.text.length / totalLen);
        const scaled = {
            cardsPerBook: Math.max(6, Math.round(settings.cardsPerBook * share)),
            mcqsPerBook: Math.max(4, Math.round(settings.mcqsPerBook * share)),
            writtenPerBook: Math.max(3, Math.round((settings.writtenPerBook || 25) * share)),
        };
        const g = generateForBook({ text: lec.text }, scaled);
        ['cards', 'mcqs', 'written'].forEach((k) => g[k].forEach((item) => { item.lec = lec.id; out[k].push(item); }));
    });
    return out;
}

/* ---------------- counts ---------------- */
function bookCounts(book) {
    const cards = book.cards || [];
    const mcqs = book.mcqs || [];
    const today = todayISO();
    const dueCards = cards.filter((card) => (card.due || today) <= today).length;
    const dueMcqs = mcqs.filter((mcq) => (mcq.due || today) <= today).length;
    const allPracs = book.practical || [];
    const pracs = allPracs.filter((p) => !p.pending);
    const writs = book.written || [];
    const dueWrits = writs.filter((w) => (w.due || today) <= today).length;
    const duePracs = pracs.filter((p) => (p.due || today) <= today).length;
    const mastered = cards.filter((card) => (card.box || 0) >= 4).length;
    return { cards: cards.length, mcqs: mcqs.length, pracs: pracs.length, pending: allPracs.length - pracs.length, writ: writs.length, due: dueCards + dueMcqs + duePracs + dueWrits, dueCards, dueMcqs, duePracs, mastered };
}

function totalCounts() {
    return state.books.reduce((acc, book) => {
        const counts = bookCounts(book);
        acc.cards += counts.cards;
        acc.mcqs += counts.mcqs;
        acc.pracs += counts.pracs;
        acc.writ += counts.writ;
        acc.due += counts.due;
        acc.mastered += counts.mastered;
        return acc;
    }, { cards: 0, mcqs: 0, pracs: 0, writ: 0, due: 0, mastered: 0 });
}

/* ---------------- scheduling ---------------- */
function applyGrade(item, grade) {
    let box = item.box || 0;
    if (grade === 'again') box = 0;
    else if (grade === 'hard') box = Math.max(0, box - 1);
    else box = Math.min(BOXES.length - 1, box + 1);
    item.box = box;
    item.due = addDays(todayISO(), BOXES[box]);
    item.seen = (item.seen || 0) + 1;
    return item;
}

/* ---------------- router ---------------- */
function parseRoute() {
    const hash = location.hash.replace(/^#/, '') || '/';
    const parts = hash.split('/').filter(Boolean);
    if (parts.length === 0) return { name: 'library' };
    if (parts[0] === 'book') return { name: 'book', id: parts[1] };
    if (parts[0] === 'review') return { name: 'review' };
    if (parts[0] === 'schedule') return { name: 'schedule' };
    if (parts[0] === 'settings') return { name: 'settings' };
    if (parts[0] === 'session') return { name: 'session' };
    return { name: 'library' };
}

const TITLES = {
    library: 'مكتبتي',
    book: 'الكتاب',
    review: 'المراجعة',
    schedule: 'جدول المراجعة',
    settings: 'إعدادات',
    session: 'مراجعة',
};

function setTitle(title) {
    $('#screen-title').textContent = title;
    document.title = title + ' — مذاكرتي';
}

function setBack(visible) {
    const button = $('#back-btn');
    button.hidden = !visible;
    if (visible) button.onclick = () => history.back();
}

function markTab(name) {
    $$('.tabbar a').forEach((link) => {
        if (link.dataset.tab === name) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
    });
}

async function render() {
    const route = parseRoute();
    markTab(route.name === 'book' || route.name === 'session' ? (state.session && state.session.fromTab) || 'library' : route.name);

    if (route.name === 'library') return renderLibrary();
    if (route.name === 'book') return renderBook(route.id);
    if (route.name === 'review') return renderReview();
    if (route.name === 'schedule') return renderSchedule();
    if (route.name === 'settings') return renderSettings();
    if (route.name === 'session') return renderSession();
    return renderLibrary();
}

/* ---------------- library ---------------- */
function renderLibrary() {
    setTitle(TITLES.library);
    setBack(false);
    const main = $('#main');
    const counts = totalCounts();

    if (state.books.length === 0) {
        main.innerHTML = `
            <div class="empty">
                <span class="big">📚</span>
                <h2>مكتبتك فاضية</h2>
                <p class="muted">ضيف أول كتاب، والتطبيق هيطلع منه بطاقات وأسئلة اختيار من متعدد تقدر تراجعها لوحدها.</p>
            </div>
            <button class="btn primary" id="add-book">+ ضيف كتاب</button>
            <p class="muted small center" style="margin-top:16px">كل حاجة بتتحفظ على تليفونك بس، مفيش حاجة بتترفع على الإنترنت.</p>
        `;
    } else {
        main.innerHTML = `
            <div class="card flat">
                <div class="muted small" style="margin-bottom:8px">إجمالي مكتبتك</div>
                <div class="stats">
                    <div class="stat"><strong>${counts.cards}</strong><span>بطاقة</span></div>
                    <div class="stat"><strong>${counts.mcqs}</strong><span>سؤال</span></div>
                    <div class="stat"><strong>${counts.pracs}</strong><span>عملي</span></div>
                    <div class="stat"><strong>${counts.due}</strong><span>مستحق النهاردة</span></div>
                    <div class="stat"><strong>${counts.mastered}</strong><span>متقن</span></div>
                </div>
            </div>
            <button class="btn primary" id="add-book" style="margin-bottom:14px">+ ضيف كتاب</button>
            ${state.books.map((book) => {
                const bookStat = bookCounts(book);
                return `
                <button class="book-item" data-book="${book.id}">
                    <span class="book-cover">${esc((book.title || '؟').trim().charAt(0))}</span>
                    <span class="book-main">
                        <span class="book-title">${esc(book.title)}</span>
                        <span class="book-meta">${book.curated ? 'بنك أسئلة جاهز · ' : ''}${bookStat.cards} بطاقة · ${bookStat.mcqs} سؤال${bookStat.pracs ? ' · ' + bookStat.pracs + ' عملي' : ''}${bookStat.due ? ' · <span class="pill red">' + bookStat.due + ' مستحق</span>' : ''}</span>
                    </span>
                    <span style="color:var(--ink-4)">‹</span>
                </button>`;
            }).join('')}
        `;
    }

    $('#add-book').onclick = openAddBook;
    $$('.book-item').forEach((button) => {
        button.onclick = () => { location.hash = '#/book/' + button.dataset.book; };
    });
}

/* ---------------- add book ---------------- */
function openAddBook() {
    const modal = $('#modal');
    modal.hidden = false;
    modal.innerHTML = `
        <div class="sheet">
            <div class="sheet-head">
                <h2>ضيف كتاب</h2>
                <button class="close-x" type="button" id="close-sheet" aria-label="قفل">×</button>
            </div>
            <div class="field">
                <label for="book-title">اسم الكتاب</label>
                <input type="text" id="book-title" placeholder="مثال: Physiology — Cardiac">
            </div>
            <div class="field">
                <label for="book-file">ملف الكتاب (PDF أو TXT)</label>
                <input type="file" id="book-file" accept=".pdf,.txt,text/plain,application/pdf" class="file-drop">
                <p class="muted small" id="file-status"></p>
                <label class="check"><input type="checkbox" id="want-lec" checked> قسّم الكتاب لمحاضرات/فصول تلقائي</label>
                <label class="check"><input type="checkbox" id="want-figs" checked> اسحب الصور والأشكال من الـPDF واعمل منها أسئلة عملي</label>
            </div>
            <div class="field">
                <label for="book-text">أو الصق النص هنا</label>
                <textarea id="book-text" placeholder="الصق نص المحاضرة أو الفصل"></textarea>
            </div>
            <div class="btn-row">
                <button class="btn primary" id="save-book" type="button">ضيف وولّد الأسئلة</button>
                <button class="btn ghost" id="cancel-book" type="button">إلغاء</button>
            </div>
            <p class="muted small" style="margin-top:12px">بيتقرأ PDF نصي. لو الملف صور ممسوحة (سكانر) مش هيتقري.</p>
        </div>
    `;

    const close = () => { modal.hidden = true; modal.innerHTML = ''; };
    $('#close-sheet').onclick = close;
    $('#cancel-book').onclick = close;

    let extracted = '';
    let figs = [];
    let pageStarts = [];
    let pdfFile = null;
    $('#book-file').onchange = async (event) => {
        const file = event.target.files && event.target.files[0];
        if (!file) return;
        const status = $('#file-status');
        if (!state.settings.cardsPerBook) return;
        if (!/\.pdf$/i.test(file.name)) {
            extracted = await file.text();
            status.textContent = 'اتقرأ: ' + extracted.split(/\s+/).length + ' كلمة';
            if (!$('#book-title').value) $('#book-title').value = file.name.replace(/\.[^.]+$/, '');
            return;
        }
        if (typeof pdfjsLib === 'undefined') {
            status.textContent = 'قارئ الـPDF مش متحمّل (محتاج نت أول مرة). حوّل الملف لـTXT أو الصق النص.';
            return;
        }
        try {
            status.textContent = 'بيفتح الملف…';
            pdfFile = file;
            const buffer = await file.arrayBuffer();
            const pdf = await pdfjsLib.getDocument({ data: buffer }).promise;
            let text = '';
            figs = [];
            pageStarts = [];
            const seenImages = new Set();
            const wantFigs = $('#want-figs').checked && pdfjsLib.OPS;
            let scannedPages = 0;
            for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
                status.textContent = 'بيقرا صفحة ' + pageNumber + ' من ' + pdf.numPages + '…';
                const page = await pdf.getPage(pageNumber);
                const content = await page.getTextContent();
                pageStarts.push(text.length);
                text += pageToText(content) + '\n';
                if (wantFigs && figs.length < MAX_FIGS) {
                    try {
                        const res = await extractFigures(page, pageNumber, content, seenImages);
                        figs.push(...res.figs);
                        if (res.scanned) scannedPages += 1;
                    } catch (error) { /* skip figure extraction for this page */ }
                }
            }
            extracted = text;
            const words = text.split(/\s+/).filter(Boolean).length;
            status.textContent = 'اتقرأ ' + pdf.numPages + ' صفحة (' + words + ' كلمة)' + (wantFigs ? ' · ' + figs.length + ' صورة/شكل' : '') +
                (scannedPages > pdf.numPages / 2 || words < 40 * pdf.numPages * 0.1 ? ' · الملف شكله ممسوح ضوئي، النص مش هيتقري كويس' : '');
            if (!$('#book-title').value) $('#book-title').value = file.name.replace(/\.[^.]+$/, '');
        } catch (error) {
            status.textContent = 'مقدرتش أقرا الملف: ' + (error && error.message ? error.message : error);
        }
    };

    $('#save-book').onclick = async () => {
        const title = ($('#book-title').value || '').trim() || 'كتاب بدون اسم';
        const pasted = ($('#book-text').value || '').trim();
        const text = pasted.length > extracted.length ? pasted : extracted;
        if (text.length < 400) {
            toast('النص قصير جداً. ارفع ملف أكبر أو الصق نص أطول.');
            return;
        }
        const button = $('#save-book');
        button.disabled = true;
        button.textContent = 'بيولّد…';
        await new Promise((resolve) => setTimeout(resolve, 30));
        const book = {
            id: uid(),
            title,
            addedAt: new Date().toISOString(),
            text,
            cards: [],
            mcqs: [],
        };
        book.lectures = $('#want-lec').checked ? splitLectures(text, text === extracted ? pageStarts : []) : [{ id: uid(), title: 'الكتاب كله', start: 0, end: text.length, text }];
        const generated = generateAll(book, state.settings);
        book.cards = generated.cards;
        book.mcqs = generated.mcqs;
        book.written = generated.written;
        book.practical = [];
        book.schema = SCHEMA;
        if (text === extracted && pageStarts.length) book.pageStarts = pageStarts;
        if (text === extracted && pdfFile) {
            book.srcName = pdfFile.name;
            if (pdfFile.size <= MAX_PDF_BYTES) {
                try { await putFile(book.id, pdfFile); book.pdfBytes = pdfFile.size; } catch (e) { /* storage full: continue without the PDF */ }
            }
        }
        for (const fig of figs) {
            const imageId = uid();
            await putImage({ id: imageId, blob: fig.blob });
            const item = pracFromFig(fig, lecForPage(book, fig.page, text === extracted ? pageStarts : []));
            item.imageId = imageId;
            book.practical.push(item);
        }
        await saveBook(book);
        state.books.push(book);
        close();
        toast('اتضاف: ' + book.cards.length + ' بطاقة و' + book.mcqs.length + ' سؤال و' + book.written.length + ' مكتوب' + (book.practical.length ? ' و' + book.practical.filter((p) => !p.pending).length + ' صورة (+' + book.practical.filter((p) => p.pending).length + ' محتاجة تسمية)' : ''));
        location.hash = '#/book/' + book.id;
        render();
    };
}

/* ---------------- book view ---------------- */
function renderBook(id) {
    const book = state.books.find((entry) => entry.id === id);
    if (!book) { location.hash = '#/'; return; }
    setTitle(book.title);
    setBack(true);
    const counts = bookCounts(book);
    const F = (arr, kind) => (arr || []).filter((i) => pass(i, kind, book.id));
    const fcards = F(book.cards, 'card');
    const fDue = fcards.filter((c) => (c.due || todayISO()) <= todayISO()).length;
    const fm = F(book.mcqs, 'mcq').length;
    const fw = F(book.written, 'writ').length;
    const fp = F(book.practical, 'prac').length;
    const pendingList = (book.practical || []).filter((p) => p.pending);

    $('#main').innerHTML = `
        <div class="card">
            <div class="muted small">${book.cards.length} بطاقة · ${book.mcqs.length} سؤال · ${counts.writ} مكتوب · ${counts.pracs} عملي · ${counts.mastered} متقن</div>
            <h2 style="margin-top:6px">${esc(book.title)}</h2>
            <div class="muted small" id="size-line"></div>
            ${(book.lectures || []).length > 1 && !book.curated ? `
            <div class="field" style="margin:12px 0 4px">
                <label for="lec-select">المحاضرة / الفصل</label>
                <select id="lec-select">
                    <option value="all">كل المحاضرات (مراجعة نهائية للكتاب)</option>
                    ${book.lectures.map((l) => '<option value="' + l.id + '"' + (curLec(book.id) === l.id ? ' selected' : '') + '>' + esc(lt(l.title)) + ' (' + lecCount(book, l.id) + ')</option>').join('')}
                </select>
            </div>` : ''}
            ${(book.curated && (book.lectures || []).length) ? `
            <div class="muted small" style="margin:14px 0 2px">المحاضرات — اختار محاضرة وراجعها لوحدها</div>
            <div class="lec-list">
            ${book.lectures.map((l) => {
                const lm = (book.mcqs || []).filter((i) => i.lec === l.id).length;
                const lw = (book.written || []).filter((i) => i.lec === l.id).length;
                return `<div class="lec-row">
                    <div class="lec-info"><b>${esc(lt(l.title))}</b><div class="muted small">${lm} سؤال · ${lw} مكتوب</div></div>
                    <div class="btn-row">
                        <button class="btn" data-lec-mcq="${l.id}" ${lm ? '' : 'disabled'}>امتحان</button>
                        <button class="btn" data-lec-writ="${l.id}" ${lw ? '' : 'disabled'}>مكتوب</button>
                    </div>
                </div>`;
            }).join('')}
            </div>` : ''}
            <div class="muted small" style="margin:10px 0 6px">الصعوبة</div>
            ${levelChips()}
            <div class="btn-row">
                <button class="btn primary" id="study-cards" ${fcards.length ? '' : 'disabled'}>مراجعة بطاقات (${fDue}/${fcards.length})</button>
                <button class="btn" id="study-mcqs" ${fm ? '' : 'disabled'}>امتحان (${fm})</button>
            </div>
            <div class="btn-row" style="margin-top:10px">
                <button class="btn" id="study-writ" ${fw ? '' : 'disabled'}>مكتوب (${fw})</button>
                <button class="btn" id="study-prac" ${fp ? '' : 'disabled'}>عملي (${fp})</button>
                <button class="btn" id="add-prac">+ صورة عملي</button>
                <button class="btn" id="add-writ">+ سؤال مكتوب</button>
                <button class="btn" id="rescan-figs">أعد سحب الصور من PDF</button>
                <input type="file" id="rescan-file" accept="application/pdf,.pdf" hidden>
            </div>
            <div class="btn-row" style="margin-top:10px">
                ${book.curated ? '' : `<button class="btn ghost" id="reread">اقرأ الكتاب تاني (نص أنضف وأسئلة أحسن)</button>
                <button class="btn ghost" id="regen">حدّث الأسئلة (بيحافظ على اللي راجعته)</button>
                <button class="btn danger" id="delete-book">امسح الكتاب</button>`}
            </div>
        </div>
        ${pendingList.length ? `<div class="card">
            <h3>صور محتاجة تسمية (${pendingList.length})</h3>
            <p class="muted small">مفيش شرح لقيناه جنب الصور دي. اكتب تسمية أو شرح قصير لكل صورة وبتدخل المراجعة، أو امسحها لو مش مهمة.</p>
            <div id="pending-list"></div>
        </div>` : ''}
        <div class="card">
            <h3>أسئلة عملي (${counts.pracs})</h3>
            <div id="prac-list">${(book.practical || []).length ? '' : '<p class="muted small">ضيف صورة (سلايد، ECG، عينة) واكتب عليها أسئلة. الإجابات بتتخبى لحد ما تعرضها.</p>'}</div>
        </div>
        <div class="card">
            <h3>أسئلة مكتوبة (${counts.writ})</h3>
            <div>${(book.written || []).length ? (book.written || []).filter((w) => lecOk(w, book.id)).slice(0, 8).map((w) => `
                <p class="muted small" style="margin-bottom:8px"><bdi>${esc(w.q)}</bdi> <span class="lvl" data-lv="${getLevel(w, 'writ')}">${LEVEL_LABEL[getLevel(w, 'writ')]}</span></p>
            `).join('') : '<p class="muted small">مفيش أسئلة مكتوبة لسه. اضغط "ولّد تاني" أو ضيف سؤالك بنفسك.</p>'}</div>
        </div>
        <div class="card">
            <h3>بطاقات (${book.cards.length})</h3>
            <div id="cards-list">${book.cards.length ? book.cards.slice(0, 20).map((card) => `
                <p class="muted small" style="margin-bottom:8px"><bdi>${esc(card.front)}</bdi><br><span style="color:var(--ink)">${esc(card.back)}</span></p>
            `).join('') + (book.cards.length > 20 ? '<p class="muted small">وأول 20 بس هنا.</p>' : '') : '<p class="muted small">مفيش بطاقات لسه.</p>'}</div>
        </div>
        <div class="card">
            <h3>أسئلة (${book.mcqs.length})</h3>
            ${book.curated ? '<p class="muted small">دي أسئلة مكتوبة من الكتاب ومتراجعة واحدة واحدة، وتحت كل سؤال رقم الصفحة اللي جوابه منها.</p>' : '<p class="muted small">دي أسئلة مولّدة من كتابك على الجهاز، مش من البنك الجاهز.</p>'}
            ${book.mcqs.length < 8 ? '<p class="muted small">الكتاب ده نصه مش منظم كفاية عشان نطلع منه أسئلة كتير، وطلعنا ' + book.mcqs.length + ' بس. مش هنحط أسئلة ملهاش معنى عشان نكمّل العدد. جرّب «اقرأ الكتاب تاني» أو ضيف أسئلتك بنفسك.</p>' : ''}
            <div>${book.mcqs.length ? book.mcqs.slice(0, 10).map((mcq) => `
                <p class="muted small" style="margin-bottom:8px"><bdi>${esc(mcq.stem)}</bdi><br><span style="color:var(--teal-dark)">${esc(mcq.options[mcq.answer])}</span></p>
            `).join('') + (book.mcqs.length > 10 ? '<p class="muted small">وأول 10 بس هنا.</p>' : '') : '<p class="muted small">مفيش أسئلة لسه.</p>'}</div>
        </div>
    `;

    bindChips();
    $$('[data-lec-mcq]').forEach((button) => {
        button.onclick = () => { state.lecSel = { book: book.id, lec: button.dataset.lecMcq }; startSession('mcqs', book.id); };
    });
    $$('[data-lec-writ]').forEach((button) => {
        button.onclick = () => { state.lecSel = { book: book.id, lec: button.dataset.lecWrit }; startSession('written', book.id); };
    });
    const lecSelect = $('#lec-select');
    if (lecSelect) lecSelect.onchange = () => { state.lecSel = { book: book.id, lec: lecSelect.value }; render(); };
    $('#study-writ').onclick = () => startSession('written', book.id);
    $('#add-writ').onclick = () => openAddWritten(book);
    $('#study-prac').onclick = () => startSession('practical', book.id);
    $('#add-prac').onclick = () => openAddPractical(book);
    renderPracList(book);
    renderPending(book);
    if (book.curated) {
        const el = $('#size-line');
        if (el) el.textContent = 'بنك أسئلة مكتوب من الكتاب ومتراجع سؤال سؤال — مش محتاج ترفع الـPDF.';
    } else {
        bookSize(book).then((n) => { const el = $('#size-line'); if (el) el.textContent = 'المساحة على جهازك: ' + fmtMB(n) + (book.pdfBytes ? ' (الـPDF محفوظ، مش محتاج تختاره تاني)' : ' (الـPDF مش محفوظ: اضغط أعد سحب الصور مرة واختاره وهيتحفظ)'); });
    }
    $('#rescan-figs').onclick = async () => {
        const stored = await getFile(book.id).catch(() => null);
        if (stored) rescanFigures(book, stored); else $('#rescan-file').click();
    };
    $('#rescan-file').onchange = (event) => rescanFigures(book, event.target.files && event.target.files[0]);
    $('#study-cards').onclick = () => startSession('cards', book.id);
    $('#study-mcqs').onclick = () => startSession('mcqs', book.id);
    const delBtn = $('#delete-book');
    if (delBtn) delBtn.onclick = async () => {
        if (!confirm('تمسح "' + book.title + '" وكل بطاقاته وأسئلته؟')) return;
        for (const p of (book.practical || [])) await removeImage(p.imageId);
        await removeFile(book.id).catch(() => {});
        await removeBook(book.id);
        state.books = state.books.filter((entry) => entry.id !== book.id);
        location.hash = '#/';
        render();
    };
    const rereadBtn = $('#reread');
    if (rereadBtn) rereadBtn.onclick = async () => {
        const stored = await getFile(book.id).catch(() => null);
        if (!stored) { toast('ملف الـPDF مش متخزن على الجهاز. ضيف الكتاب تاني بنفس الملف.'); return; }
        if (typeof pdfjsLib === 'undefined') { toast('قارئ الـPDF مش متحمّل. افتح التطبيق وانت متصل بالنت مرة.'); return; }
        $('#reread').disabled = true;
        $('#reread').textContent = 'بيقرا…';
        try {
            const buffer = await stored.arrayBuffer();
            const pdf = await pdfjsLib.getDocument({ data: buffer }).promise;
            let text = '';
            const pageStarts = [];
            for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
                const page = await pdf.getPage(pageNumber);
                const content = await page.getTextContent();
                pageStarts.push(text.length);
                text += pageToText(content) + '\n';
            }
            if (text.length < 400) { toast('مقدرتش أقرا نص من الملف ده. شكله صور ممسوحة.'); return; }
            book.text = text;
            book.pageStarts = pageStarts;
            book.lectures = splitLectures(text, pageStarts);
            await upgradeBook(book, true);
            toast('اتقرأ تاني: ' + book.mcqs.length + ' سؤال و' + book.cards.length + ' بطاقة.');
            render();
        } catch (error) {
            toast('مشكلة في القراءة: ' + (error && error.message ? error.message : error));
        } finally {
            const btn = $('#reread');
            if (btn) { btn.disabled = false; btn.textContent = 'اقرأ الكتاب تاني (نص أنضف وأسئلة أحسن)'; }
        }
    };
    const regenBtn = $('#regen');
    if (regenBtn) regenBtn.onclick = async () => {
        await upgradeBook(book, true);
        toast('اتحدّث: ' + book.cards.length + ' بطاقة و' + book.mcqs.length + ' سؤال و' + (book.written || []).length + ' مكتوب. اللي راجعته اتحفظ.');
        render();
    };
}

/* ---------------- review hub ---------------- */
function renderReview() {
    setTitle(TITLES.review);
    setBack(false);
    const counts = totalCounts();
    const dueBooks = state.books.filter((book) => bookCounts(book).due > 0);

    $('#main').innerHTML = `
        <div class="card">
            <div class="muted small">مستحق النهاردة في كل الكتب</div>
            <div class="summary-num">${counts.due}</div>
            <div class="muted small" style="margin:12px 0 6px">الصعوبة (بتنطبق على المراجعة والامتحان)</div>
            ${levelChips()}
            <div class="btn-row" style="margin-top:12px">
                <button class="btn primary" id="final-review" ${counts.due === 0 ? 'disabled' : ''}>مراجعة شاملة</button>
                <button class="btn" id="final-exam">امتحان شامل</button>
                <button class="btn" id="final-writ" ${counts.writ === 0 ? 'disabled' : ''}>مكتوب شامل</button>
                <button class="btn" id="final-prac" ${counts.pracs === 0 ? 'disabled' : ''}>عملي شامل</button>
            </div>
            <p class="muted small" style="margin-top:10px">المراجعة الشاملة بتخلط البطاقات المستحقة من كل الكتب. الامتحان بياخد أسئلة من كل الكتب.</p>
        </div>
        ${state.books.length === 0 ? '<p class="muted center">ضيف كتاب الأول من "مكتبتي".</p>' : ''}
        ${dueBooks.length ? `
        <div class="card">
            <h3>مستحق في كل كتاب</h3>
            <table class="list">
                <tr><th>الكتاب</th><th>مستحق</th></tr>
                ${dueBooks.map((book) => `<tr><td>${esc(book.title)}</td><td>${bookCounts(book).due}</td></tr>`).join('')}
            </table>
        </div>` : ''}
    `;

    bindChips();
    const writButton = $('#final-writ');
    if (writButton) writButton.onclick = () => startSession('written', null);
    const pracButton = $('#final-prac');
    if (pracButton) pracButton.onclick = () => startSession('practical', null);
    const finalButton = $('#final-review');
    if (finalButton) finalButton.onclick = () => startSession('final', null);
    const examButton = $('#final-exam');
    if (examButton) examButton.onclick = () => startSession('finalExam', null);
}

/* ---------------- schedule ---------------- */
function renderSchedule() {
    setTitle(TITLES.schedule);
    setBack(false);
    const today = todayISO();
    const forecast = [];
    for (let offset = 0; offset < 14; offset += 1) {
        const day = addDays(today, offset);
        let count = 0;
        state.books.forEach((book) => {
            (book.cards || []).forEach((card) => { if ((card.due || today) === day) count += 1; });
            (book.mcqs || []).forEach((mcq) => { if ((mcq.due || today) === day) count += 1; });
            (book.practical || []).forEach((p) => { if (!p.pending && (p.due || today) === day) count += 1; });
            (book.written || []).forEach((w) => { if ((w.due || today) === day) count += 1; });
        });
        forecast.push({ day, count });
    }
    const max = Math.max(1, ...forecast.map((entry) => entry.count));
    const examDate = state.settings.examDate;

    $('#main').innerHTML = `
        <div class="card">
            <h3>الأسبوعين الجايين</h3>
            <div class="bars">
                ${forecast.map((entry) => `
                    <div class="bar" title="${entry.day}: ${entry.count}">
                        <i style="height:${Math.round((entry.count / max) * 100)}%"></i>
                        <span>${entry.day.slice(8)}</span>
                    </div>
                `).join('')}
            </div>
            <p class="muted small">الأرقام دي عدد البطاقات والأسئلة المستحقة كل يوم.</p>
        </div>
        <div class="card">
            <h3>امتحانك</h3>
            <div class="field">
                <label for="exam-date">تاريخ الامتحان (اختياري)</label>
                <input type="date" id="exam-date" value="${esc(examDate)}">
            </div>
            <p class="muted small" id="exam-note">${examDate ? 'فاضل ' + Math.max(0, daysFromToday(examDate)) + ' يوم. المعدل المطلوب: ' + (totalCounts().cards ? Math.ceil((totalCounts().cards * 3) / Math.max(1, Math.max(1, daysFromToday(examDate)))) : 0) + ' مراجعة في اليوم تقريباً.' : 'حدد التاريخ عشان يظهرلك المعدل المطلوب.'}</p>
        </div>
        <div class="card">
            <h3>كل كتاب</h3>
            ${state.books.length ? `<table class="list">
                <tr><th>الكتاب</th><th>بطاقات</th><th>متقن</th><th>مستحق</th></tr>
                ${state.books.map((book) => {
                    const counts = bookCounts(book);
                    return `<tr><td>${esc(book.title)}</td><td>${counts.cards}</td><td>${counts.mastered}</td><td>${counts.due}</td></tr>`;
                }).join('')}
            </table>` : '<p class="muted small">مفيش كتب.</p>'}
        </div>
    `;

    $('#exam-date').onchange = async (event) => {
        state.settings.examDate = event.target.value;
        await setMeta('settings', state.settings);
        renderSchedule();
    };
}

/* ---------------- settings ---------------- */
function renderSettings() {
    setTitle(TITLES.settings);
    setBack(false);
    const counts = totalCounts();
    $('#main').innerHTML = `
        <div class="card">
            <h3>البيانات</h3>
            <p class="muted small">${state.books.length} كتاب · ${counts.cards} بطاقة · ${counts.mcqs} سؤال · ${counts.pracs} عملي. الصور والبيانات كلها متخزنة على الجهاز ده بس.</p>
            <div class="btn-row">
                <button class="btn" id="export">صدّر نسخة احتياطية</button>
                <button class="btn" id="import">استورد نسخة</button>
            </div>
            <input type="file" id="import-file" accept="application/json" hidden>
            <div id="size-list" class="muted small" style="margin-top:10px"></div>
            <button class="btn" id="upd-now" style="margin-top:10px">حدّث التطبيق دلوقتي (النسخة ${APP_VERSION})</button>
            <p class="muted small">التحديث مش بيمسح كتبك ولا صورك.</p>
            <button class="btn danger" id="wipe" style="margin-top:10px">امسح كل البيانات</button>
        </div>
        <div class="card">
            <h3>التوليد</h3>
            <div class="field">
                <label for="cards-per">أقصى عدد بطاقات لكل كتاب</label>
                <input type="text" id="cards-per" inputmode="numeric" value="${state.settings.cardsPerBook}">
            </div>
            <div class="field">
                <label for="mcqs-per">أقصى عدد أسئلة لكل كتاب</label>
                <input type="text" id="mcqs-per" inputmode="numeric" value="${state.settings.mcqsPerBook}">
            </div>
            <button class="btn" id="save-settings">حفظ</button>
        </div>
        <div class="card">
            <h3>عن التطبيق</h3>
            <p class="muted small">الأسئلة والبطاقات بتتولّد من نص الكتاب على الجهاز نفسه (تعريفات وملء فراغات). مفيش إنترنت مطلوب بعد أول فتح. الملفات والبيانات مش بتخرج من تليفونك.</p>
        </div>
    `;

    $('#export').onclick = async () => {
        const images = [];
        for (const rec of await allImages()) images.push({ id: rec.id, data: await blobToDataUrl(rec.blob) });
        const payload = { version: 2, exportedAt: new Date().toISOString(), books: state.books, settings: state.settings, images };
        const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = 'medstudy-backup-' + todayISO() + '.json';
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 2000);
    };

    $('#import').onclick = () => $('#import-file').click();
    $('#import-file').onchange = async (event) => {
        const file = event.target.files && event.target.files[0];
        if (!file) return;
        try {
            const payload = JSON.parse(await file.text());
            if (!Array.isArray(payload.books)) throw new Error('ملف غير صالح');
            for (const img of (payload.images || [])) await putImage({ id: img.id, blob: await dataUrlToBlob(img.data) });
            for (const book of payload.books) {
                const existing = state.books.find((entry) => entry.id === book.id);
                if (existing) book.id = uid();
                await saveBook(book);
                state.books.push(book);
            }
            if (payload.settings) {
                state.settings = Object.assign(state.settings, payload.settings);
                await setMeta('settings', state.settings);
            }
            toast('اتضافت ' + payload.books.length + ' كتاب');
            render();
        } catch (error) {
            toast('مقدرتش أقرا الملف: ' + error.message);
        }
    };

    (async () => {
        let total = 0; const rows = [];
        for (const b of state.books) { const n = await bookSize(b); total += n; rows.push(esc(b.title) + ': ' + fmtMB(n)); }
        const el = $('#size-list');
        if (el) el.innerHTML = rows.join('<br>') + (rows.length ? '<br>الإجمالي: ' + fmtMB(total) : '');
    })();
    $('#upd-now').onclick = async () => { toast('بيتأكد من التحديث…'); if (await checkForUpdate(true)) applyUpdate(); };
    $('#wipe').onclick = async () => {
        if (!confirm('هتمسح كل الكتب والبطاقات والأسئلة من الجهاز. متأكد؟')) return;
        for (const rec of await allImages()) await removeImage(rec.id);
        for (const book of state.books) await removeBook(book.id);
        state.books = [];
        toast('اتمسح كله');
        render();
    };

    $('#save-settings').onclick = async () => {
        const cards = parseInt($('#cards-per').value, 10);
        const mcqs = parseInt($('#mcqs-per').value, 10);
        state.settings.cardsPerBook = Number.isFinite(cards) && cards > 0 ? Math.min(cards, 400) : 80;
        state.settings.mcqsPerBook = Number.isFinite(mcqs) && mcqs > 0 ? Math.min(mcqs, 300) : 50;
        await setMeta('settings', state.settings);
        toast('اتحفظ');
        render();
    };
}

/* ---------------- sessions ---------------- */
function startSession(mode, bookId) {
    const today = todayISO();
    const books = bookId ? state.books.filter((book) => book.id === bookId) : state.books;
    let items = [];

    if (mode === 'cards' || mode === 'final') {
        books.forEach((book) => {
            (book.cards || []).forEach((card) => {
                if ((card.due || today) <= today && pass(card, 'card', bookId)) items.push({ type: 'card', book, item: card });
            });
            if (mode === 'final') (book.written || []).forEach((w) => {
                if ((w.due || today) <= today && pass(w, 'writ', bookId)) items.push({ type: 'writ', book, item: w });
            });
            if (mode === 'final') (book.practical || []).forEach((p) => {
                if ((p.due || today) <= today && pass(p, 'prac', bookId)) items.push({ type: 'prac', book, item: p });
            });
        });
        items = shuffle(items).slice(0, 40);
        if (items.length === 0 && mode === 'cards') {
            books.forEach((book) => {
                (book.cards || []).forEach((card) => { if (pass(card, 'card', bookId)) items.push({ type: 'card', book, item: card }); });
            });
            items = shuffle(items).slice(0, 20);
        }
    }

    if (mode === 'mcqs' || mode === 'finalExam') {
        books.forEach((book) => {
            (book.mcqs || []).forEach((mcq) => { if (pass(mcq, 'mcq', bookId)) items.push({ type: 'mcq', book, item: mcq }); });
        });
        items = shuffle(items).slice(0, mode === 'finalExam' ? 20 : 12);
    }

    if (mode === 'written') {
        books.forEach((book) => {
            (book.written || []).forEach((w) => { if (pass(w, 'writ', bookId)) items.push({ type: 'writ', book, item: w }); });
        });
        items = shuffle(items).slice(0, 15);
    }

    if (mode === 'practical') {
        books.forEach((book) => {
            (book.practical || []).forEach((p) => { if (pass(p, 'prac', bookId)) items.push({ type: 'prac', book, item: p }); });
        });
        items = shuffle(items).slice(0, 20);
    }

    if (items.length === 0) {
        toast(state.level !== 'all' || (bookId && curLec(bookId) !== 'all') ? 'مفيش عناصر من النوع ده في المحاضرة/الصعوبة المختارة. غيّر الفلتر.' : 'مفيش حاجة للمراجعة. ضيف كتاب أو ولّد أسئلة.');
        return;
    }

    state.session = {
        mode,
        items,
        index: 0,
        flipped: false,
        answered: false,
        picked: null,
        right: 0,
        wrong: 0,
        startedAt: Date.now(),
        fromTab: parseRoute().name,
    };
    location.hash = '#/session';
}

function renderSession() {
    const session = state.session;
    if (!session) { location.hash = '#/review'; return; }
    setTitle(session.mode === 'cards' || session.mode === 'final' ? 'مراجعة بطاقات' : session.mode === 'practical' ? 'عملي' : session.mode === 'written' ? 'أسئلة مكتوبة' : 'امتحان');
    setBack(true);

    const main = $('#main');

    if (session.index >= session.items.length) {
        const total = session.right + session.wrong;
        const percent = total ? Math.round((session.right / total) * 100) : 0;
        main.innerHTML = `
            <div class="card center">
                <div class="summary-num">${session.right}/${total}</div>
                <p class="muted">${session.mode === 'cards' || session.mode === 'final' || session.mode === 'written' || session.mode === 'practical' ? 'اتراجع' : 'سؤال'}</p>
                ${total ? `<p>نسبة الصح <strong>${percent}%</strong></p>` : ''}
                <button class="btn primary" id="session-done">خلصت</button>
            </div>
        `;
        $('#session-done').onclick = () => {
            state.session = null;
            location.hash = '#/review';
        };
        return;
    }

    const current = session.items[session.index];
    const progress = Math.round((session.index / session.items.length) * 100);

    if (current.type === 'card') {
        const card = current.item;
        main.innerHTML = `
            <div class="progress"><i style="width:${progress}%"></i></div>
            <div class="muted small" style="margin-bottom:8px">${session.index + 1} من ${session.items.length} · ${esc(current.book.title)} ${levelBadge(card, 'card')}</div>
            <div class="card">
                <div class="face" dir="auto">${esc(card.front)}</div>
                ${session.flipped ? `
                    <div class="face back-face" dir="auto">${esc(card.back)}</div>
                    <div class="grade-row">
                        <button class="btn" data-grade="again">مش فاكر</button>
                        <button class="btn" data-grade="hard">بالعافية</button>
                        <button class="btn primary" data-grade="good">فاكر</button>
                    </div>
                ` : '<button class="btn primary" id="reveal">اعرض الإجابة</button>'}
            </div>
        `;
        if (!session.flipped) {
            $('#reveal').onclick = () => { session.flipped = true; renderSession(); };
        }
        $$('[data-grade]').forEach((button) => {
            button.onclick = async () => {
                const grade = button.dataset.grade;
                applyGrade(card, grade);
                await saveBook(current.book);
                if (grade === 'again') session.wrong += 1; else session.right += 1;
                session.flipped = false;
                session.index += 1;
                renderSession();
            };
        });
        return;
    }

    if (current.type === 'writ') {
        renderWrittenSession(session, current, progress);
        return;
    }

    if (current.type === 'prac') {
        renderPracSession(session, current, progress);
        return;
    }

    const mcq = current.item;
    main.innerHTML = `
        <div class="progress"><i style="width:${progress}%"></i></div>
        <div class="muted small" style="margin-bottom:8px">${session.index + 1} من ${session.items.length} · ${esc(current.book.title)} ${levelBadge(mcq, 'mcq')}</div>
        <div class="card">
            <div class="muted small" style="margin-bottom:6px">اختار إجابة واحدة صح</div>
            <div class="stem" dir="auto">${esc(mcq.stem)}</div>
            ${mcq.options.map((option, index) => {
                let stateAttr = '';
                if (session.answered) {
                    if (index === mcq.answer) stateAttr = 'right';
                    else if (index === session.picked) stateAttr = 'wrong';
                }
                return `<button class="opt" data-opt="${index}" data-state="${stateAttr}" ${session.answered ? 'disabled' : ''}>
                    <span class="key">${'abcd'[index]}</span><span class="txt" dir="auto">${esc(option)}</span>
                </button>`;
            }).join('')}
            ${session.answered ? `
                <div class="why" dir="auto">${esc(mcq.why)}</div>
                ${(mcq.optionWhy || []).some(Boolean) ? `<ul class="optwhy" dir="auto">${mcq.options.map((option, index) => (mcq.optionWhy && mcq.optionWhy[index]) ? `
                    <li data-kind="${index === mcq.answer ? 'right' : (index === session.picked ? 'wrong' : '')}"><b>${'abcd'[index]}</b> ${esc(mcq.optionWhy[index])}</li>` : '').join('')}</ul>` : ''}
                ${mcq.ref ? `<div class="muted small" style="margin-top:6px">${esc(mcq.ref)}</div>` : ''}
                <button class="btn primary" id="next-mcq" style="margin-top:12px">التالي</button>
            ` : ''}
        </div>
    `;

    if (!session.answered) {
        $$('[data-opt]').forEach((button) => {
            button.onclick = async () => {
                const picked = parseInt(button.dataset.opt, 10);
                session.picked = picked;
                session.answered = true;
                const correct = picked === mcq.answer;
                mcq.right = (mcq.right || 0) + (correct ? 1 : 0);
                mcq.wrong = (mcq.wrong || 0) + (correct ? 0 : 1);
                applyGrade(mcq, correct ? 'good' : 'again');
                await saveBook(current.book);
                if (correct) session.right += 1; else session.wrong += 1;
                renderSession();
            };
        });
    } else {
        $('#next-mcq').onclick = () => {
            session.answered = false;
            session.picked = null;
            session.index += 1;
            renderSession();
        };
    }
}

/* ---------------- boot ---------------- */
const itemKey = (i) => String(i.front || i.q || i.stem || '').replace(/\s+/g, ' ').trim().toLowerCase();
const reviewed = (i) => (i.seen || 0) > 0 || (i.box || 0) > 0 || i.kind === 'manual' || i.userLabel || i.source === 'manual';
// Regenerate. Anything the generator made is replaced wholesale - old
// fill-in-the-blank items never survive. Only his own items are kept.
const handmade = (i) => i.kind === 'manual' || i.source === 'manual' || i.userLabel || i.imageId;

async function upgradeBook(book, regenerate) {
    if (book.curated) return;
    if (!book.lectures || !book.lectures.length) book.lectures = splitLectures(book.text || '', book.pageStarts || []);
    if (regenerate) {
        const gen = generateAll(book, state.settings);
        ['cards', 'mcqs', 'written'].forEach((k) => {
            const kept = (book[k] || []).filter(handmade);
            const keys = new Set(kept.map(itemKey));
            const fresh = gen[k].filter((i) => !keys.has(itemKey(i)));
            book[k] = kept.concat(fresh);
        });
    }
    book.schema = SCHEMA;
    book.gen = genVersion();
    await saveBook(book);
}

async function boot() {
    try {
        state.settings = await getMeta('settings', state.settings);
        state.books = await allBooks();
        await seedCurated();
        state.books.sort((a, b) => (b.addedAt || '').localeCompare(a.addedAt || ''));
        for (const book of state.books) {
            let changed = false;
            (book.practical || []).forEach((p) => {
                if (p.source === 'pdf' && !p.userLabel) {
                    if (/^مفيش caption/.test(p.a || '')) { p.a = ''; p.pending = true; changed = true; }
                    if (/^إيه اللي في الشكل ده/.test(p.q || '')) { p.q = 'اتأمل الصورة وفتكر: إيه هي وإيه أهم حاجة عنها؟ (صفحة ' + p.page + ')'; changed = true; }
                }
            });
            if ((book.schema || 0) < SCHEMA) {
                if (!book.lectures || !book.lectures.length) book.lectures = splitLectures(book.text || '', book.pageStarts || []);
                book.schema = SCHEMA;
                changed = true;
            }
            const hasOld = !book.curated && ['cards', 'mcqs', 'written'].some((k) => (book[k] || []).some((i) => !handmade(i) && (i.gen || 0) !== genVersion()));
            if (changed) await saveBook(book);
            if (hasOld || (!book.curated && (book.gen || 0) !== genVersion())) await upgradeBook(book, true);
        }
    } catch (error) {
        $('#main').innerHTML = '<div class="card"><h2>مشكلة في التخزين</h2><p class="muted">المتصفح رافض يخزن البيانات. جرّب تفتح التطبيق في Chrome أو Safari عادي، مش من وضع التصفح المتخفي.</p></div>';
        return;
    }
    render();
}

document.addEventListener('click', async (event) => {
    const badge = event.target.closest && event.target.closest('[data-cyc]');
    if (!badge || !state.session) return;
    const current = state.session.items[state.session.index];
    if (!current) return;
    const item = current.item;
    const now = getLevel(item, current.type);
    item.level = LEVELS[(LEVELS.indexOf(now) + 1) % 3];
    await saveBook(current.book);
    badge.textContent = LEVEL_LABEL[item.level];
    badge.dataset.lv = item.level;
});

window.addEventListener('hashchange', render);
boot();

const APP_VERSION = 'v6';
function showUpdateBanner() {
    if (document.getElementById('upd-banner')) return;
    const bar = document.createElement('div');
    bar.id = 'upd-banner';
    bar.innerHTML = '<span>فيه نسخة أحدث من التطبيق</span><button type="button">حدّث دلوقتي</button>';
    bar.querySelector('button').onclick = () => applyUpdate();
    document.body.appendChild(bar);
}
async function applyUpdate() {
    try {
        const regs = navigator.serviceWorker ? await navigator.serviceWorker.getRegistrations() : [];
        await Promise.all(regs.map((r) => r.unregister()));
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
    } catch (e) {}
    location.reload();
}
async function checkForUpdate(manual) {
    try {
        const res = await fetch('sw.js?v=' + Date.now(), { cache: 'no-store' });
        const m = /medstudy-(v\d+)/.exec(await res.text());
        if (m && m[1] !== APP_VERSION) { showUpdateBanner(); return true; }
        if (manual) toast('أنت على أحدث نسخة (' + APP_VERSION + ').');
    } catch (e) {
        if (manual) toast('مقدرتش أتأكد. اتأكد من النت.');
    }
    return false;
}
if ('serviceWorker' in navigator) {
    window.addEventListener('load', async () => {
        try {
            const reg = await navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' });
            reg.update().catch(() => {});
        } catch (e) {}
        checkForUpdate(false);
    });
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
            checkForUpdate(false);
            navigator.serviceWorker.getRegistration().then((r) => r && r.update()).catch(() => {});
        }
    });
}


/* ---------------- practical (images) ---------------- */
function levelBadge(item, kind) {
    const lv = getLevel(item, kind);
    return '<button type="button" class="lvl" data-cyc="1" data-lv="' + lv + '" title="غيّر الصعوبة">' + LEVEL_LABEL[lv] + '</button>';
}

const urlCache = new Map();
async function imageUrl(imageId) {
    if (urlCache.has(imageId)) return urlCache.get(imageId);
    const rec = await getImage(imageId);
    if (!rec) return '';
    const url = URL.createObjectURL(rec.blob);
    urlCache.set(imageId, url);
    return url;
}

function pinsHtml(pins, showAnswers) {
    return (pins || []).map((pin, i) =>
        '<span class="pin' + (showAnswers ? ' shown' : '') + '" style="left:' + pin.x + '%;top:' + pin.y + '%">' + (i + 1) + '</span>').join('');
}

async function renderPracList(book) {
    const box = $('#prac-list');
    const labeled = (book.practical || []).filter((p) => !p.pending);
    if (!box || !labeled.length) return;
    box.innerHTML = '';
    for (const p of labeled) {
        const row = document.createElement('div');
        row.className = 'prac-row';
        const url = await imageUrl(p.imageId);
        row.innerHTML = '<img alt="" src="' + url + '"><div class="prac-main"><div dir="auto">' + esc(p.q || 'صورة عملي') + '</div><div class="muted small">' + (p.pins || []).length + ' دبوس · ' + LEVEL_LABEL[getLevel(p, 'prac')] + '</div></div><button class="btn sm edit" type="button">عدّل</button><button class="btn danger sm del" type="button">مسح</button>';
        row.querySelector('img').onclick = () => openViewer(url, p.pins, true);
        row.querySelector('.edit').onclick = async () => {
            const v = prompt('الإجابة / الشرح', p.a || '');
            if (v === null) return;
            p.a = v.trim();
            if (!p.a && !(p.pins || []).length) p.pending = true;
            p.userLabel = true;
            await saveBook(book);
            render();
        };
        row.querySelector('.del').onclick = async () => {
            if (!confirm('تمسح السؤال ده؟')) return;
            await removeImage(p.imageId);
            urlCache.delete(p.imageId);
            book.practical = book.practical.filter((x) => x.id !== p.id);
            await saveBook(book);
            render();
        };
        box.appendChild(row);
    }
}

function openAddPractical(book) {
    const modal = $('#modal');
    modal.hidden = false;
    modal.innerHTML = `
        <div class="sheet">
            <div class="sheet-head">
                <h2>سؤال عملي بصورة</h2>
                <button class="close-x" type="button" id="close-sheet" aria-label="قفل">×</button>
            </div>
            <div class="field">
                <label for="prac-file">الصورة (صورة، سلايد، ECG، عينة)</label>
                <input type="file" id="prac-file" accept="image/*" class="file-drop">
            </div>
            <div id="prac-stage" hidden>
                <p class="muted small">دوس على الصورة عشان تحط دبوس مرقم على الحاجة اللي عايز تسأل عنها.</p>
                <div class="pin-wrap" id="pin-wrap"><img id="prac-img" alt=""></div>
                <div id="pin-rows"></div>
            </div>
            <div class="field">
                <label for="prac-q">السؤال</label>
                <input type="text" id="prac-q" placeholder="مثال: اتعرف على الأجزاء المرقمة" dir="auto">
            </div>
            <div class="field">
                <label for="prac-a">الإجابة العامة (اختياري لو حطيت إجابات الدبابيس)</label>
                <textarea id="prac-a" dir="auto" placeholder="مثال: ECG لـ ST elevation في V1-V4"></textarea>
            </div>
            <div class="field">
                <label for="prac-level">الصعوبة</label>
                <select id="prac-level">
                    <option value="easy">سهل</option>
                    <option value="medium" selected>متوسط</option>
                    <option value="hard">صعب</option>
                </select>
            </div>
            <div class="btn-row">
                <button class="btn primary" id="save-prac" type="button">احفظ</button>
                <button class="btn ghost" id="cancel-prac" type="button">إلغاء</button>
            </div>
            <p class="muted small" style="margin-top:12px">الصورة بتتصغّر وتتخزن على تليفونك بس.</p>
        </div>`;
    const close = () => { modal.hidden = true; modal.innerHTML = ''; };
    $('#close-sheet').onclick = close;
    $('#cancel-prac').onclick = close;

    let blob = null;
    let pins = [];
    const drawPins = () => {
        const wrap = $('#pin-wrap');
        $$('.pin', wrap).forEach((n) => n.remove());
        wrap.insertAdjacentHTML('beforeend', pinsHtml(pins, false));
        $('#pin-rows').innerHTML = pins.map((pin, i) => '<div class="pin-row"><span class="pin-num">' + (i + 1) + '</span><input type="text" dir="auto" data-pin="' + i + '" placeholder="اسم الحاجة اللي عند الدبوس" value="' + esc(pin.a) + '"><button type="button" class="close-x" data-del="' + i + '" aria-label="مسح">×</button></div>').join('');
        $$('[data-pin]').forEach((input) => { input.oninput = () => { pins[parseInt(input.dataset.pin, 10)].a = input.value; }; });
        $$('[data-del]').forEach((b) => { b.onclick = () => { pins.splice(parseInt(b.dataset.del, 10), 1); drawPins(); }; });
    };
    $('#prac-file').onchange = async (event) => {
        const file = event.target.files && event.target.files[0];
        if (!file) return;
        try {
            blob = await shrinkImage(file);
            const img = $('#prac-img');
            if (img.dataset.url) URL.revokeObjectURL(img.dataset.url);
            img.dataset.url = URL.createObjectURL(blob);
            img.src = img.dataset.url;
            $('#prac-stage').hidden = false;
            pins = [];
            drawPins();
        } catch (error) {
            toast('مقدرتش أفتح الصورة');
        }
    };
    $('#pin-wrap').onclick = (event) => {
        if (!blob || event.target.classList.contains('pin')) return;
        const rect = $('#prac-img').getBoundingClientRect();
        const x = ((event.clientX - rect.left) / rect.width) * 100;
        const y = ((event.clientY - rect.top) / rect.height) * 100;
        if (x < 0 || x > 100 || y < 0 || y > 100) return;
        pins.push({ x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10, a: '' });
        drawPins();
        const last = $$('[data-pin]').pop();
        if (last) last.focus();
    };
    $('#save-prac').onclick = async () => {
        if (!blob) { toast('اختار صورة الأول'); return; }
        const answer = ($('#prac-a').value || '').trim();
        const filled = pins.filter((pin) => (pin.a || '').trim());
        if (!answer && !filled.length) { toast('اكتب إجابة عامة أو إجابة لدبوس واحد على الأقل'); return; }
        const imageId = uid();
        await putImage({ id: imageId, blob });
        book.practical = book.practical || [];
        book.practical.push({
            id: uid(),
            imageId,
            q: ($('#prac-q').value || '').trim(),
            lec: curLec(book.id) !== 'all' ? curLec(book.id) : undefined,
            a: answer,
            pins: pins.map((pin) => ({ x: pin.x, y: pin.y, a: (pin.a || '').trim() })),
            level: $('#prac-level').value,
            box: 0,
            due: todayISO(),
            seen: 0,
        });
        await saveBook(book);
        close();
        toast('اتضاف سؤال عملي');
        render();
    };
}

async function renderPracSession(session, current, progress) {
    const p = current.item;
    const main = $('#main');
    const url = await imageUrl(p.imageId);
    main.innerHTML = `
        <div class="progress"><i style="width:${progress}%"></i></div>
        <div class="muted small" style="margin-bottom:8px">${session.index + 1} من ${session.items.length} · ${esc(current.book.title)} ${levelBadge(p, 'prac')}</div>
        <div class="card">
            <div class="stem" dir="auto">${esc(p.q || 'اتعرف على الصورة')}</div>
            <div class="pin-wrap view" id="zoom-wrap"><img alt="" src="${url}">${pinsHtml(p.pins, session.flipped)}<span class="zoom-hint">اضغط للتكبير ⤢</span></div>
            ${session.flipped ? `
                ${(p.pins || []).length ? '<ol class="pin-answers" dir="auto">' + p.pins.map((pin, i) => '<li value="' + (i + 1) + '">' + (esc(pin.a) || '—') + '</li>').join('') + '</ol>' : ''}
                ${p.a ? '<div class="face back-face" dir="auto">' + esc(p.a) + '</div>' : ''}
                <div class="grade-row">
                    <button class="btn" data-grade="again">مش فاكر</button>
                    <button class="btn" data-grade="hard">بالعافية</button>
                    <button class="btn primary" data-grade="good">فاكر</button>
                </div>
            ` : '<button class="btn primary" id="reveal">اعرض الإجابة</button>'}
        </div>`;
    $('#zoom-wrap').onclick = () => openViewer(url, p.pins, session.flipped);
    if (!session.flipped) {
        $('#reveal').onclick = () => { session.flipped = true; renderSession(); };
    }
    $$('[data-grade]').forEach((button) => {
        button.onclick = async () => {
            const grade = button.dataset.grade;
            applyGrade(p, grade);
            await saveBook(current.book);
            if (grade === 'again') session.wrong += 1; else session.right += 1;
            session.flipped = false;
            session.index += 1;
            renderSession();
        };
    });
}


/* ---------------- figure extraction from PDF ---------------- */
const MAX_FIGS = 150;
function lineGroups(items) {
    const sorted = items.slice().sort((p, q) => p.y - q.y || p.x - q.x);
    const lines = [];
    sorted.forEach((it) => {
        const last = lines[lines.length - 1];
        if (last && Math.abs(last.y - it.y) < 4) { last.str += ' ' + it.str; last.x1 = Math.max(last.x1, it.x); }
        else lines.push({ y: it.y, x0: it.x, x1: it.x, str: it.str });
    });
    return lines.map((l) => Object.assign(l, { str: l.str.replace(/\s+/g, ' ').trim() })).filter((l) => l.str);
}

async function extractFigures(page, pageNumber, textContent, seenImages) {
    const OPS = pdfjsLib.OPS;
    const Util = pdfjsLib.Util;
    const scale = 1.5;
    const viewport = page.getViewport({ scale });
    const ops = await page.getOperatorList();
    let ctm = [1, 0, 0, 1, 0, 0];
    const stack = [];
    const boxes = [];
    let scanned = false;
    seenImages.pos = seenImages.pos || {};
    const unitBox = (m) => {
        const pts = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]);
        const xs = pts.map((p) => p[0]); const ys = pts.map((p) => p[1]);
        return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    };
    for (let i = 0; i < ops.fnArray.length; i += 1) {
        const fn = ops.fnArray[i];
        const args = ops.argsArray[i];
        if (fn === OPS.save) stack.push(ctm.slice());
        else if (fn === OPS.restore) ctm = stack.pop() || ctm;
        else if (fn === OPS.transform) ctm = Util.transform(ctm, args);
        else if (fn === OPS.paintFormXObjectBegin) { stack.push(ctm.slice()); if (args && args[0]) ctm = Util.transform(ctm, args[0]); }
        else if (fn === OPS.paintFormXObjectEnd) ctm = stack.pop() || ctm;
        else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject || fn === OPS.paintImageMaskXObject) {
            const name = fn === OPS.paintImageXObject && typeof args[0] === 'string' ? args[0] : null;
            if (name && seenImages.has(name)) continue;
            const v = viewport.convertToViewportRectangle(unitBox(ctm));
            const x0 = Math.min(v[0], v[2]); const x1 = Math.max(v[0], v[2]);
            const y0 = Math.min(v[1], v[3]); const y1 = Math.max(v[1], v[3]);
            const w = x1 - x0; const h = y1 - y0;
            if (w < 150 || h < 150) continue;
            const ratio = w / h;
            if (ratio > 5 || ratio < 0.2) continue;
            if (w * h > 0.85 * viewport.width * viewport.height) { scanned = true; continue; }
            const sig = Math.round(w / 10) + 'x' + Math.round(h / 10) + '@' + Math.round(x0 / 10) + ',' + Math.round(y0 / 10);
            seenImages.pos[sig] = (seenImages.pos[sig] || 0) + 1;
            if (seenImages.pos[sig] > 3) continue;
            if (name) seenImages.add(name);
            boxes.push({ x0, y0, x1, y1 });
        }
    }
    if (!boxes.length) return { figs: [], scanned };
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    const items = textContent.items.filter((it) => it.str && it.str.trim()).map((it) => {
        const p = viewport.convertToViewportPoint(it.transform[4], it.transform[5]);
        return { x: p[0], y: p[1], str: it.str };
    });
    const figs = [];
    for (const box of boxes.slice(0, 8)) {
        const pad = 4;
        const sx = Math.max(0, Math.floor(box.x0 - pad)); const sy = Math.max(0, Math.floor(box.y0 - pad));
        const sw = Math.min(canvas.width - sx, Math.ceil(box.x1 - box.x0 + pad * 2));
        const sh = Math.min(canvas.height - sy, Math.ceil(box.y1 - box.y0 + pad * 2));
        // skip blank or flat decorative images
        const probe = document.createElement('canvas');
        probe.width = 24; probe.height = 24;
        const pctx = probe.getContext('2d');
        pctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, 24, 24);
        const px = pctx.getImageData(0, 0, 24, 24).data;
        let sum = 0; let sum2 = 0; const n = 24 * 24;
        for (let i = 0; i < px.length; i += 4) { const g = (px[i] + px[i + 1] + px[i + 2]) / 3; sum += g; sum2 += g * g; }
        const std = Math.sqrt(Math.max(0, sum2 / n - (sum / n) * (sum / n)));
        if (std < 14) continue;
        const out = document.createElement('canvas');
        const k = Math.min(1, 1400 / Math.max(sw, sh));
        out.width = Math.round(sw * k); out.height = Math.round(sh * k);
        out.getContext('2d').drawImage(canvas, sx, sy, sw, sh, 0, 0, out.width, out.height);
        const blob = await new Promise((resolve) => out.toBlob(resolve, 'image/jpeg', 0.82));
        if (!blob) continue;
        const inside = items.filter((l) => l.x >= box.x0 && l.x <= box.x1 && l.y >= box.y0 && l.y <= box.y1).map((l) => l.str.trim()).filter((t) => t.length >= 2 && t.length <= 30 && !/^\d+$/.test(t));
        const labels = Array.from(new Set(inside)).slice(0, 14);
        const outside = items.filter((l) => !(l.x >= box.x0 && l.x <= box.x1 && l.y >= box.y0 && l.y <= box.y1));
        const near = lineGroups(outside).filter((l) => l.x1 >= box.x0 - 60 && l.x0 <= box.x1 + 60 && ((l.y > box.y1 - 5 && l.y < box.y1 + 170) || (l.y < box.y0 + 5 && l.y > box.y0 - 170)));
        const joined = near.map((l) => l.str).join(' ');
        const m = joined.match(/(fig(ure)?\.?\s*\d+[\w.\-]*|table\s*\d+|شكل\s*\d+)/i);
        const caption = m ? joined.slice(m.index, m.index + 260).trim() : '';
        const dist = (l) => (l.y > box.y1 - 5 ? l.y - box.y1 : box.y0 - l.y);
        const body = near.filter((l) => l.str.length >= 25 && !/^[\d\s.\-–—]+$/.test(l.str)).sort((p, q) => dist(p) - dist(q)).slice(0, 3).sort((p, q) => p.y - q.y).map((l) => l.str);
        let expl = body.join(' ').slice(0, 320).trim();
        if (caption && expl.includes(caption.slice(0, 40))) expl = expl.replace(caption.slice(0, 40), '').trim();
        const parts = [];
        if (caption) parts.push(caption);
        if (expl && expl !== caption) parts.push(expl);
        if (!parts.length) {
            const heads = textContent.items.filter((it) => it.str && it.str.trim().length >= 4 && it.height).sort((p, q) => q.height - p.height);
            if (heads.length && heads[0].height > 11) parts.push('من قسم: ' + heads[0].str.trim().slice(0, 100));
        }
        if (labels.length >= 3) parts.push('تسميات ظاهرة: ' + labels.join('، '));
        figs.push({ blob, page: pageNumber, caption, a: parts.join('\n') });
        if (figs.length >= 6) break;
    }
    return { figs, scanned };
}

function pracFromFig(fig, lec) {
    return {
        id: uid(), imageId: null, source: 'pdf', page: fig.page, lec,
        q: 'اتأمل الصورة وفتكر: إيه هي وإيه أهم حاجة عنها؟ (صفحة ' + fig.page + ')',
        a: fig.a || '', pending: !fig.a, pins: [],
        level: fig.caption ? 'medium' : 'hard', box: 0, due: todayISO(), seen: 0,
    };
}

async function scanPdfFigures(file, onStatus) {
    const buffer = await file.arrayBuffer();
    const pdf = await pdfjsLib.getDocument({ data: buffer }).promise;
    const seen = new Set();
    const figs = [];
    const pageTexts = [];
    for (let n = 1; n <= pdf.numPages; n += 1) {
        onStatus('بيسحب الصور: صفحة ' + n + ' من ' + pdf.numPages + ' (' + figs.length + ' صورة)');
        const page = await pdf.getPage(n);
        const content = await page.getTextContent();
        pageTexts.push(content.items.map((it) => it.str).join(' '));
        if (figs.length >= MAX_FIGS) continue;
        try { figs.push(...(await extractFigures(page, n, content, seen)).figs); } catch (error) { /* skip page */ }
    }
    return { figs, pageTexts };
}

/* ---------------- written questions ---------------- */
function openAddWritten(book) {
    const modal = $('#modal');
    modal.hidden = false;
    modal.innerHTML = `
        <div class="sheet">
            <div class="sheet-head">
                <h2>سؤال مكتوب</h2>
                <button class="close-x" type="button" id="close-sheet" aria-label="قفل">×</button>
            </div>
            <div class="field"><label for="w-q">السؤال</label><input type="text" id="w-q" dir="auto" placeholder="مثال: اشرح الـFrank-Starling law"></div>
            <div class="field"><label for="w-a">الإجابة النموذجية</label><textarea id="w-a" dir="auto" placeholder="الإجابة اللي هتظهرلك بعد ما تكتب إجابتك"></textarea></div>
            ${(book.lectures || []).length > 1 ? `<div class="field"><label for="w-lec">المحاضرة</label><select id="w-lec">${book.lectures.map((l) => '<option value="' + l.id + '"' + (curLec(book.id) === l.id ? ' selected' : '') + '>' + esc(lt(l.title)) + '</option>').join('')}</select></div>` : ''}
            <div class="field"><label for="w-level">الصعوبة</label><select id="w-level"><option value="easy">سهل</option><option value="medium" selected>متوسط</option><option value="hard">صعب</option></select></div>
            <div class="btn-row"><button class="btn primary" id="save-writ" type="button">احفظ</button><button class="btn ghost" id="cancel-writ" type="button">إلغاء</button></div>
        </div>`;
    const close = () => { modal.hidden = true; modal.innerHTML = ''; };
    $('#close-sheet').onclick = close;
    $('#cancel-writ').onclick = close;
    $('#save-writ').onclick = async () => {
        const q = ($('#w-q').value || '').trim();
        const model = ($('#w-a').value || '').trim();
        if (!q || !model) { toast('اكتب السؤال والإجابة النموذجية'); return; }
        book.written = book.written || [];
        const lecEl = $('#w-lec');
        book.written.push({ id: uid(), q, model, kind: 'manual', level: $('#w-level').value, lec: lecEl ? lecEl.value : undefined, box: 0, due: todayISO(), seen: 0 });
        await saveBook(book);
        close();
        toast('اتضاف سؤال مكتوب');
        render();
    };
}

function renderWrittenSession(session, current, progress) {
    const w = current.item;
    const lecTitle = (current.book.lectures || []).find((l) => l.id === w.lec);
    const main = $('#main');
    main.innerHTML = `
        <div class="progress"><i style="width:${progress}%"></i></div>
        <div class="muted small" style="margin-bottom:8px">${session.index + 1} من ${session.items.length} · ${esc(current.book.title)}${lecTitle && current.book.lectures.length > 1 ? ' · ' + esc(lt(lecTitle.title)) : ''} ${levelBadge(w, 'writ')}</div>
        <div class="card">
            <div class="stem" dir="auto">${esc(w.q)}</div>
            <textarea id="my-answer" dir="auto" placeholder="اكتب إجابتك هنا (اختياري، مش بتتخزن)" ${session.flipped ? 'readonly' : ''}>${esc(session.draft || '')}</textarea>
            ${session.flipped ? `
                <div class="muted small" style="margin-top:12px">الإجابة النموذجية</div>
                <div class="face back-face" dir="auto" style="text-align:start">${esc(w.model)}</div>
                <div class="muted small">قارن إجابتك بالنموذج وقيّم نفسك:</div>
                <div class="grade-row">
                    <button class="btn" data-grade="again">مش فاكر</button>
                    <button class="btn" data-grade="hard">بالعافية</button>
                    <button class="btn primary" data-grade="good">فاكر</button>
                </div>
            ` : '<button class="btn primary" id="reveal" style="margin-top:12px">اعرض الإجابة النموذجية</button>'}
        </div>`;
    const area = $('#my-answer');
    area.oninput = () => { session.draft = area.value; };
    if (!session.flipped) {
        $('#reveal').onclick = () => { session.draft = area.value; session.flipped = true; renderSession(); };
    }
    $$('[data-grade]').forEach((button) => {
        button.onclick = async () => {
            const grade = button.dataset.grade;
            applyGrade(w, grade);
            await saveBook(current.book);
            if (grade === 'again') session.wrong += 1; else session.right += 1;
            session.flipped = false;
            session.draft = '';
            session.index += 1;
            renderSession();
        };
    });
}


/* ---------------- pending labels, rescan, viewer ---------------- */
async function renderPending(book) {
    const box = $('#pending-list');
    if (!box) return;
    const list = (book.practical || []).filter((p) => p.pending);
    box.innerHTML = '';
    for (const p of list.slice(0, 15)) {
        const url = await imageUrl(p.imageId);
        const row = document.createElement('div');
        row.className = 'pend-row';
        row.innerHTML = '<img alt="" src="' + url + '"><div class="pend-main"><div class="muted small">صفحة ' + esc(p.page || '') + '</div><input type="text" dir="auto" placeholder="اسم الحاجة / شرح قصير"><div class="btn-row"><button type="button" class="btn sm save">حفظ</button><button type="button" class="btn danger sm del">مسح</button></div></div>';
        row.querySelector('img').onclick = () => openViewer(url, [], false);
        row.querySelector('.save').onclick = async () => {
            const v = row.querySelector('input').value.trim();
            if (!v) { toast('اكتب التسمية الأول'); return; }
            p.a = v; p.pending = false; p.userLabel = true;
            await saveBook(book);
            render();
        };
        row.querySelector('.del').onclick = async () => {
            await removeImage(p.imageId);
            urlCache.delete(p.imageId);
            book.practical = book.practical.filter((x) => x.id !== p.id);
            await saveBook(book);
            render();
        };
        box.appendChild(row);
    }
    if (list.length > 15) box.insertAdjacentHTML('beforeend', '<p class="muted small">وفيه ' + (list.length - 15) + ' كمان بعد ما تخلص دول.</p>');
}

function computePageStarts(text, pageTexts) {
    const starts = [];
    let from = 0;
    for (const t of pageTexts) {
        const probe = t.replace(/\s+/g, ' ').trim().slice(0, 40);
        let idx = probe.length >= 15 ? text.indexOf(probe, from) : -1;
        if (idx < 0) idx = from;
        starts.push(idx);
        from = idx;
    }
    return starts;
}

async function rescanFigures(book, file) {
    if (!file) return;
    if (typeof pdfjsLib === 'undefined') { toast('قارئ الـPDF مش متحمّل (محتاج نت)'); return; }
    if (!confirm('هيتمسح الصور اللي اتسحبت قبل كده من الـPDF (إلا اللي كتبتلها تسمية بنفسك) وتتسحب تاني بالطريقة الأحسن. بطاقاتك وتقييماتك مش هتتأثر. نكمل؟')) return;
    try {
        const res = await scanPdfFigures(file, (m) => toast(m, 4000));
        const figs = res.figs;
        if (!book.pdfBytes && file.size <= MAX_PDF_BYTES) {
            try { await putFile(book.id, file); book.pdfBytes = file.size; book.srcName = file.name || book.srcName; } catch (e) { /* storage full */ }
        }
        if (!(book.pageStarts && book.pageStarts.length) && res.pageTexts.length) book.pageStarts = computePageStarts(book.text || '', res.pageTexts);
        const keep = [];
        for (const p of (book.practical || [])) {
            if (p.source === 'pdf' && !p.userLabel) { await removeImage(p.imageId); urlCache.delete(p.imageId); } else keep.push(p);
        }
        book.practical = keep;
        for (const fig of figs) {
            const imageId = uid();
            await putImage({ id: imageId, blob: fig.blob });
            const item = pracFromFig(fig, undefined);
            item.imageId = imageId;
            if ((book.lectures || []).length > 1 && book.pageStarts) item.lec = lecForPage(book, fig.page, book.pageStarts);
            book.practical.push(item);
        }
        await saveBook(book);
        toast('اتسحب ' + figs.length + ' صورة');
        render();
    } catch (error) {
        toast('مقدرتش أقرا الملف: ' + (error && error.message ? error.message : error));
    }
}

function openViewer(url, pins, shown) {
    if (!url) return;
    const el = document.createElement('div');
    el.className = 'viewer';
    el.innerHTML = '<button type="button" class="viewer-x" aria-label="قفل">×</button><div class="viewer-hint">قرّب بصباعين، واسحب للتحريك، ودوس مرتين للتكبير</div><div class="vwrap"><div class="vinner"><img alt="" draggable="false" src="' + url + '">' + pinsHtml(pins, shown) + '</div></div>';
    document.body.appendChild(el);
    document.body.classList.add('noscroll');
    const wrap = el.querySelector('.vwrap');
    const inner = el.querySelector('.vinner');
    const img = el.querySelector('img');
    const st = { s: 1, x: 0, y: 0 };
    const apply = () => {
        const W = el.clientWidth; const H = el.clientHeight;
        const iw = img.clientWidth * st.s; const ih = img.clientHeight * st.s;
        const mx = Math.max(0, (iw - W) / 2); const my = Math.max(0, (ih - H) / 2);
        st.x = Math.min(mx, Math.max(-mx, st.x)); st.y = Math.min(my, Math.max(-my, st.y));
        inner.style.transform = 'translate(' + st.x + 'px,' + st.y + 'px) scale(' + st.s + ')';
    };
    const zoomAt = (ns, cx, cy) => {
        ns = Math.min(6, Math.max(1, ns));
        const rx = cx - el.clientWidth / 2; const ry = cy - el.clientHeight / 2;
        st.x = rx - (rx - st.x) * (ns / st.s); st.y = ry - (ry - st.y) * (ns / st.s);
        st.s = ns;
        if (ns === 1) { st.x = 0; st.y = 0; }
        apply();
    };
    let g = null; let lastTap = 0;
    const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    wrap.addEventListener('touchstart', (e) => {
        if (e.touches.length === 2) g = { d: dist(e.touches), s: st.s, x: st.x, y: st.y, mx: (e.touches[0].clientX + e.touches[1].clientX) / 2, my: (e.touches[0].clientY + e.touches[1].clientY) / 2, mode: 'pinch' };
        else if (e.touches.length === 1) {
            const now = Date.now();
            if (now - lastTap < 300) { zoomAt(st.s > 1.05 ? 1 : 2.5, e.touches[0].clientX, e.touches[0].clientY); lastTap = 0; g = null; return; }
            lastTap = now;
            g = { sx: e.touches[0].clientX, sy: e.touches[0].clientY, x: st.x, y: st.y, mode: 'pan' };
        }
    }, { passive: false });
    wrap.addEventListener('touchmove', (e) => {
        e.preventDefault();
        if (!g) return;
        if (g.mode === 'pinch' && e.touches.length === 2) {
            const ns = Math.min(6, Math.max(1, g.s * dist(e.touches) / g.d));
            const rx = g.mx - el.clientWidth / 2; const ry = g.my - el.clientHeight / 2;
            const nx = (e.touches[0].clientX + e.touches[1].clientX) / 2; const ny = (e.touches[0].clientY + e.touches[1].clientY) / 2;
            st.x = rx - (rx - g.x) * (ns / g.s) + (nx - g.mx); st.y = ry - (ry - g.y) * (ns / g.s) + (ny - g.my);
            st.s = ns; apply();
        } else if (g.mode === 'pan' && e.touches.length === 1 && st.s > 1) {
            st.x = g.x + (e.touches[0].clientX - g.sx); st.y = g.y + (e.touches[0].clientY - g.sy); apply();
        }
    }, { passive: false });
    wrap.addEventListener('touchend', (e) => { if (e.touches.length === 0) { g = null; if (st.s < 1.02) zoomAt(1, 0, 0); } else if (e.touches.length === 1) g = { sx: e.touches[0].clientX, sy: e.touches[0].clientY, x: st.x, y: st.y, mode: 'pan' }; });
    wrap.addEventListener('wheel', (e) => { e.preventDefault(); zoomAt(st.s * (e.deltaY < 0 ? 1.2 : 1 / 1.2), e.clientX, e.clientY); }, { passive: false });
    wrap.addEventListener('dblclick', (e) => zoomAt(st.s > 1.05 ? 1 : 2.5, e.clientX, e.clientY));
    let md = null;
    wrap.addEventListener('mousedown', (e) => { md = { sx: e.clientX, sy: e.clientY, x: st.x, y: st.y }; });
    window.addEventListener('mousemove', (e) => { if (md && st.s > 1) { st.x = md.x + e.clientX - md.sx; st.y = md.y + e.clientY - md.sy; apply(); } });
    window.addEventListener('mouseup', () => { md = null; });
    const close = () => { el.remove(); document.body.classList.remove('noscroll'); };
    el.querySelector('.viewer-x').onclick = close;
    document.addEventListener('keydown', function onKey(e) { if (e.key === 'Escape') { close(); document.removeEventListener('keydown', onKey); } });
    el._state = st;
    el.id = 'viewer';
       }
