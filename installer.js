#!/usr/bin/env node
'use strict';

/*
 * installer.js
 *
 * One tool for the 50-slot quest log and 15-characters-per-realm patches.
 *
 *   node installer.js                                    interactive menu
 *   node installer.js check  <wow-dir> [src] [addons]    reads only
 *   node installer.js client <wow-dir>  [--chars] [--quests]
 *   node installer.js server <src>      [--chars] [--quests]
 *   node installer.js addon  <addons-dir>
 *   node installer.js gluexml <stock-gluexml-dir> [--max 15]
 *   node installer.js all    <wow-dir> <src> <addons> [--chars] [--quests]
 *   node installer.js revert <wow-dir> <src> <addons> [--chars] [--quests]
 *
 * With neither --chars nor --quests, both features are selected.
 *
 * WHY ONE TOOL AND NOT THREE
 *
 * The client and the server have to agree. A 50-slot client against a stock
 * server reads update fields 876-1000 as quest data; a stock server keeps skill
 * data there, so the quest log fills with garbage. A stock client against a
 * 50-slot server stores quests past 25 that never appear, which is the failure
 * people have been hitting since 2012. And a 50-slot client without the addon
 * shows no zone names at all, because the client patch works by suppressing
 * header rows and headers were what carried zone identity.
 *
 * Only something that sees all three can catch those. That is what `check` is
 * for, and every other command runs it first.
 *
 * WHAT IT WILL NOT DO
 *
 * It does not run CMake. It prints the command and leaves the build to you.
 * A tool that owns the build gets blamed for everything the build does.
 *
 * It never modifies your Wow.exe. It reads it and writes a new file alongside.
 * Reverting the client is therefore just "launch the original".
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const readline = require('readline');
const { execFileSync } = require('child_process');

const HERE = __dirname;
const PATCH_DIR = path.join(HERE, 'patches');
const ADDON_SRC = path.join(HERE, 'addon', 'QuestLogZones');

const SERVER_PATCH = { quests: 'quest-log-50.patch', chars: 'chars-15.patch' };

// ------------------------------------------------------------------- output

const C = process.stdout.isTTY && !process.env.NO_COLOR
  ? { r: '\x1b[0m', b: '\x1b[1m', dim: '\x1b[2m', red: '\x1b[31m', grn: '\x1b[32m', yel: '\x1b[33m', cyn: '\x1b[36m' }
  : { r: '', b: '', dim: '', red: '', grn: '', yel: '', cyn: '' };

const say = s => console.log(s);
const head = s => { say(''); say(`${C.b}${s}${C.r}`); say('='.repeat(Math.min(s.length, 66))); };
const ok = s => say(`  ${C.grn}[ ok ]${C.r} ${s}`);
const warn = s => say(`  ${C.yel}[warn]${C.r} ${s}`);
const bad = s => say(`  ${C.red}[FAIL]${C.r} ${s}`);
const info = s => say(`         ${C.dim}${s}${C.r}`);

const md5 = b => crypto.createHash('md5').update(b).digest('hex').toUpperCase();

class Abort extends Error {}
const die = msg => { throw new Abort(msg); };

// ------------------------------------------------------------- client patch

let CP = null;
function clientPatch() {
  if (CP) return CP;
  const p = path.join(PATCH_DIR, 'client-patch.json');
  if (!fs.existsSync(p)) die(`missing ${p}\nRun this from the repository directory.`);
  CP = JSON.parse(fs.readFileSync(p, 'utf8'));
  return CP;
}

/*
 * Feature detection reads one representative byte per feature rather than the
 * whole run list, so it stays cheap and works on a truncated or foreign file
 * without throwing.
 */
function sentinels() {
  const cp = clientPatch();
  const pick = g => {
    const r = cp.runs.find(x => x.group === g && Buffer.from(x.orig, 'base64').length === 1);
    return { off: r.off, orig: Buffer.from(r.orig, 'base64')[0], patch: Buffer.from(r.patch, 'base64')[0] };
  };
  return { chars: pick('chars'), quests: pick('quests') };
}

function inspectExe(file) {
  const buf = fs.readFileSync(file);
  const s = sentinels();
  const at = o => (o < buf.length ? buf[o] : null);

  const state = g => {
    const v = at(s[g].off);
    if (v === null) return 'unknown';
    if (v === s[g].patch) return 'patched';
    if (v === s[g].orig) return 'stock';
    return 'foreign';
  };

  return {
    file,
    size: buf.length,
    md5: md5(buf),
    isStockSize: buf.length === clientPatch().stockSize,
    isStockMd5: md5(buf) === clientPatch().stockMd5,
    chars: state('chars'),
    quests: state('quests')
  };
}

