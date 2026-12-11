---
name: "Quiet Hours"
description: "A calm, dusk-lit editorial design system for Aevum, a digital continuity and legacy-preparation platform."
---

## Overview

**Quiet Hours** evokes the feeling of a calm study at dusk: peaceful, spacious, trustworthy, and quietly beautiful. Designed for people organizing sensitive digital assets and preparing continuity for loved ones, the interface prioritizes clarity, warmth, and emotional steadiness.

Time is expressed through **one signature motif**: a thin dial ring with faint watch-style tick marks, echoed in the readiness ring and the continuity check-in arc.

### Do's and Don'ts

- **Do** use generous whitespace, 1px hairline borders, and a maximum of three colors within any single card.
- **Do** pair status indicators with both an icon and a text label (never color alone) and ensure 44px minimum click targets.
- **Do** use tabular numerals (`tabular-nums`) for all statistics, counts, dates, and percentages.
- **Don't** use hourglasses, skulls, shield-and-padlock clichés, stock illustrations, emojis, gradients, glassmorphism (`backdrop-blur`), neon accents, pulsing dots, red alarms, or dark mode.
- **Don't** display crypto or web3 visuals beyond the quiet on-chain anchoring status block in the sidebar footer.

## Colors

Warm parchment and linen surfaces (`canvas`, `surface`, `sunken`) establish a grounded, paper-like calm. Deep navy `ink` provides crisp legibility, while `sage` signals readiness and continuity, `amber` gently highlights items needing attention, and `clay` is reserved for rare critical states.

```yaml
colors:
  canvas: "#FAF6EF"
  surface: "#FFFDF9"
  sunken: "#F3EEE4"
  border: "#E9E2D4"
  ink: "#172036"
  ink-secondary: "#4A5468"
  ink-tertiary: "#8A90A0"
  sage: "#7E9C84"
  sage-deep: "#5F7F67"
  sage-tint: "#E6EEE7"
  amber: "#C79A3B"
  amber-tint: "#F6EBD0"
  clay: "#B5654F"
```

## Typography

**Fraunces** (weights 400–500) brings editorial warmth and authority to headings and large numerals. **Inter** handles all interface copy, navigation, and metadata with clean legibility and tabular numerals for stats.

Icons: Lucide

```yaml
typography:
  display-numeral:
    fontFamily: "Fraunces"
    fontSize: 56px
    fontWeight: 400
    lineHeight: 64px
    letterSpacing: -0.02em
  display-numeral-mobile:
    fontFamily: "Fraunces"
    fontSize: 32px
    fontWeight: 400
    lineHeight: 40px
    letterSpacing: -0.01em
  h1:
    fontFamily: "Fraunces"
    fontSize: 44px
    fontWeight: 400
    lineHeight: 52px
    letterSpacing: -0.02em
  h1-mobile:
    fontFamily: "Fraunces"
    fontSize: 32px
    fontWeight: 400
    lineHeight: 40px
    letterSpacing: -0.01em
  section-title:
    fontFamily: "Fraunces"
    fontSize: 22px
    fontWeight: 500
    lineHeight: 30px
    letterSpacing: -0.01em
  card-title:
    fontFamily: "Inter"
    fontSize: 17px
    fontWeight: 500
    lineHeight: 24px
    letterSpacing: 0em
  body:
    fontFamily: "Inter"
    fontSize: 15px
    fontWeight: 400
    lineHeight: 24px
    letterSpacing: 0em
  body-medium:
    fontFamily: "Inter"
    fontSize: 15px
    fontWeight: 500
    lineHeight: 24px
    letterSpacing: 0em
  label:
    fontFamily: "Inter"
    fontSize: 14px
    fontWeight: 500
    lineHeight: 20px
    letterSpacing: 0em
  caption:
    fontFamily: "Inter"
    fontSize: 12px
    fontWeight: 500
    lineHeight: 16px
    letterSpacing: 0.08em
```

## Layout & Spacing

A **1440px** desktop canvas pairs a fixed **264px** left sidebar with an **80px** topbar and a centered **1080px** max-width 12-column content grid. Everything is anchored to an **8px** base spacing scale: **56px** page padding, **56px** section gaps, **32px** card padding, and **32px** card gaps. Whitespace is treated as a primary structural element; density stays low and labels remain under 7 words.

```yaml
spacing:
  xs: 4px
  sm: 8px
  md: 16px
  lg: 24px
  card: 32px
  section: 56px
```

## Elevation & Depth

Hierarchy relies on tonal surface stepping (`canvas` → `surface`, with `sunken` for recessed tracks) and crisp **1px** `border` outlines. One subtle, diffused shadow level is used on cards (`0 1px 2px rgba(23,32,54,.04), 0 12px 32px -16px rgba(23,32,54,.10)`). On hover, interactive cards lift `1px` (`-translate-y-px`) and darken their border slightly. Focus states use a `2px` `sage` ring.

## Shapes

Cards use a soft **16px** corner radius, while buttons and inputs use **10px**. Status pills, avatar circles, and icon badges are fully rounded (`9999px`).

```yaml
rounded:
  control: 10px
  card: 16px
  full: 9999px
```

## Motion & Micro-interaction

Motion is unhurried and deliberate. Interactive card and button transitions resolve quickly, while the signature readiness dial ring draws in smoothly over `1200ms` with `ease-out` on initial load. All animations respect `prefers-reduced-motion`. Nothing pulses or loops.

```yaml
motion:
  state-change:
    duration: 150ms
    delay: 0ms
    timingFunction: ease-out
  dial-draw:
    duration: 1200ms
    delay: 0ms
    timingFunction: ease-out
```

## Voice & Content Strategy

Copy is calm, plain, and human. Use terms like **Continuity check-in**, **Sealed**, and **I'm still here**. Never use alarming or morbid phrasing such as "dead man's switch", "death", or "trigger". Keep labels concise (under 7 words) and use sentence case for headings and buttons, reserving uppercase solely for `12px` tracked captions.

## Components

Component implementations live as individual HTML sticker sheet files in
`components/`. Each file contains the canonical, styled HTML components with
`<!-- COMPONENT: name -->` comment markers. Read each file before use.

- **Badge** → `@components/badge.html` — `badge-numeric`, `badge-dot`
- **Button** → `@components/button.html` — `button-primary`, `button-icon`, `button-with-icon`
- **Card** → `@components/card.html` — `card-elevated`, `card-action`, `card-interactive`, `card-interactive-2`
- **Typography** → `@components/typography.html` — `typography-display`, `typography-body`, `typography-label`
