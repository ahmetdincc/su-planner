#!/usr/bin/env node
// SU Flowchart Planner server: the website at / and the AI connector (MCP, Streamable HTTP) at /mcp.
// Run: node mcp/server.js   (uses $PORT, default 8787; hosting platforms like Render set PORT and the public URL)
// The planning logic is not duplicated: the engine part of web/index.html is loaded and run as is,
// so AI assistants get the same answers as the website.
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const WEB = path.join(ROOT, 'web');
const VERSION = '1.0.0';
const args = process.argv.slice(2);
const HTTP_PORT = +process.env.PORT || (args.includes('--port') ? +args[args.indexOf('--port') + 1] : 8787);
const PUBLIC_URL = (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || `http://localhost:${HTTP_PORT}`).replace(/\/$/, '');
// Where plan links open: the website on GitHub Pages (override with SITE_URL).
const SITE_URL = (process.env.SITE_URL || 'https://ahmetdincc.github.io/su-planner').replace(/\/$/, '');
const log = (...a) => process.stderr.write('[su-planner] ' + a.join(' ') + '\n');

// ---------- load data + engine ----------
const D = JSON.parse(fs.readFileSync(path.join(WEB, 'data.json'), 'utf8'));
const E = loadEngine();
E.setData(D);

function loadEngine(){
  const html = fs.readFileSync(path.join(WEB, 'index.html'), 'utf8');
  const start = html.indexOf('(() => {', html.lastIndexOf('<script>'));
  const end = html.indexOf('function render(){', start);
  if(start < 0 || end < 0) throw new Error('could not find the planner engine in web/index.html');
  const body = html.slice(start + '(() => {'.length, end);
  const api = `
  return {
    setData(d){ D = d; }, setState(o){ S = Object.assign({progA:'BSCS', termA:null, second:'none', progB:'BSEE', maxCr:19, summer:false, intl:false, curN:null, gradN:null}, o); },
    setDone(a){ DONE = new Set(a || []); }, setFav(a){ FAV = new Set(a || []); }, setModels(m){ CUR_MODELS = m; },
    currentModels, termsFor, termSeq, balancedPlan, evalProgram, validate, courseInfo, preOf, exprText, codesIn, seasonsOf,
    creditOf, curIdx, planStart, programModel, isMainCourse, mainFinishIdx, nearestDegree, countsIn, termLabel, isInternship
  };`;
  const sandbox = { console: { log(){}, warn(){}, error(){} }, localStorage: undefined, document: undefined, window: {}, setTimeout, clearTimeout, TextDecoder };
  vm.createContext(sandbox);
  return vm.runInContext('(function(){' + body + api + '})()', sandbox, { filename: 'planner-engine.js' });
}

// ---------- helpers ----------
const SEASON = {F:'Fall', S:'Spring', U:'Summer'};
const normCode = c => String(c || '').toUpperCase().replace(/\s+/g, ' ').trim().replace(/^([A-Z]{2,5})\s?(\d)/, '$1 $2');
const progCode = p => { if(!p) return null; const u = String(p).toUpperCase().trim();
  const all = {...D.programs, ...D.minors};
  if(all[u]) return u;
  for(const [k, v] of Object.entries(all)) if(v.toUpperCase() === u || (D.short[k] || '').toUpperCase() === u || (u === (D.short[k]||'') + '-MINOR')) return k;
  for(const [k, v] of Object.entries(all)) if(v.toUpperCase().includes(u)) return k;
  return null; };
function termCode(t){
  if(!t) return null; const s = String(t).trim();
  if(/^\d{6}$/.test(s)) return s;
  let m = s.match(/^(fall|spring)\s*(\d{2,4})(?:\s*[-/]\s*(\d{2,4}))?$/i);
  if(m){ let y = +m[2]; if(y < 100) y += 2000; const fall = m[1].toLowerCase() === 'fall';
    // "Spring 2026" alone means the calendar year: spring of 2025-2026. "Spring 2025-2026" names the academic year.
    if(!fall && !m[3]) y -= 1;
    return y + (fall ? '01' : '02'); }
  return null;
}
const admitTerms = prog => D.terms.filter(t => D.degrees[prog + '_' + t.code]);
const fail = msg => { const e = new Error(msg); e.user = true; throw e; };

function setup(a){
  const progA = progCode(a.program || 'BSCS'); if(!progA || !D.programs[progA]) fail(`Unknown major "${a.program}". Majors: ${Object.entries(D.programs).map(([k,v]) => `${k} (${v})`).join(', ')}.`);
  let termA = termCode(a.admit_term) || D.defaultTerm;
  const ats = admitTerms(progA);
  if(!ats.find(t => t.code === termA)){ const near = ats.filter(t => t.code <= termA).pop() || ats[ats.length - 1]; termA = near.code; }
  const st = (a.second_type || (a.second_program ? 'double_major' : 'none')).toLowerCase();
  const second = /minor/.test(st) ? 'minor' : /double|dm|major/.test(st) ? 'dm' : 'none';
  const progB = second === 'none' ? 'BSEE' : progCode(a.second_program);
  if(second === 'dm' && (!progB || !D.programs[progB] || progB === progA)) fail(`Second major must be another major: ${Object.keys(D.programs).filter(k => k !== progA).join(', ')}.`);
  if(second === 'minor' && (!progB || !D.minors[progB])) fail(`Minor must be one of: ${Object.keys(D.minors).join(', ')}.`);
  const regs = E.termSeq(termA, 20, false);
  let curN = null;
  if(a.current_term){ const c = termCode(a.current_term); const i = regs.findIndex(t => `${t.year}${t.season === 'F' ? '01' : '02'}` === c); if(i < 0) fail(`current_term ${a.current_term} is not a fall/spring term on or after the admit term ${E.termLabel(termA)}.`); curN = i; }
  let gradN = null;
  if(a.graduate_by){ const c = termCode(a.graduate_by); const i = regs.findIndex(t => `${t.year}${t.season === 'F' ? '01' : '02'}` === c); if(i < 0) fail(`graduate_by ${a.graduate_by} is not a fall/spring term after the admit term.`); gradN = i + 1; }
  let mainBy = null;
  if(a.finish_main_by){ const c = termCode(a.finish_main_by); const i = regs.findIndex(t => `${t.year}${t.season === 'F' ? '01' : '02'}` === c); if(i < 0) fail(`finish_main_by ${a.finish_main_by} is not a fall/spring term after the admit term.`); mainBy = i + 1; }
  const S = {progA, termA, second, progB: progB || 'BSEE', maxCr: +a.max_su_per_term || 19, summer: !!a.summer_terms, intl: !!a.international_student, curN, gradN, mainBy, fromCur: curN != null};
  const readAs = {admit_term: E.termLabel(termA)};
  if(curN != null) readAs.current_term = regs[curN].label + ` (term ${curN + 1})`;
  if(gradN) readAs.graduate_by = regs[gradN - 1].label + ` (term ${gradN})`;
  if(mainBy) readAs.finish_main_by = regs[mainBy - 1].label + ` (term ${mainBy})`;
  E.setState(S);
  E.setDone((a.completed || []).map(normCode));
  E.setFav((a.starred || []).map(normCode));
  const models = E.currentModels(); E.setModels(models);
  return {S, models, readAs};
}
const termName = (terms, i) => i === -2 ? 'Completed' : i === -1 ? 'Unplaced' : (terms[i] ? terms[i].label : 'term ' + i);

