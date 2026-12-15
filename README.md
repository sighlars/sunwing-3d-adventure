# SUNWING

A 3D sky-island flight and boss-battle game built with Three.js, TypeScript, and Vite.

Soar across floating sky islands above a sunlit ocean. **Fly through 6 glowing gold rings** to break the giant T-Rex's shield, dodge red drones along the way, and **shoot down its 3 glowing crystals** to win.

## How to Play

1. **Fly through 6 Gold Rings:** Weave across the sky islands and pass through all 6 glowing gold rings.
2. **Watch Out for Red Drones:** Click or press `F` to shoot them down, or press `Q` to do a Dodge Roll.
3. **Defeat the Giant T-Rex:** Once all 6 gold rings are cleared, the T-Rex's shield shatters—shoot the 3 glowing crystals orbiting it to win!

Want to just relax and explore? Pick **Free Flight** from the title screen.

## Features

- **Distraction-Free Sky Flight:** Minimal, uncluttered HUD with sky map radar, health & boost gauges, and subtle target lock-on glow.
- **Smooth Arcade Flight:** Dive downward and pull up for a speed burst, hold Boost to accelerate, and use Dodge Rolls to block incoming attacks.
- **Dynamic Sky & Boss Battle:** Watch the world shift from Golden Hour to sunset and eclipse as you progress toward the final boss fight.
- **Two Game Modes & Cameras:** Switch between the full adventure or **Free Flight**, and toggle between **Chase Camera** and **Cinematic Wing Camera** (`C`) at any time.
- **Mobile Ready & Auto-Rotate:** Smooth dual-thumb touch controls with automatic landscape rotation when playing on mobile devices.
- **Adaptive Audio & Analytics:** Dynamic soundtrack, flight sound effects, and built-in Vercel Web Analytics.

## Controls

### Desktop
| Key / Input | Action |
| :--- | :--- |
| `Arrow Keys` *(or `W A S D`)* | Fly & Steer |
| `Space` / `Shift` | Boost Speed |
| `Left Click` / `F` | Shoot |
| `Q` / `Right Click` | Dodge Roll |
| `C` | Switch Camera |
| `M` | Mute / Unmute Audio |
| `Esc` / `P` | Pause / Resume |
| `R` | Restart Flight |

### Mobile / Touch
- **Auto-Landscape:** Automatically requests fullscreen landscape orientation on tap to play
- **Left Thumbstick:** Smooth analog steering & pitch
- **Right Buttons:** **SHOOT** (hold to fire), **BOOST** (hold for speed burst), **DODGE** (tap to dodge roll)

## Getting Started

### Prerequisites
- Node.js 18+ (or Bun)

### Run Locally

```bash
npm install
npm run dev
```

Open `http://localhost:3000` in your browser.

### Available Scripts

```bash
npm run dev       # Start local dev server on port 3000
npm run build     # Build production bundle
npm run preview   # Preview production build locally
npm run lint      # Run TypeScript type-checking (tsc --noEmit)
npx tsx --test src/game/sim.test.ts  # Run flight simulation unit tests
```

## Tech Stack

- **3D Engine:** Three.js (PBR lighting, custom sunset sky shader, instanced particles, GLB 3D models)
- **Language & Build:** TypeScript, Vite
- **Analytics:** `@vercel/analytics`
- **Structure:** Pure deterministic simulation (`src/game/sim.ts`) decoupled from 3D rendering, audio, and HUD layers
