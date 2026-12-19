# HOME MANAGER LINUX MODULES

- Keep `package = null` and `portalPackage = null` in `features/hyprland/` so Home Manager uses the NixOS-provided Hyprland packages.
- Hyprland monitor strings use display descriptions, not friendly names; keep host monitor IDs aligned with the hardware.
- After a Waybar change, run `restart-waybar`.