function describeCode(code, models){
  if(code.startsWith('#')){ const info = E.courseInfo(code, models); return {code: null, slot: info.code, slot_id: code, choose: info.name, su: 3}; }
  const c = D.courses[code] || {}; const info = E.courseInfo(code, models);
  return {code, name: c.n || '', su: E.creditOf(code), category: categoryOf(code, models)};
}
function categoryOf(code, models){
  const out = [];
  models.forEach(m => { if(m.required.has(code)) out.push(`${D.short[m.prog] || m.prog} required`); else { const c = m.catOf(code); if(c) out.push(`${D.short[m.prog] || m.prog} ${c.name}`); } });
  return out.join('; ') || 'not in any requirement list';
}
function requirementRows(models, codes){
  return models.map(m => ({program: m.name + (m.kind === 'dm' ? ' (double major)' : m.kind === 'minor' ? '' : ' (major)'), requirements:
    E.evalProgram(m, codes, models).map(r => ({name: r.name, have: Math.round(r.have * 10) / 10, need: r.need, unit: r.unit, met: r.ok, note: r.note || undefined}))}));
}
function planReport(S, models, terms, place, opts = {}){
  const entries = Object.entries(place);
  const issues = [];
  const unplaced = entries.filter(([, i]) => i === -1).map(([c]) => c.startsWith('#') ? E.courseInfo(c, models).code : c);
  if(unplaced.length) issues.push(`${unplaced.length} course(s) do not fit before ${terms[terms.length - 1].label}: ${unplaced.join(', ')}`);
  const byTerm = terms.map(t => ({term: t.label, summer: !t.regular || undefined, courses: entries.filter(([, i]) => i === t.idx).map(([c]) => describeCode(c, models))}))
    .map(x => ({...x, su: x.courses.reduce((a, c) => a + (c.su || 0), 0)}))
    .filter(x => x.courses.length || !x.summer);
  byTerm.forEach(x => { if(x.su > (x.summer ? 7 : S.maxCr)) issues.push(`${x.term}: ${x.su} SU is over the ${x.summer ? 7 : S.maxCr} SU limit`); });
  const warnings = [];
  entries.forEach(([c, i]) => { if(i >= 0){ const w = E.validate(c, i, terms, place); if(w.length) warnings.push({course: c, term: termName(terms, i), problems: w}); } });
  if(warnings.length) issues.push(`${warnings.length} course(s) break a prerequisite, season or credit rule (see warnings)`);
  const reqs = requirementRows(models, Object.keys(place));
  reqs.forEach(p => p.requirements.forEach(r => { if(!r.met) issues.push(`${p.program}: ${r.name} ${r.have}/${r.need} ${r.unit}`); }));
  let mainInfo;
  if(models.length > 1 && models[1].kind === 'dm'){ const mb = S.mainBy || 8; const mi = E.mainFinishIdx(models, place);
    const n = terms.slice(0, mi + 1).filter(t => t.regular).length;
    mainInfo = {program: models[0].name, finishes: mi >= 0 ? `${terms[mi].label} (term ${n})` : null, target_terms: mb};
    if(n > mb) issues.push(`${models[0].name} finishes in term ${n}, after the ${mb}-term target (finish_main_by). Raise max_su_per_term or allow summer_terms.`); }
  const last = Math.max(...entries.map(([, i]) => i)); const lastT = terms[last];
  const out = {
    program: models.map(m => `${m.name}${m.kind === 'dm' ? ' (double major)' : ''}`).join(' + '),
    admit_term: E.termLabel(S.termA), requirements_catalog_term: E.termLabel(models[0].term),
    doable: issues.length === 0, graduating: lastT ? lastT.label : null, main_major: mainInfo, issues,
    terms_read_as: opts.readAs,
    completed: entries.filter(([, i]) => i === -2).map(([c]) => c),
    terms: byTerm.filter(x => { const t = terms.find(y => y.label === x.term); return x.courses.length || (t.idx >= E.planStart() && t.idx <= last); }),
    warnings: warnings.length ? warnings : undefined,
    requirements: reqs,
    note: 'Slots with "slot" instead of "code" are elective placeholders: pick any course from that pool (search_courses with the category).'
  };
  if(opts.link !== false) out.open_in_planner = planLink(S, place, terms);
  return out;
}
function planLink(S, place, terms){
  const payload = {ui: {progA: S.progA, termA: S.termA, second: S.second, progB: S.progB, maxCr: S.maxCr, summer: S.summer, intl: S.intl, curN: S.curN, gradN: S.gradN, mainBy: S.mainBy, mode: 'cols'},
    done: [...new Set(Object.entries(place).filter(([, i]) => i === -2).map(([c]) => c))], place, nReg: S.gradN || terms.filter(t => t.regular).length};
  const b64 = Buffer.from(JSON.stringify(payload)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const base = SITE_URL + '/';
  return base + '#import=' + b64;
}

// ---------- saved plans: shared with the website's "My plans" ----------
// Each browser has a planner code (shown under "Connect your AI"). The browser syncs its plans here and the AI
// reads and writes them by that code, so plans the AI makes appear in My plans on their own.
// Storage: memory + a JSON file; set UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN to keep plans across restarts.
const KV = process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN ? {url: process.env.UPSTASH_REDIS_REST_URL.replace(/\/$/, ''), token: process.env.UPSTASH_REDIS_REST_TOKEN} : null;
const SYNC_FILE = process.env.SYNC_FILE || path.join(ROOT, '.data', 'sync.json');
const BOXES = new Map();   // code -> {rev, plans: {id: record}, at}
const MAX_PLANS = 80, MAX_BOX = 1.5e6, TOMB_DAYS = 60;
const normPlannerCode = c => { const x = String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); return /^[A-Z0-9]{12}$/.test(x) ? x.replace(/^(.{4})(.{4})(.{4})$/, '$1-$2-$3') : null; };
if(!KV){ try{ Object.entries(JSON.parse(fs.readFileSync(SYNC_FILE, 'utf8'))).forEach(([k, v]) => BOXES.set(k, v)); }catch(e){} }
let saveTimer = null;
function saveFile(){ clearTimeout(saveTimer); saveTimer = setTimeout(() => { try{ fs.mkdirSync(path.dirname(SYNC_FILE), {recursive: true}); fs.writeFileSync(SYNC_FILE, JSON.stringify(Object.fromEntries(BOXES))); }catch(e){ log('could not save plans:', e.message); } }, 800); }
async function getBox(code){
  if(BOXES.has(code)) return BOXES.get(code);
  let box = null;
  if(KV){ try{ const r = await fetch(`${KV.url}/get/${encodeURIComponent('su:' + code)}`, {headers: {Authorization: 'Bearer ' + KV.token}}); const j = await r.json(); if(j.result) box = JSON.parse(j.result); }catch(e){ log('kv get failed:', e.message); } }
  box = box || {rev: 0, plans: {}};
  BOXES.set(code, box);
  if(KV && BOXES.size > 3000){ const old = [...BOXES.entries()].sort((a, b) => (a[1].at || 0) - (b[1].at || 0))[0]; BOXES.delete(old[0]); }
  return box;
}
async function putBox(code, box){
  box.at = Date.now();
  const cut = Date.now() - TOMB_DAYS * 864e5;
  Object.values(box.plans).forEach(p => { if(p.deleted && p.updated < cut) delete box.plans[p.id]; });
  const json = JSON.stringify(box); if(json.length > MAX_BOX) fail('Too much saved plan data for this planner code. Delete some plans first.');
  BOXES.set(code, box);
  if(KV){ try{ await fetch(`${KV.url}/set/${encodeURIComponent('su:' + code)}?EX=31536000`, {method: 'POST', headers: {Authorization: 'Bearer ' + KV.token}, body: json}); }catch(e){ log('kv set failed:', e.message); } }
  else saveFile();
}
// drop junk a browser bug once saved (null in the completed list or as a course key)
const okCode = c => typeof c === 'string' && c && c !== 'null' && c !== 'undefined';
function cleanData(d){
  if(!d || typeof d !== 'object' || Array.isArray(d)) return {};
  ['done', 'fav'].forEach(k => { if(Array.isArray(d[k])) d[k] = d[k].filter(okCode); });
  Object.keys(d).forEach(k => { const v = d[k]; if(/^plan:/.test(k) && v && v.place && typeof v.place === 'object') Object.keys(v.place).forEach(c => { if(!okCode(c)) delete v.place[c]; }); });
  return d;
}
// Browser sync: push changed plans (newer `updated` wins), get back everything changed since `since`.
async function syncRequest(body){
  const code = normPlannerCode(body && body.code); if(!code) fail('bad planner code');
  const box = await getBox(code); const since = +body.since || 0; let changed = false;
  (Array.isArray(body.plans) ? body.plans : []).slice(0, MAX_PLANS).forEach(p => {
    if(!p || !/^[\w-]{1,40}$/.test(p.id) || !(+p.updated)) return;
    const cur = box.plans[p.id]; if(cur && cur.updated >= +p.updated) return;
    box.plans[p.id] = {id: p.id, name: String(p.name || 'Plan').slice(0, 60), created: +p.created || Date.now(), updated: +p.updated, summary: String(p.summary || '').slice(0, 200),
      deleted: !!p.deleted || undefined, data: p.deleted ? undefined : cleanData(p.data), rev: ++box.rev};
    changed = true;
  });
  if(Object.keys(box.plans).length > MAX_PLANS * 2) fail('too many plans');
  if(changed) await putBox(code, box);
  return {rev: box.rev, plans: Object.values(box.plans).filter(p => p.rev > since)};
}

