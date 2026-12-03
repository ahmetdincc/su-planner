"""Turn the raw scrape (raw/scrape.json) into a SQLite database (data/sabanci.db)
and the compact JSON the web app loads (web/data.json).

Scrape source: https://www.sabanciuniv.edu/en/prospective-students/degree-detail
  degree page : ?SU_DEGREE.p_degree_detail?P_TERM=<YYYY01|YYYY02>&P_PROGRAM=<code>&P_SUBMIT=A&P_LANG=EN&P_LEVEL=UG
  pool page   : ?SU_DEGREE.p_list_courses?P_TERM=..&P_AREA=..&P_PROGRAM=..
  course page : ?sabanci_www.p_get_courses?levl_code=UG&subj_code=CS&crse_numb=201&lang=eng
P_TERM suffix 01 = Fall, 02 = Spring of academic year YYYY-(YYYY+1).
"""
import json, re, sqlite3, os, datetime

HERE = os.path.dirname(os.path.abspath(__file__))
RAW = json.load(open(os.path.join(HERE, 'raw', 'scrape.json')))
GEN = json.load(open(os.path.join(HERE, 'raw', 'gen.json'))) if os.path.exists(os.path.join(HERE, 'raw', 'gen.json')) else {}
PROGRAMS = {'BSCS': 'Computer Science and Engineering', 'BSEE': 'Electronics Engineering',
            'BSME': 'Mechatronics Engineering', 'BSPHYS': 'Physics'}
SHORT = {'BSCS': 'CS', 'BSEE': 'EE', 'BSME': 'ME', 'PHYS-MINOR': 'PHYS', 'MATH-MINOR': 'MATH'}
MINORS = {'PHYS-MINOR': 'Physics', 'MATH-MINOR': 'Mathematics'}
MINOR_RAW = json.load(open(os.path.join(HERE, 'raw', 'minors.json')))
CODE_RE = re.compile(r'[A-Z]{2,5} \d{3,4}[A-Z]?')


def cat_kind(cid, name):
    n = name.lower()
    if cid == 'UC_HUM': return 'hum'
    if cid.startswith('UC_'): return 'uc'
    if cid.endswith('_REQ') or 'required' in n: return 'req'
    if 'core' in n: return 'core'
    if 'area' in n: return 'area'
    if 'free' in n: return 'free'
    if cid.startswith('FC_') or 'faculty' in n: return 'fac'
    if cid == 'ENG_SCIE': return 'eng'
    if cid == 'BASIC_SCIE': return 'basic'
    return 'other'


def note_min(notes):
    m = re.search(r'Minimum (\d+) (?:SU )?credits', notes or '')
    return m.group(1) if m else None


def term_label(code):
    y, s = int(code[:4]), code[4:]
    return ('Fall' if s == '01' else 'Spring') + f' {y}-{y + 1}'


def clean_pre(text):
    """'CS 204 - Undergraduate - Min Grade D and (...)' -> ('CS 204 and (...)', concurrent?)"""
    if not text or text.strip('_ ') == '':
        return '', False
    # site placeholders like '__ SPS 303>Pre-requiste' or '__ HUM>UNV Major Works' are not prerequisites
    text = re.sub(r'^\s*__\s*', '', text)
    if '>' in text:
        return '', False
    conc = 'concurrently' in text
    t = re.sub(r'\(can be taken concurrently\)', ' ', text)
    t = re.sub(r'\s*-\s*Undergraduate\s*-\s*Min Grade [A-Z][+-]?', ' ', t)
    t = re.sub(r'\s*-\s*(Undergraduate|Graduate)', ' ', t)
    t = re.sub(r'\s+', ' ', t).strip()
    # drop wrapping parens of a single atom
    if re.fullmatch(r'\(\s*[A-Z]{2,5} \d{3,4}[A-Z]?\s*\)', t):
        t = t.strip('() ')
    return t, conc


def offerings(o):
    """['F/a25','S/p26','S/u24'] -> ['F25','S26','U24'] (year = start of academic year)."""
    out = []
    for x in o:
        kind = {'F/a': 'F', 'S/p': 'S', 'S/u': 'U'}[x[:3]]
        out.append(kind + x[3:])
    return out