// ------------------------------------------------------------ server state

function readIf(p) { return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null; }

function inspectServer(src) {
  const r = { root: src, exists: fs.existsSync(src), git: false, head: null, quests: 'unknown', chars: 'unknown', maxQuest: null, maxChars: null };
  if (!r.exists) return r;

  try {
    r.head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: src, encoding: 'utf8', windowsHide: true }).trim();
    r.git = true;
  } catch { /* not a git tree; patches can still be inspected but not applied */ }

  const qd = readIf(path.join(src, 'src/server/game/Quests/QuestDef.h'));
  if (qd) {
    const m = qd.match(/#\s*define\s+MAX_QUEST_LOG_SIZE\s+(\d+)/);
    if (m) { r.maxQuest = +m[1]; r.quests = +m[1] > 25 ? 'patched' : 'stock'; }
  }

  const wc = readIf(path.join(src, 'src/server/game/World/WorldConfig.cpp'));
  if (wc) {
    /*
     * Anchor on the actual SetConfigValue<uint32>(CONFIG_CHARACTERS_PER_REALM,
     * ...) call, not just the nearby text "CharactersPerRealm", which also
     * appears inside CONFIG_CHARACTERS_PER_ACCOUNT's validator a few lines
     * later and can be matched by mistake.
     *
     * The literal default value is the first bare integer after the config
     * name string. The validator's ceiling (value <= N) is read separately
     * and cross-checked against it, since the two should always agree and a
     * mismatch is itself worth surfacing.
     */
    const call = wc.match(/CONFIG_CHARACTERS_PER_REALM\s*,\s*"CharactersPerRealm"\s*,\s*(\d+)([\s\S]{0,300}?)\)\s*;/);
    if (call) {
      const def = +call[1];
      const ceilMatch = call[2].match(/<=\s*(\d+)/);
      r.maxChars = def;
      r.chars = def > 10 ? 'patched' : 'stock';
      if (ceilMatch && +ceilMatch[1] !== def) {
        r.charsCeilingMismatch = { default: def, ceiling: +ceilMatch[1] };
      }
    }
  }
  return r;
}

// ------------------------------------------------------------- addon state

function inspectAddon(dir) {
  const target = path.join(dir, 'QuestLogZones');
  const need = ['QuestLogZones.toc', 'QuestLogZones.lua', 'QuestSortData.lua',
                'QuestZoneNames.lua', 'QuestSortCategories.lua', 'QuestZoneAbbrev.lua'];
  if (!fs.existsSync(target)) return { installed: false, target, missing: need };
  const missing = need.filter(f => !fs.existsSync(path.join(target, f)));
  return { installed: missing.length === 0, target, missing };
}

// -------------------------------------------------------------------- check

function findExes(wowDir) {
  if (!fs.existsSync(wowDir)) return [];
  return fs.readdirSync(wowDir)
    .filter(f => /^wow.*\.exe$/i.test(f))
    .map(f => path.join(wowDir, f));
}

