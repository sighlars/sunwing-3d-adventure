import "./styles/sunwing.css";
import { inject } from "@vercel/analytics";
import {
  createEmptyInput,
  createInitialSimState,
  resetRun,
  setGameState,
  stepSimulation,
  toggleCameraMode,
} from "./game/sim";
import type { SunwingRenderer } from "./game/renderer";
import { SunwingAudio } from "./game/audio";
import { SunwingHud } from "./ui/hud";
import { LeaderboardUiController } from "./ui/leaderboard";
import { PwaController } from "./ui/pwa";
import { mapRotatedPointerDelta, shouldAutoRotateMobile } from "./ui/viewport";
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

function isTouchCapableDevice(): boolean {
  return Boolean(
    window.matchMedia?.("(pointer: coarse)").matches ||
      "ontouchstart" in window ||
      (navigator.maxTouchPoints ?? 0) > 0
  );
}

function isMobileDevice(): boolean {
  return isTouchCapableDevice() || Math.min(window.innerWidth, window.innerHeight) <= 820;
}

/**
 * Automatically enters fullscreen (when permitted) and locks mobile devices to landscape
 * on user tap via the Screen Orientation API, degrading gracefully on browsers like iOS Safari
 * (where CSS landscape auto-rotation keeps all screens rotated seamlessly).
 */
async function requestMobileLandscape(): Promise<void> {
  if (!isMobileDevice()) return;
  try {
    const docEl = document.documentElement as HTMLElement & {
      webkitRequestFullscreen?: () => Promise<void> | void;
    };
    if (!document.fullscreenElement) {
      if (typeof docEl.requestFullscreen === "function") {
        await docEl.requestFullscreen({ navigationUI: "hide" }).catch(() => undefined);
      } else if (typeof docEl.webkitRequestFullscreen === "function") {
        await Promise.resolve(docEl.webkitRequestFullscreen()).catch(() => undefined);
      }
    }
  } catch {
    // Ignore fullscreen denial
  }
  try {
    const orient = screen.orientation as ScreenOrientation & {
      lock?: (orientation: string) => Promise<void>;
    };
    if (orient && typeof orient.lock === "function") {
      await orient.lock("landscape");
    }
  } catch {
    // Gracefully fall back to CSS landscape auto-rotation
  }
}

