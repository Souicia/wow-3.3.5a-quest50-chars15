#!/usr/bin/env node
'use strict';

/*
 * gen_zonenames.js
 *
 * Builds QuestZoneNames.lua (area ID -> display name) from AreaTable.dbc.
 *
 *   node gen_zonenames.js <AreaTable.dbc> [-o QuestZoneNames.lua]
 *   node gen_zonenames.js <AreaTable.dbc> --verify <existing.lua>
 *   node gen_zonenames.js <AreaTable.dbc> --locale 2        (frFR, etc)
 *
 * Any AzerothCore-derived server already has this file extracted at
 *   <server>\data\dbc\AreaTable.dbc
 * so there is normally no need to pull it out of an MPQ.
 *
 * WHY THIS EXISTS
 *
 * The quest log header rows are suppressed by the client patch, which is what
 * frees the display slots. Headers were the only thing carrying zone identity,
 * so the addon puts the zone name back on each quest row instead. Positive
 * QuestSortID values are area IDs, and this table resolves them to names.
 * Negative values are categories and live in QuestSortCategories.lua, which is
 * hand-maintained and not generated.
 *
 * DBC FORMAT (WDBC, as used by 3.3.5a)
 *
 *   0x00  char[4]  'WDBC'
 *   0x04  uint32   record count
 *   0x08  uint32   field count
 *   0x0C  uint32   record size in bytes
 *   0x10  uint32   string block size
 *   0x14  records, then the string block
 *
 * Strings are stored as uint32 offsets into the string block. AreaTable in
 * 3.3.5a has 36 fields of 4 bytes each: field 0 is the ID, fields 11 through 26
 * are the localised names, one slot per locale, and field 27 is a presence mask.
 */

const fs = require('fs');
const path = require('path');

// ---------------------------------------------------------------- arguments

const argv = process.argv.slice(2);
const grab = (flag, dflt) => {
  const i = argv.indexOf(flag);
  return i === -1 ? dflt : argv[i + 1];
};
const pos = argv.filter((a, i) =>
  !a.startsWith('-') && !['-o', '--verify', '--locale', '--name-field'].includes(argv[i - 1]));

const dbcPath = pos[0];
const outPath = grab('-o', 'QuestZoneNames.lua');
const verifyPath = grab('--verify', null);
const locale = parseInt(grab('--locale', '0'), 10);      // 0 = enUS/enGB
const nameFieldOverride = grab('--name-field', null);

if (!dbcPath) {
  console.error('usage: node gen_zonenames.js <AreaTable.dbc> [-o out.lua] [--verify existing.lua] [--locale N]');
  process.exit(1);
}
if (!fs.existsSync(dbcPath)) {
  console.error(`ERROR: not found: ${dbcPath}`);
  process.exit(1);
}

const die = m => { console.error(`\n  ${m}\n`); process.exit(2); };

// -------------------------------------------------------------------- parse

const buf = fs.readFileSync(dbcPath);
console.log(`input  : ${dbcPath}`);
console.log(`size   : ${buf.length.toLocaleString()} bytes`);

if (buf.length < 20 || buf.toString('ascii', 0, 4) !== 'WDBC') {
  die(`REFUSING: not a WDBC file (magic is ${JSON.stringify(buf.toString('ascii', 0, 4))}).`);
}

const recordCount = buf.readUInt32LE(4);
const fieldCount = buf.readUInt32LE(8);
const recordSize = buf.readUInt32LE(12);
const stringSize = buf.readUInt32LE(16);

const recordsAt = 20;
const stringsAt = recordsAt + recordCount * recordSize;

console.log(`header : ${recordCount.toLocaleString()} records, ${fieldCount} fields, ${recordSize} bytes/record, ${stringSize.toLocaleString()} byte string block`);

if (recordSize !== fieldCount * 4) {
  die(`REFUSING: record size ${recordSize} is not fieldCount*4 (${fieldCount * 4}). Unexpected layout.`);
}
if (stringsAt + stringSize !== buf.length) {
  die(`REFUSING: header describes ${stringsAt + stringSize} bytes but the file is ${buf.length}. Truncated or not AreaTable.`);
}

/* Read a null-terminated string out of the string block. */
function str(offset) {
  if (offset === 0 || offset >= stringSize) return '';
  const start = stringsAt + offset;
  let end = start;
  while (end < buf.length && buf[end] !== 0) end++;
  return buf.toString('utf8', start, end);
}

