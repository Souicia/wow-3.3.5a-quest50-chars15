# How the 50-slot quest log works

This is the technical record: what the limit actually is, why the obvious
approach fails, and how the working one was found. Written for someone who
wants to verify it, port it, or do something similar elsewhere.

Target: World of Warcraft 3.3.5a, build 12340. Server side is AzerothCore-derived.

---

## 1. Why 25 is not a configuration value

Quest slots live in the player's update field block. Each slot occupies exactly
five consecutive fields:

| Offset | Meaning |
|---|---|
| +0 | quest ID |
| +1 | state |
| +2, +3 | objective counters (one 64-bit value written as two 32-bit fields) |
| +4 | timer |

`PLAYER_QUEST_LOG_1_1` is field 158. Twenty-five slots at five fields each
occupy 158 through 282.

To add twenty-five more slots you need **125 free fields inside the player
block**. Not memory, not a bigger struct: fields, inside a block whose size both
sides already agree on.

There is no empty labelled region waiting for you. That is the whole problem.
Raising `MAX_QUEST_LOG_SIZE` on the server makes it store quests it has nowhere
to put, and the client never sees them. This is exactly the symptom reported on
the TrinityCore forums in 2012 and never resolved: quests past the 25th are
valid server-side and simply do not appear.

---

## 2. Why appending fails, and why nobody explains it

The obvious move is to extend the block: raise `PLAYER_END` and put the new
slots on the end. This is the first thing anyone tries. It crashes.

The reason is the update mask. When the server sends a values update it writes a
bitmask covering every field, in 32-bit blocks:

```
blocks = ceil(field_count / 32)
```

Stock, `PLAYER_END` is `UNIT_END + 0x049A` = 148 + 1178 = **1326**.

```
ceil(1326 / 32) = 42
```

The client's handler at `FUN_004d3f10` caps at **42 blocks**. Stock sits exactly
on that ceiling with nothing to spare. `FUN_004d53c0` compounds it with a
fixed-size bitmask stack buffer.

Append 125 fields and you get 1451, which needs

```
ceil(1451 / 32) = 46
```

Four blocks past a hard limit. Not a tunable, not a constant you can bump: a
fixed-size buffer and a comparison compiled into the client.

**This is the wall.** It is invisible from the source, invisible from the
symptoms, and only shows up once you have found and read that function. Every
"just raise the limit" attempt dies here without ever learning why.

The consequence shapes everything else: **the field count cannot grow.** The new
slots must go inside the existing 1326.

---

## 3. Where 125 free fields came from

The skill table is declared far larger than anything uses.

```
PLAYER_SKILL_INFO_1_1 = UNIT_END + 0x01E8 = 636
Size: 384 fields = 128 slots x 3 fields each
```

Fields 636 through 1019 are reserved for 128 skill slots. `PLAYER_MAX_SKILLS` is
127 stock.

Real characters do not come close. Measured across every row of
`character_skills` on a populated server, the maximum was **41**. A fully kitted
level 80, two maxed professions, all secondaries, every weapon and armour
proficiency, riding, languages, class lines, lands in the low forties.

So roughly 85 skill slots, 255 fields, are declared and never touched.

Lower `PLAYER_MAX_SKILLS` and the tail is free:

```
PLAYER_MAX_SKILLS = 70   ->  skills occupy 636 .. 845
                             (slot 69 ends at 636 + 69*3 + 2)
quest slots 25..49       ->  fields 876 .. 1000
                             (876 + 24*5 + 4)
```

Thirty fields of dead space between them, ten skill slots of margin.
`PLAYER_END` never moves. Block count stays 42. The client's cap is never
approached.

Why 876 rather than 846: skill slot 80 begins exactly at 876
(`636 + 80*3`), a convenient round boundary that leaves clear separation.

### The constraint this creates

`PLAYER_MAX_SKILLS` and the relocated quest base are now coupled. Raise the
first or lower the second and they collide, and skill writes land in quest data.
There is no runtime guard on this. It is enforced by arithmetic and nothing else,
which is why the number is documented rather than merely set.

---

## 4. Making the client read the relocated fields

The client computes a quest slot's address inline. Stock it reads from a quest
cache at `player + 0x1008`. The relocated slots are not there; they are in the
raw update field array.

The routing needs a branch:

