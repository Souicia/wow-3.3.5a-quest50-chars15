#!/usr/bin/env node
'use strict';

/*
 * split_patches.js
 *
 * Splits the combined working-tree diff into per-feature patch files, at HUNK
 * granularity, because several files carry both shippable and custom work.
 *
 *   node split_patches.js final_state.txt [outdir]
 *
 * Produces:
 *   quest-log-50.patch     the 50-slot quest log, server side
 *   chars-15.patch         15 characters per realm, server side
 *   excluded.report.txt    every hunk NOT shipped, and why
 *
 * Classification is by content signature, not by hunk index, so regenerating
 * the source diff with different context or ordering does not silently
 * reclassify anything. A hunk matching no rule is EXCLUDED and reported, never
 * included by default.
 *
 * Dropping a hunk shifts the new-side line numbers of every later hunk in the
 * same file. That offset is recomputed here. Hand-editing a patch file without
 * doing this produces hunks that apply at the wrong offset or not at all.
 *
 * Every emitted hunk header is validated against its actual content lines
 * before writing.
 */

const fs = require('fs');
const path = require('path');

const IN = process.argv[2];
const OUTDIR = process.argv[3] || '.';

if (!IN) {
  console.error('usage: node split_patches.js <combined.diff> [outdir]');
  process.exit(1);
}

// ------------------------------------------------------------ classification

/*
 * Ordered rules. First match wins. `re` is tested against the hunk's changed
 * lines (+ and -) only, never context, so unrelated code that happens to sit
 * near a change cannot pull it into the wrong bucket.
 */
const RULES = [
  // ---- 50-slot quest log -------------------------------------------------
  { file: /\/Quests\/QuestDef\.h$/,        re: /MAX_QUEST_LOG_SIZE/,        set: 'quest50', why: 'quest log size constant' },
  { file: /\/Player\/Player\.h$/,          re: /PLAYER_MAX_SKILLS/,         set: 'quest50', why: 'skill table collision guard for relocated quest fields' },
  { file: /\/Player\/Player\.h$/,          re: /GetQuestFieldBase/,         set: 'quest50', why: 'quest slot accessors routed through relocated base' },
  { file: /\/Player\/PlayerQuest\.cpp$/,   re: /SwapQuestSlot/,             set: 'quest50', why: 'high-slot swap so the client observes a value change' },
  { file: /\/Handlers\/QuestHandler\.cpp$/,re: /SwapQuestSlot|CLEARSWAP/,   set: 'quest50', why: 'high-slot swap before abandon' },
  { file: /\/Handlers\/QueryHandler\.cpp$/,re: /POI query|available/,       set: 'quest50', why: 'POI query count clamp' },

  // ---- 15 characters per realm -------------------------------------------
  { file: /\/World\/WorldConfig\.cpp$/,    re: /CONFIG_CHARACTERS_PER_REALM/, set: 'chars15', why: 'characters per realm limit and validator' },

  // ---- explicitly excluded, named so the report explains itself -----------
  { file: /\/Player\/Player\.h$/,          re: /IsInstantFlightOn/,         set: null, why: 'custom: instant flight accessor' },
  { file: /\/Player\/Player\.cpp$/,        re: /m_isInstantFlightOn|GetSession\(\)/, set: null, why: 'custom: instant flight default and null-session guard' },
  { file: /\/Player\/PlayerGossip\.cpp$/,  re: /character_flight_mode|DatabaseEnv/, set: null, why: 'custom: instant flight persistence, needs a table not shipped here' },
  { file: /\/Handlers\/MiscHandler\.cpp$/, re: /instantLogout/,             set: null, why: 'custom: forced instant logout' },
  { file: /\/Server\/WorldSession\.cpp$/,  re: /DirectExecute|GLOBAL_CONFIG_CACHE/, set: null, why: 'custom: synchronous config-cache commit' },
  { file: /CharacterDatabase\.cpp$/,       re: /CONNECTION_BOTH/,           set: null, why: 'custom: pairs with the config-cache commit above' },
  { file: /PlayerScript\.(cpp|h)$/,        re: /OnPlayerBeforeUpdateSkill/, set: null, why: 'custom: hook signature change, breaks overriding scripts' },
  { file: /ScriptMgr\.h$/,                 re: /OnPlayerBeforeUpdateSkill/, set: null, why: 'custom: hook signature change' },
  { file: /LuaEngine$/,                    re: /Subproject/,                set: null, why: 'submodule pointer, not shippable in a patch' }
];

