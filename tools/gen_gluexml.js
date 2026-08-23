#!/usr/bin/env node
'use strict';

/*
 * gen_gluexml.js
 *
 * Turns a stock CharacterSelect.lua / CharacterSelect.xml pair into the
 * scrollable N-character version.
 *
 *   node gen_gluexml.js <stock-dir> [-o out-dir] [--max 15] [--apply]
 *
 * Without --apply it reports what it would do and writes nothing.
 *
 * WHY A GENERATOR AND NOT SHIPPED FILES
 *
 * CharacterSelect.lua and CharacterSelect.xml are Blizzard's. Redistributing
 * them, even modified, is straightforwardly infringing and is the single
 * easiest thing in a project like this to have taken down. This script contains
 * none of their content: it locates elements in YOUR extracted copy and edits
 * them in place.
 *
 * Extract the stock pair from patch-enGB-3.MPQ at Interface\GlueXML\ with an
 * MPQ editor. Always extract fresh. Never feed this an already-modified file;
 * it will refuse, but do not rely on that.
 *
 * WHAT IT PRODUCES
 *
 * A scroll frame around the character list, N buttons in each of the four
 * button families instead of 10, and the Create Character button moved out of
 * the scrolling region so it stays put.
 *
 * Pack the output into an MPQ at internal path  Interface\GlueXML\  exactly.
 * Not Interface\Glues\GluesXML\. That path is a common and silent mistake.
 * Place the MPQ in Data\<locale>\ as patch-<locale>-4.MPQ or higher.
 */

const fs = require('fs');
const path = require('path');

// ---------------------------------------------------------------- arguments

const argv = process.argv.slice(2);
const APPLY = argv.includes('--apply');
const pos = argv.filter(a => !a.startsWith('-'));
const grab = (flag, dflt) => {
  const i = argv.indexOf(flag);
  return i === -1 ? dflt : argv[i + 1];
};

const SRC = pos[0];
const OUT = grab('-o', SRC ? path.join(SRC, 'patched') : null);
const MAX = parseInt(grab('--max', '15'), 10);
const VISIBLE = parseInt(grab('--visible', '10'), 10);
const ROW_STEP = parseInt(grab('--row-step', '57'), 10);

if (!SRC) {
  console.error('usage: node gen_gluexml.js <stock-dir> [-o out-dir] [--max 15] [--apply]');
  process.exit(1);
}
if (!Number.isInteger(MAX) || MAX < 11 || MAX > 60) {
  console.error(`--max must be between 11 and 60 (got ${MAX})`);
  process.exit(1);
}

const die = m => { console.error(`\n  REFUSING: ${m}\n`); process.exit(2); };

// ---------------------------------------------------------------- utilities

function read(name) {
  const p = path.join(SRC, name);
  if (!fs.existsSync(p)) die(`${p} not found.\nExtract the stock pair from patch-<locale>-3.MPQ at Interface\\GlueXML\\ first.`);
  return fs.readFileSync(p, 'utf8');
}

const eolOf = t => (t.includes('\r\n') ? '\r\n' : '\n');
const toLF = t => t.replace(/\r\n/g, '\n');
const withEol = (t, eol) => (eol === '\r\n' ? t.replace(/\n/g, '\r\n') : t);

/*
 * Find a complete <Tag name="X"> ... </Tag> element by depth-matching the tag,
 * so nested elements of the same type do not truncate the match.
 */
function findElement(xml, tag, nameAttr) {
  const open = new RegExp(`<${tag}\\b[^>]*name="${nameAttr}"[^>]*?(/)?>`, 'g');
  const m = open.exec(xml);
  if (!m) return null;
  if (m[1]) return { start: m.index, end: m.index + m[0].length, text: m[0] };

  const scan = new RegExp(`<${tag}\\b[^>]*?(/)?>|</${tag}>`, 'g');
  scan.lastIndex = m.index;
  let depth = 0, s;
  while ((s = scan.exec(xml)) !== null) {
    if (s[0].startsWith(`</${tag}`)) {
      depth--;
      if (depth === 0) {
        const end = s.index + s[0].length;
        return { start: m.index, end, text: xml.slice(m.index, end) };
      }
    } else if (!s[1]) depth++;
  }
  return null;
}

