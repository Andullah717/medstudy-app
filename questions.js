/* StudyQuestions — on-device exam-style question generator for the medstudy app.
   No network, no model. It reads the book's own structure (section headings,
   headed lists, definitions, two-column tables, toxidrome blocks, mock-question
   sets, case studies) and builds single-best-answer MCQs: a short stem, four
   plausible options, and one line of explanation per option.
   Nothing reaches a book unless it passes validate(). */
(function (root) {
'use strict';

const GEN = 6;

/* ------------------------------------------------------------------ utils */

const STOP = new Set(('the a an and or of in on at to for with by from as is are was were be been being that this these those it its ' +
    'which who whom whose when where why how not no can may might must should would could will shall do does did has have had also such than then ' +
    'there however therefore thus between within during after before above below more most less least other another each every both few many ' +
    'some any all about into over under again further once here same only own too very just if because while whereas').split(' '));

const PRON = new Set(('it they this these those there he she we you i them him her his hers their theirs our ours your yours ' +
    'so thus hence also then now here').split(' '));

const CONNECTOR = new Set(['of', 'the', 'in', 'on', 'for', 'and', 'to', 'with', 'by', 'from', 'a', 'an', 'at', 'or']);

/* headings that name a list we can test from */
const KIND = [
    [/^(clinical picture|clinical features|manifestations|clinical manifestations|signs and symptoms|symptoms and signs|symptoms|signs|presentation|clinical presentation)$/i, 'feature'],
    [/^(complications?)(\b|:)/i, 'complication'],
    [/^(contraindications?)(\b|:)/i, 'contraindication'],
    [/^(indications?)(\b|:)/i, 'indication'],
    [/^(lines? of treatment|treatment|management|therapy|specific treatment|general treatment|treatment of)(\b|:)/i, 'management'],
    [/^(causes?|etiology|toxic causes|factors?)(\b|:)/i, 'cause'],
    [/^(types?|classification|forms?|kinds?|groups?)(\b|:)/i, 'type'],
    [/^(investigations?|laboratory|diagnosis|diagnostic)(\b|:)/i, 'investigation'],
    [/^(mli|medico-?legal importance|medicolegal importance)(\b|:)/i, 'mli'],
    [/^(sources?|examples?)(\b|:)/i, 'source'],
    [/^(precautions?|measures|control|prevention)(\b|:)/i, 'precaution'],
    [/^(mode of poisoning|routes?|mode of action|mechanism of action|mechanism)(\b|:)/i, 'mechanism'],
    [/^(fate|prognosis|outcome)(\b|:)/i, 'fate'],
];

const KIND_LABEL = {
    feature: 'الأعراض', complication: 'المضاعفات', contraindication: 'الموانع', indication: 'دواعي الاستخدام',
    management: 'خطة العلاج', cause: 'الأسباب', type: 'الأنواع', investigation: 'الفحوصات', mli: 'الأهمية الطبية القانونية',
    source: 'المصادر', precaution: 'الاحتياطات', mechanism: 'طريقة التأثير', fate: 'المصير',
};

/* generic labels that are never the subject of a question */
const LABEL = new Set(('definition definitions note notes mechanism mechanisms mode route routes dose dosage treatment management ' +
    'investigation investigations complications complication causes cause sources source indications indication contraindications ' +
    'clinical picture clinical features manifestations signs symptoms presentation history findings diagnosis prognosis fate ' +
    'precautions measures control prevention types type classification example examples method methods aim aims objectives ' +
    'introduction summary references appendix answer answers question questions key points remember').split(' '));

function norm(s) {
    return String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
}

function stripMarker(line) {
    return norm(String(line).replace(/^(?:[0-9]{1,2}\s*[-.)•]|[•▪*·◆]|I{1,3}\s*[-.)]|[a-dA-D]\s*[-)])\s+/, ''));
}

function cut(s, max) {
    s = norm(s).replace(/\s*…$/, '');
    if (s.length <= max) return s;
    const part = s.slice(0, max);
    const at = part.lastIndexOf(' ');
    return (at > max * 0.55 ? part.slice(0, at) : part).replace(/[\s,;:\-–]+$/, '') + '…';
}

/* cut at a clause boundary when possible */
function clause(s, max) {
    s = norm(s);
    if (s.length <= max) return s.replace(/[.;]$/, '');
    const head = s.slice(0, max);
    const cuts = [head.lastIndexOf(', '), head.lastIndexOf('; '), head.lastIndexOf(' which '), head.lastIndexOf(' that '), head.lastIndexOf(' (')];
    const at = Math.max.apply(null, cuts);
    if (at > max * 0.4) {
        const out = head.slice(0, at).replace(/[\s,;:]+$/, '');
        if ((out.match(/\(/g) || []).length === (out.match(/\)/g) || []).length) return out;
    }
    let out = cut(s, max);
    // never leave an unclosed bracket
    const open = (out.match(/\(/g) || []).length;
    const close = (out.match(/\)/g) || []).length;
    if (open > close) out = out.replace(/\([^)]*$/, '').replace(/[\s,;:]+$/, '');
    out = out.replace(/[\s,;:]+$/, '');
    let guard = 0;
    while (guard < 6 && /\b(in|on|of|with|and|or|as|to|from|for|by|the|a|an|which|that|who|whom|when|where|if|is|are|was|were|than|at|into|during)$/i.test(out)) {
        out = out.replace(/\s*\S+$/, '');
        guard += 1;
    }
    return out.replace(/\s*…$/, '');
}

function endsOpen(s) {
    return !/[.!?;:)\]]$/.test(norm(s)) || /\b(the|of|with|and|as|in|to|from|for|by|or|a|an)$/i.test(norm(s));
}

function uniq(list) {
    const seen = new Set();
    const out = [];
    list.forEach((x) => {
        const k = norm(x).toLowerCase();
        if (!k || seen.has(k)) return;
        seen.add(k);
        out.push(x);
    });
    return out;
}

