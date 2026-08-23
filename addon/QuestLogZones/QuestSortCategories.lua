-- QuestSortCategories.lua
-- Names for NEGATIVE QuestSortID values (QuestSort.dbc categories).
-- QuestSort.dbc is client-only and is not present on this install, so these
-- were derived from quest_template: AllowableClasses / RequiredSkillID where
-- available, quest titles otherwise.
--
-- Entries marked UNVERIFIED or UNIDENTIFIED are guesses. The client itself
-- knows the real names, so if one of these shows up as a header in game,
-- read the real name off it and correct the entry here.
--
-- This file is hand-maintained and is NOT overwritten when QuestZoneNames.lua
-- is regenerated from AreaTable.dbc. Loads after it in the .toc.

QLZ_SortCategories = {
	[1] = "Cat #1",  -- UNIDENTIFIED: 'Shrouded in Nightmare' x2
	[22] = "Seasonal",  -- catch-all; mostly deprecated Winter Veil / Hallow's End duplicates
	[24] = "Herbalism",  -- skill 182
	[25] = "Battlegrounds",  -- UNVERIFIED: BG weekend turn-ins
	[41] = "Cat #41",  -- UNIDENTIFIED: 'The Grateful Dead' x13
	[61] = "Warlock",  -- class 256
	[81] = "Warrior",  -- class 1
	[82] = "Shaman",  -- class 64
	[101] = "Fishing",  -- skill 356
	[121] = "Blacksmithing",  -- skill 164
	[141] = "Paladin",  -- class 2
	[161] = "Mage",  -- class 128
	[162] = "Rogue",  -- class 8
	[181] = "Alchemy",  -- skill 171
	[182] = "Leatherworking",  -- skill 165
	[201] = "Engineering",  -- skill 202
	[221] = "Treasure Map",  -- UNVERIFIED: Cuergo's Gold
	[241] = "Argent Tournament",  -- Valiant / Champion chain
	[261] = "Hunter",  -- class 4
	[262] = "Priest",  -- class 16
	[263] = "Druid",  -- class 1024
	[264] = "Tailoring",  -- skill 197
	[284] = "Children's Week",
	[304] = "Cooking",  -- skill 185
	[324] = "First Aid",  -- skill 129
	[344] = "Legendary",  -- Thunderfury, Atiesh
	[364] = "Darkmoon Faire",
	[365] = "AQ War Effort",
	[366] = "Lunar Festival",  -- the Elders
	[367] = "Reputation",  -- UNVERIFIED: commendation signets
	[368] = "Scourge Invasion",
	[369] = "Midsummer",
	[370] = "Brewfest",
	[371] = "Cat #371",  -- UNIDENTIFIED: 1 placeholder quest
	[372] = "Death Knight",  -- class 32
	[373] = "Jewelcrafting",  -- skill 755
	[374] = "Noblegarden",
	[375] = "Pilgrim's Bounty",
	[376] = "Love is in the Air",
}