const UI_DEFAULTS = {view: 'sep', maxCr: 19, summer: false, arrows: true, pool: null, mode: 'cols', second: 'none', progB: 'BSEE'};
const planKeyOf = ui => [ui.progA, ui.termA, ui.second, ui.second === 'none' ? '' : ui.progB, ui.intl ? 'i' : ''].join('|');
const summaryOf = ui => `${D.short[ui.progA] || ui.progA}${ui.second === 'dm' ? ` + ${D.short[ui.progB] || ui.progB} double major` : ui.second === 'minor' ? ` + ${D.minors[ui.progB] || ui.progB} minor` : ''} · admit ${E.termLabel(ui.termA)}`;
const uiOf = S => ({...UI_DEFAULTS, progA: S.progA, termA: S.termA, second: S.second, progB: S.progB, maxCr: S.maxCr, summer: S.summer, intl: S.intl, curN: S.curN, gradN: S.gradN, mainBy: S.mainBy, fromCur: S.fromCur || undefined});
const nRegOf = (S, models) => S.gradN || (models.length > 1 && models[1].kind === 'dm' ? 10 : 8);
// the planner's settings written back as tool arguments (so setup() can apply changes on top)
function argsFromUI(ui, done){
  const regs = E.termSeq(ui.termA, 20, false); const tc = i => i == null || !regs[i] ? undefined : `${regs[i].year}${regs[i].season === 'F' ? '01' : '02'}`;
  return {program: ui.progA, admit_term: ui.termA, second_program: ui.second === 'none' ? undefined : ui.progB, second_type: {none: 'none', dm: 'double_major', minor: 'minor'}[ui.second],
    max_su_per_term: ui.maxCr, summer_terms: ui.summer, international_student: ui.intl, completed: done || [],
    current_term: tc(ui.curN), graduate_by: ui.gradN ? tc(ui.gradN - 1) : undefined, finish_main_by: ui.mainBy ? tc(ui.mainBy - 1) : undefined};
}
// a saved plan record -> engine state, models, terms and placement
function openRecord(rec){
  const d = cleanData(rec.data || {}); const ui = {...UI_DEFAULTS, ...(d.ui || {})};
  if(!ui.progA || !ui.termA) fail(`Plan "${rec.name}" has no program or admit term yet. Set them with update_plan (program, admit_term).`);
  E.setState(ui); E.setDone(d.done || []); E.setFav(d.fav || []);
  const models = E.currentModels(); E.setModels(models);
  const key = planKeyOf(ui); let saved = d['plan:' + key];
  const nReg = (saved && saved.nReg) || nRegOf(ui, models);
  if(!saved || saved.summer !== ui.summer) saved = {place: E.balancedPlan(models, E.termsFor(nReg), {}), summer: ui.summer, nReg, locked: [], key};
  return {ui, d, models, nReg, saved, place: {...saved.place}};
}
async function plannerBox(ctx, a){
  const code = normPlannerCode(a.planner_code) || ctx.code;
  if(!code) fail('No planner code. The student finds it in the planner website under "Connect your AI" (format XXXX-XXXX-XXXX); pass it as planner_code, or have them add the personal connector link shown there.');
  return {code, box: await getBox(code)};
}
const findPlan = (box, id) => { const p = box.plans[id] && !box.plans[id].deleted ? box.plans[id] : Object.values(box.plans).find(x => !x.deleted && x.name.toLowerCase() === String(id || '').toLowerCase());
  if(!p) fail(`No plan "${id}". Use list_my_plans to see plan ids.`); return p; };