function bootstrap(): void {
  // Enable Vercel Web Analytics safely (never block boot if ad-blocked)
  try {
    inject();
  } catch {
    // Ignore blocked analytics environments
  }

  const stageEl = document.getElementById("sunwing-stage");
  if (!stageEl) return;

  const world = createInitialSimState(loadBestScore());
  const input = createEmptyInput();
  const audio = new SunwingAudio();
  let renderer: SunwingRenderer | null = null;
  let isMobileRotated = false;
  let rendererReadyResolve!: (r: SunwingRenderer) => void;
  const rendererReady = new Promise<SunwingRenderer>((resolve) => {
    rendererReadyResolve = resolve;
  });

  const syncMobileRotation = () => {
    const nextRotated = shouldAutoRotateMobile(
      window.innerWidth,
      window.innerHeight,
      isTouchCapableDevice()
    );
    isMobileRotated = nextRotated;
    document.body.classList.toggle("is-mobile-rotated", nextRotated);
    if (renderer) {
      renderer.resize();
      window.requestAnimationFrame(() => renderer?.resize());
    }
  };

  // Auto-rotate mobile phones to landscape immediately on load (including Title Screen & Leaderboard)
  syncMobileRotation();
  window.addEventListener("resize", syncMobileRotation);
  window.addEventListener("orientationchange", () => {
    syncMobileRotation();
    window.setTimeout(syncMobileRotation, 120);
  });
  screen.orientation?.addEventListener?.("change", syncMobileRotation);

  // Also attempt native hardware orientation lock on first touch gesture on mobile
  if (isTouchCapableDevice()) {
    window.addEventListener(
      "pointerdown",
      () => {
        void requestMobileLandscape();
      },
      { once: true, passive: true }
    );
  }

  const stickZone = document.getElementById("touch-stick-zone");
  const stickKnob = document.getElementById("touch-stick-knob");
  const btnTouchShoot = document.getElementById("touch-btn-shoot");
  const btnTouchBoost = document.getElementById("touch-btn-boost");
  const btnTouchDodge = document.getElementById("touch-btn-dodge");

  let stickPointerId: number | null = null;
  let shootPointerId: number | null = null;
  let boostPointerId: number | null = null;
  let dodgePointerId: number | null = null;

  const resetTouchVisuals = () => {
    stickPointerId = null;
    shootPointerId = null;
    boostPointerId = null;
    dodgePointerId = null;
    stickZone?.classList.remove("is-active");
    if (stickKnob) stickKnob.style.transform = "translate3d(0, 0, 0)";
    btnTouchShoot?.classList.remove("is-pressed");
    btnTouchBoost?.classList.remove("is-pressed");
    btnTouchDodge?.classList.remove("is-pressed");
  };

  const clearHeldInputs = () => {
    input.pitchUp = false;
    input.pitchDown = false;
    input.turnLeft = false;
    input.turnRight = false;
    input.turnAxis = 0;
    input.pitchAxis = 0;
    input.boost = false;
    input.fire = false;
    input.barrelRoll = false;
    input.justFired = false;
    input.justBarrelRolled = false;
    input.justBoosted = false;
    resetTouchVisuals();
  };

  const focusCanvas = () => {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    if (renderer && renderer.renderer.domElement instanceof HTMLElement) {
      renderer.renderer.domElement.focus();
    }
  };

  let lastSubmittedRunKey = "";
  let lastSyncedRelayCount = 0;

  const flushCurrentRunProgress = (keepalive = false) => {
    if (world.mode !== "quest" || world.outcome !== "none" || world.score <= 0) return;
    const relaysClaimed = world.relays.filter((r) => r.claimed).length;
    leaderboardUi.syncLiveProgress(
      {
        score: world.score,
        mode: world.mode,
        relaysClaimed,
        maxCombo: world.maxCombo,
      },
      { force: true, keepalive }
    );
  };

  const startGame = (mode: GameMode) => {
    flushCurrentRunProgress(false);
    audio.unlock();
    void requestMobileLandscape();
    clearHeldInputs();
    lastSubmittedRunKey = "";
    lastSyncedRelayCount = 0;
    leaderboardUi.resetLiveSyncState();
    resetRun(world, mode);
    hud.sync(world);
    if (renderer) {
      renderer.ensureWorldGlbsLoaded();
      renderer.snapCameraToGameplay(world);
      focusCanvas();
    } else {
      void rendererReady.then((r) => {
        r.ensureWorldGlbsLoaded();
        if (world.gameState === "playing") {
          r.snapCameraToGameplay(world);
          focusCanvas();
        }
      });
    }
  };

  const pauseGame = () => {
    if (world.gameState !== "playing") return;
    flushCurrentRunProgress(false);
    clearHeldInputs();
    setGameState(world, "paused");
    document.exitPointerLock?.();
    hud.sync(world);
  };

  const resumeGame = () => {
    if (world.gameState !== "paused") return;
    audio.unlock();
    void requestMobileLandscape();
    clearHeldInputs();
    setGameState(world, "playing");
    focusCanvas();
    hud.sync(world);
  };

  const returnToTitle = () => {
    flushCurrentRunProgress(false);
    clearHeldInputs();
    setGameState(world, "title");
    document.exitPointerLock?.();
    hud.sync(world);
  };

  const leaderboardUi = new LeaderboardUiController({
    onPlayerUpdated: (player) => {
      if (player.bestScore > world.bestScore) {
        world.bestScore = player.bestScore;
        saveBestScore(player.bestScore);
      }
      hud.setPlayerRank(player.rank);
      hud.sync(world);
    },
    onStartFlight: (mode) => startGame(mode),
    onRouteChanged: (isLeaderboardOpen) => {
      if (isLeaderboardOpen && world.gameState === "playing") {
        pauseGame();
      }
      if (isLeaderboardOpen && world.gameState === "gameover") {
        setGameState(world, "title");
        hud.sync(world);
      }
    },
  });

  const hud = new SunwingHud({
    onStart: (mode) => {
      void leaderboardUi.ensureCallsignAndLaunch(mode);
    },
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

  const pwa = new PwaController();
  void leaderboardUi.init();

  // Keyboard Controls (WASD / Arrows Steer, Space/Shift Boost, F Fire, Q Barrel Roll, C Camera, M Mute, Esc/P Pause, R Restart)
  const onKeyDown = (ev: KeyboardEvent) => {
    if (leaderboardUi.isBlockingGameHotkeys() || pwa.isBlockingHotkeys()) return;
    const code = ev.code;

    // Title screen Enter/Space start handshake
    if (world.gameState === "title" && (code === "Enter" || code === "Space")) {
      ev.preventDefault();
      void leaderboardUi.ensureCallsignAndLaunch("quest");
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
    if (document.hidden) {
      clearHeldInputs();
      flushCurrentRunProgress(true);
    }
  });
  window.addEventListener("pagehide", () => {
    flushCurrentRunProgress(true);
  });

  // Canvas pointer click fires during active flight (mouse or open-sky tap)
  stageEl.addEventListener("pointerdown", (ev: PointerEvent) => {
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
  stageEl.addEventListener("contextmenu", (ev: MouseEvent) => {
    ev.preventDefault();
  });
  window.addEventListener("pointerup", (ev: PointerEvent) => {
    if (ev.pointerId === stickPointerId || ev.pointerId === shootPointerId || ev.pointerId === boostPointerId || ev.pointerId === dodgePointerId) {
      return;
    }
    input.fire = false;
    input.barrelRoll = false;
  });

  // Smooth multi-touch Analog Flight Thumbstick (Pointer Capture so left & right thumbs never collide!)
  if (stickZone && stickKnob) {
    const updateStickFromEvent = (ev: PointerEvent) => {
      const rect = stickZone.getBoundingClientRect();
      const cx = rect.left + rect.width * 0.5;
      const cy = rect.top + rect.height * 0.5;
      const maxR = Math.max(24, Math.min(rect.width, rect.height) * 0.36);
      const mapped = mapRotatedPointerDelta(ev.clientX - cx, ev.clientY - cy, isMobileRotated);
      let dx = mapped.dx;
      let dy = mapped.dy;
      const dist = Math.hypot(dx, dy);
      if (dist > maxR) {
        dx = (dx / dist) * maxR;
        dy = (dy / dist) * maxR;
      }
      stickKnob.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0)`;

      // Apply comfortable deadzone + smooth non-linear sensitivity curve for feather-light steering
      const shapeAxis = (raw: number): number => {
        const abs = Math.abs(raw);
        if (abs < 0.12) return 0;
        const norm = (abs - 0.12) / 0.88;
        return Math.sign(raw) * Math.pow(norm, 1.25);
      };

      // Left drag (-dx) -> +turnAxis (turn left); Up drag (-dy) -> +pitchAxis (pitch up)
      input.turnAxis = shapeAxis(-dx / maxR);
      input.pitchAxis = shapeAxis(-dy / maxR);
    };

    const releaseStick = (ev: PointerEvent) => {
      if (ev.pointerId !== stickPointerId) return;
      stickPointerId = null;
      input.turnAxis = 0;
      input.pitchAxis = 0;
      stickZone.classList.remove("is-active");
      stickKnob.style.transform = "translate3d(0, 0, 0)";
    };

    stickZone.addEventListener("pointerdown", (ev: PointerEvent) => {
      if (world.gameState !== "playing") return;
      ev.preventDefault();
      ev.stopPropagation();
      audio.unlock();
      stickPointerId = ev.pointerId;
      try { stickZone.setPointerCapture(ev.pointerId); } catch { /* ignore */ }
      stickZone.classList.add("is-active");
      updateStickFromEvent(ev);
    });
    stickZone.addEventListener("pointermove", (ev: PointerEvent) => {
      if (ev.pointerId !== stickPointerId) return;
      ev.preventDefault();
      updateStickFromEvent(ev);
    });
    stickZone.addEventListener("pointerup", releaseStick);
    stickZone.addEventListener("pointercancel", releaseStick);
    stickZone.addEventListener("lostpointercapture", releaseStick);
  }

  // Dedicated Right-Thumb Shoot, Boost, and Dodge Buttons
  if (btnTouchShoot) {
    const releaseShoot = (ev: PointerEvent) => {
      if (ev.pointerId !== shootPointerId) return;
      shootPointerId = null;
      input.fire = false;
      btnTouchShoot.classList.remove("is-pressed");
    };
    btnTouchShoot.addEventListener("pointerdown", (ev: PointerEvent) => {
      if (world.gameState !== "playing") return;
      ev.preventDefault();
      ev.stopPropagation();
      audio.unlock();
      shootPointerId = ev.pointerId;
      try { btnTouchShoot.setPointerCapture(ev.pointerId); } catch { /* ignore */ }
      btnTouchShoot.classList.add("is-pressed");
      input.justFired = true;
      input.fire = true;
    });
    btnTouchShoot.addEventListener("pointerup", releaseShoot);
    btnTouchShoot.addEventListener("pointercancel", releaseShoot);
    btnTouchShoot.addEventListener("lostpointercapture", releaseShoot);
  }

  if (btnTouchBoost) {
    const releaseBoost = (ev: PointerEvent) => {
      if (ev.pointerId !== boostPointerId) return;
      boostPointerId = null;
      input.boost = false;
      btnTouchBoost.classList.remove("is-pressed");
    };
    btnTouchBoost.addEventListener("pointerdown", (ev: PointerEvent) => {
      if (world.gameState !== "playing") return;
      ev.preventDefault();
      ev.stopPropagation();
      audio.unlock();
      boostPointerId = ev.pointerId;
      try { btnTouchBoost.setPointerCapture(ev.pointerId); } catch { /* ignore */ }
      btnTouchBoost.classList.add("is-pressed");
      input.justBoosted = true;
      input.boost = true;
    });
    btnTouchBoost.addEventListener("pointerup", releaseBoost);
    btnTouchBoost.addEventListener("pointercancel", releaseBoost);
    btnTouchBoost.addEventListener("lostpointercapture", releaseBoost);
  }

  if (btnTouchDodge) {
    const releaseDodge = (ev: PointerEvent) => {
      if (ev.pointerId !== dodgePointerId) return;
      dodgePointerId = null;
      input.barrelRoll = false;
      btnTouchDodge.classList.remove("is-pressed");
    };
    btnTouchDodge.addEventListener("pointerdown", (ev: PointerEvent) => {
      if (world.gameState !== "playing") return;
      ev.preventDefault();
      ev.stopPropagation();
      audio.unlock();
      dodgePointerId = ev.pointerId;
      try { btnTouchDodge.setPointerCapture(ev.pointerId); } catch { /* ignore */ }
      btnTouchDodge.classList.add("is-pressed");
      input.justBarrelRolled = true;
      input.barrelRoll = true;
    });
    btnTouchDodge.addEventListener("pointerup", releaseDodge);
    btnTouchDodge.addEventListener("pointercancel", releaseDodge);
    btnTouchDodge.addEventListener("lostpointercapture", releaseDodge);
  }

  // Live ResizeObserver + orientation listeners for instant smooth rotation resizing
  const resizeObserver = new ResizeObserver(() => renderer?.resize());
  resizeObserver.observe(stageEl);
  window.addEventListener("orientationchange", () => {
    window.setTimeout(() => renderer?.resize(), 60);
  });
  screen.orientation?.addEventListener?.("change", () => renderer?.resize());

  // Support `?autostart=1` query flag to jump straight into active flight
  const params = new URLSearchParams(window.location.search || "");
  if (params.get("autostart") === "1") {
    resetRun(world, "quest");
  }

  // Initial HUD sync immediately before 3D engine finishes streaming
  hud.sync(world);

  // Lazily load the Three.js 3D renderer chunk right after first paint so the Title Screen & Leaderboard are instant
  void import("./game/renderer").then(({ SunwingRenderer }) => {
    const activeRenderer = new SunwingRenderer(stageEl);
    renderer = activeRenderer;
    rendererReadyResolve(activeRenderer);

    if (world.gameState === "playing") {
      activeRenderer.ensureWorldGlbsLoaded();
      activeRenderer.snapCameraToGameplay(world);
      focusCanvas();
    }

    let lastTime = performance.now();
    let lastSavedBest = world.bestScore;

    const tick = () => {
      const now = performance.now();
      const rawDt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;

      stepSimulation(world, input, rawDt);
      activeRenderer.renderFrame(world, rawDt);
      audio.handleEvents(world.events);
      audio.updateContinuous(world.gameState, world.player.speed, world.phase);
      hud.sync(world, activeRenderer.computeGuidance(world));

      if (world.bestScore > lastSavedBest) {
        lastSavedBest = world.bestScore;
        saveBestScore(lastSavedBest);
      }

      if (world.gameState === "playing" && world.mode === "quest" && world.outcome === "none" && world.score > 0) {
        const relaysClaimed = world.relays.filter((r) => r.claimed).length;
        const relayAdvanced = relaysClaimed > lastSyncedRelayCount;
        if (relayAdvanced) {
          lastSyncedRelayCount = relaysClaimed;
        }
        leaderboardUi.syncLiveProgress(
          {
            score: world.score,
            mode: world.mode,
            relaysClaimed,
            maxCombo: world.maxCombo,
          },
          { force: relayAdvanced }
        );
      }

      if (world.gameState === "gameover" && world.runSummary) {
        const runKey = `${world.runSummary.outcome}:${world.runSummary.score}:${world.runSummary.elapsedSec.toFixed(2)}`;
        if (lastSubmittedRunKey !== runKey) {
          lastSubmittedRunKey = runKey;
          void leaderboardUi.handleRunFinished(world.runSummary);
        }
      }

      activeRenderer.scheduleNextFrame(tick);
    };

    tick();
  }).catch((err) => {
    console.error("Failed to initialize 3D flight engine:", err);
  });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", bootstrap, { once: true });
} else {
  bootstrap();
}
