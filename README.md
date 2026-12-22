# 50-slot quest log and 15 characters per realm for WoW 3.3.5a

[![DOI](https://zenodo.org/badge/DOI/10.5281/zenodo.22064864.svg)](https://doi.org/10.5281/zenodo.22064864)

Raises the World of Warcraft 3.3.5a (build 12340) quest log from **25 to 50
slots**, and characters per realm from **10 to 15** with a scrollable character
select screen.

Both require patching the client binary. Neither is a configuration change: the
25-quest limit is structural, and raising the server constant alone produces
quests that are stored and never displayed. That failure has been reported
publicly since at least 2012 and, as far as I can find, has not previously been
solved and published for this client.

> **Scope of that claim.** First public 3.3.5a (Wrath, build 12340)
> implementation of a 25 → 50 quest log, published August 2026. A 1.12.1 vanilla
> quest log expansion shipped separately on 2026-08-14. Different client,
> different binary, smaller jump. If you know of earlier 3.3.5a prior art, please
> open an issue and it will be credited here.

**Nothing in this repository is a game file.** No `Wow.exe`, no MPQ, no DBC, no
extracted interface files. Every tool here operates on your own copy. See
[LICENSING.md](LICENSING.md).

---

## What actually changes

| | Stock | Here |
|---|---|---|
| Quest log slots | 25 | 50 |
| Characters per realm | 10 | 15 |
| Quest log headers | zone headers | suppressed, replaced by per-quest zone labels |
| Character select | 10 fixed rows | scrollable list |

The quest log change works by relocating quest slots 25-49 into the unused tail
of the skill table (update fields 876-1000), not by extending the player field
block. Extending it crashes, for a reason worth reading:
[docs/how-it-works.md](docs/how-it-works.md).

What changed in each release, and how to upgrade: [CHANGELOG.md](CHANGELOG.md).

---

## Requirements

- WoW 3.3.5a client, **build 12340** (stock size 7,704,216 bytes)
- An AzerothCore-derived server you can build from source
- Node.js, for the installer and generators
- Git, for applying the server patches
- An MPQ editor, for the character select UI only

The server patches are generated against **ElunaAC** at commit
`fbb88b30dc04883cee96203728ffd0b24e2bbdc9`. They may or may not apply to
upstream AzerothCore or other forks. `git apply --check` will tell you before
anything is written.

---

## Install

```
node installer.js check <wow-dir> <server-src>
node installer.js all   <wow-dir> <server-src>
```

Run with no arguments for a menu. `--quests` or `--chars` selects one feature;
with neither, you get both.

Full walkthrough: [docs/installing.md](docs/installing.md).
Verifying any of this yourself: [docs/verifying.md](docs/verifying.md).

The installer **does not build your server**. It prints the command and stops. A
tool that owns your build gets blamed for everything your build does.

### The character select UI needs one extra step

`Interface\GlueXML\CharacterSelect.lua` and `.xml` are Blizzard's, so they are
not distributed here. Extract your own from `patch-<locale>-3.MPQ`, then:

```
node installer.js gluexml <your-extracted-dir> --max 15
```

Pack the output into an MPQ at internal path `Interface\GlueXML\` exactly, and
drop it in `Data\<locale>\` as `patch-<locale>-4.MPQ` or higher.

---

## Why this is one tool

The client and server must agree, and disagreeing is not a graceful failure:

| Client | Server | Result |
|---|---|---|
| 50 quests | stock | **Quest log fills with garbage.** The client reads fields 876-1000 as quests; a stock server keeps skill data there. |
| stock | 50 quests | Quests past 25 stored, never displayed. |
| 50 quests | 50 quests, no addon | 50 quests with no zone labels at all. |

`installer.js check` reads all three and reports whether they agree. Every other
command runs it first.

**The `QuestLogZones` addon is not optional.** Freeing display slots works by
suppressing quest log header rows, and headers were the only thing carrying zone
identity. The addon puts the zone name back on every quest row. Without it the
client patch makes your quest log worse, not better.

---

## Repository layout

```
installer.js              the one tool
CHANGELOG.md              what each release fixed, and how to upgrade
patches/
  quest-log-50.patch      server, 5 files, 7 hunks       GPL-2.0-or-later
  chars-15.patch          server, 1 file, 1 hunk         GPL-2.0-or-later
  client-patch.json       186 byte-runs + a 2 KB code cave (8 KB in memory)
addon/QuestLogZones/      per-quest zone labels
tools/
  gen_questsort.js        quest_template.sql -> QuestSortData.lua
  gen_zonenames.js        AreaTable.dbc      -> QuestZoneNames.lua
  gen_gluexml.js          stock GlueXML      -> scrollable N-character UI
  split_patches.js        regenerates the server patches from a working tree
docs/
  how-it-works.md         the reverse engineering
  installing.md
  verifying.md
```

`patches/` is GPL-2.0-or-later, inherited from the AzerothCore files it
modifies, not chosen. Everything else is AGPL-3.0. See
[LICENSING.md](LICENSING.md).

Regenerate the patches from a working tree with `tools/split_patches.js`, and
generate the diff with `git diff --output=`, never a shell redirect.
PowerShell's `>` rewrites LF as CRLF and re-encodes non-ASCII through the
console codepage, which makes every hunk fail to apply.

### What each server patch touches

**quest-log-50.patch**

| File | Change |
|---|---|
| `QuestDef.h` | `MAX_QUEST_LOG_SIZE` 25 → 50 |
| `Player.h` | `PLAYER_MAX_SKILLS` 127 → 70; `GetQuestFieldBase()` routes slots 25+ to field 876; `SwapQuestSlot()` |
| `PlayerQuest.cpp` | swap-into-slot-0 on accept and on reward |
| `QuestHandler.cpp` | swap before abandon, so the client observes a value change |
| `QueryHandler.cpp` | clamp the POI query count |

**chars-15.patch**

| File | Change |
|---|---|
| `WorldConfig.cpp` | `CharactersPerRealm` default and validator, 10 → 15 |

Also set `CharactersPerRealm = 15` in `worldserver.conf`.

---

## Known limits

**50 is a hard ceiling.** Enforced in three independent places: the server
constant, a bail in the code cave, and the client's 50-entry display array.
Raising the server constant alone gets you quests the client discards. Raising
the cave bound too gets you a 51st row written into the row counter, because the
emit path has no bounds check. Do not raise it.

**`PLAYER_MAX_SKILLS` drops from 127 to 70.** Characters with more than 70 skill
lines would be truncated. Measured maximum on a populated server was 41. Check
yours before applying:

```sql
SELECT guid, COUNT(*) FROM character_skills GROUP BY guid ORDER BY 2 DESC LIMIT 1;
```

**Every client offset came from one binary.** MD5
`45892BDEDD0AD70AED4CCD22D9FB5984`. The patcher verifies all 186 sites against
expected bytes and refuses rather than guessing, so a different build fails
safely. Portability to independently-sourced 12340 clients has not yet been
confirmed; reports welcome.

**Reverting a live server is not clean.** Characters holding quests in slots
25-49 have that data in `character_queststatus`, and a 25-slot server will not
load it. Back up first.

**Not accepted upstream, by design.** AzerothCore's guidelines forbid custom
changes to core sources, this requires a patched client, and the
`PLAYER_MAX_SKILLS` change would affect every server running their core. It also
cannot be an AzerothCore module, since it edits inline accessors in `Player.h`.
This repository is the canonical home.

---

## Raising the limits further

The character limit looks tractable. The scroll math derives from
`GetNumCharacters()` with no fixed ceiling, `gen_gluexml.js` takes `--max`, and
`SMSG_CHAR_ENUM` carries a `uint8` count, so the wire format allows 255. The
unknown is the capacity of the client-side character list structure, which nobody
has measured. If you measure it, please open an issue.

The quest log ceiling is genuinely 50 without relocating the display array
itself, which is 156 references, 103 of them compiler-folded. See
[docs/how-it-works.md](docs/how-it-works.md) section 7.

---

## Licence

`patches/` is GPL-2.0-or-later, inherited from the files it modifies.
Everything else is AGPL-3.0. [LICENSING.md](LICENSING.md) explains why.