const SETS = {
  quest50: {
    out: 'quest-log-50.patch',
    title: '50-slot quest log, server side',
    note: 'Requires the matching patched client. A 50-slot client against a stock\n' +
          'server reads fields 876-1000, which a stock server uses for skill data.'
  },
  chars15: {
    out: 'chars-15.patch',
    title: '15 characters per realm, server side',
    note: 'Requires the matching patched client for the character list to show\n' +
          'more than 10 slots.'
  }
};

// -------------------------------------------------------------------- parse

const raw = fs.readFileSync(IN, 'utf8');

/*
 * Patches must be byte-faithful to the source. A diff captured through a shell
 * redirect is not: PowerShell's `>` rewrites LF as CRLF and re-encodes
 * non-ASCII through the console codepage. Either one makes every hunk fail to
 * apply, and the second silently injects mojibake into other people's sources.
 * Refuse both rather than emitting a patch that looks fine and is not.
 */
const crlfCount = (raw.match(/\r\n/g) || []).length;
const mojibake = raw.match(/[\u00C0-\u00FF\u0393\u2591-\u2593][\u0080-\u00FF\u00C7\u00F6]/);

if (crlfCount > 0 || mojibake) {
  console.error('REFUSING: the input diff is not byte-faithful.');
  console.error('');
  if (crlfCount > 0) {
    console.error(`  ${crlfCount} CRLF line ending(s) found; source files use LF.`);
    console.error('  Every hunk would fail to apply.');
  }
  if (mojibake) {
    console.error(`  Encoding damage found near: ${JSON.stringify(mojibake[0])}`);
    console.error('  Non-ASCII characters were re-encoded through a console codepage.');
  }
  console.error('');
  console.error('  This is what a shell redirect does. Regenerate with git writing the');
  console.error('  file directly:');
  console.error('');
  console.error('    git --no-pager diff -U6 --output=final_state.txt');
  console.error('');
  process.exit(4);
}

const eol = '\n';   // patches are always emitted LF, never the host convention
const lines = raw.split('\n');

const files = [];
let cur = null, hunk = null;

