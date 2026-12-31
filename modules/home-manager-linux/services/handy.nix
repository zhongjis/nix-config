{
  config,
  inputs,
  lib,
  pkgs,
  ...
}: let
  handy = inputs.llm-agents.packages.${pkgs.stdenv.hostPlatform.system}.handy;

  # Settings that differ from Handy's defaults. Handy rewrites its settings file,
  # so these are merged into it before each start and everything else stays as
  # set in the app. A change made in the app to one of these keys lasts until
  # Handy restarts.
  settings = {
    autostart_enabled = false; # The systemd service below starts Handy.
    mute_while_recording = true;
    overlay_style = "live";
    paste_method = "direct"; # Shift+Insert does not paste in every app.
    selected_microphone = "USB Advanced Audio Device Analog Stereo";
    # Handy downloads models itself; pick this one in the app on a new machine.
    selected_model = "handy-computer/cohere-transcribe-2.0-gguf/cohere-transcribe-2.0-Q8_0.gguf";
    selected_language = "auto";
    spoken_languages = ["en" "zh"];
  };

  mergeSettings =
    pkgs.writeShellScript "handy-merge-settings"
    /*
    bash
    */
    ''
      set -euo pipefail
      store=$1
      ${pkgs.coreutils}/bin/mkdir -p "$(${pkgs.coreutils}/bin/dirname "$store")"
      # Without a schema version, Handy would run its old-settings migrations.
      [ -s "$store" ] || echo '{"settings": {"settings_schema_version": 3}}' > "$store"
      # The file can hold API keys, so mktemp's private mode is intended.
      merged=$(${pkgs.coreutils}/bin/mktemp "$store.XXXXXX")
      trap '${pkgs.coreutils}/bin/rm -f "$merged"' EXIT
      ${lib.getExe pkgs.jq} --slurpfile managed ${pkgs.writeText "handy-settings.json" (builtins.toJSON settings)} \
        '.settings += $managed[0]' "$store" > "$merged"
      ${pkgs.coreutils}/bin/mv "$merged" "$store"
    '';
in {
  home.packages = [
    handy
    pkgs.wtype # Handy types text with this on Wayland
  ];

  systemd.user.services.handy = {
    Unit = {
      Description = "Handy speech-to-text";
      After = ["graphical-session.target"];
      PartOf = ["graphical-session.target"];
    };
    Service = {
      ExecStartPre = "${mergeSettings} ${config.xdg.dataHome}/com.pais.handy/settings_store.json";
      ExecStart = "${lib.getExe handy} --start-hidden";
      Restart = "on-failure";
      RestartSec = 5;
    };
    Install.WantedBy = ["graphical-session.target"];
  };

  # Alt + D or a double-tap of left Alt starts or stops dictation. Hyprland has
  # no double-tap bind, and Alt is the window manager modifier, so any other key
  # press cancels the tap. This keeps quick Alt + 1, Alt + 2 sequences from
  # starting dictation.
  wayland.windowManager.hyprland.extraConfig =
    /*
    lua
    */
    ''
      do
        local function toggleDictation()
          hl.exec_cmd("systemctl --user kill --kill-whom=main --signal=SIGUSR2 handy.service")
        end

        hl.bind("ALT + D", toggleDictation)

        local leftAlt = 64 -- xkb keycode
        local maxHoldMs, maxGapMs = 250, 300
        local pressedAt, lastTapAt

        hl.on("input.keyboard.key", function(keycode, timeMs, state)
          if keycode ~= leftAlt then
            if state == 1 then
              pressedAt, lastTapAt = nil, nil
            end
            return
          end

          if state == 1 then
            pressedAt = timeMs
            return
          end

          local start = pressedAt
          pressedAt = nil
          if not start then
            return
          end
          if timeMs - start > maxHoldMs then
            lastTapAt = nil
            return
          end

          -- An input method can replay a tap with its original timestamps, so
          -- the second press must be later than the first release.
          local gap = lastTapAt and start - lastTapAt
          if gap and gap > 0 and gap <= maxGapMs then
            lastTapAt = nil
            toggleDictation()
          else
            lastTapAt = timeMs
          end
        end)
      end
    '';
}
