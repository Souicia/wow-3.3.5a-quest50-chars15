-- QuestLogZones
-- Prefixes each quest log row with its true zone/area name, derived from the
-- quest's original QuestSortID (QLZ_QuestSort, generated from quest_template).
-- Needed because headers get merged server-side to fit the client's 50-row
-- display array, which loses the real zone identity of merged quests.
--
-- WHY A PER-FRAME LOOP RATHER THAN A hooksecurefunc:
-- QuestLog_Update is not the only thing that repopulates these buttons.
-- Scrolling refills them without calling it, so a hook on QuestLog_Update
-- alone leaves freshly scrolled rows unprefixed until the next periodic tick
-- (~1s), which reads as a flicker.
-- Instead we reconcile every frame: read what the row currently says, and if
-- it is not what we last wrote to that row, rewrite it. Cost is 22 GetText
-- calls per frame and nothing else in the common case.

local NUM_QUEST_BUTTONS  = 22   -- pool size in this client build
local TEXT_WIDTH         = 260  -- TUNE: lower until long titles stop hitting the checkmark
local TITLE_REGION_INDEX = 6    -- FontString index on QuestLogScrollFrameButtonN
local MAX_ZONE_CHARS     = 14   -- final safety net; abbreviations should already be short

local function TruncateToWidth(fs, text, maxWidth)
	fs:SetText(text)
	if fs:GetStringWidth() <= maxWidth then
		return text
	end
	local cut = text
	while fs:GetStringWidth() > maxWidth and #cut > 1 do
		cut = cut:sub(1, -2)
		fs:SetText(cut .. "...")
	end
	return cut .. "..."
end

local function ShortZone(name)
	if #name > MAX_ZONE_CHARS then
		return name:sub(1, MAX_ZONE_CHARS - 1) .. "."
	end
	return name
end

local function UpdateRow(i)
	local button = _G["QuestLogScrollFrameButton" .. i]
	if not button or not button:IsShown() then
		return
	end

	local fs = select(TITLE_REGION_INDEX, button:GetRegions())
	if not fs then
		return
	end

	-- If the row still shows exactly what we last wrote to it, nothing has
	-- changed and there is no work to do. This is the path taken almost every
	-- frame, so it must stay cheap.
	local current = fs:GetText()
	if current and current == button.qlzApplied then
		return
	end

	local questLogIndex = button.questLogIndex
	if not questLogIndex then
		local offset = FauxScrollFrame_GetOffset and FauxScrollFrame_GetOffset(QuestLogScrollFrame) or 0
		questLogIndex = i + offset
	end

	local title, level, questTag, suggestedGroup, isHeader, isCollapsed,
	      isComplete, isDaily, questID = GetQuestLogTitle(questLogIndex)

	if not title then
		return
	end

	-- Headers are left alone: they are already the zone label.
	if isHeader then
		button.qlzApplied = nil
		return
	end

	local zone = ShortZone(QLZ_GetShortZone(questID and QLZ_QuestSort[questID]))

	if fs:GetWidth() ~= TEXT_WIDTH then
		fs:SetWidth(TEXT_WIDTH)
	end

	button.qlzApplied = TruncateToWidth(fs, "[" .. zone .. "] " .. title, TEXT_WIDTH)
end

local function ReconcileAll()
	for i = 1, NUM_QUEST_BUTTONS do
		UpdateRow(i)
	end
end

local driver = CreateFrame("Frame")
driver:SetScript("OnUpdate", function()
	if QuestLogFrame and QuestLogFrame:IsShown() then
		ReconcileAll()
	end
end)

-- Also reconcile immediately after a full rebuild, so the corrected text is in
-- place on the very same frame rather than waiting for the next OnUpdate.
hooksecurefunc("QuestLog_Update", ReconcileAll)