```
slot <= 24   ->  quest cache at player + 0x1008   (unchanged)
slot 25..49  ->  raw update fields, base 876
slot >= 50   ->  bail
```

That does not fit in the bytes of the original instruction. So the patch adds a
PE section and puts a thunk in it:

| Property | Value |
|---|---|
| Name | `.cave` |
| Virtual address | `0xDFD000` |
| VirtualSize | `0x2000` (`0x800` in v1.0.2, `0x118` before) |
| SizeOfRawData | `0x800` (was `0x200` before v1.0.2) |
| Raw offset | `0x759000` |
| Characteristics | `0xE0000020` |

Stock `Wow.exe` is 7,704,216 bytes. `0x759000` is the next `0x200` file-alignment
boundary; the 360-byte gap is PE padding. The section table gains an entry,
section count goes 6 to 7, and `SizeOfImage` grows to match. From v1.1.0 the
VirtualSize is larger than the raw data: the loader zero-fills `0xDFD800`-`0xDFEFFF`,
which holds the 50-record quest map table (section 4, "Quest map markers").

The thunk, confirmed against the actual disassembly at `.cave` (`FUN_00dfd000`,
raw file offset `0x759000`):

```asm
CMP  ECX, 0x18            ; slot <= 24 ?
JBE  low_path              ;   yes -> stock quest cache
CMP  ECX, 0x31            ; slot > 49 ?
JA   bail                  ;   yes -> null, no quest at this slot

; slots 25-49
PUSH ECX
SUB  ECX, 0x19            ; slot - 25
IMUL ECX, ECX, 0x14       ; * 20 bytes (5 fields)
ADD  ECX, 0xDB0           ; + 876*4
MOV  EDI, [EBP-0x34]
MOV  EDI, [EDI+0x8]       ; a pointer stored at object+8, not the raw field base
ADD  EDI, ECX
POP  ECX
JMP  continue

low_path:
MOV  ECX, [EBP-0x34]
MOV  EDI, [ECX+0x1008]    ; stock quest cache
ADD  EDI, EAX
JMP  continue

bail:
XOR  EDI, EDI
JMP  continue
```

Three points the earlier draft of this document got wrong or omitted, corrected
here because the actual disassembly settles them:

- **It is three separate labeled blocks, not a fallthrough.** The low-slot path
  (`low_path`) is its own block with its own jump back to the caller, not
  something the CPU falls into after the first `CMP`.
- **The destination is a pointer dereference, not a flat table access.** `EDI`
  ends up as `[[player+0x34]+8] + (slot-25)*20 + 876*4` — the relocated quest
  data is reached through a pointer read from the player object, the same
  pattern as the stock `player+0x1008` cache, not a bare offset into the raw
  update field array.
- **This routine is not called once per lookup.** The caller
  (`FUN_005e6a1c`, the display builder) tail-calls back into it once per quest
  slot as part of its own iteration, up to slot `0x32` (50). It is the per-slot
  step of the row-building loop, not a one-shot address calculator invoked
  from elsewhere.

A 200-byte scratch buffer sits at `0xDFD050`, written with quest IDs during
this same loop. Its purpose and confirmation are covered together with the
sync loop bound below, since both were established from the same POI
investigation.

The same function's sync loop has its own bound, separate from the row array
discussed above:

```
5E6B7E  MOV  EAX, [EBP-0x28]
5E6B81  MOV  ECX, [EBP-0x1C]
5E6B84  ADD  EAX, 0x14          ; +20 bytes = 5 fields
5E6B87  ADD  ECX, 1             ; +1 slot
5E6B8A  CMP  EAX, 0x230
        JB   loop
```

Comparing this loop before and after raising the slot count by one (25 → 26)
gives two data points, `0x21C` (540) and `0x230` (560), which is exactly +20 for
+1 slot. That makes the relationship linear and known:

```
bound = 20 x slots + 40
```

At 50 slots: `20 x 50 + 40 = 1040` (`0x410`).

The 200-byte scratch buffer at `0xDFD050` is written with quest IDs during this
same loop, and its purpose is confirmed by where it is read: both the POI write
and POI read sites (`CMSG_QUEST_POI_QUERY` handling) repoint into this same
buffer, and the `.cave` section's original declared size (`0x118` = 280 bytes)
matches a 40-byte header plus exactly 200 bytes of POI data. It is the fix for the
POI packet corruption described next, not a display-only artifact.

