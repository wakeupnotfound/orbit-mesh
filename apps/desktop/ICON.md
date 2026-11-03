# App Icon

## Source

The paper-plane glyph is from **Lucide** (`send` icon), licensed under the **ISC License**:

- https://github.com/lucide-icons/lucide
- Lucide ISC License: Copyright (c) 2026 Lucide Icons and Contributors
- Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee
  is hereby granted, provided that the above copyright notice and this permission notice appear in all copies.

## Composition

The final mark (ink tile + sage motion arc + Lucide send glyph) is original to this project,
built with the SwarmDeck palette:

| Element | Value |
| --- | --- |
| Tile | radial gradient `#242C28` → `#111614`, 228px radius on a 1024 canvas |
| Motion arc | gradient `#0E9F6E` → `#5EEAD4`, 44px stroke, round caps |
| Trail | `#2E3C35` dashed, 14px |
| Plane | `#F7FAF8` fill, 1.45 fold line in `#17191C` |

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
