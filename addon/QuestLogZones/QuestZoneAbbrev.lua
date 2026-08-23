-- QuestZoneAbbrev.lua
-- Turns full zone names into short tags for the quest log prefix.
--
-- Strategy: use the first word ("Elwynn Forest" -> "Elwynn"), because that is
-- how people actually refer to zones. First words collide, though: Hellfire
-- Peninsula / Hellfire Citadel / Hellfire Ramparts all reduce to "Hellfire".
-- So the table is built at load with collision detection, and only colliding
-- names get disambiguated. Non-colliding names stay clean.
--
-- Only zones that actually appear as a QuestSortID are considered, so the
-- ~2300 subzones in AreaTable.dbc do not create phantom collisions.

-- Hand-written overrides. These always win. Add whatever you prefer here;
-- this table is never regenerated.
QLZ_ZoneAbbrevOverride = {
	["Stranglethorn Vale"]     = "STV",
	["Eastern Plaguelands"]    = "East PLG",
	["Western Plaguelands"]    = "West PLG",
	["The Barrens"]            = "Barrens",
	["Blade's Edge Mountains"] = "Blade's Edge",
	["Hellfire Peninsula"]     = "Hellfire",
	["Hellfire Citadel"]       = "HFC",
	["Burning Steppes"]        = "Burning St",
	["Searing Gorge"]          = "Searing",
	["Thousand Needles"]       = "1k Needles",
	["Borean Tundra"]          = "Borean",
	["The Storm Peaks"]        = "Storm Peaks",
	["Icecrown Citadel"]       = "ICC",
	["Blackrock Mountain"]     = "Blackrock",
	["Blackrock Depths"]       = "BRD",
	["Blackrock Spire"]        = "BRS",
	["Dire Maul"]              = "Dire Maul",
	["Scarlet Monastery"]      = "SM",
	["Razorfen Downs"]         = "RFD",
	["Razorfen Kraul"]         = "RFK",
	["Zul'Farrak"]             = "ZF",
	["Zul'Gurub"]              = "ZG",
	["Zul'Aman"]               = "ZA",
	["Zul'Drak"]               = "Zul'Drak",
}

local cache = nil

local function stripArticle(name)
	local s = name:gsub("^The%s+", "")
	return s
end

local function firstWord(name)
	return (stripArticle(name):match("^(%S+)")) or name
end

local function secondWord(name)
	return stripArticle(name):match("^%S+%s+(%S+)")
end

-- Every sortID that any quest actually uses. Everything else is irrelevant.
local function usedSortIDs()
	local used = {}
	if QLZ_QuestSort then
		for _, sortID in pairs(QLZ_QuestSort) do
			used[sortID] = true
		end
	end
	return used
end

local function build()
	cache = {}

	local used = usedSortIDs()

	-- full name per sortID, and how many distinct names share each first word
	local nameOf, groupCount = {}, {}
	for sortID in pairs(used) do
		local full = QLZ_GetZoneName(sortID)
		nameOf[sortID] = full
		local fw = firstWord(full)
		groupCount[fw] = groupCount[fw] or {}
		groupCount[fw][full] = true
	end

	local function distinct(fw)
		local n = 0
		for _ in pairs(groupCount[fw] or {}) do n = n + 1 end
		return n
	end

	for sortID, full in pairs(nameOf) do
		local short

		if QLZ_ZoneAbbrevOverride[full] then
			short = QLZ_ZoneAbbrevOverride[full]
		else
			local fw = firstWord(full)
			if distinct(fw) <= 1 then
				-- no collision, first word is enough
				short = fw
			else
				-- collision: keep the first word and add a hint from the second
				local sw = secondWord(full)
				if sw then
					short = fw .. " " .. sw:sub(1, 3)
				else
					short = fw
				end
			end
		end

		cache[sortID] = short
	end
end

-- Public. Returns a short tag for a QuestSortID.
function QLZ_GetShortZone(sortID)
	if not sortID then return "Unknown" end
	if not cache then build() end
	return cache[sortID] or QLZ_GetZoneName(sortID)
end

-- Force a rebuild (useful after editing the override table with /reload).
function QLZ_RebuildAbbrev()
	cache = nil
end
