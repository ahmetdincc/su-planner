-- Sabancı University course & degree-requirement data
CREATE TABLE courses (
  code TEXT PRIMARY KEY,          -- 'CS 204'
  subject TEXT,                   -- 'CS'
  name TEXT,
  su_credits REAL,
  ects REAL,
  ects_engineering REAL,
  ects_basic REAL,
  faculty TEXT,                   -- FENS / FASS / SBS
  description TEXT,
  prereq_raw TEXT,                -- as shown on the site
  prereq_expr TEXT,               -- normalised: 'CS 201 and (MATH 101 or MATH 103)'
  prereq_concurrent INTEGER,      -- 1 if the site says it can be taken concurrently
  coreq TEXT,
  general_requirements TEXT
);
CREATE TABLE offerings (          -- terms in which the course was (or is scheduled to be) offered
  code TEXT REFERENCES courses(code),
  season TEXT,                    -- Fall / Spring / Summer
  academic_year INTEGER,          -- 2025 = 2025-2026
  PRIMARY KEY (code, season, academic_year)
);
CREATE TABLE prerequisites (      -- flattened edges for graph queries (see prereq_expr for and/or logic)
  code TEXT REFERENCES courses(code),
  prereq_code TEXT,
  PRIMARY KEY (code, prereq_code)
);
CREATE TABLE degree_terms (
  program TEXT,                   -- BSCS / BSEE / BSME / BSPHYS
  term TEXT,                      -- 202501 = Fall 2025-2026, 202502 = Spring 2025-2026
  term_label TEXT,
  title TEXT,
  intro TEXT,
  PRIMARY KEY (program, term)
);
CREATE TABLE categories (
  program TEXT, term TEXT, cat_id TEXT, name TEXT,
  min_ects REAL, min_su REAL, min_courses REAL, notes TEXT,
  PRIMARY KEY (program, term, cat_id)
);
CREATE TABLE category_courses (
  program TEXT, term TEXT, cat_id TEXT, code TEXT,
  is_required INTEGER,            -- must be taken (after resolving "A or B" choices)
  is_faculty_course INTEGER,      -- marked * on the site
  pool_id TEXT,                   -- set when the course came from an elective pool page
  PRIMARY KEY (program, term, cat_id, code)
);
CREATE INDEX idx_cc_code ON category_courses(code);
CREATE INDEX idx_off_code ON offerings(code);