for (const line of lines) {
  if (line.startsWith('diff --git ')) {
    cur = { header: [line], name: line.replace(/^.* b\//, '').trim(), hunks: [] };
    files.push(cur);
    hunk = null;
    continue;
  }
  if (!cur) continue;

  if (line.startsWith('@@')) {
    const m = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/);
    if (!m) { console.error(`unparseable hunk header: ${line}`); process.exit(2); }
    hunk = {
      oldStart: +m[1], oldCount: m[2] === undefined ? 1 : +m[2],
      newStart: +m[3], newCount: m[4] === undefined ? 1 : +m[4],
      tail: m[5], body: []
    };
    cur.hunks.push(hunk);
    continue;
  }

  if (hunk) hunk.body.push(line);
  else cur.header.push(line);
}

// Trim trailing blank produced by the final newline.
for (const f of files) {
  const h = f.hunks[f.hunks.length - 1];
  if (h && h.body.length && h.body[h.body.length - 1] === '') h.body.pop();
}

// --------------------------------------------------------------- classify

function classify(fileName, h) {
  const changed = h.body.filter(l => l.startsWith('+') || l.startsWith('-')).join('\n');
  for (const r of RULES) {
    if (!r.file.test(fileName)) continue;
    if (!r.re.test(changed)) continue;
    return r;
  }
  return { set: null, why: 'UNCLASSIFIED, no rule matched' };
}

const excluded = [];
for (const f of files) {
  for (const h of f.hunks) {
    const r = classify(f.name, h);
    h.set = r.set;
    h.why = r.why;
    if (!r.set) excluded.push({ file: f.name, hunk: h, why: r.why });
  }
}

// --------------------------------------------------------------- validate

function measure(body) {
  let o = 0, n = 0;
  for (const l of body) {
    if (l.startsWith('\\')) continue;          // "\ No newline at end of file"
    if (l.startsWith('-')) { o++; continue; }
    if (l.startsWith('+')) { n++; continue; }
    o++; n++;                                  // context, including empty line
  }
  return { o, n };
}

let problems = 0;
for (const f of files) {
  for (const h of f.hunks) {
    const m = measure(h.body);
    if (m.o !== h.oldCount || m.n !== h.newCount) {
      console.error(`hunk count mismatch in ${f.name} @@ -${h.oldStart},${h.oldCount} +${h.newStart},${h.newCount} @@`);
      console.error(`  measured old=${m.o} new=${m.n}`);
      problems++;
    }
  }
}
if (problems) {
  console.error(`\n${problems} malformed hunk(s) in the input. Refusing.`);
  process.exit(3);
}

// ------------------------------------------------------------------ emit

fs.mkdirSync(OUTDIR, { recursive: true });
const summary = [];

for (const [setName, meta] of Object.entries(SETS)) {
  const out = [];
  let fileCount = 0, hunkCount = 0;

  for (const f of files) {
    const keep = f.hunks.filter(h => h.set === setName);
    if (!keep.length) continue;
    fileCount++;

    out.push(...f.header);

    // Renumber the new side to account for dropped hunks earlier in this file.
    let offset = 0;
    for (const h of f.hunks) {
      if (h.set !== setName) {
        const m = measure(h.body);
        offset -= (m.n - m.o);
        continue;
      }
      const m = measure(h.body);
      out.push(`@@ -${h.oldStart},${m.o} +${h.newStart + offset},${m.n} @@${h.tail}`);
      out.push(...h.body);
      hunkCount++;
    }
  }

  if (!hunkCount) { console.log(`  ${setName}: nothing to emit`); continue; }

  const banner = [
    `From: quest-log-50 project`,
    `Subject: [PATCH] ${meta.title}`,
    ``,
    meta.note,
    ``,
    `Generated from a verified working tree. Apply with:`,
    `    git apply --check ${meta.out}   # verify only`,
    `    git apply ${meta.out}`,
    `Revert with:`,
    `    git apply -R ${meta.out}`,
    ``,
    `---`,
    ``
  ];

  const dest = path.join(OUTDIR, meta.out);
  fs.writeFileSync(dest, banner.concat(out).join(eol) + eol, 'utf8');
  summary.push({ set: setName, file: meta.out, files: fileCount, hunks: hunkCount });
  console.log(`  wrote ${meta.out}  (${fileCount} file(s), ${hunkCount} hunk(s))`);
}

// ----------------------------------------------------------------- report

const report = ['Hunks NOT shipped', '='.repeat(60), ''];
for (const e of excluded) {
  report.push(`${e.file}  @@ -${e.hunk.oldStart},${e.hunk.oldCount} @@`);
  report.push(`    reason: ${e.why}`);
  const changed = e.hunk.body.filter(l => l.startsWith('+') || l.startsWith('-'));
  for (const l of changed.slice(0, 6)) report.push(`    ${l}`);
  if (changed.length > 6) report.push(`    ... ${changed.length - 6} more changed line(s)`);
  report.push('');
}
fs.writeFileSync(path.join(OUTDIR, 'excluded.report.txt'), report.join(eol) + eol, 'utf8');

console.log(`  wrote excluded.report.txt  (${excluded.length} hunk(s) held back)`);
console.log('');

const unclassified = excluded.filter(e => /UNCLASSIFIED/.test(e.why));
if (unclassified.length) {
  console.log(`  WARNING: ${unclassified.length} hunk(s) matched no rule and were excluded by default:`);
  for (const u of unclassified) console.log(`    ${u.file} @@ -${u.hunk.oldStart} @@`);
  console.log('  Check excluded.report.txt and add a rule if any of these should ship.');
  console.log('');
}

const total = files.reduce((a, f) => a + f.hunks.length, 0);
const shipped = summary.reduce((a, s) => a + s.hunks, 0);
console.log(`  ${total} hunk(s) in, ${shipped} shipped, ${excluded.length} held back`);