/* Expand a line's leading whitespace to a given tab depth. */
const ind = n => '\t'.repeat(n);

// ------------------------------------------------------------- verification

function assertStock(lua, xml) {
  const problems = [];

  const disp = lua.match(/MAX_CHARACTERS_DISPLAYED\s*=\s*(\d+)/);
  const realm = lua.match(/MAX_CHARACTERS_PER_REALM\s*=\s*(\d+)/);
  if (!disp || !realm) problems.push('MAX_CHARACTERS_DISPLAYED / MAX_CHARACTERS_PER_REALM not found in the Lua');
  else if (disp[1] !== '10' || realm[1] !== '10') {
    problems.push(`Lua constants are ${disp[1]}/${realm[1]}, expected 10/10. This file is already modified.`);
  }

  if (/CharSelectScrollFrame|CHARACTER_SELECT_ROW_STEP|CharacterSelect_UpdateScrollRange/.test(lua)) {
    problems.push('the Lua already contains scroll code. Extract a fresh copy.');
  }
  if (/CharSelectScrollFrame/.test(xml)) {
    problems.push('the XML already contains CharSelectScrollFrame. Extract a fresh copy.');
  }

  for (const fam of ['CharSelectCharacterButton', 'CharSelectCharacterCustomize',
                     'CharSelectRaceChange', 'CharSelectFactionChange']) {
    const n = (xml.match(new RegExp(`<Button name="${fam}\\d+"`, 'g')) || []).length;
    if (n !== 10) problems.push(`expected 10 ${fam} buttons, found ${n}`);
  }

  for (const t of ['CharSelectCharacterButtonTemplate', 'CharSelectCharacterCustomizeTemplate',
                   'CharSelectRaceChangeTemplate', 'CharSelectFactionChangeTemplate']) {
    if (!xml.includes(`name="${t}"`)) problems.push(`missing template ${t}`);
  }

  if (problems.length) die('input is not a stock pair.\n' + problems.map(p => `    - ${p}`).join('\n'));
}

// -------------------------------------------------------------------- lua