function shuffle(list) {
    const copy = list.slice();
    for (let i = copy.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
}

function words(s) {
    return norm(s).toLowerCase().split(/[^a-z\u0600-\u06FF0-9]+/).filter(Boolean);
}

function shareStem(a, b) {
    const A = words(a).filter((w) => w.length >= 5);
    const B = words(b).filter((w) => w.length >= 5);
    return A.some((x) => B.some((y) => x.slice(0, 5) === y.slice(0, 5)));
}

function overlap(a, b) {
    const wa = new Set(words(a).filter((w) => w.length > 3));
    const wb = words(b).filter((w) => w.length > 3);
    if (!wa.size || !wb.length) return 0;
    let hit = 0;
    wb.forEach((w) => { if (wa.has(w)) hit += 1; });
    return hit / Math.min(wa.size, wb.length);
}

function firstWord(s) { return (norm(s).split(' ')[0] || '').toLowerCase().replace(/[^a-z\u0600-\u06FF]/g, ''); }

function display(s) {
    const t = norm(s);
    if (/^[A-Z0-9 ,\-'\/()]{4,}$/.test(t) && /[A-Z]{2}/.test(t)) {
        return t.toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase()).replace(/\b(Of|The|In|On|For|And|To|With)\b/g, (m) => m.toLowerCase());
    }
    return t;
}

function lowFirst(s) {
    s = norm(s);
    if (/^[A-Z][a-z]/.test(s)) return s.charAt(0).toLowerCase() + s.slice(1);
    return s;
}

/* Is this a usable term (something a question may ask about)? */
function validTerm(term) {
    const t = norm(term).replace(/^[«"'“”(\[]+|[»"'“”)\]]+$/g, '').replace(/[.,;:]+$/, '').trim();
    if (!t) return false;
    if (t.length < 3 || t.length > 58) return false;
    if (/[_=]/.test(t)) return false;
    if (/\d{3,}/.test(t)) return false;
    if (!/^[A-Za-z\u0600-\u06FF]/.test(t)) return false;
    if (/\b(is|are|was|were|has|have|had|may|might|can|could|should|must|will|would|means|refers|include|includes|e\.g)\b/i.test(t)) return false;
    const ws = t.split(/\s+/);
    if (ws.length > 5) return false;
    if (LABEL.has(t.toLowerCase())) return false;
    if (LABEL.has(ws[0].toLowerCase()) && ws.length > 1) return false;
    const fw = firstWord(t);
    if (STOP.has(fw) || PRON.has(fw)) return false;
    if (/(ly|ing|ed)$/.test(fw) && ws.length > 2) return false;
    if (ws.length >= 4) {
        const caps = ws.filter((w) => /^[A-Z]/.test(w) || CONNECTOR.has(w.toLowerCase())).length;
        if (caps < ws.length - 1) return false;
    }
    if (ws.length > 1) {
        const bad = ws.slice(1).filter((w) => !/^[A-Z]/.test(w) && !CONNECTOR.has(w.toLowerCase()) && !/[0-9]/.test(w));
        if (bad.length > 1) return false;
    }
    return true;
}

/* Is this a usable option (a short answer fragment, not a clause)? */
function validOption(text) {
    const t = norm(text).replace(/\s*…$/, '');
    if (t.length < 2 || t.length > 105) return false;
    if (!/[A-Za-z\u0600-\u06FF]{3}/.test(t)) return false;
    if (/^[a-z]/.test(t) && t.split(/\s+/).length > 6) return false;
    const fw = firstWord(t);
    if (STOP.has(fw) || PRON.has(fw)) return false;
    if (/^(and|or|but|also|as|so|thus|because|however|which|that|this)\b/i.test(t)) return false;
    if (/\b(the|of|with|and|as|in|to|from|for|by|or|a|an)$/i.test(t)) return false;
    if (/[,;:]$/.test(t)) return false;
    if (/\b(e\.g|i\.e|etc)$/i.test(t)) return false;
    if (/^[a-z][a-z]+ [A-Z][a-z]+/.test(t)) return false;      // two glued cells from a table
    if (/\s[A-Z][a-z]+\s[A-Z][a-z]+\s[A-Z][a-z]+/.test(t)) return false;
    return true;
}

/* ------------------------------------------------------- text -> lines */

function toLines(text) {
    const out = [];
    String(text || '').replace(/\r/g, '\n').split('\n').forEach((raw) => {
        const line = norm(raw.replace(/\u00ad/g, ''));
        if (!line) return;
        if (/^[\d\s.\-–—]+$/.test(line)) return;                       // page numbers
        if (/^(figure|table|fig\.)\s*[\d.]+[\s:.]*$/i.test(line)) return;
        if (line.length > 240) {
            line.split(/(?=(?:^|\s)(?:[0-9]{1,2}\s*[-.)]|[•▪*])\s)/).forEach((part) => {
                const p = norm(part);
                if (p) out.push(p);
            });
        } else out.push(line);
    });
    return out;
}

const LIST_MARK = /^(?:[0-9]{1,2}\s*[-.)•]|[•▪*·◆]|I{1,3}\s*[-.)]|[a-dA-D]\s*[-)])\s+/;

/* a heading line for a list: "Complications:" / "Clinical picture:" / "MLI" */
function headingKind(line) {
    const raw = norm(line);
    if (!raw) return null;
    let label = raw.replace(/\s*:$/, '');
    let inline = '';
    const ci = raw.indexOf(':');
    if (ci > 0) {
        label = norm(raw.slice(0, ci));
        inline = norm(raw.slice(ci + 1));
    }
    if (!label || label.length > 40) return null;
    if (LIST_MARK.test(label)) return null;
    if (/\b(is|are|was|were|may|can|should|must|follows|include|includes|depends)\b/i.test(label)) return null;
    if (label.split(/\s+/).length > 4) return null;
    for (let i = 0; i < KIND.length; i += 1) {
        if (KIND[i][0].test(label)) return { kind: KIND[i][1], heading: label, inline };
    }
    return null;
}