def alternatives(notes, prog):
    """Find choice groups in a section's notes: 'A or B is required', 'either A or B', 'either A or both (B and C)'.
    Each group is a list of options; an option is a course code, or a list of codes that must all be taken."""
    code = r'([A-Z]{2,5} \d{3,4}[A-Z]?)'
    groups = []
    for m in re.finditer(code + r'\s+or\s+' + code + r'"?\s+(?:is|are) required', notes):
        groups.append([m.group(1), m.group(2)])
    for m in re.finditer(code + r'\s+or\s+' + code + r'\s+one of them', notes):
        groups.append([m.group(1), m.group(2)])
    for m in re.finditer(r'either\s+' + code + r'\s+or\s+(?:both\s+)?\(?\s*' + code + r'\s+and\s+' + code + r'\s*\)?', notes):
        groups.append([m.group(1), [m.group(2), m.group(3)]])
    for m in re.finditer(r'either\s+' + code + r'\s+or\s+' + code + r'(?!\s+and\s)', notes):
        groups.append([m.group(1), m.group(2)])
    out = []
    for g in groups:
        if g not in out:
            out.append(g)
    return out


def members(option):
    return option if isinstance(option, list) else [option]


def keep_required(required, groups, prog):
    """The catalog's default pick for each group: the option with the program's own subject, else the first one."""
    for grp in groups:
        keep = next((o for o in grp if any(c.split(' ')[0] == SHORT[prog] for c in members(o))), grp[0])
        drop = {c for o in grp if o != keep for c in members(o)} - set(members(keep))
        required = [c for c in required if c not in drop]
    return required