function patchLua(src) {
  const eol = eolOf(src);
  let t = toLF(src);
  const changes = [];

  t = t.replace(/MAX_CHARACTERS_DISPLAYED\s*=\s*10\s*;/, `MAX_CHARACTERS_DISPLAYED = ${MAX};`);
  t = t.replace(/MAX_CHARACTERS_PER_REALM\s*=\s*10\s*;/, `MAX_CHARACTERS_PER_REALM = ${MAX};`);
  changes.push(`constants 10 -> ${MAX}`);

  t = t.replace(
    new RegExp(`(MAX_CHARACTERS_PER_REALM = ${MAX};\\n)`),
    `$1\nCHARACTER_SELECT_VISIBLE_ROWS = ${VISIBLE};\nCHARACTER_SELECT_ROW_STEP = ${ROW_STEP};\n`
  );
  changes.push(`added CHARACTER_SELECT_VISIBLE_ROWS = ${VISIBLE}, CHARACTER_SELECT_ROW_STEP = ${ROW_STEP}`);

  // UpdateCharacterSelection: also require the button be shown, since with a
  // scroll frame a button can exist while representing no character.
  const oldSel = t.match(/function UpdateCharacterSelection\(self\)[\s\S]*?\nend\n/);
  if (!oldSel) die('could not locate UpdateCharacterSelection in the Lua');
  t = t.replace(oldSel[0],
`function UpdateCharacterSelection(self)
	local selectedCharacterIndex = self.selectedIndex;

	for displayIndex = 1, MAX_CHARACTERS_DISPLAYED do
		local button = _G["CharSelectCharacterButton"..displayIndex];

		button:UnlockHighlight();

		if ( button:IsShown() and displayIndex == selectedCharacterIndex ) then
			button:LockHighlight();
		end
	end
end

function CharacterSelect_UpdateScrollRange()
	local numChars = GetNumCharacters();
	local extraRows = math.max(numChars - CHARACTER_SELECT_VISIBLE_ROWS, 0);
	local maxScroll = extraRows * CHARACTER_SELECT_ROW_STEP;
	CharSelectScrollFrame.maxScroll = maxScroll;
	local frameHeight = CharSelectScrollFrame:GetHeight();

	CharSelectScrollChild:SetHeight(frameHeight + maxScroll);

	local currentScroll = CharSelectScrollFrame:GetVerticalScroll();
	if ( maxScroll == 0 ) then
		CharSelectScrollFrame:SetVerticalScroll(0);
	elseif ( currentScroll > maxScroll ) then
		CharSelectScrollFrame:SetVerticalScroll(maxScroll);
	end
end
`);
  changes.push('rewrote UpdateCharacterSelection, added CharacterSelect_UpdateScrollRange');

  const listAnchor = 'function UpdateCharacterList()\n\tlocal numChars = GetNumCharacters();\n';
  if (!t.includes(listAnchor)) die('could not locate the head of UpdateCharacterList');
  t = t.replace(listAnchor, listAnchor + '\tCharacterSelect_UpdateScrollRange();\n');
  changes.push('UpdateCharacterList now refreshes the scroll range');

  t = t.replace(/\s*$/, '\n') +
`
function CharSelectScroll_OnMouseWheel(self, delta)
	local current = self:GetVerticalScroll();
	local maxScroll = self.maxScroll or 0;
	local target = current - (delta * CHARACTER_SELECT_ROW_STEP);

	target = math.max(target, 0);
	target = math.min(target, maxScroll);

	self:SetVerticalScroll(target);
end
`;
  changes.push('appended CharSelectScroll_OnMouseWheel');

  return { text: withEol(t, eol), changes };
}

// -------------------------------------------------------------------- xml

function buttonXml(fam, template, i, depth) {
  const p = ind(depth);
  if (fam === 'CharSelectCharacterButton') {
    return [
      `${p}<Button name="${fam}${i}" inherits="${template}" id="${i}">`,
      `${p}\t<Anchors>`,
      `${p}\t\t<Anchor point="TOP" relativeTo="${fam}${i - 1}" relativePoint="BOTTOM">`,
      `${p}\t\t\t<Offset>`,
      `${p}\t\t\t\t<AbsDimension x="0" y="13"/>`,
      `${p}\t\t\t</Offset>`,
      `${p}\t\t</Anchor>`,
      `${p}\t</Anchors>`,
      `${p}</Button>`
    ].join('\n');
  }
  return [
    `${p}<Button name="${fam}${i}" inherits="${template}" id="${i}">`,
    `${p}\t<Anchors>`,
    `${p}\t\t<Anchor point="TOPRIGHT" relativeTo="CharSelectCharacterButton${i}" relativePoint="TOPLEFT">`,
    `${p}\t\t\t<Offset x="-15" y="6"/>`,
    `${p}\t\t</Anchor>`,
    `${p}\t</Anchors>`,
    `${p}</Button>`
  ].join('\n');
}

