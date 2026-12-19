-- dashboard_bridge
-- Writes live server status to <world>/dashboard_status.json and executes
-- commands the dashboard appends to <world>/dashboard_commands.txt.
-- It does not open any network port and needs no insecure environment.

local core = core or minetest
local world = core.get_worldpath()
local status_path = world .. "/dashboard_status.json"
local commands_path = world .. "/dashboard_commands.txt"
local started = os.time()

local STATUS_INTERVAL = 5
local COMMAND_INTERVAL = 2

-- Commands queued while the server was down are stale, so start with an empty queue.
do
	local f = io.open(commands_path, "w")
	if f then f:close() end
end

local function clip(value, max)
	value = tostring(value or "")
	value = value:gsub("[%c]", " ")
	return value:sub(1, max)
end

local function player_entry(player)
	local name = player:get_player_name()
	local info = core.get_player_information(name) or {}
	local pos = vector.round(player:get_pos())
	return {
		name = name,
		hp = player:get_hp(),
		pos = { x = pos.x, y = pos.y, z = pos.z },
		address = info.address,
		rtt = info.avg_rtt,
		connected = info.connection_uptime,
		client = info.version_string,
	}
end

-- core.get_game_info only exists in newer versions, so fall back to world.mt.
local function game_id()
	if core.get_game_info then
		local info = core.get_game_info()
		if info and info.id then return info.id end
	end
	local f = io.open(world .. "/world.mt", "r")
	if not f then return nil end
	local id
	for line in f:lines() do
		id = line:match("^gameid%s*=%s*(%S+)") or id
	end
	f:close()
	return id
end

local function write_status()
	local players = {}
	for _, player in ipairs(core.get_connected_players()) do
		players[#players + 1] = player_entry(player)
	end
	local version = core.get_version()
	local data = {
		time = os.time(),
		started = started,
		version = version and (version.string or version.project) or nil,
		game = game_id(),
		max_lag = core.get_server_max_lag and core.get_server_max_lag() or nil,
		uptime = core.get_server_uptime and core.get_server_uptime() or nil,
		players = players,
	}
	core.safe_file_write(status_path, core.write_json(data))
end

local handlers = {}

function handlers.kick(cmd)
	local name = clip(cmd.name, 40)
	if name == "" or not core.get_player_by_name(name) then return end
	local reason = clip(cmd.reason, 200)
	core.kick_player(name, reason ~= "" and reason or "Kicked by an administrator")
	core.log("action", "[dashboard_bridge] kicked " .. name)
end

function handlers.ban(cmd)
	local name = clip(cmd.name, 40)
	if name == "" then return end
	if core.ban_player(name) then
		core.log("action", "[dashboard_bridge] banned " .. name)
	end
end

function handlers.unban(cmd)
	local target = clip(cmd.target, 80)
	if target == "" then return end
	core.unban_player_or_ip(target)
	core.log("action", "[dashboard_bridge] unbanned " .. target)
end

function handlers.say(cmd)
	local message = clip(cmd.message, 300)
	if message == "" then return end
	core.chat_send_all("[Server] " .. message)
end

local last_id = 0

local function process_commands()
	local f = io.open(commands_path, "r")
	if f then
		for line in f:lines() do
			local id, payload = line:match("^(%d+)\t(.+)$")
			id = tonumber(id)
			if id and id > last_id then
				last_id = id
				local cmd = core.parse_json(payload)
				local handler = type(cmd) == "table" and handlers[cmd.type]
				if handler then
					local ok, err = pcall(handler, cmd)
					if not ok then
						core.log("warning", "[dashboard_bridge] command failed: " .. tostring(err))
					end
				end
			end
		end
		f:close()
	end
end

local function loop_status()
	write_status()
	core.after(STATUS_INTERVAL, loop_status)
end

local function loop_commands()
	process_commands()
	core.after(COMMAND_INTERVAL, loop_commands)
end

core.after(1, loop_status)
core.after(1, loop_commands)

core.register_on_shutdown(function()
	-- Mark the status as stopped so the dashboard does not show stale players.
	core.safe_file_write(status_path, core.write_json({ time = 0, players = {} }))
end)
