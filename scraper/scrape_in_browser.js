// Run this in the browser console (or a browser automation tool) on any
// https://www.sabanciuniv.edu/en/prospective-students/degree-detail?... page.
// The site blocks plain server-side fetching from some networks, so the scrape
// runs same-origin inside a browser tab. When it finishes, window.__SU.download()
// saves scrape.json; put it in raw/ and run `python3 build_db.py`.
//
// P_TERM: YYYY01 = Fall YYYY-(YYYY+1), YYYY02 = Spring YYYY-(YYYY+1)
// Majors use P_SUBMIT=A with BSCS / BSEE / BSME; minors use P_SUBMIT= with PHYS-MINOR / MATH-MINOR.
(async () => {
  const MAJORS = ['BSCS', 'BSEE', 'BSME'];
  const MINORS = ['PHYS-MINOR', 'MATH-MINOR'];
  const FIRST_YEAR = 2019, LAST_YEAR = new Date().getFullYear();
  const S = window.__SU = { status: 'running', degrees: {}, pools: {}, poolLists: {}, meta: {}, courses: {}, minors: { degrees: {} }, log: [] };
  const B = '/en/prospective-students/degree-detail?';
  const clean = s => (s || '').replace(/\s+/g, ' ').trim();
  const get = async u => { for (let i = 0; i < 3; i++) { try { return new DOMParser().parseFromString(await (await fetch(u)).text(), 'text/html'); } catch (e) { await new Promise(r => setTimeout(r, 1000)); } } S.log.push('fail ' + u); return null; };
  const pool = async (items, n, fn) => { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const it = items[i++]; try { await fn(it); } catch (e) { S.log.push(String(e)); } } })); };
  const codeOf = h => { const m = (h || '').match(/subj_code=([^&]+)&(?:amp;)?crse_numb=([^&]+)/); return m ? decodeURIComponent(m[1]) + ' ' + decodeURIComponent(m[2]) : null; };
  const rowMeta = (tr, a) => { const td = [...tr.querySelectorAll('td')].map(x => clean(x.textContent)); const c = codeOf(a.getAttribute('href')); const i = td.findIndex(x => x === clean(a.textContent)); S.meta[c] = S.meta[c] || { n: td[i + 1] || '', e: td[i + 2] || '', s: td[i + 3] || '', f: td[i + 4] || '' }; return [c, td[0] === '*']; };

  function parseDegree(d, minor) {
    const txt = d.body.textContent; if (/No result\./.test(txt)) return null;
    const term = (txt.match(/Admit Term:\s*([A-Za-z]+ \d{4}-\d{4})/) || [])[1];
    const title = [...d.querySelectorAll('h2')].map(x => clean(x.textContent)).find(x => /PROGRAM/.test(x));
    if (!term || !title) return null;
    const summary = []; const sm = d.querySelector('table.t_mezuniyet');
    if (sm) sm.querySelectorAll('tr').forEach(tr => { const td = [...tr.querySelectorAll('td')]; if (td.length >= 3) { const a = td[0].querySelector('a'); const cells = td.slice(1).map(x => clean(x.textContent)); summary.push({ name: clean(td[0].textContent), id: a ? (a.getAttribute('href') || '').replace('#', '') : null, ects: cells[0], su: cells[1], minc: cells[2], cells }); } });
    const intro = [...d.querySelectorAll('p')].map(p => clean(p.textContent)).filter(x => /^\*|admitted/.test(x)).join(' ').slice(0, 800);
    const sections = []; let cur = null; const seen = new Set();
    const w = d.createTreeWalker(d.querySelector('main') || d.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    while (w.nextNode()) {
      const n = w.currentNode;
      if (n.nodeType === 1) {
        const nm = n.tagName === 'A' && n.getAttribute('name');
        if (nm && summary.some(s => s.id === nm)) { cur = { id: nm, name: summary.find(s => s.id === nm).name, notes: '', courses: [], pools: [] }; sections.push(cur); continue; }
        if (!cur || n.tagName !== 'A') continue;
        const h = n.getAttribute('href') || '';
        if (/p_get_courses/.test(h)) { const tr = n.closest('tr'); if (!tr || seen.has(tr)) continue; seen.add(tr); const [c, star] = rowMeta(tr, n); cur.courses.push(star ? c + '*' : c); }
        else if (/p_list_courses/.test(h)) { const area = (h.match(/P_AREA=([^&]+)/) || [])[1]; cur.pools.push(area); S.pools[area + '|' + (h.match(/P_TERM=(\d+)/) || [])[1] + '|' + (h.match(/P_PROGRAM=([^&]+)/) || [])[1]] = h; }
      } else if (cur) {
        const tr = n.parentElement.closest('tr'); if (tr && tr.querySelector('a[href*="p_get_courses"]')) continue;
        const t = clean(n.textContent); if (t && cur.notes.length < 1500 && !/^(Course|Name|ECTS Credits|SU Credits|Faculty|Click|to view|\*)$/.test(t)) cur.notes += t + ' ';
      }
    }
    return { term, title, intro, summary, sections };
  }
  function parseCourse(d) {
    const t = d.querySelector('table[width="550"]'); if (!t) return null;
    const rows = [...t.querySelectorAll(':scope > tbody > tr')];
    const th = [...t.querySelectorAll('th')].map(x => clean(x.textContent));
    const r = { t: th[0], c: th[1], d: clean((rows[1] || {}).textContent).slice(0, 350), o: [], pre: '', co: '', ects: '', gen: '' };
    const inner = t.querySelector('table');
    if (inner) inner.querySelectorAll('tr').forEach(tr => { const td = [...tr.querySelectorAll('td')].map(x => clean(x.textContent)); const m = (td[0] || '').match(/^(Fall|Spring|Summer) (\d{4})-\d{4}$/); if (m && +m[2] >= 2018) r.o.push(m[1][0] + '/' + m[1][1] + m[2].slice(2)); });
    // the site puts each "and/or" part of a prerequisite on its own table row, so join
    // every row after "Prerequisite:" until the next labelled row
    // General Requirements also continues on later rows (e.g. "58.000 credits" then the course rules)
    let inPre = false, inGen = false;
    rows.forEach(tr => { const tx = clean(tr.textContent); let m;
      if (inPre && tx && !/^(Corequisite|ECTS Credit|General Requirements):/.test(tx)) { r.pre = clean(r.pre + ' ' + tx); return; }
      if (inGen && tx && !/^(Prerequisite|Corequisite|ECTS Credit):/.test(tx)) { r.gen = clean(r.gen + ' | ' + tx).slice(0, 600); return; }
      inPre = false; inGen = false;
      if (m = tx.match(/^Prerequisite:\s*(.*)$/)) { r.pre = m[1]; inPre = true; }
      else if (m = tx.match(/^Corequisite:\s*(.*)$/)) r.co = m[1].slice(0, 200);
      else if (m = tx.match(/^ECTS Credit:\s*(.*)$/)) r.ects = m[1];
      else if (m = tx.match(/^General Requirements:\s*(.*)$/)) { r.gen = m[1].slice(0, 300); inGen = true; } });
    return r;
  }

  const terms = []; for (let y = FIRST_YEAR; y <= LAST_YEAR; y++) terms.push(y + '01', y + '02');
  const jobs = [];
  MAJORS.forEach(p => terms.forEach(t => jobs.push([p, t, false])));
  MINORS.forEach(p => terms.forEach(t => jobs.push([p, t, true])));
  await pool(jobs, 6, async ([p, t, minor]) => {
    const d = await get(B + 'SU_DEGREE.p_degree_detail?P_TERM=' + t + '&P_PROGRAM=' + p + '&P_SUBMIT=' + (minor ? '' : 'A') + '&P_LANG=EN&P_LEVEL=UG');
    const r = d && parseDegree(d, minor); if (!r) return;
    if (minor) S.minors.degrees[p + '_' + t] = r; else S.degrees[p + '_' + t] = r;
  });
  S.status = 'pools';
  await pool(Object.keys(S.pools), 8, async k => { const d = await get(S.pools[k]); if (!d) return; const out = []; const seen = new Set(); d.querySelectorAll('a[href*="p_get_courses"]').forEach(a => { const tr = a.closest('tr'); if (!tr || seen.has(tr)) return; seen.add(tr); out.push(rowMeta(tr, a)[0]); }); S.poolLists[k] = out; });
  const detail = new Set();
  [...Object.values(S.degrees), ...Object.values(S.minors.degrees)].forEach(g => g.sections.forEach(s => s.courses.forEach(c => detail.add(c.replace('*', '')))));
  Object.entries(S.poolLists).forEach(([k, l]) => { if (!/_FEL|FC_FASS|FC_SOM/.test(k.split('|')[0])) l.forEach(c => detail.add(c)); });
  S.status = 'courses';
  await pool([...detail], 8, async c => { const [sb, nb] = c.split(' '); const d = await get(B + 'sabanci_www.p_get_courses?levl_code=UG&subj_code=' + encodeURIComponent(sb) + '&crse_numb=' + encodeURIComponent(nb) + '&lang=eng'); const r = d && parseCourse(d); if (r) S.courses[c] = r; });
  // de-duplicate identical pool lists
  const uniq = {}, poolMap = {}; let n = 0;
  for (const [k, l] of Object.entries(S.poolLists)) { const sig = l.join(','); if (!(sig in uniq)) uniq[sig] = 'P' + (n++); poolMap[k] = uniq[sig]; }
  S.result = { degrees: S.degrees, poolLists: poolMap, poolData: Object.fromEntries(Object.entries(uniq).map(([sig, id]) => [id, sig.split(',')])), meta: S.meta, courses: S.courses };
  S.minorsResult = { degrees: S.minors.degrees };
  S.download = () => {
    for (const [name, obj] of [['scrape.json', S.result], ['minors.json', S.minorsResult]]) {
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(obj)], { type: 'application/json' })); a.download = name; a.click();
    }
  };
  S.status = 'done';
  console.log('Scrape done. Run window.__SU.download() to save scrape.json and minors.json.');
})();