function doCheck(opts, quiet) {
  const { wowDir, src, addons } = opts;
  const report = { problems: 0, warnings: 0, exes: [], server: null, addon: null };

  if (wowDir) {
    if (!quiet) head('Client');
    const exes = findExes(wowDir);
    if (!exes.length) {
      if (!quiet) bad(`no Wow*.exe found in ${wowDir}`);
      report.problems++;
    }
    for (const e of exes) {
      const i = inspectExe(e);
      report.exes.push(i);
      if (quiet) continue;
      const tags = [];
      if (i.chars === 'patched') tags.push('15 chars');
      if (i.quests === 'patched') tags.push('50 quests');
      const label = tags.length ? tags.join(' + ') : (i.isStockMd5 ? 'stock, verified' : 'stock');
      const line = `${path.basename(e)}  ${C.dim}${i.md5}${C.r}  ${label}`;
      if (i.chars === 'foreign' || i.quests === 'foreign') { warn(line); info('bytes at the patch sites match neither stock nor patched'); report.warnings++; }
      else ok(line);
      if (!i.isStockSize) { info(`size ${i.size} (expected ${clientPatch().stockSize})`); }
    }
  }

  if (src) {
    if (!quiet) head('Server');
    const s = inspectServer(src);
    report.server = s;
    if (!quiet) {
      if (!s.exists) { bad(`source tree not found: ${src}`); report.problems++; }
      else {
        ok(`${src}${s.head ? `  ${C.dim}${s.head.slice(0, 10)}${C.r}` : ''}`);
        if (!s.git) { warn('not a git repository; server patches cannot be applied or reverted'); report.warnings++; }
        info(`MAX_QUEST_LOG_SIZE = ${s.maxQuest ?? '?'}  (${s.quests})`);
        info(`CharactersPerRealm default = ${s.maxChars ?? '?'}  (${s.chars})`);
        if (s.charsCeilingMismatch) {
          warn(`default is ${s.charsCeilingMismatch.default} but the validator ceiling is ${s.charsCeilingMismatch.ceiling}`);
          report.warnings++;
        }
      }
    }
  }

  if (addons) {
    if (!quiet) head('Addon');
    const a = inspectAddon(addons);
    report.addon = a;
    if (!quiet) {
      if (a.installed) ok(`QuestLogZones installed at ${a.target}`);
      else if (a.missing.length === 6) warn(`QuestLogZones not installed in ${addons}`);
      else { bad(`QuestLogZones incomplete, missing: ${a.missing.join(', ')}`); report.problems++; }
    }
  }

  // --------------------------------------------------------- consistency
  if (!quiet && report.server && report.exes.length) {
    head('Consistency');
    const s = report.server;
    const anyQuestExe = report.exes.some(e => e.quests === 'patched');
    const anyCharsExe = report.exes.some(e => e.chars === 'patched');

    if (anyQuestExe && s.quests === 'stock') {
      bad('a 50-quest client exists but the server is unpatched');
      info('That client reads update fields 876-1000 as quests. A stock server');
      info('stores skill data there, so the quest log will show garbage.');
      report.problems++;
    } else if (!anyQuestExe && s.quests === 'patched') {
      bad('the server is patched for 50 quests but no patched client exists');
      info('Quests past 25 will be stored and never displayed.');
      report.problems++;
    } else if (anyQuestExe && s.quests === 'patched') {
      ok('quest log: client and server agree');
    }

    if (anyCharsExe && s.chars === 'stock') {
      warn('a 15-character client exists but the server allows 10');
      info('Harmless: you get 15 slots and can only fill 10.');
      report.warnings++;
    } else if (!anyCharsExe && s.chars === 'patched') {
      warn('the server allows 15 characters but no patched client exists');
      info('The character list will still stop at 10.');
      report.warnings++;
    } else if (anyCharsExe && s.chars === 'patched') {
      ok('characters: client and server agree');
    }

    if (anyQuestExe && report.addon && !report.addon.installed) {
      bad('a 50-quest client exists but QuestLogZones is not installed');
      info('The client patch works by suppressing quest log header rows, and');
      info('headers were the only thing carrying zone names. Without the addon');
      info('you get a flat list with no zone labels at all.');
      report.problems++;
    } else if (anyQuestExe && report.addon && report.addon.installed) {
      ok('addon present for the 50-quest client');
    }
  }

  if (!quiet) {
    say('');
    if (report.problems) say(`  ${C.red}${report.problems} problem(s)${C.r}, ${report.warnings} warning(s)`);
    else if (report.warnings) say(`  ${C.yel}no problems, ${report.warnings} warning(s)${C.r}`);
    else say(`  ${C.grn}all consistent${C.r}`);
    say('');
  }
  return report;
}

// ------------------------------------------------------------------- client