### The other readers of slot state (fixed in v1.0.2)

The thunk above covers the path that reads a slot's quest **ID**. Up to v1.0.1,
every other field of a slot (state, objective counts, timer) was still read with
the stock formula, inlined at each site:

```
[player + 0x1008] + (slot * 5 + 10) * 4      guarded by  slot <= 0x19
```

The pointer at `player + 0x1008` (the "quest cache" above) is the descriptor
array plus `0x250`, i.e. field 148 (set at `0x6D1D0B`). Two symptoms followed:

- Slot 25 passed the guard (`0x19` is an off-by-one, stock never reaches 25) and
  read fields 283-287, which are visible item data. The neck item's entry showed
  up as a kill count, and the shoulder item's entry was read as a quest timer
  that had long expired, so `GetQuestTimers` marked the quest failed. Confirmed
  byte-exact: the bogus count equalled the neck item ID.
- Slots 26-49 failed the guard, got a null pointer, and returned no objective
  text, so those quests had no objectives in the log or tracker.

v1.0.2 routes each of those sites through a small `.cave` thunk:
`slot <= 24` keeps the stock formula, `25..49` uses `(slot * 5 + 603) * 4` from
the same base (field 876 onward), anything else takes the site's own fail path.
Sites: `GetQuestLogLeaderBoard`, `GetQuestLogTitle`, `GetQuestLogTimeLeft`,
`IsCurrentQuestFailed`, `GetQuestIndexForTimer`, `GetQuestTimers`, the shared
helper at `0x5E0870`, and five internal helpers (`0x5E0EA0`, `0x5E10B0`,
`0x5E20A0`, `0x5E2370`, `0x5E2630`). Four loops that search the log for a quest ID
(`0x5E11D0`, `0x6D7DE0`, `0x6D8030`, `0x70F550`) only walked 25 slots; they now walk
50, adding `0x944` to the offset for slots 25 and up. Their end bound was set to
`0x420`, which allows a 51st pass. Three of the loops reject slot 50 and skip it;
the one at `0x70F550` turns it into a null pointer and crashed at `0x70F605`.
v1.1.0 sets that bound to `0x410` (`0x28 + 50 x 0x14`). `IsUnitOnQuest` gets its loop
bound raised the same way.

Left alone on purpose: the field-change watcher at `0x6DF370` and its registration
loops. It is registered only for the stock slot ID fields, and high slots reach
the client through the swap-into-slot-0 mechanism described in section 5.

### Quest map markers past slot 25 (v1.1.0)

Up to v1.0.2, quests in some slots never showed a marker on the world map. The
client keeps map POI and objective records in a fixed table of **25** records of
`0x30` bytes at `0xC23B00` (end `0xC23FB0`; the 260-byte buffer at `0xC23FB0` is a
separate `sprintf` target). Every loop over it stops at `0x4B0`, so only 25 quests
could ever hold marker data.

v1.1.0 moves the table to 50 records at `0xDFE000`, in the zero-filled part of
`.cave`, and rewrites everything that assumed 25:

- 97 instructions that reference the table directly, including compiler-folded
  field addresses (`0xC23B04`..`0xC23B2C`). A search of the whole binary finds no
  other references, and no data pointers into it.
- 11 record loops: `0x4B0` -> `0x960`.
- 4 record index checks (`0x5DFAC1`, `0x5E3AD3`, `0x5E384F`, `0x5E7412`) and 4
  counted loops (`0x5E6F45`, `0x5E70DE`, static init `0x9CB280`, shutdown
  `0x9D64D2`, whose end pointer becomes `0xDFE964`): 25 -> 50.
- `QuestMapUpdateAllQuests`' worker at `0x5E2EB0` kept per-record data in four
  25-entry stack arrays (`EBP-0x27C`, `-0x218`, `-0x1B4` with 8-byte entries,
  `-0xEC`). They move to static 50-entry buffers at `0xDFE980`, `0xDFEA50`,
  `0xDFEB20` and `0xDFECB0`. Each `[EBP+idx*s-disp32]` operand becomes
  `[idx*s+abs32]` (ModRM mod `10` -> `00`, SIB base stays `101`), which is the
  same length, so no code moves. One `memset` size was a 2-byte `PUSH 0x64`; it
  goes through a 15-byte stub at `0xDFD700`.

