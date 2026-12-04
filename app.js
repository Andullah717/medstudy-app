'use strict';

/* =========================================================
   مذاكرتي — تطبيق مذاكرة طبية محلي (PWA)
   كل البيانات على الجهاز: IndexedDB. مفيش أي رفع لأي سيرفر.
   ========================================================= */

const BOXES = [0, 1, 3, 7, 14, 30, 60];
const DB_NAME = 'medstudy';
const DB_VERSION = 1;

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

/* ---------------- app state ---------------- */
const state = {
    books: [],
    settings: { cardsPerBook: 80, mcqsPerBook: 50, examDate: '' },
    session: null,
};

/* ---------------- generation ---------------- */
const STOP = new Set(('the a an and or of in on at to for with by from as is are was were be been being that this these those it its their his her ' +
    'which who whom whose when where why how not no can may might must should would could will shall do does did has have had also such than then there ' +
    'however therefore thus between within during after before above below more most less least other another each every both few many some any all').split(' '));

function normalizeText(raw) {
    return String(raw)
        .replace(/\r/g, '\n')
        .replace(/\u00ad/g, '')
        .replace(/-\n/g, '')
        .replace(/\n{2,}/g, '\n')
        .replace(/[ \t]{2,}/g, ' ')
        .split('\n')
        .filter((line) => {
            const trimmed = line.trim();
            if (!trimmed) return false;
            if (/^[\d\s.\-–—]+$/.test(trimmed)) return false;
            if (/^(figure|table|fig\.)\s*[\d.]+/i.test(trimmed)) return false;
            return true;
        })
        .join(' ')
        .replace(/\s{2,}/g, ' ');
}