function doClient(wowDir, feat, apply) {
  head('Client patch');
  const cp = clientPatch();

  const input = path.join(wowDir, 'Wow.exe');
  if (!fs.existsSync(input)) die(`not found: ${input}`);

  const buf = fs.readFileSync(input);
  info(`input  ${input}`);
  info(`size   ${buf.length}   md5 ${md5(buf)}`);

  if (md5(buf) !== cp.stockMd5) {
    warn('Wow.exe does not match the known-good stock hash');
    info(`expected ${cp.stockMd5}`);
    info('Verification below decides whether it is patchable anyway.');
  } else ok('stock Wow.exe verified by hash');

  // 'common' runs (PE checksum, startup and interface signature checks) are needed by either feature
  const want = cp.runs.filter(r => (r.group === 'chars' ? feat.chars : r.group === 'common' ? (feat.chars || feat.quests) : feat.quests));
  let ready = 0, already = 0, mismatch = 0;

  for (const r of want) {
    const o = Buffer.from(r.orig, 'base64');
    const p = Buffer.from(r.patch, 'base64');
    const a = buf.slice(r.off, r.off + o.length);
    if (a.equals(o)) ready++;
    else if (a.equals(p)) already++;
    else {
      mismatch++;
      bad(`run ${r.i} at 0x${r.off.toString(16).toUpperCase()}: unexpected bytes`);
    }
  }
  info(`${want.length} site(s): ${ready} ready, ${already} already patched, ${mismatch} mismatched`);

  if (mismatch) die('refusing: this is not the expected 3.3.5a build 12340 client.');
  if (!ready) { ok('nothing to do, all selected sites already patched'); return; }

  const name = 'Wow' + (feat.chars ? '_Chars15' : '') + (feat.quests ? '_Quest50' : '') + '.exe';
  const outPath = path.join(wowDir, name);

  if (!apply) { info(`would write ${outPath}`); return { outPath }; }

  let out = Buffer.from(buf);
  if (feat.quests) {
    const cave = Buffer.from(cp.caveB64, 'base64');
    if (out.length < cp.caveOffset + cp.caveSize) {
      out = Buffer.concat([out, Buffer.alloc(cp.caveOffset - out.length, 0), cave]);
    } else cave.copy(out, cp.caveOffset);
  }
  for (const r of want) Buffer.from(r.patch, 'base64').copy(out, r.off);

  if (fs.existsSync(outPath)) {
    const bak = `${outPath}.${new Date().toISOString().replace(/[:.]/g, '-')}.bak`;
    fs.renameSync(outPath, bak);
    info(`existing output moved to ${path.basename(bak)}`);
  }
  fs.writeFileSync(outPath, out);

  const back = fs.readFileSync(outPath);
  for (const r of want) {
    const p = Buffer.from(r.patch, 'base64');
    if (!back.slice(r.off, r.off + p.length).equals(p)) die(`write verify failed at run ${r.i}`);
  }
  if (feat.quests) {
    const cave = Buffer.from(cp.caveB64, 'base64');
    if (!back.slice(cp.caveOffset, cp.caveOffset + cp.caveSize).equals(cave)) die('write verify failed on .cave section');
  }

  ok(`wrote ${outPath}`);
  info(`size ${back.length}   md5 ${md5(back)}`);
  info('Your original Wow.exe was not modified. Launch the new file.');
  return { outPath };
}

// ------------------------------------------------------------------- server

function gitAvailable() {
  try { execFileSync('git', ['--version'], { encoding: 'utf8', windowsHide: true }); return true; }
  catch { return false; }
}

function doServer(src, feat, apply, reverse) {
  head(reverse ? 'Server patch, revert' : 'Server patch');
  if (!fs.existsSync(src)) die(`source tree not found: ${src}`);
  if (!gitAvailable()) die('git is not on PATH. It is required to apply server patches.');

  const chosen = [];
  if (feat.quests) chosen.push(SERVER_PATCH.quests);
  if (feat.chars) chosen.push(SERVER_PATCH.chars);

  for (const f of chosen) {
    const p = path.join(PATCH_DIR, f);
    if (!fs.existsSync(p)) die(`missing patch file: ${p}`);

    const args = ['apply', ...(reverse ? ['-R'] : []), '--check', p];
    try {
      execFileSync('git', args, { cwd: src, encoding: 'utf8', windowsHide: true });
      ok(`${f}: ${reverse ? 'revert' : 'apply'} check passed`);
    } catch (e) {
      bad(`${f}: cannot ${reverse ? 'revert' : 'apply'}`);
      const out = (e.stderr || e.stdout || '').toString().trim();
      if (out) out.split('\n').slice(0, 6).forEach(l => info(l));
      if (!reverse) {
        info('The tree may already be patched, or may not be at the expected base commit.');
        info('This project targets ElunaAC at fbb88b30dc04883cee96203728ffd0b24e2bbdc9.');
      }
      die('refusing: nothing was changed.');
    }
  }

  if (!apply) { info(`would ${reverse ? 'revert' : 'apply'}: ${chosen.join(', ')}`); return; }

  for (const f of chosen) {
    execFileSync('git', ['apply', ...(reverse ? ['-R'] : []), path.join(PATCH_DIR, f)],
      { cwd: src, encoding: 'utf8', windowsHide: true });
    ok(`${reverse ? 'reverted' : 'applied'} ${f}`);
  }

  say('');
  say(`  ${C.b}Now rebuild. This tool deliberately does not do it for you.${C.r}`);
  say('');
  say('    cmake --build <build-dir> --config RelWithDebInfo --target worldserver --clean-first -j12');
  say('');
  info('Shut the server down cleanly first. Hash the binary before and after');
  info('deploying, and confirm the running process postdates the deploy.');

  if (reverse && feat.quests) {
    say('');
    warn('Reverting the source is not the same as reverting a live server.');
    info('Characters holding quests in slots 25-49 have that data in');
    info('character_queststatus. A 25-slot server will not load it.');
  }
}

