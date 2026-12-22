# Installing

Three parts have to agree: the client binary, the server source, and the addon.
The installer checks that they do.

    node installer.js check <wow-dir> <server-src>

Read-only. Run it first and run it again after.

## Everything at once

    node installer.js all <wow-dir> <server-src>

Or run with no arguments for a menu. Add `--quests` or `--chars` for one feature
only; with neither, both are selected.

## What each step does

**Client.** Reads your `Wow.exe` and writes a new file beside it
(`Wow_Quest50.exe`, `Wow_Chars15.exe`, or `Wow_Chars15_Quest50.exe`). Your
original is never modified. Launch the new file.

**Server.** Applies `patches/*.patch` with `git apply`. It does not build.
Rebuild yourself:

    cmake --build <build-dir> --config RelWithDebInfo --target worldserver --clean-first -j12

Shut the server down cleanly first. Hash the binary before and after deploying,
and confirm the running process postdates the deploy. Stale binaries silently
reusing object files have caused more lost time on this project than any bug.

**Addon.** Copies `QuestLogZones` into `Interface\AddOns`.

## Upgrading

Only the client changes between v1.0.x and v1.1.0. The server patches and the
addon are identical, so a server already patched and rebuilt for v1.0.x needs
nothing.

Run the client step again. It always reads your stock `Wow.exe`, never a
previously patched one:

    node installer.js client <wow-dir>

It should report `186 site(s): 186 ready`. If an output file from an earlier
version already exists, it is renamed to a timestamped `.bak` and the new one is
written in its place. Launch the new file. What changed in each version is in
[CHANGELOG.md](../CHANGELOG.md).

## Why the addon is not optional

The client patch works by suppressing quest log header rows, which is what frees
the display slots. Headers were the only thing carrying zone names. Without the
addon you get up to 50 quests in a flat list with no zone labels at all, which
is worse than stock.

## Mismatches the checker catches

| Client | Server | Result |
|---|---|---|
| 50 quests | stock | **Garbage in the quest log.** The client reads fields 876-1000 as quests; a stock server keeps skill data there. |
| stock | 50 quests | Quests past 25 stored and never displayed. |
| 15 chars | stock | Harmless. 15 slots, 10 usable. |
| stock | 15 chars | Harmless. List stops at 10. |

## Reverting

**Client:** launch your original `Wow.exe`. Nothing to undo.

**Addon:** delete the folder.

**Server:** `installer.js revert`, or `git apply -R patches/...`, then rebuild.

Reverting the source is **not** the same as reverting a live server. Characters
holding quests in slots 25-49 have that data in `character_queststatus`, and a
25-slot server will not load it. Back up before reverting a server with players
on it.