function splitSentences(text) {
    return text
        .split(/(?<=[.!?;])\s+(?=[A-Z0-9(])/)
        .map((sentence) => sentence.trim())
        .filter((sentence) => {
            const words = sentence.split(/\s+/).length;
            return words >= 8 && words <= 60 && sentence.length <= 400;
        });
}

function looksLikeTerm(word) {
    if (!word || word.length < 3) return false;
    if (STOP.has(word.toLowerCase())) return false;
    if (!/^[A-Za-zα-ωΑ-ΩβΒ]/.test(word)) return false;
    return true;
}

function collectKeywords(sentences) {
    const weights = new Map();
    const add = (term, weight) => {
        const clean = String(term || '').replace(/^[^A-Za-z\u0370-\u03ff]+|[^A-Za-z\u0370-\u03ff]+$/g, '').trim();
        if (clean.length < 5 || clean.length > 40) return;
        if (STOP.has(clean.toLowerCase())) return;
        if (!looksLikeTerm(clean)) return;
        weights.set(clean, (weights.get(clean) || 0) + weight);
    };

    sentences.forEach((sentence) => {
        const phrasePattern = /\b([A-Z][a-z\u00c0-\u024f]{2,}(?:\s+[A-Z][a-z\u00c0-\u024f]{2,}){0,2})\b/g;
        let match;
        while ((match = phrasePattern.exec(sentence)) !== null) add(match[1], 2);
        const longPattern = /\b([a-z\u00df-\u00ff]{8,})\b/g;
        while ((match = longPattern.exec(sentence)) !== null) add(match[1], 1);
    });

    return Array.from(weights.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([term]) => term);
}

function termForSentence(sentence, keywordSet, keywords) {
    const words = sentence.split(/\s+/);
    let best = null;
    for (let index = 1; index < words.length; index += 1) {
        const clean = words[index].replace(/^[("'\u201c\u201d]+|[)"'\u201c\u201d.,;:]+$/g, '');
        if (clean.length < 5) continue;
        if (keywordSet.has(clean)) {
            const score = clean.length + (/^[A-Z]/.test(clean) ? 6 : 0);
            if (!best || score > best.score) best = { term: clean, score };
        }
        if (index + 1 < words.length) {
            const pair = clean + ' ' + words[index + 1].replace(/[^A-Za-z\u0370-\u03ff]+$/g, '');
            if (keywordSet.has(pair)) {
                const score = pair.length + 10;
                if (!best || score > best.score) best = { term: pair, score };
            }
        }
    }
    if (best) return best.term;
    const topPhrases = keywords.slice(0, 200).filter((term) => term.indexOf(' ') > 0);
    return topPhrases.find((term) => sentence.indexOf(term) > 0) || null;
}

function definitionOf(sentence) {
    const match = sentence.match(/^(.{3,70}?)\s+(?:is|are|refers to|means|is defined as|is called)\s+(.{20,})$/i);
    if (!match) return null;
    const term = match[1].replace(/^[^A-Za-z\u0370-\u03ff]+/, '').trim();
    if (!term || term.split(/\s+/).length > 6) return null;
    if (!looksLikeTerm(term.split(/\s+/)[0])) return null;
    return term;
}

function blankOut(sentence, term) {
    const index = sentence.indexOf(term);
    if (index < 0) return null;
    return sentence.slice(0, index) + '_____' + sentence.slice(index + term.length);
}

function shuffle(list) {
    const copy = list.slice();
    for (let i = copy.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
}

function generateForBook(book, settings) {
    const text = normalizeText(book.text || '');
    const sentences = splitSentences(text);
    const keywords = collectKeywords(sentences);
    const keywordSet = new Set(keywords);
    const cards = [];
    const mcqs = [];
    const usedFronts = new Set();

    const pushCard = (front, back, kind) => {
        if (usedFronts.has(front)) return false;
        usedFronts.add(front);
        cards.push({ id: uid(), front, back, kind, box: 0, due: todayISO(), seen: 0 });
        return true;
    };

    const definitions = [];
    const candidates = [];
    sentences.forEach((sentence) => {
        const definitionTerm = definitionOf(sentence);
        if (definitionTerm) definitions.push({ term: definitionTerm, sentence });
        const term = definitionTerm || termForSentence(sentence, keywordSet, keywords);
        if (term) candidates.push({ sentence, term });
    });

    definitions.slice(0, Math.ceil(settings.cardsPerBook / 2)).forEach(({ term, sentence }) => {
        pushCard('What is ' + term + '?', sentence, 'definition');
    });

    shuffle(candidates).forEach(({ sentence, term }) => {
        if (cards.length >= settings.cardsPerBook) return;
        const blanked = blankOut(sentence, term);
        if (!blanked) return;
        pushCard(blanked, term + ' — ' + sentence, 'cloze');
    });

    const pool = keywords.length >= 8 ? keywords : Array.from(new Set(keywords.concat(candidates.map((entry) => entry.term))));
    if (pool.length >= 4) {
        for (const { sentence, term } of shuffle(candidates)) {
            if (mcqs.length >= settings.mcqsPerBook) break;
            const blanked = blankOut(sentence, term);
            if (!blanked) continue;
            if (mcqs.some((entry) => entry.stem === blanked)) continue;
            const distractors = shuffle(pool.filter((candidate) => candidate !== term))
                .sort((a, b) => Math.abs(a.length - term.length) - Math.abs(b.length - term.length))
                .slice(0, 6);
            if (distractors.length < 3) continue;
            const options = shuffle([term].concat(distractors.slice(0, 3)));
            mcqs.push({
                id: uid(),
                stem: blanked,
                options,
                answer: options.indexOf(term),
                why: sentence,
                box: 0,
                due: todayISO(),
                seen: 0,
                right: 0,
                wrong: 0,
            });
        }
    }

    return { cards, mcqs };
}

/* ---------------- counts ---------------- */
function bookCounts(book) {
    const cards = book.cards || [];
    const mcqs = book.mcqs || [];
    const today = todayISO();
    const dueCards = cards.filter((card) => (card.due || today) <= today).length;
    const dueMcqs = mcqs.filter((mcq) => (mcq.due || today) <= today).length;
    const mastered = cards.filter((card) => (card.box || 0) >= 4).length;
    return { cards: cards.length, mcqs: mcqs.length, due: dueCards + dueMcqs, dueCards, dueMcqs, mastered };
}

function totalCounts() {
    return state.books.reduce((acc, book) => {
        const counts = bookCounts(book);
        acc.cards += counts.cards;
        acc.mcqs += counts.mcqs;
        acc.due += counts.due;
        acc.mastered += counts.mastered;
        return acc;
    }, { cards: 0, mcqs: 0, due: 0, mastered: 0 });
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
                        <span class="book-meta">${bookStat.cards} بطاقة · ${bookStat.mcqs} سؤال${bookStat.due ? ' · <span class="pill red">' + bookStat.due + ' مستحق</span>' : ''}</span>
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
            const buffer = await file.arrayBuffer();
            const pdf = await pdfjsLib.getDocument({ data: buffer }).promise;
            let text = '';
            for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
                status.textContent = 'بيقرا صفحة ' + pageNumber + ' من ' + pdf.numPages + '…';
                const page = await pdf.getPage(pageNumber);
                const content = await page.getTextContent();
                text += content.items.map((item) => item.str).join(' ') + '\n';
            }
            extracted = text;
            status.textContent = 'اتقرأ ' + pdf.numPages + ' صفحة (' + text.split(/\s+/).length + ' كلمة)';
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
        const generated = generateForBook(book, state.settings);
        book.cards = generated.cards;
        book.mcqs = generated.mcqs;
        await saveBook(book);
        state.books.push(book);
        close();
        toast('اتضاف: ' + book.cards.length + ' بطاقة و' + book.mcqs.length + ' سؤال');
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

    $('#main').innerHTML = `
        <div class="card">
            <div class="muted small">${book.cards.length} بطاقة · ${book.mcqs.length} سؤال · ${counts.mastered} متقن</div>
            <h2 style="margin-top:6px">${esc(book.title)}</h2>
            <div class="btn-row">
                <button class="btn primary" id="study-cards">مراجعة بطاقات${counts.dueCards ? ' (' + counts.dueCards + ')' : ''}</button>
                <button class="btn" id="study-mcqs">امتحان${counts.dueMcqs ? ' (' + counts.dueMcqs + ')' : ''}</button>
            </div>
            <div class="btn-row" style="margin-top:10px">
                <button class="btn ghost" id="regen">ولّد تاني</button>
                <button class="btn danger" id="delete-book">امسح الكتاب</button>
            </div>
        </div>
        <div class="card">
            <h3>بطاقات (${book.cards.length})</h3>
            <div id="cards-list">${book.cards.length ? book.cards.slice(0, 20).map((card) => `
                <p class="muted small" style="margin-bottom:8px"><bdi>${esc(card.front)}</bdi><br><span style="color:var(--ink)">${esc(card.back)}</span></p>
            `).join('') + (book.cards.length > 20 ? '<p class="muted small">وأول 20 بس هنا.</p>' : '') : '<p class="muted small">مفيش بطاقات لسه.</p>'}</div>
        </div>
        <div class="card">
            <h3>أسئلة (${book.mcqs.length})</h3>
            <div>${book.mcqs.length ? book.mcqs.slice(0, 10).map((mcq) => `
                <p class="muted small" style="margin-bottom:8px"><bdi>${esc(mcq.stem)}</bdi><br><span style="color:var(--teal-dark)">${esc(mcq.options[mcq.answer])}</span></p>
            `).join('') + (book.mcqs.length > 10 ? '<p class="muted small">وأول 10 بس هنا.</p>' : '') : '<p class="muted small">مفيش أسئلة لسه.</p>'}</div>
        </div>
    `;

    $('#study-cards').onclick = () => startSession('cards', book.id);
    $('#study-mcqs').onclick = () => startSession('mcqs', book.id);
    $('#delete-book').onclick = async () => {
        if (!confirm('تمسح "' + book.title + '" وكل بطاقاته وأسئلته؟')) return;
        await removeBook(book.id);
        state.books = state.books.filter((entry) => entry.id !== book.id);
        location.hash = '#/';
        render();
    };
    $('#regen').onclick = async () => {
        const generated = generateForBook(book, state.settings);
        book.cards = generated.cards;
        book.mcqs = generated.mcqs;
        await saveBook(book);
        toast('اتولّد: ' + book.cards.length + ' بطاقة و' + book.mcqs.length + ' سؤال');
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
            <div class="btn-row" style="margin-top:12px">
                <button class="btn primary" id="final-review" ${counts.due === 0 ? 'disabled' : ''}>مراجعة شاملة</button>
                <button class="btn" id="final-exam">امتحان شامل</button>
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
            <p class="muted small">${state.books.length} كتاب · ${counts.cards} بطاقة · ${counts.mcqs} سؤال. كلها متخزنة على الجهاز ده بس.</p>
            <div class="btn-row">
                <button class="btn" id="export">صدّر نسخة احتياطية</button>
                <button class="btn" id="import">استورد نسخة</button>
            </div>
            <input type="file" id="import-file" accept="application/json" hidden>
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
        const payload = { version: 1, exportedAt: new Date().toISOString(), books: state.books, settings: state.settings };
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

    $('#wipe').onclick = async () => {
        if (!confirm('هتمسح كل الكتب والبطاقات والأسئلة من الجهاز. متأكد؟')) return;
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
                if ((card.due || today) <= today) items.push({ type: 'card', book, item: card });
            });
        });
        items = shuffle(items).slice(0, 40);
        if (items.length === 0 && mode === 'cards') {
            books.forEach((book) => {
                (book.cards || []).forEach((card) => items.push({ type: 'card', book, item: card }));
            });
            items = shuffle(items).slice(0, 20);
        }
    }

    if (mode === 'mcqs' || mode === 'finalExam') {
        books.forEach((book) => {
            (book.mcqs || []).forEach((mcq) => items.push({ type: 'mcq', book, item: mcq }));
        });
        items = shuffle(items).slice(0, mode === 'finalExam' ? 20 : 12);
    }

    if (items.length === 0) {
        toast('مفيش حاجة للمراجعة. ضيف كتاب أو ولّد أسئلة.');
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
    setTitle(session.mode === 'cards' || session.mode === 'final' ? 'مراجعة بطاقات' : 'امتحان');
    setBack(true);

    const main = $('#main');

    if (session.index >= session.items.length) {
        const total = session.right + session.wrong;
        const percent = total ? Math.round((session.right / total) * 100) : 0;
        main.innerHTML = `
            <div class="card center">
                <div class="summary-num">${session.right}/${total}</div>
                <p class="muted">${session.mode === 'cards' || session.mode === 'final' ? 'بطاقة اتعرضت' : 'سؤال'}</p>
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
            <div class="muted small" style="margin-bottom:8px">${session.index + 1} من ${session.items.length} · ${esc(current.book.title)}</div>
            <div class="card">
                <div class="face" dir="auto">${esc(card.front)}</div>
                ${session.flipped ? `
                    <div class="face back-face" dir="auto">${esc(card.back)}</div>
                    <div class="grade-row">
                        <button class="btn" data-grade="again">صعب</button>
                        <button class="btn" data-grade="hard">متوسط</button>
                        <button class="btn primary" data-grade="good">تمام</button>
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

    const mcq = current.item;
    main.innerHTML = `
        <div class="progress"><i style="width:${progress}%"></i></div>
        <div class="muted small" style="margin-bottom:8px">${session.index + 1} من ${session.items.length} · ${esc(current.book.title)}</div>
        <div class="card">
            <div class="muted small" style="margin-bottom:6px">اختار الكلمة اللي تكمل الجملة</div>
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
async function boot() {
    try {
        state.settings = await getMeta('settings', state.settings);
        state.books = await allBooks();
        state.books.sort((a, b) => (b.addedAt || '').localeCompare(a.addedAt || ''));
    } catch (error) {
        $('#main').innerHTML = '<div class="card"><h2>مشكلة في التخزين</h2><p class="muted">المتصفح رافض يخزن البيانات. جرّب تفتح التطبيق في Chrome أو Safari عادي، مش من وضع التصفح المتخفي.</p></div>';
        return;
    }
    render();
}

window.addEventListener('hashchange', render);
boot();

if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
        navigator.serviceWorker.register('sw.js').catch(() => {});
    });
      }