async function saveRecord(code, box, rec, ui, models, nReg, place, fav, locked){
  const done = [...new Set(Object.entries(place).filter(([, i]) => i === -2).map(([c]) => c))];
  const key = planKeyOf(ui);
  rec.data = {...(rec.data || {}), ui, done, fav: fav || (rec.data && rec.data.fav) || [], ['plan:' + key]: {place, summer: ui.summer, nReg, locked: locked || [], key}};
  rec.summary = summaryOf(ui); rec.updated = Math.max(Date.now(), (rec.updated || 0) + 1); rec.rev = ++box.rev; delete rec.deleted;
  box.plans[rec.id] = rec; await putBox(code, box);
}
const siteLinkFor = id => `${SITE_URL}/#p=${id}`;
const savedNote = 'Saved in My plans on the planner website: it shows up in the student\'s browser within a few seconds (the site must be open or opened later on the browser this planner code belongs to).';

function generateCore(a){
  const {S, models, readAs} = setup(a);
  const nReg = nRegOf(S, models);
  const terms = E.termsFor(nReg);
  const fixed = {}; const inProg = (a.in_progress || []).map(normCode);
  if(inProg.length){ const ci = E.curIdx(); inProg.forEach(c => { fixed[c] = ci; }); }
  const place = E.balancedPlan(models, terms, fixed);
  (a.completed || []).map(normCode).forEach(c => { if(!(c in place)) place[c] = -2; });
  const r = planReport(S, models, terms, place, {readAs});
  if(S.curN != null){
    const done = new Set([...(a.completed || []), ...(a.in_progress || [])].map(normCode));
    const early = Object.entries(place).filter(([c, i]) => i >= 0 && !c.startsWith('#') && /\s1\d\d/.test(c) && !done.has(c)).map(([c]) => c);
    if(early.length) r.issues.push(`Planning starts at ${readAs.current_term}; these first-year courses are not in completed or in_progress, so they were scheduled from now on: ${early.join(', ')}. If the student already passed them, add them to completed.`), r.doable = false;
  }
  return {S, models, nReg, place, report: r};
}
// "Fall 2026", "Spring 2026-2027", "Summer 2027", "202601" or "completed" -> term index
function termIndex(label, terms, admit){
  const lbl = String(label || '').trim();
  if(/^(completed|done|passed)$/i.test(lbl)) return -2;
  const sm = lbl.match(/^summer\s*(\d{2,4})(?:\s*[-/]\s*(\d{2,4}))?$/i);
  let idx = -1;
  if(sm){ let y = +sm[1]; if(y < 100) y += 2000; const y0 = sm[2] ? y : y - 1; idx = terms.findIndex(x => !x.regular && x.year === y0); }
  else { const c = termCode(lbl); idx = terms.findIndex(x => x.regular && `${x.year}${x.season === 'F' ? '01' : '02'}` === c); }
  if(idx < 0) fail(`Term "${label}" is not in the plan (admit ${E.termLabel(admit)}). Use e.g. "Fall 2026", "Spring 2026-2027", "Summer 2027" or "completed".${sm ? ' Summer terms need summer_terms: true.' : ''}`);
  return idx;
}
// ---------- tools ----------
const CODE_PROP = {type: 'string', description: 'The student\'s planner code (XXXX-XXXX-XXXX) from the website\'s "Connect your AI" box. Not needed when the connector link already has ?code=.'};
const programProps = {
  program: {type: 'string', description: 'Main major: BSCS (Computer Science), BSEE (Electronics Engineering) or BSME (Mechatronics). Name or short code works.'},
  admit_term: {type: 'string', description: 'Admit term, e.g. "Fall 2025", "Spring 2026" (= Spring 2025-2026), "Spring 2025-2026" or "202501". Default: latest.'},
  second_program: {type: 'string', description: 'Optional second major (double major) or minor: BSCS, BSEE, BSME, PHYS-MINOR, MATH-MINOR.'},
  second_type: {type: 'string', enum: ['none', 'double_major', 'minor'], description: 'How second_program is taken.'},
  international_student: {type: 'boolean', description: 'International students skip TLL and HIST courses.'}
};
const planProps = {
  ...programProps,
  completed: {type: 'array', items: {type: 'string'}, description: 'Course codes already passed, e.g. ["MATH 101", "CS 201"].'},
  in_progress: {type: 'array', items: {type: 'string'}, description: 'Courses being taken in current_term right now. They stay in that term and new courses start the term after.'},
  current_term: {type: 'string', description: 'The term the student is in now, e.g. "Fall 2026". With completed courses, planning starts here.'},
  starred: {type: 'array', items: {type: 'string'}, description: 'Elective courses the student wants; the plan includes them (and their prerequisites).'},
  finish_main_by: {type: 'string', description: 'Double major only: term by which the MAIN major must be complete (default: its 8th term, e.g. for scholarship rules). Main-major courses are scheduled first.'},
  graduate_by: {type: 'string', description: 'Target graduation term, e.g. "Spring 2030". Default: 8 terms (10 for a double major).'},
  max_su_per_term: {type: 'number', description: 'SU credit cap per regular term (default 19).'},
  summer_terms: {type: 'boolean', description: 'Allow regular courses in summer (internships are always in summer).'}
};
const TOOLS = [
  {name: 'list_programs', title: 'List programs and admit terms', description: 'Lists the Sabancı University majors and minors this planner covers and the admit terms that have degree requirements.',
    inputSchema: {type: 'object', properties: {}}, annotations: {readOnlyHint: true},
    run(){ return {majors: Object.entries(D.programs).map(([k, v]) => ({code: k, name: v, admit_terms: admitTerms(k).map(t => t.label)})),
      minors: Object.entries(D.minors).map(([k, v]) => ({code: k, name: v + ' minor', admit_terms: admitTerms(k).map(t => t.label)})),
      data_scraped: D.scrapedAt, source: 'sabanciuniv.edu degree-detail and course catalog pages'}; }},
  {name: 'search_courses', title: 'Search courses', description: 'Find courses by code, name or words in the description. Optionally limit to one requirement category of a program (e.g. "core", "area", "free", "required", "hum") or to a season.',
    inputSchema: {type: 'object', properties: {query: {type: 'string', description: 'Code or words, e.g. "CS 3", "machine learning". Empty lists all in the category.'},
      ...programProps, category: {type: 'string', description: 'required | core | area | free | hum | university | faculty (needs program)'},
      season: {type: 'string', enum: ['fall', 'spring', 'summer']}, level: {type: 'number', description: '1-4 for 1XX-4XX courses'}, limit: {type: 'number'}}},
    annotations: {readOnlyHint: true},
    run(a){
      const {models} = setup(a); const q = String(a.query || '').toLowerCase().trim(); const lim = Math.min(+a.limit || 25, 100);
      const kindMap = {required: 'req', university: 'uc', faculty: 'fac'}; const want = a.category ? (kindMap[a.category.toLowerCase()] || a.category.toLowerCase()) : null;
      let codes = Object.keys(D.courses);
      if(want){ const set = new Set(); models.forEach(m => m.cats.forEach(c => { if(c.kind === want) c.pool.forEach(x => set.add(x)); }));
        if(want === 'req') models.forEach(m => m.required.forEach(x => set.add(x))); codes = codes.filter(c => set.has(c)); }
      if(a.season){ const s = a.season[0].toUpperCase() === 'F' ? 'F' : a.season[0].toUpperCase() === 'S' && a.season.toLowerCase() !== 'summer' ? 'S' : 'U'; codes = codes.filter(c => { const ss = E.seasonsOf(c); return ss && ss.has(s); }); }
      if(a.level) codes = codes.filter(c => (c.match(/ (\d)/) || [])[1] == a.level);
      const score = c => { const x = D.courses[c]; const cc = c.toLowerCase(); if(!q) return 1; if(cc === q) return 100; if(cc.startsWith(q)) return 50; if((x.n || '').toLowerCase().includes(q)) return 20; if((x.d || '').toLowerCase().includes(q)) return 5; return q.split(/\s+/).every(w => (cc + ' ' + (x.n || '') + ' ' + (x.d || '')).toLowerCase().includes(w)) ? 2 : 0; };
      const hits = codes.map(c => [c, score(c)]).filter(([, s]) => s > 0).sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]));
      return {total: hits.length, courses: hits.slice(0, lim).map(([c]) => { const x = D.courses[c]; const ss = E.seasonsOf(c);
        return {code: c, name: x.n, su: E.creditOf(c), offered: ss ? [...ss].map(s => SEASON[s]) : 'unknown', prerequisites: x.pre ? E.exprText(E.preOf(c)) : 'none', category: categoryOf(c, models)}; })};
    }},
  {name: 'get_course', title: 'Course details', description: 'Full details of one course: credits, ECTS split, description, prerequisites (with and/or), minimum completed credits, seasons offered, which courses it unlocks and how it counts for a program.',
    inputSchema: {type: 'object', properties: {code: {type: 'string', description: 'e.g. "CS 301"'}, ...programProps}, required: ['code']}, annotations: {readOnlyHint: true},
    run(a){
      const code = normCode(a.code); const x = D.courses[code]; if(!x) fail(`No course ${code}. Use search_courses to find the code.`);
      const {models} = setup(a); const ss = E.seasonsOf(code);
      const unlocks = Object.keys(D.courses).filter(c => E.codesIn(E.preOf(c)).has(code));
      return {code, name: x.n, su: E.creditOf(code), ects: x.ectsText || x.ects, description: x.d, prerequisites: x.pre ? E.exprText(E.preOf(code)) : 'none',
        can_take_prerequisite_concurrently: !!x.conc, corequisite: x.co, min_completed_su: x.minCr, general_requirements: x.gen,
        offered: ss ? [...ss].map(s => SEASON[s]) : 'no recent offering data', offering_history: x.o, internship: E.isInternship(code) || undefined,
        unlocks, counts_as: categoryOf(code, models)};
    }},
  {name: 'get_requirements', title: 'Degree requirements', description: 'Graduation requirements of a program for an admit term: each category with its minimum, the required courses and the catalog notes (double-major rules included).',
    inputSchema: {type: 'object', properties: {...programProps}}, annotations: {readOnlyHint: true},
    run(a){
      const {S, models} = setup(a);
      return {admit_term: E.termLabel(S.termA), programs: models.map(m => ({program: m.name, as: m.kind === 'dm' ? 'double major (needs main major total + 30 SU overall)' : m.kind, catalog_term: E.termLabel(m.term), total_su: m.total,
        categories: m.cats.map(c => ({name: c.name, kind: c.kind, min_su: c.su && c.su !== '-' ? c.su : undefined, min_su_detailed_text: c.suNote && c.suNote !== c.su ? c.suNote : undefined, min_ects: c.ects && c.ects !== '-' ? c.ects : undefined,
          min_courses: c.minc && c.minc !== '-' ? c.minc : undefined, required: c.required && c.required.length ? c.required.filter(x => m.required.has(x)) : undefined, pool_size: c.pool.size || undefined,
          level_rule: c.lvl ? `at least ${c.lvl.su} SU from ${c.lvl.level}00-level ${c.lvl.subj}` : undefined, notes: (c.notes || '').slice(0, 700)}))}))};
    }},
  {name: 'generate_plan', title: 'Generate a semester plan', description: 'Builds a term-by-term plan that meets every requirement, respecting prerequisites, seasons, minimum-credit rules, the SU cap and the graduation target. When the connector knows the student\'s planner code, the plan is also saved to their My plans automatically (save: false to only preview). Returns the plan, unmet requirements and problems.',
    inputSchema: {type: 'object', properties: {name: {type: 'string', description: 'Name for the saved plan.'}, save: {type: 'boolean', description: 'Save to My plans (default true when a planner code is known).'}, ...planProps, planner_code: CODE_PROP}}, annotations: {readOnlyHint: false, destructiveHint: false},
    async run(a, ctx){
      const code = normPlannerCode(a.planner_code) || ctx.code;
      if(code && a.save !== false) return TOOLS.find(t => t.name === 'create_plan').run(a, ctx);
      const r = generateCore(a).report;
      if(!code) r.how_to_save = 'Not saved: this connector link has no planner code. To save plans straight into the student\'s My plans, ask for the planner code shown under "Connect your AI" on the website and pass it as planner_code (or have them re-add the connector with the personal link shown there). Meanwhile open_in_planner opens this plan in their browser.';
      return r;
    }},
  {name: 'check_plan', title: 'Check a plan', description: 'Checks a plan the student wrote: prerequisites, seasons, minimum completed credits, credit cap and every degree requirement. Terms are given in order with their courses.',
    inputSchema: {type: 'object', properties: {...planProps, plan: {type: 'array', description: 'Terms in order', items: {type: 'object', properties: {term: {type: 'string', description: 'e.g. "Fall 2026" or "Summer 2027" (summer of 2026-2027)'}, courses: {type: 'array', items: {type: 'string'}}}, required: ['term', 'courses']}}}, required: ['plan']},
    annotations: {readOnlyHint: true},
    run(a){
      const {S, models, readAs} = setup(a);
      const terms = E.termsFor(30); const place = {};
      (a.completed || []).forEach(c => { place[normCode(c)] = -2; });
      const unknown = []; const order = []; const seenIdx = new Set(); const termWarn = [];
      const ci = S.curN != null ? E.curIdx() : -1;
      (a.plan || []).forEach(t => {
        const lbl = String(t.term).trim(); let idx = -1;
        const sm = lbl.match(/^summer\s*(\d{2,4})(?:\s*[-/]\s*(\d{2,4}))?$/i);
        if(sm){ let y = +sm[1]; if(y < 100) y += 2000; const y0 = sm[2] ? y : y - 1; idx = terms.findIndex(x => !x.regular && x.year === y0); }
        else { const c = termCode(lbl); idx = terms.findIndex(x => x.regular && `${x.year}${x.season === 'F' ? '01' : '02'}` === c); }
        if(idx < 0) fail(`Term "${t.term}" is not on or after the admit term ${E.termLabel(S.termA)}. Use e.g. "Fall 2026", "Spring 2027" or "Summer 2027".`);
        order.push({input: t.term, read_as: terms[idx].label});
        if(seenIdx.has(idx)) termWarn.push(`"${t.term}" appears more than once (read as ${terms[idx].label})`);
        if(order.length > 1){ const prev = order[order.length - 2]; const pi = terms.findIndex(x => x.label === prev.read_as); if(idx < pi) termWarn.push(`"${t.term}" (${terms[idx].label}) comes before the previous entry "${prev.input}" (${prev.read_as}); terms are out of order`); }
        if(ci >= 0 && idx < ci) termWarn.push(`"${t.term}" was read as ${terms[idx].label}, which is before the current term ${terms[ci].label}. Past courses belong in completed. (Note: "Spring 2026" means spring of 2025-2026; write "Spring 2026-2027" for the next one.)`);
        seenIdx.add(idx);
        (t.courses || []).forEach(c => { const k = normCode(c); if(!D.courses[k]) unknown.push(k); place[k] = idx; });
      });
      const last = Math.max(0, ...Object.values(place));
      const used = terms.filter(t => t.idx <= Math.max(last, 0));
      const r = planReport(S, models, used.length ? used : terms.slice(0, 1), place, {readAs: {...readAs, plan: order}});
      if(termWarn.length){ r.issues.unshift(...termWarn); r.doable = false; }
      if(unknown.length) r.issues.unshift(`Unknown course codes: ${unknown.join(', ')}`), r.doable = false;
      return r;
    }},
  {name: 'list_my_plans', title: 'List my saved plans', description: 'Lists the plans saved in the student\'s planner website (My plans), including ones they made in the browser.',
    inputSchema: {type: 'object', properties: {planner_code: CODE_PROP}}, annotations: {readOnlyHint: true},
    async run(a, ctx){ const {box} = await plannerBox(ctx, a);
      const plans = Object.values(box.plans).filter(p => !p.deleted).sort((x, y) => y.updated - x.updated);
      return {plans: plans.map(p => ({plan_id: p.id, name: p.name, summary: p.summary, last_edited: new Date(p.updated).toISOString(), open_in_planner: siteLinkFor(p.id)})),
        note: plans.length ? undefined : 'No saved plans yet. If the student has plans in the browser, they appear once the planner website has been opened with this code.'}; }},
  {name: 'get_my_plan', title: 'Read a saved plan', description: 'Reads one saved plan from My plans: settings, every term with its courses, problems and requirement progress.',
    inputSchema: {type: 'object', properties: {plan_id: {type: 'string', description: 'From list_my_plans (the plan name also works).'}, planner_code: CODE_PROP}, required: ['plan_id']}, annotations: {readOnlyHint: true},
    async run(a, ctx){ const {box} = await plannerBox(ctx, a); const rec = findPlan(box, a.plan_id);
      const o = openRecord(rec); const terms = E.termsFor(o.nReg + 2);
      const r = planReport(o.ui, o.models, terms, o.place, {link: false});
      return {plan_id: rec.id, name: rec.name, settings: argsFromUI(o.ui, o.d.done), locked_terms: (o.saved.locked || []).map(i => termName(terms, i)), ...r, open_in_planner: siteLinkFor(rec.id)}; }},
  {name: 'create_plan', title: 'Create a saved plan', description: 'Generates a plan (same options as generate_plan) and saves it as a new plan in the student\'s My plans on the planner website, where they can see and edit it.',
    inputSchema: {type: 'object', properties: {name: {type: 'string', description: 'Plan name shown in My plans, e.g. "CS + Math minor".'}, ...planProps, planner_code: CODE_PROP}}, annotations: {readOnlyHint: false, destructiveHint: false},
    async run(a, ctx){ const {code, box} = await plannerBox(ctx, a);
      if(Object.values(box.plans).filter(p => !p.deleted).length >= MAX_PLANS) fail('This planner already has too many plans. Delete some first.');
      const g = generateCore(a); const id = 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
      const rec = {id, name: String(a.name || 'Plan from your AI').slice(0, 60), created: Date.now(), updated: 0};
      await saveRecord(code, box, rec, uiOf(g.S), g.models, g.nReg, g.place, (a.starred || []).map(normCode));
      const r = g.report; delete r.open_in_planner;
      return {plan_id: id, name: rec.name, saved: savedNote, open_in_planner: siteLinkFor(id), ...r}; }},
  {name: 'update_plan', title: 'Edit a saved plan', description: 'Edits a plan in My plans: rename it, move or add courses to terms, remove courses or elective slots, or change settings (program, minor, terms, SU cap...). Changing a setting or regenerate: true rebuilds the schedule (courses moved by the student are not kept). Returns the updated plan with any problems.',
    inputSchema: {type: 'object', properties: {plan_id: {type: 'string', description: 'From list_my_plans (the plan name also works).'}, name: {type: 'string', description: 'New name.'},
      move: {type: 'array', description: 'Put courses in a term (adds them if missing). term "completed" marks a course as passed.', items: {type: 'object', properties: {course: {type: 'string', description: 'Course code or a slot_id from the plan'}, term: {type: 'string', description: 'e.g. "Fall 2027", "Spring 2027-2028", "Summer 2028" or "completed"'}}, required: ['course', 'term']}},
      remove: {type: 'array', items: {type: 'string'}, description: 'Course codes or slot_ids to take out of the plan.'},
      regenerate: {type: 'boolean', description: 'Rebuild the schedule from the settings.'},
      ...planProps, planner_code: CODE_PROP}, required: ['plan_id']}, annotations: {readOnlyHint: false, destructiveHint: false},
    async run(a, ctx){ const {code, box} = await plannerBox(ctx, a); const rec = findPlan(box, a.plan_id);
      let o = openRecord(rec); let {ui, models, nReg, place} = o; let locked = o.saved.locked || []; let fav = o.d.fav || []; let readAs;
      const changed = Object.keys(planProps).filter(k => a[k] !== undefined);
      if(changed.length || a.regenerate){
        const args = {...argsFromUI(ui, o.d.done), starred: fav}; changed.forEach(k => { args[k] = a[k]; });
        if(a.program && !a.admit_term && progCode(a.program) !== ui.progA) args.admit_term = ui.termA;
        const g = generateCore(args); ui = uiOf(g.S); models = g.models; nReg = g.nReg; place = g.place; locked = []; readAs = g.report.terms_read_as;
        if(a.starred) fav = a.starred.map(normCode);
      }
      const terms = E.termsFor(nReg + 2);
      const unknown = [];
      (a.move || []).forEach(m => { const c = String(m.course || '').startsWith('#') ? m.course : normCode(m.course); if(!c.startsWith('#') && !D.courses[c]) unknown.push(c); place[c] = termIndex(m.term, terms, ui.termA); });
      (a.remove || []).forEach(c => { const k = String(c).startsWith('#') ? c : normCode(c); if(!(k in place)) unknown.push(k); delete place[k]; });
      if(unknown.length) fail(`Not in the plan or not a course: ${unknown.join(', ')}. Use get_my_plan for codes and slot_ids.`);
      if(a.name) rec.name = String(a.name).slice(0, 60);
      E.setDone(Object.entries(place).filter(([, i]) => i === -2).map(([c]) => c));
      await saveRecord(code, box, rec, ui, models, nReg, place, fav, locked);
      const r = planReport(ui, models, terms, place, {link: false, readAs});
      return {plan_id: rec.id, name: rec.name, saved: savedNote, open_in_planner: siteLinkFor(rec.id), ...r}; }},
  {name: 'delete_plan', title: 'Delete a saved plan', description: 'Deletes a plan from the student\'s My plans (also from their browser). Ask the student first.',
    inputSchema: {type: 'object', properties: {plan_id: {type: 'string'}, planner_code: CODE_PROP}, required: ['plan_id']}, annotations: {readOnlyHint: false, destructiveHint: true},
    async run(a, ctx){ const {code, box} = await plannerBox(ctx, a); const rec = findPlan(box, a.plan_id);
      box.plans[rec.id] = {id: rec.id, name: rec.name, created: rec.created, updated: Math.max(Date.now(), rec.updated + 1), deleted: true, rev: ++box.rev};
      await putBox(code, box); return {deleted: rec.name}; }},
  // ChatGPT deep research / company-knowledge connectors look for these two names.
  {name: 'search', title: 'Search', description: 'Search Sabancı courses and programs. Returns ids to pass to fetch.',
    inputSchema: {type: 'object', properties: {query: {type: 'string'}}, required: ['query']}, annotations: {readOnlyHint: true},
    run(a){ const q = String(a.query || '').toLowerCase(); const res = [];
      Object.entries({...D.programs, ...D.minors}).forEach(([k, v]) => { if((k + ' ' + v).toLowerCase().includes(q)) res.push({id: 'program:' + k, title: v + (D.minors[k] ? ' minor' : ' (major)'), url: planLinkBase()}); });
      Object.entries(D.courses).forEach(([c, x]) => { if((c + ' ' + (x.n || '') + ' ' + (x.d || '')).toLowerCase().includes(q)) res.push({id: 'course:' + c, title: `${c} ${x.n || ''}`, url: courseUrl(c)}); });
      return {results: res.slice(0, 20)}; }},
  {name: 'fetch', title: 'Fetch', description: 'Fetch a course or program found with search.',
    inputSchema: {type: 'object', properties: {id: {type: 'string'}}, required: ['id']}, annotations: {readOnlyHint: true},
    run(a){ const [kind, key] = String(a.id).split(':');
      if(kind === 'course'){ const r = TOOLS.find(t => t.name === 'get_course').run({code: key}); return {id: a.id, title: `${key} ${r.name}`, text: JSON.stringify(r, null, 1), url: courseUrl(key), metadata: {su: String(r.su)}}; }
      if(kind === 'program'){ const r = TOOLS.find(t => t.name === 'get_requirements').run(D.minors[key] ? {program: 'BSCS', second_program: key, second_type: 'minor'} : {program: key}); return {id: a.id, title: key, text: JSON.stringify(r, null, 1), url: planLinkBase()}; }
      fail('Unknown id ' + a.id); }}
];
const planLinkBase = () => SITE_URL + '/';
const courseUrl = c => { const [s, n] = c.split(' '); return `https://www.sabanciuniv.edu/en/prospective-students/degree-detail?sabanci_www.p_get_courses?levl_code=UG&subj_code=${s}&crse_numb=${n}&lang=eng`; };

