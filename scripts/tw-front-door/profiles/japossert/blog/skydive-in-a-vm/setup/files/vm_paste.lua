-- SPDX-License-Identifier: LicenseRef-AMPL-1.0 OR AGPL-3.0-or-later
-- vm_paste.lua: Mac -> Tart VM clipboard ONLY on a manual Cmd+V; VM -> Mac ONLY after a manual Cmd+C/Cmd+X, both while the tart window is frontmost pressed while the tart VM window is frontmost.
-- The VM runs with --no-clipboard (no continuous sync). Before the keystroke reaches the VM, the Mac clipboard text is pushed
-- into the VM clipboard over SSH (~/.local/bin/vm_paste_push.sh); the original Cmd+V then passes through unchanged.
local M = {}
local SCRIPT = os.getenv("HOME") .. "/.local/bin/vm_paste_push.sh"
local PULL = os.getenv("HOME") .. "/.local/bin/vm_copy_pull.sh"
local function inVM()
  local app = hs.application.frontmostApplication()
  local p = app and app:path() or ""
  return p:find("/tart.app", 1, true) ~= nil
end
M.tap = hs.eventtap.new({ hs.eventtap.event.types.keyDown }, function(e)
  local f = e:getFlags()
  if not (f.cmd and not f.alt and not f.ctrl and not f.shift) then return false end
  local ch = e:getCharacters(true)                         -- layout-safe (Dvorak)
  if ch ~= "v" and ch ~= "c" and ch ~= "x" then return false end
  if e:getProperty(hs.eventtap.event.properties.keyboardEventAutorepeat) ~= 0 then return false end
  if not inVM() then return false end
  if ch ~= "v" then                                         -- Cmd+C / Cmd+X in the VM: pull VM clipboard to the Mac after the copy ran
    hs.timer.doAfter(0.35, function() M._pull = hs.task.new(PULL, nil); M._pull:start() end)   -- keep a reference so the task is not garbage-collected
    return false
  end
  hs.execute("'" .. SCRIPT .. "' >/dev/null 2>&1")          -- ~0.2 s with the SSH control socket warm
  return false                                              -- let Cmd+V through
end)
M.tap:start()
return M
