{
  self,
  pkgs,
  lib,
  ...
}: let
  inherit (self.homeConfigurations."zshen@framework-16") config;
  inherit (config.wayland.windowManager) hyprland;
  mergeSettings = lib.head (lib.splitString " " config.systemd.user.services.handy.Service.ExecStartPre);
in {
  systems = ["x86_64-linux"];

  # Replays key events through the real Hyprland config snippet, then runs the
  # real settings merge on a new and an existing settings file.
  build =
    pkgs.runCommand "test-handy" {
      nativeBuildInputs = [pkgs.jq pkgs.lua5_4];
      snippet = hyprland.extraConfig;
      passAsFile = ["snippet"];
    }
    /*
    bash
    */
    ''
      cat > run.lua <<'LUA'
      local onKey, onBind, toggles
      hl = {
        on = function(_, callback) onKey = callback end,
        bind = function(keys, callback) onBind = {keys = keys, callback = callback} end,
        exec_cmd = function() toggles = toggles + 1 end,
      }

      local alt, one, two = 64, 10, 11
      local function check(name, expected, events)
        toggles = 0
        dofile(arg[1])
        for _, event in ipairs(events) do onKey(table.unpack(event)) end
        assert(toggles == expected, name .. ": got " .. toggles .. " toggles")
      end

      check("double tap", 1, {{alt, 0, 1}, {alt, 60, 0}, {alt, 180, 1}, {alt, 240, 0}})
      check("single tap", 0, {{alt, 0, 1}, {alt, 60, 0}})
      check("slow taps", 0, {{alt, 0, 1}, {alt, 60, 0}, {alt, 900, 1}, {alt, 960, 0}})
      check("long hold", 0, {{alt, 0, 1}, {alt, 60, 0}, {alt, 180, 1}, {alt, 900, 0}})
      check("Alt + 1, Alt + 2", 0, {
        {alt, 0, 1}, {one, 30, 1}, {one, 60, 0}, {alt, 90, 0},
        {alt, 150, 1}, {two, 180, 1}, {two, 210, 0}, {alt, 240, 0},
      })
      check("single tap replayed after release", 0, {{alt, 0, 1}, {alt, 60, 0}, {alt, 0, 1}, {alt, 60, 0}})
      check("double tap replayed event by event", 1, {
        {alt, 0, 1}, {alt, 0, 1}, {alt, 60, 0}, {alt, 60, 0},
        {alt, 180, 1}, {alt, 180, 1}, {alt, 240, 0}, {alt, 240, 0},
      })

      toggles = 0
      onBind.callback()
      assert(onBind.keys == "ALT + D" and toggles == 1, "Alt + D: got " .. toggles .. " toggles")
      LUA
      lua run.lua "$snippetPath"

      ${mergeSettings} "$PWD/new/store.json"
      jq -e '.settings | .paste_method == "direct" and .settings_schema_version == 3' new/store.json

      echo '{"settings": {"paste_method": "none", "history_limit": 9}, "other": 1}' > store.json
      ${mergeSettings} "$PWD/store.json"
      jq -e '.other == 1 and (.settings | .paste_method == "direct" and .history_limit == 9)' store.json
      touch "$out"
    '';
}