/* a section title, e.g. "1- Acetaminophen (paracetamol, APAP)" or "POSTMORTEM CHANGES" */
function sectionTitle(line, nextLines) {
    const t = norm(line).replace(/\s*:$/, '');
    if (!t || t.length > 64) return null;
    if (LIST_MARK.test(t)) {
        const body = stripMarker(t);
        if (body.length > 48) return null;
        if (/[.,:;]$/.test(body)) return null;
        if (/\be\.g\b|\bi\.e\b|\betc\b/i.test(body)) return null;
        if (/\b(is|are|was|were|may|can|should|must|of the|with|and|or)\b/i.test(body)) return null;
        const ws = body.split(/\s+/);
        if (ws.length < 1 || ws.length > 4) return null;
        if (!/^[A-Z]/.test(body)) return null;
        const ahead = (nextLines || []).slice(0, 2);
        if (!ahead.some((l) => !!headingKind(l))) return null;
        return { title: body, level: 'topic' };
    }
    if (/^[A-Z][A-Z0-9 ,\-'\/()]{4,64}$/.test(t) && t.split(/\s+/).length <= 8 && !/[.,;]$/.test(t)) {
        return { title: t, level: 'chapter' };
    }
    return null;
}

/* a looser subject line, used only to name the thing a list is about */
function topicCandidate(line) {
    const t = norm(line).replace(/\s*:$/, '');
    if (!t || t.length > 46) return null;
    if (/[.!?;:]$/.test(t)) return null;
    if (/\b(is|are|was|were|may|can|should|must|follows|include|includes|shows?|leads?)\b/i.test(t)) return null;
    if (/\be\.g\b|\bi\.e\b|\betc\b/i.test(t)) return null;
    const body = LIST_MARK.test(t) ? stripMarker(t) : t;
    if (!/^[A-Z]/.test(body)) return null;
    if (LABEL.has(body.toLowerCase())) return null;
    if (LABEL.has(firstWord(body))) return null;
    const ws = body.split(/\s+/);
    if (ws.length > 5) return null;
    if (!LIST_MARK.test(t) && /^[a-z]/.test(body)) return null;
    return body;
}

/* --------------------------------------------------------- lists */

function extractLists(lines) {
    const lists = [];
    let chapter = '';
    let topic = '';
    let topicIdx = -999;
    for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        const sec = sectionTitle(line, lines.slice(i + 1));
        if (sec) {
            if (sec.level === 'chapter') { chapter = sec.title; topic = ''; topicIdx = -999; }
            else { topic = sec.title; topicIdx = i; }
            continue;
        }
        if (!headingKind(line)) {
            const cand = topicCandidate(line);
            if (cand) { topic = cand; topicIdx = i; }
        }
        const hk = headingKind(line);
        if (!hk) continue;
        const items = [];
        let j = i + 1;
        if (hk.inline) {
            let full = hk.inline;
            let k = i + 1;
            while (k < lines.length && endsOpen(full) && !LIST_MARK.test(lines[k]) && !headingKind(lines[k]) &&
                !sectionTitle(lines[k], lines.slice(k + 1)) && norm(lines[k]).length < 200) {
                full = norm(full + ' ' + lines[k]);
                k += 1;
            }
            const parts = full.replace(/\.$/, '').split(/[,;]/).map(norm).filter((x) => x.length >= 3 && x.length <= 80);
            if (parts.length >= 3 && parts.length <= 12 && !/\b(is|are|was|were)\b/i.test(full)) {
                const nearT = (topic && i - topicIdx < 45) ? topic : '';
                if (parts.every(validOption)) {
                    lists.push({ kind: hk.kind, heading: hk.heading, section: nearT, chapter, items: parts.map((t) => ({ text: t, idx: i })), idx: i });
                    i = Math.max(i, k - 1);
                }
                continue;
            }
        }
        while (j < lines.length && items.length < 16) {
            const cur = lines[j];
            if (headingKind(cur) || sectionTitle(cur, lines.slice(j + 1))) break;
            if (LIST_MARK.test(cur)) {
                let item = stripMarker(cur);
                let k = j + 1;
                const openItem = (t) => endsOpen(t) && (t.split(/\s+/).length >= 6 || /\b(the|of|with|and|as|in|to|from|for|by|or|a|an|which|that|whose)$/i.test(norm(t)));
                while (k < lines.length && openItem(item) && item.length < 140 && !LIST_MARK.test(lines[k]) && !headingKind(lines[k]) && norm(lines[k]).length < 150) {
                    item = norm(item + ' ' + lines[k]);
                    k += 1;
                }
                items.push({ text: item, idx: j });
                j = k;
                continue;
            }
            // a descriptive line under a short item: skip it, don't end the list
            if (/^[a-z]/.test(cur) || /^(it|this|these|they|such|which|the)\b/i.test(cur)) { j += 1; continue; }
            break;
        }
        const clean = items
            .map((it) => ({ text: norm(it.text).replace(/\s*…$/, '').replace(/[;:]+$/, ''), idx: it.idx }))
            .filter((it) => it.text.length >= 6 && it.text.length <= 150)
            .filter((it) => !/:$/.test(it.text))
            .filter((it) => !/^(see |as in |e\.g\.|i\.e\.)/i.test(it.text))
            .filter((it) => !/\b(e\.g|i\.e|etc)$/i.test(it.text));
        const nearTopic = (topic && i - topicIdx < 45) ? topic : '';
        if (clean.length >= 3) lists.push({ kind: hk.kind, heading: hk.heading, section: nearTopic, chapter, items: clean, idx: i });
        i = Math.max(i, j - 1);
    }
    return lists;
}

/* ------------------------------------------------- definitions */