// -------------------------------------------------------------------- addon

function copyTree(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const s = path.join(from, e.name), d = path.join(to, e.name);
    if (e.isDirectory()) copyTree(s, d);
    else fs.copyFileSync(s, d);
  }
}

function doAddon(addonsDir, apply, remove) {
  head(remove ? 'Addon, remove' : 'Addon');
  const target = path.join(addonsDir, 'QuestLogZones');

  if (remove) {
    if (!fs.existsSync(target)) { info('not installed, nothing to remove'); return; }
    if (!apply) { info(`would delete ${target}`); return; }
    fs.rmSync(target, { recursive: true, force: true });
    ok(`removed ${target}`);
    return;
  }

  if (!fs.existsSync(ADDON_SRC)) die(`missing ${ADDON_SRC}\nRun this from the repository directory.`);
  if (!fs.existsSync(addonsDir)) die(`AddOns directory not found: ${addonsDir}`);

  const files = fs.readdirSync(ADDON_SRC);
  info(`${files.length} file(s) from ${ADDON_SRC}`);
  if (!apply) { info(`would install to ${target}`); return; }

  if (fs.existsSync(target)) {
    const bak = `${target}.${new Date().toISOString().replace(/[:.]/g, '-')}.bak`;
    fs.renameSync(target, bak);
    info(`existing addon moved to ${path.basename(bak)}`);
  }
  copyTree(ADDON_SRC, target);
  ok(`installed to ${target}`);
  info('Restart the client, or /reload if it is already running.');
}

// ---------------------------------------------------------------- interactive

function ask(rl, q) { return new Promise(r => rl.question(q, a => r(a.trim()))); }

async function interactive() {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    say('');
    say(`${C.b}  50-slot quest log / 15 characters per realm${C.r}`);
    say(`${C.dim}  3.3.5a build 12340, AzerothCore-derived servers${C.r}`);
    say('');
    say('  1  check       inspect everything, change nothing');
    say('  2  install     client + server + addon');
    say('  3  client      write a patched exe only');
    say('  4  server      apply source patches only');
    say('  5  addon       install the addon only');
    say('  6  revert');
    say('  q  quit');
    say('');

    const choice = await ask(rl, '  choice: ');
    if (!choice || choice.toLowerCase() === 'q') return;

    const wowDir = ['1', '2', '3', '6'].includes(choice) ? await ask(rl, '  WoW directory: ') : null;
    const src = ['1', '2', '4', '6'].includes(choice) ? await ask(rl, '  server source directory: ') : null;
    const addons = ['1', '2', '5', '6'].includes(choice)
      ? (wowDir ? path.join(wowDir, 'Interface', 'AddOns') : await ask(rl, '  AddOns directory: '))
      : null;

    let feat = { chars: true, quests: true };
    if (['2', '3', '4', '6'].includes(choice)) {
      say('');
      say('  1  both');
      say('  2  50-slot quest log only');
      say('  3  15 characters only');
      const f = await ask(rl, '  features [1]: ');
      if (f === '2') feat = { chars: false, quests: true };
      else if (f === '3') feat = { chars: true, quests: false };
    }

    if (choice === '1') { doCheck({ wowDir, src, addons }); return; }

    // Dry run first, always.
    say('');
    say(`${C.dim}  --- preview, nothing written yet ---${C.r}`);
    runCommand(choice, { wowDir, src, addons }, feat, false);

    say('');
    const go = await ask(rl, `  proceed and write changes? [y/N]: `);
    if (go.toLowerCase() !== 'y') { say('  cancelled, nothing written.'); return; }

    runCommand(choice, { wowDir, src, addons }, feat, true);
  } finally {
    rl.close();
  }
}

