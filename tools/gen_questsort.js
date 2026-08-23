#!/usr/bin/env node
'use strict';

/*
 * gen_questsort.js
 *
 * Builds QuestSortData.lua (quest ID -> original QuestSortID) by parsing the
 * pristine base quest_template.sql that ships with AzerothCore.
 *
 *   node gen_questsort.js <quest_template.sql> [-o QuestSortData.lua]
 *   node gen_questsort.js <quest_template.sql> --verify <existing.lua>
 *
 * WHY THE BASE SQL AND NOT THE DATABASE
 *
 * QuestSortID has two jobs that pull in opposite directions. Live in the
 * database it controls how the client groups quests under headers, and merging
 * sort IDs is a legitimate thing to do. In this addon it supplies each quest's
 * ORIGINAL zone for display. Generate from a live database that has been merged
 * and you permanently bake the merge into the display data, losing the zone
 * identity of every merged quest.
 *
 * That is not hypothetical. It happened: a merge of Westfall (40) and Stormwind
 * (1519) into Elwynn (12) was run before any snapshot, and 160 quests lost their
 * zone identity until they were recovered from this file.
 *
 * The base SQL is the source of truth for display. It is never merged, so it
 * always holds the original values. This script refuses input that looks like a
 * database dump for that reason.
 *
 * Typical location:
 *   <server>\data\sql\base\db_world\quest_template.sql
 */

const fs = require('fs');
const path = require('path');

// ---------------------------------------------------------------- arguments

const argv = process.argv.slice(2);
const positional = [];
let outPath = null, verifyPath = null;

for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '-o') { outPath = argv[++i]; continue; }
  if (argv[i] === '--verify') { verifyPath = argv[++i]; continue; }
  positional.push(argv[i]);
}

const sqlPath = positional[0];
if (!sqlPath) {
  console.error('usage: node gen_questsort.js <quest_template.sql> [-o out.lua] [--verify existing.lua]');
  process.exit(1);
}
if (!fs.existsSync(sqlPath)) {
  console.error(`ERROR: not found: ${sqlPath}`);
  process.exit(1);
}
if (!outPath) outPath = 'QuestSortData.lua';

// ------------------------------------------------------------------ parsing

const sql = fs.readFileSync(sqlPath, 'utf8');
console.log(`input : ${sqlPath}`);
console.log(`size  : ${sql.length.toLocaleString()} bytes`);

/*
 * There is no reliable way to tell a shipped base file from a dump of a live
 * database by inspection: AzerothCore generates the base files with mysqldump,
 * so both carry the same header. An earlier version of this script refused on
 * that header and rejected the correct input.
 *
 * So: warn on a suspicious path, report the sort ID distribution loudly enough
 * that a merge is visible, and let --verify against a known-good file be the
 * actual proof.
 */
const resolved = path.resolve(sqlPath);
if (!/[\\/]base[\\/]/i.test(resolved)) {
  console.log('');
  console.log('NOTE: this path has no "base" directory component. The pristine file is');
  console.log('      normally at <server>\\data\\sql\\base\\db_world\\quest_template.sql.');
  console.log('      If this came from a live database, any QuestSortID merges you have');
  console.log('      applied are baked into the output and the original zones are lost.');
  console.log('');
}

/*
 * Column order.
 *
 * mysqldump omits the column list from INSERT unless run with
 * --complete-insert, and AzerothCore's base files are dumped without it. So the
 * usual "INSERT INTO t (a, b, c) VALUES" form is absent and the column order has
 * to come from CREATE TABLE. Both forms are supported here: an explicit column
 * list on the INSERT wins when present, CREATE TABLE is the fallback.
 */
function splitTopLevel(body) {
  const parts = [];
  let cur = '', depth = 0, inStr = false;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (inStr) {
      if (ch === '\\') { cur += ch + body[++i]; continue; }
      if (ch === "'") inStr = false;
      cur += ch;
      continue;
    }
    if (ch === "'") { inStr = true; cur += ch; continue; }
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { parts.push(cur); cur = ''; continue; }
    cur += ch;
  }
  parts.push(cur);
  return parts;
}