function looksLikeDefinition(def) {
    const d = norm(def);
    if (d.length < 25 || d.length > 300) return false;
    if (!/^[a-z\u0600-\u06FF("]/.test(d) && !/^(The|A|An)\s/.test(d)) return false;
    const parts = d.split(/,\s*/);
    if (parts.length >= 3) {
        const caps = parts.filter((p) => /^[A-Z]/.test(p)).length;
        if (caps >= parts.length - 1) return false;             // a comma list, not a definition
    }
    if (endsOpen(d)) return false;
    return true;
}

function extractDefinitions(lines) {
    const defs = [];
    let section = '';
    const push = (term, def, idx) => {
        term = norm(term).replace(/^[^A-Za-z\u0600-\u06FF]+/, '').replace(/[.,;:]+$/, '').trim();
        if (!validTerm(term)) return;
        if (!looksLikeDefinition(def)) return;
        defs.push({ term, def: norm(def).replace(/^[:\-–—\s]+/, ''), idx, section });
    };
    lines.forEach((line, idx) => {
        const sec = sectionTitle(line, lines.slice(idx + 1));
        if (sec) { if (sec.level === 'chapter') section = sec.title; return; }
        if (LIST_MARK.test(line)) return;                         // list items are not definitions
        if (headingKind(line)) return;
        const body = line.replace(/^(?:Definition|DEFINITION)\s*[:\-]\s*/, '');
        let m = body.match(/^([A-Z\u0600-\u06FF][^.]{2,55}?)\s+(?:is|are|means|refers to|is defined as|is known as|is termed)\s+(.{20,300})$/);
        if (m) { push(m[1], m[2], idx); return; }
        m = body.match(/^([A-Z][A-Za-z0-9 \-'\/()]{2,42}?)\s*:\s+([a-z].{25,260})$/);
        if (m) push(m[1], m[2], idx);
    });
    return defs;
}

/* --------------------------------------------- two-column tables */

function extractTables(lines) {
    const tables = [];
    for (let i = 0; i < lines.length; i += 1) {
        if (lines[i].indexOf('|') < 0) continue;
        const rows = [];
        let j = i;
        while (j < lines.length && lines[j].indexOf('|') >= 0) {
            const parts = lines[j].split('|').map(norm);
            const key = parts[0];
            const val = parts.slice(1).filter(Boolean).join(' ');
            if (key && val) rows.push({ key, val });
            else if (rows.length && key && !val) rows[rows.length - 1].val = norm(rows[rows.length - 1].val + ' ' + key);
            j += 1;
        }
        if (rows.length >= 4) tables.push({ rows, idx: i });
        i = Math.max(i, j - 1);
    }
    return tables;
}

/* --------------------------------------------- "Sign: causes" rows */

function splitAgents(value) {
    let s = norm(value).replace(/^\(?\s*e\.g\.?,?\s*/i, '').replace(/[()]/g, ' ').replace(/\s+/g, ' ').trim();
    s = s.replace(/^(?:decreased|increased|excess|disrupted|impaired|hypermetabolic|removal of|blockade of)\b[^:]{0,60}:\s*/i, '');
    return uniq(s.split(/[,;]/).map((x) => norm(x).replace(/^[•▪*·–—-]\s*/, '').replace(/\.$/, ''))
        .filter((x) => x.length >= 3 && x.length <= 42 && /^[A-Za-z\u0600-\u06FF]/.test(x))
        .filter((x) => !/\b(is|are|was|were|due|e\.g|such as|as in|may|causes?)\b/i.test(x))
        .filter((x) => !/\b(resistance|volume|output|rate|pressure|contractility|activity|regulation|phosphorylation)$/i.test(x)));
}

function extractSignRows(lines) {
    const rows = [];
    lines.forEach((line, idx) => {
        const m = line.match(/^([A-Za-z][A-Za-z0-9 ,\/()\-]{3,52}?)\s*:\s*(.{3,220})$/);
        if (!m) return;
        const sign = norm(m[1]);
        if (STOP.has(firstWord(sign)) || PRON.has(firstWord(sign))) return;
        if (headingKind(sign) || LABEL.has(sign.toLowerCase())) return;
        const agents = splitAgents(m[2]);
        if (agents.length < 1 || agents.length > 8) return;
        rows.push({ sign, agents, idx });
    });
    const blocks = [];
    rows.forEach((row) => {
        const last = blocks[blocks.length - 1];
        if (last && row.idx - last[last.length - 1].idx <= 6) last.push(row);
        else blocks.push([row]);
    });
    return blocks.filter((b) => b.length >= 3);
}

/* --------------------------------------------------- toxidromes */

function extractToxidromes(lines) {
    const out = [];
    const isTox = (line) => /^([0-9]{1,2}\s*[-.)]\s*)?[A-Z][A-Za-z\- ]{2,40}?(?:syndrome|toxidrome)\s*:?\s*$/i.test(line);
    lines.forEach((line, idx) => {
        if (!isTox(line)) return;
        const name = norm(line.replace(/^[0-9]{1,2}\s*[-.)]\s*/, '').replace(/:$/, ''));
        if (!validTerm(name)) return;
        const block = [];
        let j = idx + 1;
        while (j < lines.length && j < idx + 20 && !isTox(lines[j])) { block.push(lines[j]); j += 1; }
        const joined = block.join(' ');
        const pic = joined.match(/Clinical picture\s*:?\s*(.{10,260}?)(?:Causes|Management|Treatment|$)/i);
        const causes = joined.match(/Causes?\s*:?\s*(.{5,220})/i);
        if (!pic) return;
        out.push({ name, picture: norm(pic[1]).replace(/[.;]$/, ''), causes: causes ? splitAgents(causes[1]) : [], idx });
    });
    return out;
}

/* --------------------------------------------------- numbers */

function perturb(value) {
    const m = norm(value).match(/^(\d+(?:\.\d+)?)(?:\s*[-–]\s*(\d+(?:\.\d+)?))?\s*([A-Za-z%°\/]+)?$/);
    if (!m) return [];
    const a = parseFloat(m[1]);
    const b = m[2] ? parseFloat(m[2]) : null;
    const unit = m[3] ? ' ' + m[3] : '';
    const fmt = (n) => (Math.round(n * 100) / 100).toString();
    const out = [];
    if (b !== null) {
        const span = Math.max(b - a, a * 0.1);
        out.push(fmt(Math.max(0, a - span)) + '–' + fmt(a) + unit);
        out.push(fmt(b) + '–' + fmt(b + span) + unit);
        out.push(fmt(a + span) + '–' + fmt(b + span * 2) + unit);
    } else {
        const step = a >= 100 ? Math.max(10, Math.round(a * 0.2)) : (a >= 10 ? 2 : (a >= 1 ? 0.2 : 0.05));
        out.push(fmt(a + step) + unit);
        out.push(fmt(Math.max(0, a - step)) + unit);
        out.push(fmt(a * 2) + unit);
    }
    return out;
}

function extractNumbers(lines) {
    const out = [];
    lines.forEach((line, idx) => {
        const m = stripMarker(line).match(/^([A-Za-z][A-Za-z0-9 \/()\-]{2,45}?)\s*[:=]\s*(\d+(?:\.\d+)?(?:\s*[-–]\s*\d+(?:\.\d+)?)?)\s*([A-Za-z%°\/]+(?:\/[A-Za-z]+)?)?$/);
        if (!m) return;
        const label = norm(m[1]);
        if (!validTerm(label) || label.split(' ').length > 4) return;
        out.push({ label, value: norm(m[2] + (m[3] ? ' ' + m[3] : '')), idx });
    });
    return out;
}

/* ------------------------------------------- mock MCQ sets (Q1..Qn + key) */

function extractMockSet(lines) {
    const key = {};
    lines.forEach((line) => {
        const km = line.match(/^([0-9]{1,2})\s+([A-D])\s*[.)]\s+(.+)$/);
        if (km) {
            const num = parseInt(km[1], 10);
            if (num >= 1 && num <= 80) key[num] = { letter: km[2], concept: norm(km[3]) };
        }
    });
    const items = [];
    let cur = null;
    const flush = () => {
        if (cur && cur.stem.length > 20 && cur.options.length === 4) items.push(cur);
        cur = null;
    };
    lines.forEach((line, idx) => {
        const qm = line.match(/^Q\s?([0-9]{1,2})\b[.:)]?\s*(.*)$/);
        if (qm) { flush(); cur = { num: parseInt(qm[1], 10), stem: norm(qm[2]), options: [], idx }; return; }
        if (!cur) return;
        const om = line.match(/^([A-D])\s*[.)]\s+(.+)$/);
        if (om) { cur.options.push({ letter: om[1], text: norm(om[2]) }); return; }
        if (!cur.options.length) cur.stem = norm(cur.stem + ' ' + line);
    });
    flush();
    return items.map((item) => {
        const k = key[item.num];
        if (!k) return null;
        const answer = item.options.findIndex((o) => o.letter === k.letter);
        if (answer < 0) return null;
        return { stem: item.stem, options: item.options.map((o) => o.text), answer, why: k.concept, num: item.num };
    }).filter(Boolean);
}

/* ------------------------------------------------ case studies */

function extractCases(lines) {
    const out = [];
    const isCase = (l) => /^Case\s*\(?[0-9]{1,2}\)?\s*[:.]/i.test(l);
    for (let i = 0; i < lines.length; i += 1) {
        if (!isCase(lines[i])) continue;
        const body = [];
        let j = i + 1;
        while (j < lines.length && j < i + 24) {
            if (isCase(lines[j])) break;
            body.push(lines[j]);
            const last = lines[j];
            j += 1;
            if (/\?\s*$/.test(last)) break;
        }
        const text = norm(body.join(' '));
        const qAt = text.lastIndexOf('?');
        if (qAt < 80) { i = j - 1; continue; }
        const stem = norm(text.slice(0, qAt + 1));
        const disc = [];
        let k = j;
        while (k < lines.length && k < j + 24 && !isCase(lines[k])) { disc.push(lines[k]); k += 1; }
        const discText = norm(disc.join(' '));
        if (discText.length < 60) { i = k - 1; continue; }
        const wrong = discText.match(/wrong answers?(?:\s+include)?\s*:?\s*(.{10,320})/i);
        out.push({
            stem,
            model: cut(discText.replace(/^.{0,0}/, ''), 420),
            wrong: wrong ? norm(wrong[1]) : '',
            idx: i,
        });
        i = k - 1;
    }
    return out;
}

/* ------------------------------------------------------- validation */

function validate(item) {
    if (!item || !item.stem || !Array.isArray(item.options)) return false;
    const stem = norm(item.stem);
    if (stem.length < 30 || stem.length > 480) return false;
    if (/_____/.test(stem)) return false;
    if (!/[A-Za-z\u0600-\u06FF]{3}/.test(stem)) return false;
    if (/\b(why|what|which|how)\s*$/i.test(stem)) return false;
    const opts = item.options.map((o) => norm(o).replace(/\s*…$/, ''));
    if (opts.length !== 4) return false;
    const seen = new Set();
    for (let i = 0; i < opts.length; i += 1) {
        if (!validOption(opts[i])) return false;
        const k = opts[i].toLowerCase();
        if (seen.has(k)) return false;
        seen.add(k);
        for (let j = 0; j < i; j += 1) if (overlap(opts[i], opts[j]) > 0.75) return false;
    }
    if (!(item.answer >= 0 && item.answer < 4)) return false;
    if (!item.why || norm(item.why).length < 12) return false;
    if (item.optionWhy && item.optionWhy.filter(Boolean).length < 2) return false;
    return true;
}

/* ------------------------------------------------------- builders */

function makeMcq(stem, correctText, distractors, why, whyPairs, meta) {
    const map = {};
    (whyPairs || []).forEach((p) => { if (p && p.t) map[norm(p.t).toLowerCase()] = p.why || ''; });
    const entries = [{ t: norm(correctText), right: true }]
        .concat(uniq((distractors || []).map(norm).filter(Boolean)).filter((d) => d.toLowerCase() !== norm(correctText).toLowerCase()).map((t) => ({ t, right: false })));
    if (entries.length !== 4) return null;
    const options = shuffle(entries);
    const answer = options.findIndex((o) => o.right);
    const item = {
        stem: norm(stem),
        options: options.map((o) => o.t.replace(/\s*…$/, '')),
        answer,
        why: norm(why),
        optionWhy: options.map((o) => map[o.t.toLowerCase()] || ''),
        topic: (meta && meta.topic) || 'fact',
        ref: (meta && meta.ref) || '',
        gen: GEN,
        source: 'gen',
        level: 'medium',
        box: 0,
        due: (meta && meta.due) || new Date().toISOString().slice(0, 10),
        seen: 0,
        right: 0,
        wrong: 0,
    };
    if (!item.optionWhy.some(Boolean)) delete item.optionWhy;
    return item;
}

/* --- lists --- */

const KIND_NOUN = {
    feature: 'clinical features', complication: 'complications', contraindication: 'contraindications',
    indication: 'indications', management: 'lines of management', cause: 'causes', type: 'types',
    investigation: 'investigations', mli: 'medico-legal points', source: 'sources',
    precaution: 'precautions', mechanism: 'mechanisms', fate: 'possible outcomes',
};

function listStem(list, mode, variant) {
    const noun = KIND_NOUN[list.kind] || 'items listed under «' + list.heading + '»';
    const hm = list.heading.match(/^(.{3,40}?)\s+of\s+(.{3,50})$/i);
    let topic = '';
    if (hm) topic = display(hm[2]);
    else if (list.section) topic = display(list.section);
    const t = topic ? lowFirst(topic) : '';
    const of = t ? ' of ' + t : '';
    if (mode === 'not') return 'According to the book, which of the following is NOT one of the ' + noun + of + '?';
    const v = variant || 0;
    if (t) {
        const alt = {
            feature: ['A patient with ' + t + ' typically shows which of the following?', 'Which of the following is a clinical feature of ' + t + '?'],
            complication: ['Which of the following can complicate ' + t + '?', 'Which of the following is a recognised complication of ' + t + '?'],
            cause: ['Which of the following is a known cause of ' + t + '?', 'Which of the following can cause ' + t + '?'],
            management: ['Which of the following is part of treating ' + t + '?', 'Which of the following is part of the management of ' + t + '?'],
            indication: ['Which of the following is an indication for ' + t + '?'],
            contraindication: ['Which of the following is a contraindication to ' + t + '?'],
            type: ['Which of the following is a recognised type of ' + t + '?', 'Which of the following is a type of ' + t + '?'],
            investigation: ['Which of the following is used to investigate ' + t + '?', 'Which of the following is part of the work-up of ' + t + '?'],
            mli: ['Which of the following is a medico-legal point about ' + t + '?', 'Which of the following is a medico-legal importance of ' + t + '?'],
            source: ['Which of the following is a source of ' + t + '?'],
            precaution: ['Which of the following is a preventive measure for ' + t + '?'],
            mechanism: ['Which of the following describes how ' + t + ' acts?', 'Which of the following is a mechanism of ' + t + '?'],
            fate: ['Which of the following is a possible outcome of ' + t + '?'],
        }[list.kind];
        if (alt && alt.length) return alt[v % alt.length];
    }
    return 'Which of the following is one of the ' + noun + of + '?';
}

function listMcqs(lists, ref) {
    const mcqs = [];
    lists.forEach((list) => {
        const members = uniq(list.items.map((i) => clause(i.text, 84))).filter(validOption);
        if (members.length < 3) return;
        const hm0 = list.heading.match(/^(.{3,40}?)\s+of\s+(.{3,50})$/i);
        const topic = hm0 ? display(hm0[2]) : (list.section ? display(list.section) : '');
        if (!topic) return;
        // prefer distractors from the same chapter: same subject area, so they are plausible
        let others = lists.filter((l) => l !== list && l.kind === list.kind && l.chapter && l.chapter === list.chapter);
        if (!others.length) others = lists.filter((l) => l !== list && l.kind === list.kind && !l.chapter && !list.chapter);
        if (!others.length) return;
        const outside = [];
        others.forEach((l) => l.items.forEach((i) => {
            const t = clause(i.text, 84);
            if (validOption(t) && !members.some((m) => overlap(m, t) > 0.5 || shareStem(m, t))) {
                outside.push({ text: t, section: display(l.section || l.heading), hasSubject: !!(l.section || / of /i.test(l.heading)) });
            }
        }));
        const outsideOk = outside.filter((o) => o.hasSubject);
        if (outsideOk.length < 3) return;

        const rounds = Math.min(members.length, 4);
        const usedCorrect = new Set();
        for (let r = 0; r < rounds; r += 1) {
            const pool = members.filter((m) => !usedCorrect.has(m.toLowerCase()));
            if (!pool.length) break;
            const correct = pool[Math.floor(Math.random() * pool.length)];
            usedCorrect.add(correct.toLowerCase());
            const wrong = shuffle(uniq(outsideOk.map((o) => o.text))).slice(0, 3);
            if (wrong.length < 3) break;
            const whyPairs = [{ t: correct, why: 'مذكورة في «' + list.heading + '»' + (topic ? ' لـ' + topic : '') }]
                .concat(wrong.map((t) => {
                    const src = outsideOk.find((o) => overlap(o.text, t) > 0.6);
                    return { t, why: src ? 'دي من «' + src.section + '»' : '' };
                }));
            const why = 'الإجابة «' + cut(correct, 70) + '» مذكورة في الكتاب تحت «' + list.heading + '»' + (topic ? ' لـ' + topic : '') + '.';
            const item = makeMcq(listStem(list, 'is', r), correct, wrong, why, whyPairs, { topic: 'list', ref });
            if (validate(item)) mcqs.push(item);
        }

        if (members.length >= 4) {
            const odd = outsideOk[0].text;
            const three = shuffle(members).slice(0, 3);
            const whyPairs = [{ t: odd, why: 'مش موجودة في «' + list.heading + '» — دي من «' + outsideOk[0].section + '»' }]
                .concat(three.map((t) => ({ t, why: 'مذكورة في «' + list.heading + '»' })));
            const why = '«' + cut(odd, 60) + '» مش موجودة تحت «' + list.heading + '»' + (topic ? ' لـ' + topic : '') + ' — دي من «' + outsideOk[0].section + '».';
            const item = makeMcq(listStem(list, 'not'), odd, three, why, whyPairs, { topic: 'list', ref });
            if (validate(item)) mcqs.push(item);
        }
    });
    return mcqs;
}

/* --- definitions --- */

function definitionMcqs(defs, ref) {
    const mcqs = [];
    const pool = defs.filter((d) => d.def.length >= 30 && d.def.length <= 260);
    pool.forEach((d) => {
        const others = pool.filter((o) => o !== d && o.term !== d.term && Math.abs(o.def.length - d.def.length) < 120);
        if (others.length < 3) return;
        const correct = clause(d.def, 96);
        if (!validOption(correct)) return;
        const picked = shuffle(others).slice(0, 3);
        const distractors = picked.map((o) => clause(o.def, 96));
        if (distractors.some((x) => !validOption(x))) return;
        const whyPairs = [{ t: correct, why: 'ده تعريف ' + d.term }]
            .concat(picked.map((o, i) => ({ t: distractors[i], why: 'ده تعريف ' + o.term + '، مش ' + d.term })));
        const why = 'الكتاب بيعرّف ' + d.term + ' كده: «' + cut(d.def, 150) + '»';
        const item = makeMcq('Which of the following best describes ' + d.term + '?', correct, distractors, why, whyPairs, { topic: 'definition', ref });
        if (validate(item)) mcqs.push(item);
    });
    return mcqs;
}

/* --- tables --- */

function tableMcqs(tables, ref) {
    const mcqs = [];
    tables.forEach((table) => {
        const rows = table.rows.filter((r) => validOption(r.key) && r.key.length < 55 && r.val.length > 6);
        if (rows.length < 5) return;
        rows.slice(0, 30).forEach((row) => {
            const others = rows.filter((r) => r !== row && overlap(r.val, row.val) < 0.4 && norm(r.key).toLowerCase() !== norm(row.key).toLowerCase());
            if (others.length < 3) return;
            const correct = cut(row.key, 60);
            const picked = shuffle(others).slice(0, 3);
            const distractors = picked.map((r) => cut(r.key, 60));
            if (distractors.some((x) => !validOption(x))) return;
            const whyPairs = [{ t: correct, why: 'الكتاب بيحطها مقابل: ' + cut(row.val, 70) }]
                .concat(picked.map((r, i) => ({ t: distractors[i], why: 'دي مقابل: ' + cut(r.val, 70) })));
            const stem = 'Which of the following matches: ' + clause(row.val, 80) + '?';
            const item = makeMcq(stem, correct, distractors, 'الجدول في الكتاب: «' + cut(row.key + ' — ' + row.val, 140) + '»', whyPairs, { topic: 'table', ref });
            if (validate(item)) mcqs.push(item);
        });
    });
    return mcqs;
}

/* --- sign -> cause rows --- */

function signMcqs(blocks, ref) {
    const mcqs = [];
    blocks.forEach((block) => {
        block.forEach((row) => {
            const others = block.filter((r) => r !== row && r.sign !== row.sign && r.agents[0] !== row.agents[0]);
            if (others.length < 3) return;
            const agent = row.agents[0];
            if (!validOption(agent)) return;
            const picked = shuffle(others).slice(0, 3);
            const distractors = picked.map((r) => r.agents[0]);
            if (distractors.some((x) => !validOption(x))) return;
            const whyPairs = [{ t: agent, why: 'بيسبب «' + row.sign + '»' }]
                .concat(picked.map((r, i) => ({ t: distractors[i], why: 'بيسبب «' + r.sign + '»' })));
            const stem = 'A patient presents with ' + lowFirst(row.sign) + '. Which of the following is the most likely cause?';
            const item = makeMcq(stem, agent, distractors, 'الكتاب بيحط «' + row.sign + '» مع: ' + row.agents.slice(0, 4).join(', ') + '.', whyPairs, { topic: 'sign', ref });
            if (validate(item)) mcqs.push(item);
        });
    });
    return mcqs;
}

/* --- toxidromes --- */

function toxidromeMcqs(tox, ref) {
    const mcqs = [];
    tox.forEach((t) => {
        const others = tox.filter((o) => o !== t && o.picture.length > 20);
        if (others.length < 3) return;
        const signs = clause(t.picture.split(/[,;]/).slice(0, 3).join(', '), 100);
        if (signs.length < 15) return;
        const picked = shuffle(others).slice(0, 3);
        const distractors = picked.map((o) => o.name);
        const whyPairs = [{ t: t.name, why: 'أعراضه: ' + cut(t.picture, 80) }]
            .concat(picked.map((o, i) => ({ t: distractors[i], why: 'أعراضه: ' + cut(o.picture, 70) })));
        const stem = 'A patient presents with ' + lowFirst(signs) + '. Which toxidrome is this?';
        const item = makeMcq(stem, t.name, distractors, 'الكتاب بيوصف ' + t.name + ': «' + cut(t.picture, 130) + '»', whyPairs, { topic: 'toxidrome', ref });
        if (validate(item)) mcqs.push(item);

        if (t.causes.length >= 3) {
            const all = [];
            others.forEach((o) => o.causes.forEach((c) => all.push({ c, from: o.name })));
            const picked2 = shuffle(uniq(all.map((x) => x.c)).filter(validOption)).slice(0, 3);
            if (picked2.length === 3 && validOption(t.causes[0])) {
                const whyPairs2 = [{ t: t.causes[0], why: 'من أسباب ' + t.name }]
                    .concat(picked2.map((c) => {
                        const src = all.find((x) => norm(x.c).toLowerCase() === norm(c).toLowerCase());
                        return { t: c, why: src ? 'من أسباب ' + src.from : '' };
                    }));
                const item2 = makeMcq('Which of the following can cause ' + t.name + '?', t.causes[0], picked2,
                    'الكتاب بيذكر من أسبابه: ' + t.causes.slice(0, 5).join(', ') + '.', whyPairs2, { topic: 'toxidrome', ref });
                if (validate(item2)) mcqs.push(item2);
            }
        }
    });
    return mcqs;
}

/* --- numbers --- */

function numberMcqs(nums, ref) {
    const mcqs = [];
    nums.forEach((n) => {
        const distractors = uniq(perturb(n.value)).filter(validOption).slice(0, 3);
        if (distractors.length < 3) return;
        const whyPairs = [{ t: n.value, why: 'القيمة الصح' }]
            .concat(distractors.map((d) => ({ t: d, why: 'الكتاب بيقول ' + n.value })));
        const stem = 'Which of the following is the correct value of ' + lowFirst(n.label) + '?';
        const item = makeMcq(stem, n.value, distractors, 'الكتاب بيقول: ' + n.label + ' = ' + n.value + '.', whyPairs, { topic: 'number', ref });
        if (validate(item)) mcqs.push(item);
    });
    return mcqs;
}

/* --- mock sets + cases --- */

function mockMcqs(mock, ref) {
    return mock.map((m) => {
        const item = makeMcq(m.stem, m.options[m.answer], m.options.filter((_, i) => i !== m.answer),
            m.why ? 'من بنك أسئلة الكتاب — ' + m.why + '.' : 'من بنك أسئلة الكتاب.',
            null, { topic: 'mock', ref });
        return validate(item) ? item : null;
    }).filter(Boolean);
}

function caseItems(cases, ref) {
    const mcqs = [];
    const written = [];
    cases.forEach((c) => {
        const answer = clause(norm(c.model).split(/(?<=[.!?])\s/)[0] || '', 90);
        const wrongs = c.wrong
            ? uniq(c.wrong.replace(/\.$/, '').split(/,\s*(?:and\s+)?|\s+and\s+/).map(norm)).filter((x) => validOption(x) && x.length > 4)
            : [];
        if (wrongs.length >= 3 && validOption(answer)) {
            const whyPairs = [{ t: answer, why: 'ده اللي الكتاب بيقوله' }]
                .concat(wrongs.slice(0, 3).map((w) => ({ t: w, why: 'الكتاب بيعدّها إجابة غلط' })));
            const item = makeMcq(c.stem, answer, wrongs.slice(0, 3), 'الكتاب: «' + cut(c.model, 190) + '»', whyPairs, { topic: 'case', ref });
            if (validate(item)) mcqs.push(item);
        }
        if (c.stem.length > 60 && c.model.length > 60) {
            written.push({ q: c.stem, model: c.model, kind: 'case', ref, gen: GEN });
        }
    });
    return { mcqs, written };
}

/* ------------------------------------------------------------- main */

function generate(text, opts) {
    const options = opts || {};
    const ref = options.ref || '';
    const due = options.due || new Date().toISOString().slice(0, 10);
    const lines = toLines(text);
    const defs = extractDefinitions(lines);
    const lists = extractLists(lines);
    const tables = extractTables(lines);
    const blocks = extractSignRows(lines);
    const tox = extractToxidromes(lines);
    const nums = extractNumbers(lines);
    const mock = extractMockSet(lines);
    const cases = extractCases(lines);
    const caseOut = caseItems(cases, ref);

    let mcqs = []
        .concat(mockMcqs(mock, ref))
        .concat(caseOut.mcqs)
        .concat(listMcqs(lists, ref))
        .concat(toxidromeMcqs(tox, ref))
        .concat(tableMcqs(tables, ref))
        .concat(signMcqs(blocks, ref))
        .concat(definitionMcqs(defs, ref))
        .concat(numberMcqs(nums, ref));

    const seenStem = new Map();
    const seenAnswer = new Set();
    mcqs = mcqs.filter((m) => {
        const s = norm(m.stem).toLowerCase();
        const a = norm(m.options[m.answer]).toLowerCase();
        const key = s + '||' + a;
        if (seenAnswer.has(key)) return false;
        const n = seenStem.get(s) || 0;
        if (n >= 1 && m.topic !== 'mock') return false;
        seenStem.set(s, n + 1);
        seenAnswer.add(key);
        return true;
    });

    const cards = defs.filter((d) => validTerm(d.term) && d.def.length >= 30).map((d) => ({
        front: 'What is ' + d.term + '?', back: d.term + ' — ' + cut(d.def, 300), kind: 'definition', ref, gen: GEN,
    }));

    const written = caseOut.written
        .concat(defs.filter((d) => validTerm(d.term) && d.def.length >= 45).slice(0, 40).map((d) => ({
            q: 'اشرح: ' + d.term, model: cut(d.def, 400), kind: 'short', ref, gen: GEN,
        })));

    return {
        cards, mcqs, written,
        stats: {
            lines: lines.length, defs: defs.length, lists: lists.length, tables: tables.length,
            signBlocks: blocks.length, tox: tox.length, nums: nums.length, mock: mock.length, cases: cases.length,
        },
    };
}

root.StudyQuestions = { generate, validate, version: GEN, _debug: { toLines, extractLists, extractDefinitions, sectionTitle, headingKind } };
})(typeof window !== 'undefined' ? window : globalThis);
if (typeof module !== 'undefined' && module.exports) module.exports = globalThis.StudyQuestions;