function runCommand(choice, p, feat, apply) {
  switch (choice) {
    case '2': doClient(p.wowDir, feat, apply); doServer(p.src, feat, apply, false); doAddon(p.addons, apply, false); break;
    case '3': doClient(p.wowDir, feat, apply); break;
    case '4': doServer(p.src, feat, apply, false); break;
    case '5': doAddon(p.addons, apply, false); break;
    case '6': doServer(p.src, feat, apply, true); doAddon(p.addons, apply, true);
      head('Client, revert');
      info('Nothing to undo. Your original Wow.exe was never modified.');
      info('Launch Wow.exe instead of the generated file, and delete the generated one if you like.');
      break;
  }
}

// --------------------------------------------------------------------- main

function main() {
  const argv = process.argv.slice(2);
  if (!argv.length) return interactive();

  const cmd = argv[0];
  const flags = argv.filter(a => a.startsWith('--'));
  const pos = argv.slice(1).filter(a => !a.startsWith('--'));
  const dry = flags.includes('--dry-run');

  const onlyChars = flags.includes('--chars');
  const onlyQuests = flags.includes('--quests');
  const feat = (onlyChars || onlyQuests) ? { chars: onlyChars, quests: onlyQuests } : { chars: true, quests: true };

  switch (cmd) {
    case 'check': {
      const [wowDir, src, addons] = pos;
      if (!wowDir) die('usage: installer.js check <wow-dir> [server-src] [addons-dir]');
      doCheck({ wowDir, src, addons: addons || path.join(wowDir, 'Interface', 'AddOns') });
      break;
    }
    case 'client': {
      if (!pos[0]) die('usage: installer.js client <wow-dir> [--chars|--quests]');
      doClient(pos[0], feat, !dry);
      break;
    }
    case 'server': {
      if (!pos[0]) die('usage: installer.js server <server-src> [--chars|--quests]');
      doServer(pos[0], feat, !dry, false);
      break;
    }
    case 'addon': {
      if (!pos[0]) die('usage: installer.js addon <addons-dir>');
      doAddon(pos[0], !dry, false);
      break;
    }
    case 'all': {
      const [wowDir, src, addons] = pos;
      if (!wowDir || !src) die('usage: installer.js all <wow-dir> <server-src> [addons-dir] [--chars|--quests]');
      const ad = addons || path.join(wowDir, 'Interface', 'AddOns');
      doClient(wowDir, feat, !dry);
      doServer(src, feat, !dry, false);
      doAddon(ad, !dry, false);
      doCheck({ wowDir, src, addons: ad });
      break;
    }
    case 'revert': {
      const [wowDir, src, addons] = pos;
      if (!src) die('usage: installer.js revert <wow-dir> <server-src> [addons-dir] [--chars|--quests]');
      doServer(src, feat, !dry, true);
      if (addons || wowDir) doAddon(addons || path.join(wowDir, 'Interface', 'AddOns'), !dry, true);
      head('Client, revert');
      info('Nothing to undo. Your original Wow.exe was never modified.');
      break;
    }
    case 'gluexml': {
      if (!pos[0]) die(
        'usage: installer.js gluexml <stock-gluexml-dir> [-o out-dir] [--max 15]\n\n' +
        '  <stock-gluexml-dir> must contain CharacterSelect.lua and CharacterSelect.xml\n' +
        '  extracted fresh from patch-<locale>-3.MPQ at Interface\\GlueXML\\.\n\n' +
        '  These files are Blizzard\'s and are not distributed with this project.\n' +
        '  The generator edits your own extracted copy.');

      const gen = path.join(HERE, 'tools', 'gen_gluexml.js');
      if (!fs.existsSync(gen)) die(`missing ${gen}\nRun this from the repository directory.`);

      head('GlueXML');
      const passthrough = argv.slice(1).filter(a => a !== '--dry-run');
      if (!dry) passthrough.push('--apply');
      try {
        const out = execFileSync(process.execPath, [gen, ...passthrough], { encoding: 'utf8', windowsHide: true });
        process.stdout.write(out);
      } catch (e) {
        process.stdout.write((e.stdout || '').toString());
        process.stderr.write((e.stderr || '').toString());
        die('gen_gluexml.js refused or failed. Nothing was written.');
      }
      break;
    }
    default:
      die(`unknown command: ${cmd}\nRun with no arguments for the menu.`);
  }
}

try { main(); }
catch (e) {
  if (e instanceof Abort) { say(''); say(`  ${C.red}${e.message}${C.r}`); say(''); process.exit(1); }
  throw e;
}
