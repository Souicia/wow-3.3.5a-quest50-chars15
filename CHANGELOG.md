# Changelog

Each release lists what was wrong, why, and what changed. Every client change is
in `patches/client-patch.json`, and the reasoning behind each one is in
[docs/how-it-works.md](docs/how-it-works.md). To upgrade, see
[docs/installing.md](docs/installing.md#upgrading).

## v1.1.0 (2026-12-22)

Client-only release. The server patches and the addon are unchanged, so only the
client step needs to be run again.

### Fixed

**Quest map markers missing for quests past the first 25.**
Some quests in the log showed no location on the world map. The client stores
map marker and objective data in a fixed table of 25 records, so whichever quests
did not get one of those 25 records had nothing to draw. The table now holds 50
records in the `.cave` section, and every limit that assumed 25 was raised
(161 patched sites, including the map function's own 25-entry working arrays).
How it works: section 4, "Quest map markers past slot 25".

**Head-slot items locking after swaps.**
After swapping helmets, the equipped helmet's icon could turn grey and stop
responding to clicks. The client's player field count was
still 1331, left over from an abandoned approach. At that size the player's data
ran 20 bytes into the memory right after it. It is back to the stock 1326 at all
six sites; nothing uses the 5 extra fields. How it works: section 7, "Keeping the
player field count at 1331".

**Crash at `0x70F605` (access violation reading `0x00000000`).**
One of the quest search loops extended to 50 slots in v1.0.2 had an end bound
that allowed a 51st pass, which turned into a null pointer. Its bound is now
`0x410`. The other three extended loops already skipped that pass safely. How it
works: section 4, "The other readers of slot state".

**15-character build missing shared client patches.**
Since v1.0.0 the installer applied 8 small patches only with the 50-quest
feature: the PE checksum, a startup check, and the client's interface file
signature check (the one that lets replaced Blizzard UI files load, which the
scrollable character select relies on). A `--chars` only build left them out.
They are now in a `common` group, applied with either feature. A `--chars` build
now has 9 sites and is byte-identical to the 15-character client this project
was tested with.

### Added

**Large Address Aware.**
The patched exe can now use up to 4 GB of address space instead of 2 GB (on
64-bit Windows), which stops out-of-memory crashes in long sessions, for example
after browsing many spells. How it works: section 4, "Large Address Aware".

### Upgrading

Run the client step again against your stock `Wow.exe`:

    node installer.js client <wow-dir>

Expected: `186 site(s): 186 ready`. With both features the output has MD5
`809A96E566DFF7AC68DC6BF5FEAB9C44`. If you only use the 15-character feature,
run it with `--chars` and expect 9 sites, MD5 `60FC9467F09AE6CD2EB42844E9322BE2`.

## v1.0.2 (2026-12-06)

### Fixed

**Broken quest state for slots 26-50.**
Quests in slots 26 and up showed missing objective text, wrong kill counts and a
bogus "(Failed)" tag. Many client code paths still computed slot fields with the
stock formula, so slot 26 read item data instead of quest data and slots 27+ got
nothing. Each of those sites now goes through a `.cave` thunk that knows the
relocated layout (`GetQuestLogLeaderBoard`, `GetQuestLogTitle`,
`GetQuestLogTimeLeft`, `IsCurrentQuestFailed`, `GetQuestIndexForTimer`,
`GetQuestTimers` and their helpers), and four quest search loops were extended
from 25 to 50 slots. The `.cave` section grew to 2 KB.

## v1.0.1 (2026-08-23)

Republished to create the Zenodo archive and DOI. No code changes.

## v1.0.0 (2026-08-23)

First release: 50-slot quest log and 15 characters per realm for WoW 3.3.5a
(build 12340), with the server patches, the client patch, the `QuestLogZones`
addon and the scrollable character select generator.
