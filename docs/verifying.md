# Verifying this yourself

Nothing here needs to be taken on trust. Every claim in `how-it-works.md` was
established by measurement, and the measurements can be repeated.

## The client patch is reproducible from stock

`patches/client-patch.json` lists all 186 byte-runs with their expected original
bytes. The installer verifies every one before writing and refuses on a single
mismatch, so you can confirm the patch applies to a stock binary without
trusting the output:

    node installer.js client <wow-dir> --dry-run

It reports `N ready, N already patched, N mismatched`. All 186 ready against a
clean build 12340 client. Expected output MD5s from a stock client:

| Features | Sites | Output MD5 |
|---|---|---|
| both | 186 | `809A96E566DFF7AC68DC6BF5FEAB9C44` |
| `--quests` | 185 | `55B2E0CC2D3D9557B88FE82BEA8B2D9F` |
| `--chars` | 9 | `60FC9467F09AE6CD2EB42844E9322BE2` |

## The server patches apply to a named base commit

    git apply --check patches/quest-log-50.patch
    git apply --check patches/chars-15.patch

Silence means clean. `git apply -R` reverts.

## The field arithmetic

After applying, the numbers should be:

    PLAYER_SKILL_INFO_1_1 = 636
    PLAYER_MAX_SKILLS     = 70    -> skills end at field 845
    relocated quest base  = 876   -> quests 25..49 occupy 876..1000
    PLAYER_END            = 1326  -> 325 fields of headroom
    mask blocks           = ceil(1326/32) = 42, at the client's cap

Thirty fields separate the last skill field from the first quest field.

## The display array, in x32dbg

Attach to the running client with the quest log open.

    0x00C237B0   row array, 50 entries x 16 bytes
    0x00C23AD0   total row count
    0x00C23AD4   header count

Before the header patch, with N quests across H zones, `0xC23AD0` reads N+H.
After, it reads N and `0xC23AD4` reads 0.

To reproduce the collapse finding: dump `0xC23AD0` and the array, collapse a
zone header in game, dump again. The counters are identical. Only ordering
changes.

## Skill headroom on your own server

    SELECT guid, COUNT(*) AS skills
    FROM characters.character_skills
    GROUP BY guid ORDER BY skills DESC LIMIT 10;

If your maximum exceeds 70, do not apply the quest patch without adjusting the
field layout first.

## The addon data regenerates

`QuestSortData.lua` is generated, not hand-maintained. To confirm the shipped
copy matches your own core's data:

    node tools/gen_questsort.js <server>/data/sql/base/db_world/quest_template.sql \
      --verify addon/QuestLogZones/QuestSortData.lua

It reports missing, extra and differing entries.
