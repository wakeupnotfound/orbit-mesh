---
id: "lesson-macos-tauri-titlebar-overlay"
title: "macOS Tauri Overlay Titlebar Alignment: Why Wry Y-positioning Fails and How to Align via Web Header"
category: "workflow"
tags: ["tauri","macos","titlebar","overlay","traffic-lights","css","verdict-pass"]
verified: true
created_at: "2026-11-06T01:29:06.876Z"
updated_at: "2026-11-06T01:29:06.877Z"
---
# Preconditions
- Tauri v2 app on macOS using `title_bar_style: Overlay` and `hidden_title: true`.
- Web application provides the top header serving as the unified window titlebar.

# Proven Rule
1. **Never attempt to move macOS traffic lights downwards via `traffic_light_position` in Wry/Tao.**
   - In `wry` and `tao`, `button.setFrameOrigin(rect.origin)` ONLY modifies `rect.origin.x`. It does NOT modify `rect.origin.y`.
   - On macOS 11+ (Big Sur through Sequoia), AppKit's `_NSTitlebarContainerView` strictly controls the vertical auto-layout of standard window buttons, anchoring them at `y_center ≈ 14-16px` from the window top.
   - Setting `TRAFFIC_LIGHT_Y: 22.0` in Rust has zero effect on the actual vertical center of the buttons on modern macOS.
2. **Align the Web Header to the Traffic Lights, NOT the Other Way Around.**
   - Standard macOS unified titlebars (Safari, Finder, Linear, VS Code) are **38px** (or 36-40px) tall, with content centered at `y ≈ 19px`.
   - When the web header was `h-14` (56px) with `items-center`, the web title sat at `y = 28px` while traffic lights sat at `y = 16px` (a 12-14px vertical drop that makes them look like two staggered lines).
   - Changing the header to `h-[38px]` in Tauri mode centers all header elements at `y = 19px`, bringing them onto the **exact same horizontal centerline** (<1.5px difference) as the traffic lights.
3. **Horizontal Spacing Symmetry:**
   - Left edge to red button: `18px`.
   - Traffic lights cluster: `52px` wide (ends at `70px`).
   - Setting `paddingLeft: 98px` (or `100px`) on the header leaves a balanced `28px` gap between the green button and the first title element, eliminating the cramped "squeezed" look.

# Evidence
- Pixel analysis of user screenshot: traffic lights center was at `y = 15.75px` logical (`31.5px` retina), while `SWARMDECK` text was at `y = 22.25px` logical (`44.5px` retina).
- Verification with red reference centerline (`test-hairlines.png`): `h-[38px]` aligns the centerline directly through the traffic light circles, the brand logo square, the text baseline, the pill, and all action buttons.
- All 168 workspace tests passed.