Everything that hands out or takes a record index was traced: the POI response
handler (`0x6CBCC0`, opcode `0x1E4`) and the Lua functions `QuestPOIUpdateIcons`,
`QuestPOIGetIconInfo`, `QuestPOIGetQuestIDByIndex`,
`QuestPOIGetQuestIDByVisibleIndex` and `GetQuestWorldMapAreaID` all reach patched
code. The only outside user (`0x590560`) keeps four record pointers and compares
quest IDs, so it is unaffected by the move.

### Large Address Aware (v1.1.0)

The output exe sets `IMAGE_FILE_LARGE_ADDRESS_AWARE` (file offset `0x126`,
`0x03` -> `0x23`), raising the client's address space from 2 GB to 4 GB on 64-bit
Windows. Without it the client ran out of address space and crashed after
browsing many spells. It was tested and ruled out as the cause of the locked
helmet described in section 7.

### An approach that looks right and is not

Patching the `IMUL` stride to make the existing instruction cover more slots
appears to work and **breaks minimap quest markers**. The stride is load-bearing
elsewhere. This is not negotiable and cost a full debugging cycle to establish.

---

## 5. The server-side desync

With storage and routing working, quests appeared but abandoning or turning in a
high-slot quest left stale data on screen.

Cause: the client only reacts to a watched field whose value actually
**changes**. Clearing a high slot writes zeros to fields the client is not
watching in the same way, so nothing updates.

`ForceValuesUpdateAtIndex` on the unchanged field does not help. This was tested
and it is not a fix.

What works is swapping the affected quest into slot 0 before clearing it. Slot 0
is watched, the swap is a real value change, and the client updates. See
`SwapQuestSlot` in the patch.

---

## 6. The display ceiling, and the one byte that removes it

Storage and routing done, the log still broke around 35 to 38 quests.

There is a fixed array at `0x00C237B0`: **50 entries of 16 bytes**, holding
display rows. Counters immediately after it:

| Address | Meaning |
|---|---|
| `0xC23AD0` | total rows |
| `0xC23AD4` | header count |

The critical detail:

```
rows = every zone header + every quest
```

Headers consume row slots. Ten zone headers means forty quests maximum. That is
the 35-to-38 ceiling.

The builder is `FUN_005e6a1c`. The reset function is `FUN_005e6940`, which
memsets the 800-byte array and reads only `0xC23AD4`. `DAT_00c23618` is a
separate header list, memset to 100 bytes, so headers had their own 25-entry cap.

### The fix

At VA `0x005E6B42` (file offset `0x1E5F42`), inside the builder, sits

```
75 3A     JNZ LAB_005e6b7e
```

taken when a quest's `QuestSortID` is already present in the header list.
Falling through means "new sort ID", and the block at `0x5E6B40`-`0x5E6B7E`
appends a header row and increments `0xC23AD4`.

Change `75` to `EB`. The jump becomes unconditional, the emit block is never
entered, no header row is ever written.

```
rows = quests
```

Verified in memory: 31 quests produced `0xC23AD0` = 31 and `0xC23AD4` = 0, with
no entry carrying a header flag. The same 31 quests produced 39 rows before the
patch.

### Why deleting headers was acceptable

Headers carried zone identity and nothing else. The `QuestLogZones` addon prints
the real zone on every quest row, so headers became redundant.

**The addon is what made the binary patch viable.** Without it, suppressing
headers destroys information and leaves a flat unlabelled list. It ships as part
of the package for that reason, not as a convenience.

---

## 7. Dead ends, with the evidence that closed them

Recorded because negative results close off search space, and every one of these
looks promising until measured.