def main():
    os.makedirs(os.path.join(HERE, 'data'), exist_ok=True)
    db_path = os.path.join(HERE, 'data', 'sabanci.db')
    if os.path.exists(db_path):
        os.remove(db_path)
    db = sqlite3.connect(db_path)
    db.executescript(open(os.path.join(HERE, 'schema.sql')).read())

    pools = RAW['poolData']
    pool_of = RAW['poolLists']  # 'AREA|TERM|PROG' -> pool id

    # ---- courses ----
    courses = {}
    all_codes = set(RAW['meta']) | set(RAW['courses'])
    for code in sorted(all_codes):
        c = RAW['courses'].get(code, {})
        m = RAW['meta'].get(code, {})
        title = c.get('t', '')
        name = title[len(code):].strip() if title.startswith(code) else (m.get('n') or title)
        su = (re.match(r'[\d.]+', c.get('c', '')) or re.match(r'[\d.]+', m.get('s', '') or '') or [None])[0]
        ects_m = re.match(r'([\d.]+)', c.get('ects', '')) if c.get('ects') else None
        ects = ects_m.group(1) if ects_m else (m.get('e') or None)
        eng = re.search(r'ENGINEERING:([\d.]+)', c.get('ects', '') or '')
        bas = re.search(r'BASIC:([\d.]+)', c.get('ects', '') or '')
        pre, conc = clean_pre(c.get('pre', ''))
        gen = GEN.get(code, '') or c.get('gen', '')
        gen = re.sub(r'\s*\|\s*', ' | ', gen).strip(' |')
        min_cr = re.match(r'\s*([\d.]+) credits', gen)
        if not pre and gen:
            # general requirements sometimes carry the real course prerequisites
            parts = re.findall(r'Course or Test: ([A-Z]{2,5} \d{3,4}[A-Z]?)[^|]*?(?=( and | or |\||$))', gen)
            if parts:
                pre = ''.join(code_ + (op if i < len(parts) - 1 else '') for i, (code_, op) in enumerate(parts)).strip()
        if pre:
            # drop self-references
            pre = re.sub(r'\s*(and|or)\s*' + re.escape(code) + r'\b|' + re.escape(code) + r'\b\s*(and|or)?\s*', ' ', pre).strip()
            pre = re.sub(r'\s+', ' ', pre)
        offs = list(dict.fromkeys(offerings(c.get('o', []))))
        db.execute('INSERT INTO courses VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
                   (code, code.split(' ')[0], name, float(su) if su else None, float(ects) if ects else None,
                    float(eng.group(1)) if eng else None, float(bas.group(1)) if bas else None,
                    m.get('f') or None, c.get('d') or None, c.get('pre') or None, pre or None, int(conc),
                    c.get('co') or None, gen or None))
        for o in offs:
            db.execute('INSERT OR IGNORE INTO offerings VALUES (?,?,?)', (code, {'F': 'Fall', 'S': 'Spring', 'U': 'Summer'}[o[0]], 2000 + int(o[1:])))
        for p in sorted(set(CODE_RE.findall(pre))):
            db.execute('INSERT INTO prerequisites VALUES (?,?)', (code, p))
        entry = {'n': name}
        if su: entry['su'] = su.rstrip('0').rstrip('.') if '.' in su else su
        if ects: entry['ects'] = ects
        if c.get('ects'): entry['ectsText'] = c['ects']
        if c.get('d'): entry['d'] = c['d']
        if pre: entry['pre'] = pre
        if conc: entry['conc'] = 1
        if c.get('co') and c['co'].strip('_ '): entry['co'] = c['co']
        if gen: entry['gen'] = gen[:300]
        if min_cr: entry['minCr'] = int(float(min_cr.group(1)))
        if offs: entry['o'] = offs
        if m.get('f'): entry['f'] = m['f']
        courses[code] = entry

    # ---- degrees ----
    degrees, terms = {}, set()
    for key, g in sorted(RAW['degrees'].items()):
        prog, term = key.split('_')
        terms.add(term)
        db.execute('INSERT INTO degree_terms VALUES (?,?,?,?,?)', (prog, term, term_label(term), g['title'], g['intro']))
        summary = {s['id']: s for s in g['summary'] if s['id']}
        cats = []
        for sec in g['sections']:
            s = summary.get(sec['id'], {})
            num = lambda v: None if v in (None, '-', '') else float(v)
            listed = [c.rstrip('*') for c in sec['courses']]
            pool_ids = [pool_of[f'{a}|{term}|{prog}'] for a in sec['pools'] if f'{a}|{term}|{prog}' in pool_of]
            required = []
            if sec['id'].endswith('_REQ'):
                required = keep_required(list(listed), alternatives(sec['notes'], prog), prog)
            elif sec['id'].startswith('UC_'):
                n = sec['notes']
                for c in listed:
                    num_ = int(re.search(r'\d+', c.split(' ')[1]).group())
                    if (num_ < 200 and 'freshman' in n) or (c == 'PROJ 201' and 'PROJ 201' in n) or (c == 'SPS 303' and 'SPS 303' in n):
                        required.append(c)
            db.execute('INSERT INTO categories VALUES (?,?,?,?,?,?,?,?)',
                       (prog, term, sec['id'], sec['name'], num(s.get('ects')), num(s.get('su')), num(s.get('minc')), sec['notes'].strip()))
            for c in sec['courses']:
                code = c.rstrip('*')
                db.execute('INSERT INTO category_courses VALUES (?,?,?,?,?,?,?)',
                           (prog, term, sec['id'], code, int(code in required), int(c.endswith('*')), None))
            for pid in pool_ids:
                for code in pools[pid]:
                    if code == '*':
                        continue
                    db.execute('INSERT OR IGNORE INTO category_courses VALUES (?,?,?,?,?,?,?)',
                               (prog, term, sec['id'], code, 0, 0, pid))
            cat = {'alts': alternatives(sec['notes'], prog) if sec['id'].endswith('_REQ') else [], 'id': sec['id'], 'name': sec['name'], 'su': s.get('su'), 'ects': s.get('ects'), 'minc': s.get('minc'),
                   'notes': sec['notes'].strip(), 'courses': listed, 'required': required, 'pools': pool_ids}
            cats.append(cat)
            if sec['id'].startswith('UC_'):
                hums = [c for c in listed if c.startswith('HUM ')]
                if hums and 'HUM' in sec['notes']:
                    cats.append({'id': 'UC_HUM', 'name': 'HUM course (pick 1)', 'su': None, 'ects': None, 'minc': '1',
                                 'pick': 1, 'notes': 'One of the listed HUM courses is required.', 'courses': hums,
                                 'required': [], 'pools': []})
        starred = [c.rstrip('*') for sec in g['sections'] for c in sec['courses'] if c.endswith('*')]
        for cat in cats:
            if cat['id'].startswith('FC_'):
                cat['starred'] = starred
        for cat in cats:
            cat['kind'] = cat_kind(cat['id'], cat['name'])
            cat['suNote'] = note_min(cat['notes'])
        total = next((x for x in g['summary'] if x['name'] == 'Total'), {})
        degrees[key] = {'title': g['title'], 'intro': g['intro'], 'cats': cats, 'totalSu': total.get('su')}

    # ---- minors (single page each, no separate pool pages) ----
    for key, g in sorted(MINOR_RAW['degrees'].items()):
        prog, term = key.rsplit('_', 1)
        if prog not in MINORS:
            continue
        terms.add(term)
        db.execute('INSERT INTO degree_terms VALUES (?,?,?,?,?)', (prog, term, term_label(term), g['title'], ''))
        summary = {s['id']: s for s in g['summary'] if s['id']}
        cats = []
        for sec in g['sections']:
            if sec['id'] not in summary:
                continue
            su = summary[sec['id']]['cells'][1]
            listed = [c.rstrip('*') for c in sec['courses']]
            is_req = 'Required' in sec['name']
            cid = f"{prog}_REQ" if is_req else f"{prog}_CEL"
            required = []
            if is_req:
                required = keep_required(list(listed), alternatives(sec['notes'], prog), prog)
                alts = alternatives(sec['notes'], prog)
            notes = re.sub(r'\s*Course Name ECTS Credits SU Credits Faculty.*$', '', sec['notes']).strip()
            db.execute('INSERT INTO categories VALUES (?,?,?,?,?,?,?,?)', (prog, term, cid, sec['name'], None, float(su) if su not in ('-', '') else None, None, notes))
            for c in listed:
                db.execute('INSERT OR IGNORE INTO category_courses VALUES (?,?,?,?,?,?,?)', (prog, term, cid, c, int(c in required), 0, None))
            cats.append({'id': cid, 'name': sec['name'], 'su': su, 'ects': None, 'minc': None, 'notes': notes,
                         'courses': listed, 'required': required, 'pools': [], 'alts': alts if is_req else []})
        for cat in cats:
            cat['kind'] = 'req' if cat['id'].endswith('_REQ') else 'core'
            cat['suNote'] = note_min(cat['notes'])
        degrees[key] = {'title': g['title'], 'intro': '', 'cats': cats, 'minor': True}

    # strip '*' markers from pool data for the web app
    web_pools = {pid: [c for c in codes if c != '*'] for pid, codes in pools.items()}
    for code_list in web_pools.values():
        for c in code_list:
            if c not in courses and c in RAW['meta']:
                courses[c] = {'n': RAW['meta'][c].get('n', '')}

    db.commit()
    terms = sorted(terms)
    now = datetime.date.today()
    default = f'{now.year if now.month >= 8 else now.year - 1}01'
    data = {
        'scrapedAt': now.strftime('%d %b %Y'),
        'programs': {p: n for p, n in PROGRAMS.items() if any(k.startswith(p + '_') for k in degrees)},
        'minors': {p: n for p, n in MINORS.items() if any(k.startswith(p + '_') for k in degrees)},
        'short': SHORT,
        'terms': [{'code': t, 'label': term_label(t)} for t in terms],
        'defaultTerm': default if default in terms else terms[-1],
        'recentFrom': (now.year if now.month >= 8 else now.year - 1) - 2000 - 3,
        'degrees': degrees, 'pools': web_pools, 'courses': courses,
        'meta': {k: {'n': v.get('n')} for k, v in RAW['meta'].items() if k not in courses},
    }
    with open(os.path.join(HERE, 'web', 'data.json'), 'w') as f:
        json.dump(data, f, separators=(',', ':'), ensure_ascii=False)
    print('courses', len(courses), 'degrees', len(degrees), 'pools', len(web_pools),
          'data.json', os.path.getsize(os.path.join(HERE, 'web', 'data.json')))


if __name__ == '__main__':
    main()