const INSTRUCTIONS = 'Sabancı University course planner (CS, EE, ME majors; Physics and Math minors). Use list_programs first if unsure of codes. ' +
  'Terms: "Fall 2025" = fall of 2025-2026; "Spring 2026" = spring of 2025-2026 (calendar year); "Summer 2026" = the summer after it. Writing the academic year ("Spring 2026-2027") avoids mistakes. Every result has terms_read_as: check it matches what the student meant. Ask the student for their admit term, completed courses and current term before generating a plan. ' +
  'After generate_plan or check_plan, give the student the open_in_planner link so they can see and edit the plan as a flowchart. ' +
  'Saved plans: generate_plan and create_plan save into the student\'s My plans on the website, and list_my_plans, get_my_plan, update_plan and delete_plan read and change them; their browser updates by itself within seconds, so do not ask them to click links or open the site in a browser of your own. To change an existing plan use update_plan, never a new plan. If a tool says there is no planner code, ask the student for the code shown under "Connect your AI" on the website. Data is scraped from sabanciuniv.edu and can be out of date; tell students to confirm with their advisor.';

// ---------- JSON-RPC ----------
async function handle(msg, ctx){
  const {id, method, params} = msg;
  const ok = result => ({jsonrpc: '2.0', id, result});
  const err = (code, message) => ({jsonrpc: '2.0', id, error: {code, message}});
  if(id === undefined || id === null) return null; // notification
  try{
    switch(method){
      case 'initialize': return ok({protocolVersion: (params && params.protocolVersion) || '2025-06-18', capabilities: {tools: {listChanged: false}},
        serverInfo: {name: 'su-planner', title: 'Sabancı Course Planner', version: VERSION}, instructions: INSTRUCTIONS});
      case 'ping': return ok({});
      case 'tools/list': return ok({tools: TOOLS.map(({run, ...t}) => t)});
      case 'tools/call': {
        const t = TOOLS.find(x => x.name === (params && params.name)); if(!t) return err(-32602, 'Unknown tool ' + (params && params.name));
        try{ const r = await t.run((params && params.arguments) || {}, ctx || {}); return ok({content: [{type: 'text', text: JSON.stringify(r, null, 1)}], structuredContent: r}); }
        catch(e){ if(!e.user) log(e.stack); return ok({content: [{type: 'text', text: 'Error: ' + e.message}], isError: true}); }
      }
      case 'resources/list': return ok({resources: []});
      case 'prompts/list': return ok({prompts: []});
      default: return err(-32601, 'Method not found: ' + method);
    }
  }catch(e){ log(e.stack); return err(-32603, e.message); }
}
const handleAny = async (body, ctx) => Array.isArray(body) ? (await Promise.all(body.map(m => handle(m, ctx)))).filter(Boolean) : handle(body, ctx);

