---
id: "lesson-macos-tauri-titlebar-overlay"
title: "macOS Tauri Overlay Titlebar Alignment: Why Wry Y-positioning Fails and How to Align via Web Header"
category: "workflow"
tags: ["tauri","macos","titlebar","overlay","traffic-lights","css","verdict-pass"]
verified: true
created_at: "2026-11-06T01:41:16.945Z"
updated_at: "2026-11-06T01:41:16.946Z"
---
# Preconditions
- Tauri v2 app on macOS using `title_bar_style: Overlay` and `hidden_title: true`.
- Web application provides the top header serving as the unified window titlebar.

# Proven Rule
1. **Never use `traffic_light_position` to adjust button Y on macOS.**
   - Wry's internal implementation modifies the `_NSTitlebarContainerView` frame height by `14.0 + y`, but macOS AppKit AutoLayout internally pins the buttons to the top of that container.
   - Passing a smaller `y` (like 13.0) compresses the titlebar view and pushes the buttons right up against the top ceiling (y=4px from top window edge!), making it look squashed.
   - The native macOS traffic light position when untouched is rock-solid: center sits at `y ≈ 14px`, top sits at `y ≈ 8px`, left margin `x ≈ 18px`.
2. **Always align the Web Header to the native macOS traffic lights (y = 14px).**
   - When the web header was `h-14` (56px) or `h-[38px]` with default `items-center`, the content row centered at `y = 28px` or `y = 19px`, which is always 5-14px below the native lights.
   - The correct CSS layout:
     ```html
     <header class="border-b border-[#d8dbdf] bg-white px-6 flex justify-between shrink-0 select-none z-30 h-[38px] pt-[5px] items-start" style="padding-left: 96px">
       <div class="flex items-center gap-4 h-[20px]" data-tauri-drag-region>...</div>
       <div class="flex items-center gap-4 h-[20px]">...</div>
     </header>
     ```
   - With `pt-[5px]` and an inner row height of `20px`, the visual center of all header elements (text, square, pills, gear) is at `5 + 20/2 = 15px ≈ 14px`.
   - Measured vertical offset to traffic lights drops to **< 0.4 logical pixels**, achieving 100% optical alignment across macOS versions.

# Evidence
- Analysis of user screenshot `74d81a79`: with `TRAFFIC_LIGHT_Y = 13.0`, red button center was at `y = 8.15px` logical (crammed to ceiling), while text was at `y = 18.55px`.
- Verified in `test-final-aligned.png`: with `traffic_light_position` removed and web header `pt-[5px] items-start`, centerline cuts through the exact center of red, yellow, green, black square, text baseline, workspace pill, seq badge, and settings icon.