function patchXml(src) {
  const eol = eolOf(src);
  let t = toLF(src);
  const changes = [];

  const FAMS = [
    ['CharSelectCharacterButton', 'CharSelectCharacterButtonTemplate'],
    ['CharSelectCharacterCustomize', 'CharSelectCharacterCustomizeTemplate'],
    ['CharSelectRaceChange', 'CharSelectRaceChangeTemplate'],
    ['CharSelectFactionChange', 'CharSelectFactionChangeTemplate']
  ];

  // 1. Lift the Create Character button out of the character frame, so it does
  //    not scroll away with the list.
  const create = findElement(t, 'Button', 'CharSelectCreateCharacterButton');
  if (!create) die('could not locate CharSelectCreateCharacterButton');
  t = t.slice(0, create.start).replace(/[ \t]*$/, '') + t.slice(create.end).replace(/^\n/, '');
  changes.push('removed CharSelectCreateCharacterButton from the character frame');

  const charFrame = findElement(t, 'Frame', 'CharacterSelectCharacterFrame');
  if (!charFrame) die('could not locate CharacterSelectCharacterFrame');

  const createNew = [
    `${ind(5)}<Button name="CharSelectCreateCharacterButton" inherits="GlueButtonSmallTemplate" hidden="true" text="CREATE_NEW_CHARACTER">`,
    `${ind(6)}<Size>`,
    `${ind(7)}<AbsDimension x="235" y="40"/>`,
    `${ind(6)}</Size>`,
    `${ind(6)}<Anchors>`,
    `${ind(7)}<Anchor point="BOTTOMLEFT" relativeTo="CharacterSelectDeleteButton" relativePoint="TOPLEFT">`,
    `${ind(8)}<Offset>`,
    `${ind(9)}<AbsDimension x="60" y="10"/>`,
    `${ind(8)}</Offset>`,
    `${ind(7)}</Anchor>`,
    `${ind(6)}</Anchors>`,
    `${ind(6)}<Scripts>`,
    `${ind(7)}<OnLoad>`,
    `${ind(8)}self:SetWidth(self:GetTextWidth() + 50);`,
    `${ind(7)}</OnLoad>`,
    `${ind(7)}<OnClick>`,
    `${ind(8)}CharacterSelect_SelectCharacter(self:GetID());`,
    `${ind(7)}</OnClick>`,
    `${ind(7)}<OnUpdate>`,
    `${ind(8)}CharacterSelect_DeathKnightSwap(self);`,
    `${ind(7)}</OnUpdate>`,
    `${ind(6)}</Scripts>`,
    `${ind(5)}</Button>`,
    ''
  ].join('\n');

  t = t.slice(0, charFrame.start) + createNew + ind(5) + t.slice(charFrame.start).replace(/^[ \t]*/, '');
  changes.push('re-added it above the character frame, anchored to the Delete button');

  // 2. Collect every existing button, drop them from where they are, and
  //    rebuild the set inside a scroll child.
  const collected = [];
  for (const [fam, tpl] of FAMS) {
    for (let i = 1; i <= 10; i++) {
      const el = findElement(t, 'Button', `${fam}${i}`);
      if (!el) die(`could not locate ${fam}${i}`);
      collected.push({ fam, tpl, i, text: el.text });
    }
  }

  let firstStart = Infinity, lastEnd = -1;
  for (const [fam] of FAMS) {
    for (let i = 1; i <= 10; i++) {
      const el = findElement(t, 'Button', `${fam}${i}`);
      firstStart = Math.min(firstStart, el.start);
      lastEnd = Math.max(lastEnd, el.end);
    }
  }

  // 3. Button 1 loses its -65 vertical offset; the scroll frame carries it now.
  const body = [];
  for (const [fam, tpl] of FAMS) {
    for (let i = 1; i <= MAX; i++) {
      if (i === 1 && fam === 'CharSelectCharacterButton') {
        body.push([
          `${ind(9)}<Button name="${fam}1" inherits="${tpl}" id="1">`,
          `${ind(10)}<Anchors>`,
          `${ind(11)}<Anchor point="TOPLEFT">`,
          `${ind(12)}<Offset>`,
          `${ind(13)}<AbsDimension x="22" y="0"/>`,
          `${ind(12)}</Offset>`,
          `${ind(11)}</Anchor>`,
          `${ind(10)}</Anchors>`,
          `${ind(9)}</Button>`
        ].join('\n'));
        continue;
      }
      if (i <= 10) {
        const kept = collected.find(c => c.fam === fam && c.i === i).text;
        body.push(kept.split('\n').map((l, k) => (k === 0 ? ind(9) + l.trim() : ind(9) + l.replace(/^\t{7}/, ''))).join('\n'));
      } else {
        body.push(buttonXml(fam, tpl, i, 9));
      }
    }
  }
  changes.push(`each button family extended 10 -> ${MAX}`);
  changes.push('CharSelectCharacterButton1 anchor 24,-65 -> 22,0');

  const scroll = [
    `${ind(7)}<ScrollFrame name="CharSelectScrollFrame">`,
    `${ind(8)}<Size>`,
    `${ind(9)}<AbsDimension x="256" y="570"/>`,
    `${ind(8)}</Size>`,
    `${ind(8)}<Anchors>`,
    `${ind(9)}<Anchor point="TOP" relativeTo="CharSelectChangeRealmButton" relativePoint="BOTTOM">`,
    `${ind(10)}<Offset>`,
    `${ind(11)}<AbsDimension x="0" y="-5"/>`,
    `${ind(10)}</Offset>`,
    `${ind(9)}</Anchor>`,
    `${ind(8)}</Anchors>`,
    `${ind(8)}<Scripts>`,
    `${ind(9)}<OnMouseWheel>`,
    `${ind(10)}CharSelectScroll_OnMouseWheel(self, delta);`,
    `${ind(9)}</OnMouseWheel>`,
    `${ind(8)}</Scripts>`,
    `${ind(8)}<ScrollChild>`,
    `${ind(9)}<Frame name="CharSelectScrollChild">`,
    `${ind(10)}<Size>`,
    `${ind(11)}<AbsDimension x="256" y="${(MAX + 1) * 77}"/>`,
    `${ind(10)}</Size>`,
    `${ind(10)}<Frames>`,
    body.join('\n'),
    `${ind(10)}</Frames>`,
    `${ind(9)}</Frame>`,
    `${ind(8)}</ScrollChild>`,
    `${ind(7)}</ScrollFrame>`
  ].join('\n');
  changes.push('wrapped the button set in CharSelectScrollFrame / CharSelectScrollChild');

  t = t.slice(0, firstStart) + scroll.replace(/^\t{7}/, '') + t.slice(lastEnd);

  return { text: withEol(t, eol), changes };
}