| Approach | Why it died |
|---|---|
| Extend `PLAYER_END`, append slots | 46 mask blocks against a 42-block cap. Crashes. |
| Collapsing headers to free row slots | **Collapse does not free slots.** Before/after memory dumps across a collapse: counters identical at 41 rows / 10 headers, only entry ordering changed. Every plan built on this was invalid at the premise. |
| Growing the row array in place | The space after the counters is not padding. It holds the per-quest objective cache: repeating ~48-byte records, each a quest ID followed by counters and a heap pointer. No gap to grow into. |
| Inserting space between globals | Absolute addresses are compiled into instructions. Shifting means rewriting every reference to everything after the insert point. |
| `QuestSortID = 0` to suppress headers | Produces an **unnamed** header, not no header. Count stayed at 8 and the client rendered "Missing header! (quest designers)". |
| Patching the `IMUL` stride | Breaks minimap quest markers. |
| Relocating the row array wholesale | 156 references, 103 compiler-folded. Technically the only route to 50 quests *with* headers. Header suppression made it unnecessary. |
| Raising `DAT_00ac3d04[4]` to match the stride | An earlier build raised it and crashed. |
| Keeping the player field count at 1331 | Up to v1.0.2 the client's player field count (and the field-callback table stride) was `0x533`, left over from the appending attempt. It was not harmless: the active player's descriptor is stored inline at `object+0x1958`, and stock `0x14B8` bytes end exactly where another array starts (`object+0x2E10`). At `0x14CC` it ran 20 bytes into that array, and head-slot items locked (greyed, unclickable) after swaps. v1.1.0 restores `0x52E` at all six sites, which fixed it in game. Nothing uses fields 1326-1330: relocated slots end at field 1000 and the server sends 1326. |

`0xC23AD8` and `0xC23ADC` hold live selection state, not padding.

---

## 8. Method

**Ghidra** for static analysis, **x32dbg** for memory inspection and empirical
verification.

Two things that cost real time:

**Load Ghidra from the running binary.** A project built from a pre-patch copy
showed `0x52e` where the live binary held `0x533`. That discrepancy cost a
session.

**Measure memory, never infer it.** Every wrong conclusion in this project came
from reasoning about layout; every correct one came from a dump. The collapse
question in particular looked settled by argument and was settled the other way
by two memory dumps.

Useful constants:

| Thing | Value |
|---|---|
| VA to file offset (within the original file) | subtract `0x400C00` |
| VA to file offset (inside the `.cave` section) | subtract `0x6A4000` (VA `0xDFD000` → raw `0x759000`) |
| `OBJECT_END` | 6 |
| `UNIT_END` | 148 (`0x0094`) |
| `PLAYER_END` | 1326 (`UNIT_END + 0x049A`) |
| `PLAYER_SKILL_INFO_1_1` | 636 (`UNIT_END + 0x01E8`), size 384 |
| `PLAYER_QUEST_LOG_1_1` | 158 |
| Quest slot stride | 5 fields |
| Relocated quest base | 876 |
| Stock `Wow.exe` size | 7,704,216 bytes |

Reference counts, by scan: `0xC23AD0` → 67, `0xC23AD4` → 10, `0xC237B0` → 55
(exact base only; the rest are compiler-folded element addresses).

### A note on the addon data specifically

`QuestSortData.lua` is generated by `tools/gen_questsort.js` from the **pristine
base** `quest_template.sql`, never from a live database dump. `QuestSortID` does
double duty: live in the database it groups quests under log headers, and
merging sort IDs there is legitimate. This addon repurposes the same column to
recover each quest's *original* zone for display. Generate from a database that
has had sort IDs merged and the merge is baked into the display permanently,
with no way to tell which quests lost their real zone. The base SQL is never
merged, so it stays the source of truth. This is not hypothetical: an early
version of this project generated from a merged live database and silently lost
the zone identity of 160 quests until it was traced back to this cause.

---

## 9. Known limits

**50 is a hard ceiling, enforced in three places.** The server constant, the
cave's `CMP ECX, 0x31` bail, and the display array's 50 entries. Since v1.1.0 the
quest map table at `0xDFE000` also holds exactly 50 records. Raising the
server constant alone gets you quests the client discards. Raising the cave bound
too gets you a 51st row written into the counter at `0xC23AD0`, because the
quest-emit path in `FUN_005e6a1c` has no bounds check. **Do not raise it.**

**`PLAYER_MAX_SKILLS` is 70 and characters with more than 70 skill lines will be
truncated.** Measured maximum on a real populated server was 41. If your server
grants unusual numbers of skills, check before applying.

**Every client offset here was derived from one 3.3.5a build 12340 binary**
(MD5 `45892BDEDD0AD70AED4CCD22D9FB5984`, 7,704,216 bytes). The patcher verifies
every site against expected bytes and refuses rather than guessing, so a
different build fails safely rather than corrupting. If yours refuses, it is not
this build.

**Reverting the server after use is not clean.** Characters holding quests in
slots 25-49 have that data in `character_queststatus`. A 25-slot server will not
load it.
