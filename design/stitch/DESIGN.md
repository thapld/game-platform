---
name: "Kinetic Play"
description: "A bright, tactile Soft Arcade design system for a CrazyGames-style instant browser game portal."
---

## Overview

Kinetic Play is designed for a fast, joyful browser game portal where players jump straight into instant-play games without downloads or friction. The visual direction pairs a crisp white and pale-mint surface canvas with deep forest-green primary actions and warm amber-gold accents, creating an energetic, inviting arcade atmosphere that feels fresh and legible for long browsing sessions.

- **Audience:** Casual and core browser gamers discovering action, racing, puzzle, and multiplayer web games.
- **Style:** Soft Arcade — generous 20px card radii, 12px tactile buttons, soft ambient shadows, and zero heavy borders.

## Colors

The palette anchors on a deep charcoal-green primary (`#003626` / `#184E3B`) for high-contrast interactive controls, paired with a vibrant amber-gold `accent` (`#D97706`) for "Hot", "Mới", and instant-play highlights. Surfaces step cleanly from pure white (`#FFFFFF`) to soft neutral-mint (`#F8FAF6` and `#F3F4F1`) so game cover art remains the hero.

```yaml
colors:
  accent: "#D97706"
  on-accent: "#2A2A2A"
  light:
    primary: "#003626"
    on-primary: "#FFFFFF"
    primary-container: "#184E3B"
    on-primary-container: "#89BEA6"
    secondary: "#4F6359"
    on-secondary: "#FFFFFF"
    secondary-container: "#CFE5D8"
    on-secondary-container: "#53675D"
    tertiary: "#4E211E"
    on-tertiary: "#FFFFFF"
    tertiary-container: "#693733"
    on-tertiary-container: "#E6A29B"
    error: "#BA1A1A"
    on-error: "#FFFFFF"
    error-container: "#FFDAD6"
    on-error-container: "#93000A"
    background: "#F8FAF6"
    on-background: "#191C1A"
    surface: "#F8FAF6"
    surface-dim: "#D9DAD7"
    surface-bright: "#F8FAF6"
    surface-container-lowest: "#FFFFFF"
    surface-container-low: "#F3F4F1"
    surface-container: "#EDEEEB"
    surface-container-high: "#E7E9E5"
    surface-container-highest: "#E1E3E0"
    on-surface: "#191C1A"
    surface-variant: "#DCE5DE"
    on-surface-variant: "#404944"
    outline: "#707974"
    outline-variant: "#C0C9C2"
    inverse-surface: "#2E312F"
    inverse-on-surface: "#F0F1EE"
    inverse-primary: "#9CD2B9"
    shadow: "#000000"
    scrim: "#000000"
  dark:
    primary: "#9CD2B9"
    on-primary: "#003827"
    primary-container: "#184E3B"
    on-primary-container: "#89BEA6"
    secondary: "#B6CCBF"
    on-secondary: "#21342C"
    secondary-container: "#374B42"
    on-secondary-container: "#A5BAAE"
    tertiary: "#FCB5AE"
    on-tertiary: "#502320"
    tertiary-container: "#693733"
    on-tertiary-container: "#E6A29B"
    error: "#FFB4AB"
    on-error: "#690005"
    error-container: "#93000A"
    on-error-container: "#FFDAD6"
    background: "#111412"
    on-background: "#E1E3E0"
    surface: "#111412"
    surface-dim: "#111412"
    surface-bright: "#373A38"
    surface-container-lowest: "#0C0F0D"
    surface-container-low: "#191C1A"
    surface-container: "#1D201E"
    surface-container-high: "#282B29"
    surface-container-highest: "#333533"
    on-surface: "#E1E3E0"
    surface-variant: "#404944"
    on-surface-variant: "#C0C9C2"
    outline: "#8A938D"
    outline-variant: "#404944"
    inverse-surface: "#E1E3E0"
    inverse-on-surface: "#2E312F"
    inverse-primary: "#346853"
    shadow: "#000000"
    scrim: "#000000"
```

## Typography

**Chivo** drives display and section headlines with crisp grotesque energy, while **Outfit** brings friendly geometric legibility to body text, game titles, and navigation labels. **Spline Sans Mono** handles player counts, ratings, and live match timers with `tabular-nums`.