// -------------------------------------------------------------------- main

console.log('');
console.log(`  source : ${SRC}`);
console.log(`  target : ${MAX} characters, ${VISIBLE} visible rows, ${ROW_STEP}px per row`);
console.log(`  mode   : ${APPLY ? 'APPLY' : 'DRY RUN (nothing written)'}`);
console.log('');

const luaSrc = read('CharacterSelect.lua');
const xmlSrc = read('CharacterSelect.xml');
assertStock(luaSrc, xmlSrc);
console.log('  stock pair verified: 10/10 constants, 4 templates, 10 buttons per family, no scroll frame');
console.log('');

const lua = patchLua(luaSrc);
const xml = patchXml(xmlSrc);

console.log('  CharacterSelect.lua');
for (const c of lua.changes) console.log(`    - ${c}`);
console.log('');
console.log('  CharacterSelect.xml');
for (const c of xml.changes) console.log(`    - ${c}`);
console.log('');

for (const [fam] of [['CharSelectCharacterButton'], ['CharSelectCharacterCustomize'],
                     ['CharSelectRaceChange'], ['CharSelectFactionChange']]) {
  const n = (xml.text.match(new RegExp(`<Button name="${fam}\\d+"`, 'g')) || []).length;
  if (n !== MAX) die(`post-check failed: ${fam} has ${n} buttons, expected ${MAX}`);
}
console.log(`  post-check: ${MAX} buttons in each of the 4 families`);

if (!APPLY) {
  console.log('');
  console.log('  Re-run with --apply to write.');
  console.log('');
  process.exit(0);
}

fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'CharacterSelect.lua'), lua.text, 'utf8');
fs.writeFileSync(path.join(OUT, 'CharacterSelect.xml'), xml.text, 'utf8');

console.log('');
console.log(`  wrote ${path.join(OUT, 'CharacterSelect.lua')}`);
console.log(`  wrote ${path.join(OUT, 'CharacterSelect.xml')}`);
console.log('');
console.log('  Next: pack both into an MPQ at internal path  Interface\\GlueXML\\');
console.log('  and place it in Data\\<locale>\\ as patch-<locale>-4.MPQ or higher.');
console.log('');