/*
 * Locate the name field. The 3.3.5a layout puts it at 11, but rather than
 * trusting that blindly, verify the candidate actually yields sane strings and
 * fall back to scanning if it does not.
 */
function scoreField(f) {
  if (f >= fieldCount) return -1;
  let good = 0;
  const sample = Math.min(recordCount, 200);
  for (let r = 0; r < sample; r++) {
    const s = str(buf.readUInt32LE(recordsAt + r * recordSize + f * 4));
    if (s.length >= 3 && /^[\x20-\x7E\u00A0-\uFFFF]+$/.test(s)) good++;
  }
  return good / sample;
}

let nameField;
if (nameFieldOverride !== null) {
  nameField = parseInt(nameFieldOverride, 10);
  console.log(`name   : field ${nameField} (forced)`);
} else {
  const expected = 11 + locale;
  if (scoreField(expected) > 0.5) {
    nameField = expected;
    console.log(`name   : field ${nameField} (standard layout, locale slot ${locale})`);
  } else {
    let best = -1, bestScore = 0;
    for (let f = 1; f < fieldCount; f++) {
      const s = scoreField(f);
      if (s > bestScore) { bestScore = s; best = f; }
    }
    if (bestScore < 0.5) die('REFUSING: no field in this file looks like a name column.');
    nameField = best;
    console.log(`name   : field ${nameField} (detected; field ${expected} did not look like names)`);
  }
}

const map = new Map();
let blank = 0;
for (let r = 0; r < recordCount; r++) {
  const base = recordsAt + r * recordSize;
  const id = buf.readUInt32LE(base);
  const name = str(buf.readUInt32LE(base + nameField * 4));
  if (!name) { blank++; continue; }
  map.set(id, name);
}

console.log(`out    : ${map.size.toLocaleString()} named areas (${blank} blank, skipped)`);

if (map.size === 0) die('REFUSING: nothing extracted.');

// ------------------------------------------------------------------- verify

if (verifyPath) {
  if (!fs.existsSync(verifyPath)) die(`ERROR: verify target not found: ${verifyPath}`);
  const existing = new Map();
  const text = fs.readFileSync(verifyPath, 'utf8');
  const re = /\[(\d+)\]\s*=\s*"((?:[^"\\]|\\.)*)"/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    existing.set(Number(m[1]), m[2].replace(/\\"/g, '"').replace(/\\\\/g, '\\'));
  }

  console.log(`\nverify : ${verifyPath}`);
  console.log(`         ${existing.size.toLocaleString()} entries in the existing file`);

  const missing = [...existing.keys()].filter(k => !map.has(k));
  const extra = [...map.keys()].filter(k => !existing.has(k));
  const differing = [...map.keys()].filter(k => existing.has(k) && existing.get(k) !== map.get(k));

  console.log(`         ${missing.length} missing, ${extra.length} extra, ${differing.length} differing`);
  const show = (label, arr) => {
    if (arr.length) console.log(`         ${label}: ${arr.slice(0, 10).join(', ')}${arr.length > 10 ? ` ... +${arr.length - 10}` : ''}`);
  };
  show('missing IDs', missing);
  show('extra IDs', extra);
  for (const k of differing.slice(0, 10)) {
    console.log(`         area ${k}: existing ${JSON.stringify(existing.get(k))}, generated ${JSON.stringify(map.get(k))}`);
  }

  if (!missing.length && !extra.length && !differing.length) {
    console.log('\n         IDENTICAL. The generator reproduces the known-good file exactly.');
  } else {
    console.log('\n         DIFFERENT. Check the locale slot and the source DBC before shipping.');
  }
}

// -------------------------------------------------------------------- write

const esc = s => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
const keys = [...map.keys()].sort((a, b) => a - b);

const out = [
  '-- QuestZoneNames.lua',
  '-- AUTO-GENERATED by gen_zonenames.js. Do not hand-edit; regenerate instead.',
  '--',
  '-- Area ID -> display name, read from AreaTable.dbc.',
  '--',
  '-- Positive QuestSortID values are area IDs and resolve through this table.',
  '-- Negative values are categories and live in QuestSortCategories.lua.',
  '',
  'QLZ_ZoneNames = {'
];
for (const k of keys) out.push(`\t[${k}] = "${esc(map.get(k))}",`);
out.push('}');
out.push('');

fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
fs.writeFileSync(outPath, out.join('\n'), 'utf8');

console.log(`\nwrote ${outPath}: ${map.size.toLocaleString()} entries, ${fs.statSync(outPath).size.toLocaleString()} bytes`);
