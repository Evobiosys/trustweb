-- SPDX-License-Identifier: LicenseRef-AMPL-1.0 OR AGPL-3.0-or-later
-- vm_mic_menu.lua: menu bar status of Tart VM microphone path. "VM 🎙✕" = every running VM started --no-audio (cannot hear);
-- "VM 🎙ON <name>" = that VM has host audio attached (Tart can only change this by RESTARTING the VM; menu asks first).
local M = {}
local TOGGLE = os.getenv("HOME") .. "/.local/bin/vm_mic_toggle.sh"
M.item = hs.menubar.new()
M.vms = {}
local function refresh()
  local out = hs.execute("/bin/ps -ww -eo command") or ""   -- ~20 ms; synchronous is simpler than hs.task here
  local vms = {}
  for line in out:gmatch("[^\n]+") do
    local name = line:match("tart%.app/Contents/MacOS/tart run (%S+)")
    if name then
      local mic = not line:find("--no-audio", 1, true)
      if name == "skydive" and mic then   -- jail script also sets guest input volume: device attached with mic "off" = volume 0 = deaf
        local f = io.open(os.getenv("HOME") .. "/.cache/skydive-jail/mic"); local st = f and f:read("*l"); if f then f:close() end
        mic = (st == "on")
      end
      vms[#vms + 1] = { name = name, mic = mic }
    end
  end
  table.sort(vms, function(a, b) return a.name < b.name end)
  M.vms = vms
  local on = {}
  for _, v in ipairs(vms) do if v.mic then on[#on + 1] = v.name end end
  local odd = false   -- shown only when a running VM deviates from its default (skydive: mic ON, others: off); the default needs no badge
  for _, v in ipairs(vms) do if v.mic ~= (v.name == "skydive") then odd = true end end
  M.visible = odd
  if not odd then M.item:removeFromMenuBar(); return end
  if not M.item:isInMenuBar() then M.item:returnToMenuBar() end
  if #on == 0 then M.item:setTitle("VM 🎙✕") else M.item:setTitle("VM 🎙ON " .. table.concat(on, ",")) end
end
M.item:setMenu(function()
  local menu = {}
  for _, v in ipairs(M.vms) do
    local want = v.mic and "off" or "on"
    menu[#menu + 1] = { title = string.format("%s: microphone %s  (click: turn %s, restarts the VM)", v.name, v.mic and "ON" or "off", want:upper()),
      fn = function()
        local b = hs.dialog.blockAlert("Restart " .. v.name .. "?", "Tart can only change audio at VM start. Turning the microphone " .. want:upper() ..
          " restarts " .. v.name .. "; unsaved state inside the VM is lost.", "Restart", "Cancel")
        if b == "Restart" then M._tog = hs.task.new(TOGGLE, function() refresh() end, { v.name, want }); M._tog:start() end
      end }
  end
  menu[#menu + 1] = { title = "-" }
  menu[#menu + 1] = { title = "macOS also shows an orange dot while the Mac mic is captured", disabled = true }
  return menu
end)

-- Trust-Tech Tools menu rows: start/stop the two Tart VMs ("skydive" with Skydive, "original" clean, no Skydive).
local MACOSVM = os.getenv("HOME") .. "/.local/bin/macosvm"
local function vmRunning(name)
  for _, v in ipairs(M.vms) do if v.name == name then return true end end
  return false
end
local function vmCmd(name, action)
  return function()
    M._cmd = hs.task.new("/bin/bash", function() refresh() end, { "-lc", string.format("%q %s %s", MACOSVM, name, action or "start") })
    M._cmd:start()
    hs.alert.show((action == "stop" and "Stopping VM " or "Starting VM ") .. name .. " …", 2)
  end
end
local function toolRows()
  local rows = { { title = hs.styledtext.new("VIRTUAL MACHINES", { font = { name = ".AppleSystemUIFontBold", size = 11 }, color = { white = 0.55 } }), disabled = true } }
  for _, vm in ipairs({ { "skydive", "Skydive VM (with Skydive)" }, { "original", "Original VM (clean, no Skydive)" } }) do
    local run = vmRunning(vm[1])
    rows[#rows + 1] = { title = (run and "Stop " or "Start ") .. vm[2], fn = vmCmd(vm[1], run and "stop" or "start"),
      tooltip = "Starts muted (no microphone) with clipboard sharing off. Mac->VM clipboard only on a manual Cmd+V in the VM window." }
  end
  for _, v in ipairs(M.vms) do
    local want = v.mic and "off" or "on"
    rows[#rows + 1] = { title = string.format("%s microphone: %s (click: turn %s, restarts VM)", v.name, v.mic and "ON" or "off", want:upper()),
      fn = function() M._tog = hs.task.new(TOGGLE, function() refresh() end, { v.name, want }); M._tog:start() end }
  end
  return rows
end
if _G.featureToggles and _G.featureToggles.addMenu and not M._registered then
  _G.featureToggles.addMenu(toolRows); M._registered = true
end
M.timer = hs.timer.doEvery(5, function()
  refresh()
end)
refresh()
return M