```yaml
typography:
  display-lg:
    fontFamily: "Chivo"
    fontSize: 40px
    fontWeight: 700
    lineHeight: 46px
    letterSpacing: -0.5px
  display-lg-mobile:
    fontFamily: "Chivo"
    fontSize: 28px
    fontWeight: 700
    lineHeight: 34px
    letterSpacing: -0.25px
  headline-lg:
    fontFamily: "Chivo"
    fontSize: 24px
    fontWeight: 700
    lineHeight: 30px
    letterSpacing: -0.2px
  headline-md:
    fontFamily: "Chivo"
    fontSize: 20px
    fontWeight: 700
    lineHeight: 26px
    letterSpacing: -0.1px
  title-lg:
    fontFamily: "Outfit"
    fontSize: 18px
    fontWeight: 600
    lineHeight: 24px
    letterSpacing: 0px
  title-md:
    fontFamily: "Outfit"
    fontSize: 16px
    fontWeight: 600
    lineHeight: 22px
    letterSpacing: 0px
  body-md:
    fontFamily: "Outfit"
    fontSize: 14px
    fontWeight: 400
    lineHeight: 20px
    letterSpacing: 0px
  body-sm:
    fontFamily: "Outfit"
    fontSize: 12px
    fontWeight: 400
    lineHeight: 16px
    letterSpacing: 0px
  label-lg:
    fontFamily: "Outfit"
    fontSize: 14px
    fontWeight: 600
    lineHeight: 20px
    letterSpacing: 0.1px
  label-md:
    fontFamily: "Outfit"
    fontSize: 12px
    fontWeight: 600
    lineHeight: 16px
    letterSpacing: 0.2px
  label-sm:
    fontFamily: "Outfit"
    fontSize: 11px
    fontWeight: 600
    lineHeight: 14px
    letterSpacing: 0.25px
  mono-sm:
    fontFamily: "Spline Sans Mono"
    fontSize: 12px
    fontWeight: 500
    lineHeight: 16px
    letterSpacing: 0px
```

## Layout & Spacing

Desktop layouts use a persistent `240px` left genre rail alongside a fluid main discovery canvas with compact `16px` card gutters and `24px` section spacing. On mobile viewports (`< 768px`), the left rail collapses into a drawer and game shelves stack cleanly with `16px` page margins.

```yaml
spacing:
  gutter-xs: 4px
  gutter-sm: 8px
  gutter-md: 16px
  gutter-lg: 24px
  gutter-xl: 32px
  section: 40px
  page-margin: 24px
```

## Elevation & Depth

Soft Arcade relies on tonal surface stepping (`surface` → `surface-container-low` → `surface-container-lowest`) and diffused ambient shadows rather than visible borders. Game cards float on `surface-container-lowest` (`#FFFFFF`) with a soft `0 4px 20px rgba(0, 54, 38, 0.06)` ambient shadow that lifts slightly on hover.

## Shapes

Cards use generous `20px` corners (`rounded-lg`) to frame game artwork cleanly, while buttons and inputs use `12px` (`rounded-md`) for a tactile, clickable feel. Filter chips and status badges use full pill radii (`9999px`).

```yaml
rounded:
  sm: 8px
  DEFAULT: 12px
  md: 12px
  lg: 20px
  xl: 24px
  full: 9999px
```

## Motion & Micro-interaction

Interactions feel snappy and arcade-responsive: hover lifts and button presses settle in `120ms` with `ease-out`, while shelf reveals and modal sheets decelerate over `220ms`. Animate only `transform`, `opacity`, and color; respect `prefers-reduced-motion`.

```yaml
motion:
  state-change:
    duration: 120ms
    delay: 0ms
    timingFunction: ease-out
  surface-enter:
    duration: 220ms
    delay: 0ms
    timingFunction: cubic-bezier(0.2, 0, 0, 1)
  surface-exit:
    duration: 150ms
    delay: 0ms
    timingFunction: cubic-bezier(0.3, 0, 1, 1)
```

## Voice & Content Strategy

- **Tone of voice:** Energetic, concise, and approachable Vietnamese gaming copy. Avoid stiff corporate phrasing or cluttered walls of text.
- **Capitalisation:** Sentence case for headings, buttons, and category labels; title case for game titles.
- **Button and action labels:** Action-oriented verbs such as "Chơi ngay", "Khám phá thêm", "Chơi ngẫu nhiên", "Lưu yêu thích".
- **Numbers:** Compact player counts (`12.4K đang chơi`), star ratings (`4.8`), and match durations (`tabular-nums`).

## Components

Component implementations live as individual HTML sticker sheet files in
`components/`. Each file contains the canonical, styled HTML components with
`<!-- COMPONENT: name -->` comment markers. Read each file before use.

- **Button** → `@components/button.html` — `button-primary`, `button-icon`, `button-with-icon`
- **Card** → `@components/card.html` — `card-elevated`, `card-action`, `card-interactive`, `card-interactive-2`
- **Chip** → `@components/chip.html` — `chip-action`, `chip-input`, `chip-with-icon`
- **Searchbar** → `@components/searchbar.html` — `searchbar-standard`, `searchbar-with-suggestions`
- **Typography** → `@components/typography.html` — `typography-display`, `typography-body`, `typography-label`
