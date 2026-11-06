# App Icon

## Source

The paper-plane glyph is from **Lucide** (`send` icon), licensed under the **ISC License**:

- https://github.com/lucide-icons/lucide
- Lucide ISC License: Copyright (c) 2026 Lucide Icons and Contributors
- Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee
  is hereby granted, provided that the above copyright notice and this permission notice appear in all copies.

## Composition (Palette E: 黑金钛晶 Monochrome Titanium & Gold)

The final mark (Origami Precision in monochrome titanium & gold) is built for Orbit Mesh:

| Element | Value |
| --- | --- |
| Tile | Apple macOS HIG 824x824 squircle (100px margins on 1024 canvas, rx=185), radial gradient `#17191c` → `#0a0b0d` |
| Orbit ring | Titanium metallic arc `#52525b` → `#e4e4e7` → `#fafafa`, 22px stroke |
| Plane | 3D faceted origami paper plane: `#ffffff` (top wing), `#e4e4e7` (right wing), `#a1a1aa` (keel shadow) |
| Beacon | Radiant solar gold star beacon at nose tip (`#fbbf24`, ambient glow `#f59e0b`) |

## Regenerating

```bash
# 1. edit the source vector
$EDITOR apps/desktop/app-icon.svg

# 2. render a 1024x1024 PNG (any rasterizer works)
#    macOS + Chrome headless:
#    chrome --headless --screenshot=icon.png --window-size=1024,1024 app-icon.svg

# 3. regenerate every platform size
cd apps/desktop && npx tauri icon ../../icon-1024.png -o src-tauri/icons
```

`tauri icon` produces: `icon.icns` (macOS), `icon.ico` (Windows), 32/64/128/128@2x/256/512 PNGs,
and the full Android mipmap set.
