# Licensing

This project is under two licences, because two different things are in it.

## The short version

| Path | Licence | Why |
|---|---|---|
| `patches/*.patch` | **GPL-2.0-or-later** | Inherited. These are diffs against AzerothCore source files that carry GPL-2.0-or-later headers. |
| everything else | **AGPL-3.0** | Chosen. Original work: the installer, the generators, the addon, the documentation. |

## Why `patches/` is not a choice

`patches/quest-log-50.patch` and `patches/chars-15.patch` are unified diffs. A
diff contains the surrounding source: every context line and every removed line
is verbatim text from the file being patched. Those files are AzerothCore's, and
each of the six touched by this project opens with:

```
 * This file is part of the AzerothCore Project. See AUTHORS file for Copyright information
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation; either version 2 of the License, or
```

That is GPL-2.0-**or-later**, not AGPL. AzerothCore as a project is AGPL-3.0, but
its maintainers are explicit that individual files keep their original licence,
and these particular files descend from MaNGOS and TrinityCore rather than being
new AzerothCore code.

So the patches carry the licence of the files they contain. Publishing them under
anything more permissive would not be ours to do.

The "or later" clause would permit distributing them as GPL-3.0 or AGPL-3.0
instead. We have not, deliberately: staying at GPL-2.0-or-later keeps every
downstream door open, including contributing something back into a GPL-2.0
context.

## Why everything else is AGPL-3.0

The installer, the generators, the addon Lua and the documentation contain no
AzerothCore code and no Blizzard content. They could have been licensed any way
at all. AGPL-3.0 was chosen for consistency with the ecosystem this work lives
in, and because its network clause means a server operator using this work owes
source to their players rather than only to people they hand binaries to.

## What is deliberately not here

**No game binaries or client data.** No `Wow.exe`, no MPQ, no DBC, no extracted
`Interface\GlueXML` files. Not as a licensing position but as a hard rule: those
are Blizzard's, and this project has no right to redistribute them in any form,
modified or not.

This is why `tools/gen_gluexml.js` exists instead of a pair of shipped XML files.
It edits your own extracted copy. Same for `tools/gen_questsort.js`, which reads
your own core's `quest_template.sql`, and `patches/client-patch.json`, which
records byte offsets and expected values rather than any part of the binary.

**No Ghidra project files.** A Ghidra database contains the disassembled and
decompiled contents of the binary it analysed. `docs/how-it-works.md` publishes
findings, addresses and short excerpts of the specific instructions changed,
which is normal practice for reverse engineering writeups. A full decompiled
dump would be redistributing the binary in another representation.

## Tools used

Ghidra (Apache-2.0, and a US federal government work) and x32dbg (GPLv3) were
used for analysis. Neither licence restricts what you may analyse, and neither
imposes any obligation unless you redistribute the tool itself. They are named
here because naming your tools is what makes findings reproducible.

## Attribution

If you use this, a link back is appreciated but not required by either licence
beyond what those licences already say. What both licences do require is that
you keep the licence and copyright notices intact, and that derivative works stay
open under the same terms.