function columnsFromCreate(text) {
  const at = text.search(/CREATE\s+TABLE\s+`?quest_template`?\s*\(/i);
  if (at === -1) return null;
  const open = text.indexOf('(', at);

  let depth = 0, close = -1, inStr = false;
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (ch === '\\') { i++; continue; }
      if (ch === "'") inStr = false;
      continue;
    }
    if (ch === "'") { inStr = true; continue; }
    if (ch === '(') depth++;
    else if (ch === ')') { depth--; if (depth === 0) { close = i; break; } }
  }
  if (close === -1) return null;

  const cols = [];
  for (const part of splitTopLevel(text.slice(open + 1, close))) {
    const t = part.trim();
    // Column definitions open with a backtick-quoted name. KEY, PRIMARY KEY,
    // UNIQUE KEY, CONSTRAINT and friends do not, so this filters them out.
    const m = t.match(/^`([^`]+)`/);
    if (m) cols.push(m[1]);
  }
  return cols.length ? cols : null;
}

const explicit = sql.match(/(?:INSERT|REPLACE)\s+INTO\s+`?quest_template`?\s*\(([^)]+)\)\s*VALUES/i);
let columns = explicit
  ? explicit[1].split(',').map(c => c.trim().replace(/^`|`$/g, ''))
  : columnsFromCreate(sql);

if (!columns) {
  console.error('ERROR: could not determine column order.');
  console.error('       Found neither "INSERT INTO quest_template (...) VALUES"');
  console.error('       nor a parseable "CREATE TABLE quest_template (...)".');
  console.error('');
  const probe = sql.indexOf('quest_template');
  if (probe !== -1) {
    console.error('  first mention of quest_template, for diagnosis:');
    console.error('  ' + JSON.stringify(sql.slice(Math.max(0, probe - 40), probe + 200)));
  }
  process.exit(3);
}

const idxId = columns.findIndex(c => /^ID$/i.test(c));
const idxSort = columns.findIndex(c => /^QuestSortID$/i.test(c));

if (idxId === -1 || idxSort === -1) {
  console.error(`ERROR: needed columns not found. ID=${idxId} QuestSortID=${idxSort}`);
  console.error(`       columns seen: ${columns.slice(0, 12).join(', ')}${columns.length > 12 ? ' ...' : ''}`);
  process.exit(3);
}
console.log(`cols  : ${columns.length} from ${explicit ? 'INSERT column list' : 'CREATE TABLE'} (ID at ${idxId}, QuestSortID at ${idxSort})`);

/*
 * Split VALUES tuples. Quest text contains commas, parentheses and escaped
 * apostrophes, so a naive split destroys the data. Walk the string tracking
 * quote state and paren depth instead.
 */
function parseTuples(text, startAt) {
  const tuples = [];
  let i = startAt, depth = 0, inStr = false, field = '', fields = null;

  for (; i < text.length; i++) {
    const ch = text[i];

    if (inStr) {
      if (ch === '\\') { field += ch + text[++i]; continue; }
      if (ch === "'") {
        if (text[i + 1] === "'") { field += "''"; i++; continue; }  // doubled quote
        inStr = false; field += ch; continue;
      }
      field += ch;
      continue;
    }

    if (ch === "'") { inStr = true; field += ch; continue; }

    if (ch === '(') {
      depth++;
      if (depth === 1) { fields = []; field = ''; continue; }
      field += ch;
      continue;
    }

    if (ch === ')') {
      depth--;
      if (depth === 0) { fields.push(field.trim()); tuples.push(fields); fields = null; field = ''; continue; }
      field += ch;
      continue;
    }

    if (ch === ',' && depth === 1) { fields.push(field.trim()); field = ''; continue; }
    if (ch === ';' && depth === 0) break;

    if (depth >= 1) field += ch;
  }
  return tuples;
}

const map = new Map();
let statements = 0, rows = 0, skippedZero = 0, malformed = 0;

const insertRe = /(?:INSERT|REPLACE)\s+INTO\s+`?quest_template`?\s*(?:\([^)]+\)\s*)?VALUES/gi;
let m;
while ((m = insertRe.exec(sql)) !== null) {
  statements++;
  for (const t of parseTuples(sql, m.index + m[0].length)) {
    rows++;
    if (t.length !== columns.length) { malformed++; continue; }
    const id = Number(t[idxId]);
    const sort = Number(t[idxSort]);
    if (!Number.isInteger(id) || !Number.isInteger(sort)) { malformed++; continue; }
    if (sort === 0) { skippedZero++; continue; }   // 0 means "no zone", nothing to display
    map.set(id, sort);
  }
}

console.log(`stmts : ${statements}`);
console.log(`rows  : ${rows.toLocaleString()} parsed, ${skippedZero.toLocaleString()} with QuestSortID 0 skipped, ${malformed} malformed`);
console.log(`out   : ${map.size.toLocaleString()} entries`);

/*
 * Distribution. A merged source shows up here as one sort ID with an
 * implausible share while the zones folded into it have none at all.
 */
const dist = new Map();
for (const v of map.values()) dist.set(v, (dist.get(v) || 0) + 1);
const top = [...dist.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
console.log(`sorts : ${dist.size} distinct QuestSortID values`);
console.log('        most common: ' + top.map(([k, n]) => `${k}=${n}`).join('  '));
if (top.length && top[0][1] > map.size * 0.05) {
  console.log(`        NOTE: sort ID ${top[0][0]} holds ${(top[0][1] / map.size * 100).toFixed(1)}% of all quests.`);
  console.log('        If that looks wrong, this source may have merged sort IDs.');
}

if (malformed > 0) {
  console.error(`\nWARNING: ${malformed} row(s) did not parse cleanly. Output may be incomplete.`);
}
if (map.size === 0) {
  console.error('\nERROR: nothing extracted. Refusing to write an empty table.');
  process.exit(4);
}

// ------------------------------------------------------------------- verify

if (verifyPath) {
  if (!fs.existsSync(verifyPath)) {
    console.error(`\nERROR: verify target not found: ${verifyPath}`);
    process.exit(5);
  }
  const existing = new Map();
  const re = /\[(\d+)\]\s*=\s*(-?\d+)/g;
  const text = fs.readFileSync(verifyPath, 'utf8');
  let e;
  while ((e = re.exec(text)) !== null) existing.set(Number(e[1]), Number(e[2]));

  console.log(`\nverify: ${verifyPath}`);
  console.log(`        ${existing.size.toLocaleString()} entries in the existing file`);

  const missing = [...existing.keys()].filter(k => !map.has(k));
  const extra = [...map.keys()].filter(k => !existing.has(k));
  const differing = [...map.keys()].filter(k => existing.has(k) && existing.get(k) !== map.get(k));

  console.log(`        ${missing.length} missing, ${extra.length} extra, ${differing.length} differing`);

  const show = (label, arr) => {
    if (!arr.length) return;
    console.log(`        ${label}: ${arr.slice(0, 10).join(', ')}${arr.length > 10 ? ` ... +${arr.length - 10}` : ''}`);
  };
  show('missing quest IDs', missing);
  show('extra quest IDs', extra);
  for (const k of differing.slice(0, 10)) {
    console.log(`        quest ${k}: existing ${existing.get(k)}, generated ${map.get(k)}`);
  }

  if (!missing.length && !extra.length && !differing.length) {
    console.log('\n        IDENTICAL. The generator reproduces the known-good file exactly.');
  } else {
    console.log('\n        DIFFERENT. Do not ship until this is understood.');
    console.log('        A likely cause is the existing file having been generated from a');
    console.log('        merged live database rather than from the base SQL.');
  }
}

// -------------------------------------------------------------------- write

const keys = [...map.keys()].sort((a, b) => a - b);
const out = [
  '-- QuestSortData.lua',
  '-- AUTO-GENERATED by gen_questsort.js. Do not hand-edit; regenerate instead.',
  '--',
  '-- Quest ID -> ORIGINAL QuestSortID, parsed from the pristine base',
  '-- quest_template.sql that ships with the core.',
  '--',
  '-- This is the display source of truth. It holds each quest\'s original zone,',
  '-- so the live quest_template can have its sort IDs merged freely without',
  '-- corrupting the zone labels shown in the quest log.',
  '--',
  '-- NEVER regenerate this from the live database. Doing so bakes in whatever',
  '-- merges have been applied and permanently loses the original zones.',
  '',
  'QLZ_QuestSort = {'
];
for (const k of keys) out.push(`[${k}]=${map.get(k)},`);
out.push('}');
out.push('');

fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
fs.writeFileSync(outPath, out.join('\n'), 'utf8');

console.log(`\nwrote ${outPath}: ${map.size.toLocaleString()} entries, ${fs.statSync(outPath).size.toLocaleString()} bytes`);