// ---------- HTTP server: website + /mcp ----------
{
  const MIME = {'.html': 'text/html; charset=utf-8', '.json': 'application/json', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml'};
  const cors = {'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type, mcp-session-id, mcp-protocol-version, authorization', 'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS', 'Access-Control-Expose-Headers': 'mcp-session-id'};
  http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if(req.method === 'OPTIONS'){ res.writeHead(204, cors); return res.end(); }
    if(url.pathname === '/mcp' || url.pathname === '/mcp/'){
      if(req.method === 'GET'){ res.writeHead(405, {...cors, Allow: 'POST'}); return res.end(); }  // no server-initiated stream
      if(req.method === 'DELETE'){ res.writeHead(200, cors); return res.end(); }
      if(req.method !== 'POST'){ res.writeHead(405, cors); return res.end(); }
      let body = ''; req.on('data', d => { body += d; if(body.length > 2e6) req.destroy(); });
      req.on('end', async () => {
        let msg; try{ msg = JSON.parse(body); }catch(e){ res.writeHead(400, {...cors, 'Content-Type': 'application/json'}); return res.end(JSON.stringify({jsonrpc: '2.0', id: null, error: {code: -32700, message: 'Parse error'}})); }
        const out = await handleAny(msg, {code: normPlannerCode(url.searchParams.get('code'))});
        if(!out || (Array.isArray(out) && !out.length)){ res.writeHead(202, cors); return res.end(); }
        res.writeHead(200, {...cors, 'Content-Type': 'application/json'}); res.end(JSON.stringify(out));
      });
      return;
    }
    // plan sync for the website's My plans
    if(url.pathname === '/api/sync'){
      if(req.method !== 'POST'){ res.writeHead(405, cors); return res.end(); }
      let body = ''; req.on('data', d => { body += d; if(body.length > 2e6) req.destroy(); });
      req.on('end', async () => {
        const send = (st, o) => { res.writeHead(st, {...cors, 'Content-Type': 'application/json'}); res.end(JSON.stringify(o)); };
        try{ send(200, await syncRequest(JSON.parse(body))); }catch(e){ if(!e.user) log(e.stack); send(400, {error: e.message}); }
      });
      return;
    }
    // the planner website itself
    let p = decodeURIComponent(url.pathname); if(p === '/') p = '/index.html';
    const file = path.join(WEB, path.normalize(p).replace(/^([\\/])+/, ''));
    if(!file.startsWith(WEB) || !fs.existsSync(file) || fs.statSync(file).isDirectory()){ res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, {'Content-Type': MIME[path.extname(file)] || 'application/octet-stream'}); fs.createReadStream(file).pipe(res);
  }).listen(HTTP_PORT, '0.0.0.0', () => log(`MCP endpoint http://localhost:${HTTP_PORT}/mcp  ·  planner http://localhost:${HTTP_PORT}/`));
}
