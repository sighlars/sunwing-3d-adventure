import "./styles/sunwing.css";
import {
  createEmptyInput,
  createInitialSimState,
  resetRun,
  setGameState,
  stepSimulation,
  toggleCameraMode,
} from "./game/sim";
import { SunwingRenderer } from "./game/renderer";
import { SunwingAudio } from "./game/audio";
import { SunwingHud } from "./ui/hud";
import type { GameMode } from "./game/types";

const BEST_SCORE_STORAGE_KEY = "sunwing_best_score_v1";

function loadBestScore(): number {
  try {
    const raw = window.localStorage.getItem(BEST_SCORE_STORAGE_KEY);
    const val = Number(raw);
    return Number.isFinite(val) && val > 0 ? Math.round(val) : 0;
  } catch {
    return 0;
  }
}

function saveBestScore(score: number): void {
  try {
    window.localStorage.setItem(BEST_SCORE_STORAGE_KEY, String(Math.round(score)));
  } catch {
    // Ignore restricted storage contexts
  }
}

function bootstrap(): void {
  const stageEl = document.getElementById("sunwing-stage");
  if (!stageEl) return;

  const world = createInitialSimState(loadBestScore());
  const input = createEmptyInput();
  const audio = new SunwingAudio();
  const renderer = new SunwingRenderer(stageEl);

  const clearHeldInputs = () => {
    input.pitchUp = false;
    input.pitchDown = false;
    input.turnLeft = false;
    input.turnRight = false;
    input.boost = false;
    input.fire = false;
    input.barrelRoll = false;
    input.justFired = false;
    input.justBarrelRolled = false;
    input.justBoosted = false;
  };

  const focusCanvas = () => {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    if (renderer.renderer.domElement instanceof HTMLElement) {
      renderer.renderer.domElement.focus();
    }
  };

  const startGame = (mode: GameMode) => {
    audio.unlock();
    clearHeldInputs();
    resetRun(world, mode);
    renderer.snapCameraToGameplay(world);
    focusCanvas();
    hud.sync(world);
  };

  const pauseGame = () => {
    if (world.gameState !== "playing") return;
    clearHeldInputs();
    setGameState(world, "paused");
    document.exitPointerLock?.();
    hud.sync(world);
  };

  const resumeGame = () => {
    if (world.gameState !== "paused") return;
    audio.unlock();
    clearHeldInputs();
    setGameState(world, "playing");
    focusCanvas();
    hud.sync(world);
  };

  const returnToTitle = () => {
    clearHeldInputs();
    setGameState(world, "title");
    document.exitPointerLock?.();
    hud.sync(world);
  };

  const hud = new SunwingHud({
    onStart: (mode) => startGame(mode),
    onResume: () => resumeGame(),
    onPause: () => pauseGame(),
    onRestart: () => startGame(world.mode),
    onReturnTitle: () => returnToTitle(),
    onToggleCamera: () => {
      const next = toggleCameraMode(world);
      hud.syncCameraButton(next === "cinema");
    },
    onToggleMute: () => {
      audio.unlock();
      return audio.toggleMute();
    },
  });

  // Keyboard Controls (WASD / Arrows Steer, Space/Shift Boost, F Fire, Q Barrel Roll, C Camera, M Mute, Esc/P Pause, R Restart)
  const onKeyDown = (ev: KeyboardEvent) => {
    const code = ev.code;

    // Title screen Enter/Space start handshake
    if (world.gameState === "title" && (code === "Enter" || code === "Space")) {
      ev.preventDefault();
      startGame("quest");
      return;
    }

    // Pause toggle
    if (code === "Escape" || code === "KeyP") {
      if (world.gameState === "playing") {
        ev.preventDefault();
        pauseGame();
        return;
      }
      if (world.gameState === "paused") {
        ev.preventDefault();
        resumeGame();
        return;
      }
    }

    if (code === "KeyM") {
      audio.unlock();
      hud.syncMuteButton(audio.toggleMute());
      return;
    }

    if (code === "KeyC" && world.gameState === "playing") {
      const next = toggleCameraMode(world);
      hud.syncCameraButton(next === "cinema");
      return;
    }

    if (code === "KeyR" && (world.gameState === "playing" || world.gameState === "paused")) {
      startGame(world.mode);
      return;
    }

    if (world.gameState !== "playing") return;

    audio.unlock();

    if (code === "KeyW" || code === "ArrowUp") {
      ev.preventDefault();
      input.pitchUp = true;
    } else if (code === "KeyS" || code === "ArrowDown") {
      ev.preventDefault();
      input.pitchDown = true;
    } else if (code === "KeyA" || code === "ArrowLeft") {
      ev.preventDefault();
      input.turnLeft = true;
    } else if (code === "KeyD" || code === "ArrowRight") {
      ev.preventDefault();
      input.turnRight = true;
    } else if (code === "Space" || code === "ShiftLeft" || code === "ShiftRight") {
      ev.preventDefault();
      if (!input.boost) input.justBoosted = true;
      input.boost = true;
    } else if (code === "KeyF" || code === "KeyE") {
      if (!input.fire) input.justFired = true;
      input.fire = true;
    } else if (code === "KeyQ") {
      if (!input.barrelRoll) input.justBarrelRolled = true;
      input.barrelRoll = true;
    }
  };

  const onKeyUp = (ev: KeyboardEvent) => {
    const code = ev.code;
    if (code === "KeyW" || code === "ArrowUp") input.pitchUp = false;
    else if (code === "KeyS" || code === "ArrowDown") input.pitchDown = false;
    else if (code === "KeyA" || code === "ArrowLeft") input.turnLeft = false;
    else if (code === "KeyD" || code === "ArrowRight") input.turnRight = false;
    else if (code === "Space" || code === "ShiftLeft" || code === "ShiftRight") input.boost = false;
    else if (code === "KeyF" || code === "KeyE") input.fire = false;
    else if (code === "KeyQ") input.barrelRoll = false;
  };

  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);
  window.addEventListener("blur", clearHeldInputs);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) clearHeldInputs();
  });

  // Canvas pointer click fires Sonic Quill Pulse during active flight
  renderer.renderer.domElement.addEventListener("pointerdown", (ev: PointerEvent) => {
    if (world.gameState !== "playing") return;
    if (ev.button === 0) {
      audio.unlock();
      input.justFired = true;
      input.fire = true;
    } else if (ev.button === 2) {
      input.justBarrelRolled = true;
      input.barrelRoll = true;
    }
  });
  renderer.renderer.domElement.addEventListener("contextmenu", (ev: MouseEvent) => {
    ev.preventDefault();
  });
  window.addEventListener("pointerup", () => {
    input.fire = false;
    input.barrelRoll = false;
  });

  // Live ResizeObserver for exact canvas aspect sizing
  const resizeObserver = new ResizeObserver(() => renderer.resize());
  resizeObserver.observe(stageEl);

  // Support `?autostart=1` query flag to jump straight into active flight
  const params = new URLSearchParams(window.location.search || "");
  if (params.get("autostart") === "1") {
    resetRun(world, "quest");
    renderer.snapCameraToGameplay(world);
  }

  // Initial HUD sync before first paint
  hud.sync(world);

  // Main Simulation & Render Loop (software-WebGL paced via afterDraw, GPU at 60Hz)
  let lastTime = performance.now();
  let lastSavedBest = world.bestScore;

  const tick = () => {
    const now = performance.now();
    const rawDt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
    lastTime = now;

    stepSimulation(world, input, rawDt);
    renderer.renderFrame(world, rawDt);
    audio.handleEvents(world.events);
    audio.updateContinuous(world.gameState, world.player.speed, world.phase);
    hud.sync(world, renderer.computeGuidance(world));

    if (world.bestScore > lastSavedBest) {
      lastSavedBest = world.bestScore;
      saveBestScore(lastSavedBest);
    }

    renderer.scheduleNextFrame(tick);
  };

  tick();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", bootstrap, { once: true });
} else {
  bootstrap();
}
