import { CITADEL_POS } from "../game/sim";
import type { GameMode, GuidanceState, SimWorldState } from "../game/types";

export interface HudCallbacks {
  onStart: (mode: GameMode) => void;
  onResume: () => void;
  onPause: () => void;
  onRestart: () => void;
  onReturnTitle: () => void;
  onToggleCamera: () => void;
  onToggleMute: () => boolean;
}

function makeFeatherSvg(state: "full" | "damaged" | "empty"): string {
  const fill =
    state === "full" ? "#ECC054" : state === "damaged" ? "#E85D3C" : "rgba(255,255,255,0.08)";
  const stroke =
    state === "full" ? "#FFF2C2" : state === "damaged" ? "#FFB49A" : "rgba(248,240,224,0.34)";
  const quill = state === "empty" ? "rgba(248,240,224,0.22)" : "#1A1510";
  return `<svg class="feather-socket" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M19.5 3.5C13.8 3.7 8.4 7.3 5.5 13.6L4 19.5L9.9 18C16.2 15.1 19.8 9.7 20 4C20 3.7 19.8 3.5 19.5 3.5Z" fill="${fill}" stroke="#0D111C" stroke-width="2.2" stroke-linejoin="round"/>
    <path d="M19.5 3.5C13.8 3.7 8.4 7.3 5.5 13.6L4 19.5L9.9 18C16.2 15.1 19.8 9.7 20 4C20 3.7 19.8 3.5 19.5 3.5Z" fill="none" stroke="${stroke}" stroke-width="1"/>
    <path d="M5.5 18.2L16.5 7.2" stroke="${quill}" stroke-width="1.3" stroke-linecap="round"/>
  </svg>`;
}

function makeRelayDiamondSvg(claimed: boolean): string {
  const fill = claimed ? "#ECC054" : "rgba(255, 255, 255, 0.08)";
  const inner = claimed ? "#FFF5CC" : "rgba(244, 196, 83, 0.25)";
  const stroke = claimed ? "#FFE494" : "rgba(244, 196, 83, 0.45)";
  return `<svg class="relay-diamond-svg" viewBox="0 0 24 26" aria-hidden="true">
    <polygon points="12,1.5 22,13 12,24.5 2,13" fill="${fill}" stroke="#0C101A" stroke-width="2.2"/>
    <polygon points="12,1.5 22,13 12,24.5 2,13" fill="none" stroke="${stroke}" stroke-width="1.2"/>
    <polygon points="12,6.5 17,13 12,19.5 7,13" fill="${inner}"/>
  </svg>`;
}

function formatTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, "0")}`;
}

/**
 * World-Matched Aviation HUD & Game Shell Controller:
 * Updates DOM refs directly (throttled/diffed so zero unnecessary layout thrashing).
 */
export class SunwingHud {
  private readonly hudRoot: HTMLElement;
  private readonly lowHpVignette: HTMLElement;
  private readonly titleBestLine: HTMLElement;

  // Vitality & Surge
  private readonly vitalitySockets: HTMLElement;
  private readonly surgeFill: HTMLElement;
  private readonly surgeGhost: HTMLElement;
  private readonly surgePct: HTMLElement;

  // Top-center Objective
  private readonly objectiveLabel: HTMLElement;
  private readonly objectiveValue: HTMLElement;
  private readonly objectiveHint: HTMLElement;
  private readonly relaySockets: HTMLElement;
  private readonly bossCoresRow: HTMLElement;

  // Top-right Score & Controls
  private readonly scoreNum: HTMLElement;
  private readonly comboReadout: HTMLElement;
  private readonly btnCamera: HTMLButtonElement;
  private readonly btnMute: HTMLButtonElement;

  // Waypoint, Aim Lock, Callout, Quick Controls & Telemetry
  private readonly waypointEl: HTMLElement;
  private readonly waypointArrow: HTMLElement;
  private readonly waypointLabel: HTMLElement;
  private readonly reticleWrap: HTMLElement;
  private readonly quickControlsEl: HTMLElement;
  private readonly calloutEl: HTMLElement;
  private readonly calloutTitle: HTMLElement;
  private readonly calloutSub: HTMLElement;
  private readonly maneuverCue: HTMLElement;
  private readonly speedVal: HTMLElement;
  private readonly altVal: HTMLElement;

  // Circular Radar Canvas
  private readonly radarCanvas: HTMLCanvasElement;
  private readonly radarCtx: CanvasRenderingContext2D;

  // Outcome modal
  private readonly outcomeTitle: HTMLElement;
  private readonly outcomeSub: HTMLElement;
  private readonly outcomeStat1Label: HTMLElement;
  private readonly outcomeStat1Val: HTMLElement;
  private readonly outcomeStat2Label: HTMLElement;
  private readonly outcomeStat2Val: HTMLElement;
  private readonly outcomeStat3Label: HTMLElement;
  private readonly outcomeStat3Val: HTMLElement;
  private readonly btnOutcomeReplay: HTMLButtonElement;

  // Diff cache so we only rebuild SVG markup when discrete integers change
  private lastHp = -1;
  private lastRelaysMask = -1;
  private lastPhase = -1;
  private lastCores = -1;
  private lastScore = -1;
  private lastCombo = -1;
  private lastSpeed = -1;
  private lastAlt = -1;
  private lastGameState = "";
  private lastOutcome = "";
  private lastBest = -1;

  constructor(private readonly callbacks: HudCallbacks) {
    const byId = <T extends HTMLElement>(id: string): T => {
      const el = document.getElementById(id);
      if (!el) throw new Error(`Missing HUD element #${id}`);
      return el as T;
    };

    this.hudRoot = byId("game-hud");
    this.lowHpVignette = byId("low-hp-vignette");
    this.titleBestLine = byId("title-best-line");

    this.vitalitySockets = byId("vitality-sockets");
    this.surgeFill = byId("surge-fill");
    this.surgeGhost = byId("surge-ghost");
    this.surgePct = byId("surge-pct");

    this.objectiveLabel = byId("objective-label");
    this.objectiveValue = byId("objective-value");
    this.objectiveHint = byId("objective-hint");
    this.relaySockets = byId("relay-sockets");
    this.bossCoresRow = byId("boss-cores-row");

    this.scoreNum = byId("hud-score");
    this.comboReadout = byId("hud-combo");
    this.btnCamera = byId<HTMLButtonElement>("btn-hud-camera");
    this.btnMute = byId<HTMLButtonElement>("btn-hud-mute");

    this.waypointEl = byId("target-waypoint");
    this.waypointArrow = byId("waypoint-arrow");
    this.waypointLabel = byId("waypoint-label");
    this.reticleWrap = byId("center-reticle-wrap");
    this.quickControlsEl = byId("quick-controls-hint");
    this.calloutEl = byId("cinema-callout");
    this.calloutTitle = byId("cinema-callout-title");
    this.calloutSub = byId("cinema-callout-sub");
    this.maneuverCue = byId("maneuver-cue");
    this.speedVal = byId("hud-speed");
    this.altVal = byId("hud-alt");

    this.radarCanvas = byId<HTMLCanvasElement>("sky-radar");
    this.radarCtx = this.radarCanvas.getContext("2d")!;

    this.outcomeTitle = byId("outcome-title");
    this.outcomeSub = byId("outcome-subtitle");
    this.outcomeStat1Label = byId("outcome-stat-1-label");
    this.outcomeStat1Val = byId("outcome-stat-1-val");
    this.outcomeStat2Label = byId("outcome-stat-2-label");
    this.outcomeStat2Val = byId("outcome-stat-2-val");
    this.outcomeStat3Label = byId("outcome-stat-3-label");
    this.outcomeStat3Val = byId("outcome-stat-3-val");
    this.btnOutcomeReplay = byId<HTMLButtonElement>("btn-outcome-replay");

    this.wireButtons();
  }

  private wireButtons(): void {
    const bind = (id: string, fn: () => void) => {
      const btn = document.getElementById(id) as HTMLButtonElement | null;
      if (!btn) return;
      btn.addEventListener("click", (e) => {
        (e.currentTarget as HTMLButtonElement).blur();
        fn();
      });
    };

    bind("btn-start-quest", () => this.callbacks.onStart("quest"));
    bind("btn-start-free", () => this.callbacks.onStart("freeflight"));

    bind("btn-hud-camera", () => this.callbacks.onToggleCamera());
    bind("btn-hud-mute", () => {
      const muted = this.callbacks.onToggleMute();
      this.syncMuteButton(muted);
    });
    bind("btn-hud-pause", () => this.callbacks.onPause());
    bind("btn-hud-restart", () => this.callbacks.onRestart());

    bind("btn-pause-resume", () => this.callbacks.onResume());
    bind("btn-pause-restart", () => this.callbacks.onRestart());
    bind("btn-pause-title", () => this.callbacks.onReturnTitle());

    bind("btn-outcome-replay", () => this.callbacks.onRestart());
    bind("btn-outcome-title", () => this.callbacks.onReturnTitle());
  }

  public syncMuteButton(muted: boolean): void {
    this.btnMute.setAttribute("aria-pressed", muted ? "true" : "false");
    this.btnMute.setAttribute("aria-label", muted ? "Unmute Audio (M)" : "Mute Audio (M)");
    this.btnMute.title = muted ? "Unmute Audio (M)" : "Mute Audio (M)";
  }

  public syncCameraButton(isCinema: boolean): void {
    this.btnCamera.setAttribute("aria-pressed", isCinema ? "true" : "false");
    this.btnCamera.setAttribute(
      "aria-label",
      isCinema ? "Switch to Chase Camera (C)" : "Switch to Cinema Camera (C)"
    );
  }

  public sync(world: SimWorldState, guidance?: GuidanceState): void {
    // 1. Sync body data-state + test hooks
    if (this.lastGameState !== world.gameState) {
      this.lastGameState = world.gameState;
      document.body.dataset.state = world.gameState;
    }

    const claimedCount = world.relays.filter((r) => r.claimed).length;
    this.hudRoot.dataset.phase = String(world.phase);
    this.hudRoot.dataset.relays = String(claimedCount);
    this.hudRoot.dataset.score = String(Math.round(world.score));
    this.hudRoot.dataset.hp = String(world.player.hp);

    if (this.lastBest !== Math.round(world.bestScore)) {
      this.lastBest = Math.round(world.bestScore);
      this.titleBestLine.textContent =
        this.lastBest > 0 ? `BEST SCORE · ${this.lastBest.toLocaleString()}` : "";
    }

    // 2. Low-HP vignette
    const critical =
      world.gameState === "playing" && world.mode === "quest" && world.player.hp <= 1;
    this.lowHpVignette.classList.toggle("is-critical", critical);

    // 3. Wing Vitality Sockets (only re-render when HP changes)
    if (this.lastHp !== world.player.hp) {
      this.lastHp = world.player.hp;
      let html = "";
      for (let i = 0; i < world.player.maxHp; i++) {
        const st =
          i < world.player.hp ? (world.player.hp === 1 ? "damaged" : "full") : "empty";
        html += makeFeatherSvg(st);
      }
      this.vitalitySockets.innerHTML = html;
    }

    // 4. Solar Surge Boost Bar + Trailing Ghost Bar (compositor scaleX only!)
    const surgeFrac = Math.max(0, Math.min(1, world.player.boostEnergy / 100));
    const ghostFrac = Math.max(0, Math.min(1, world.player.boostGhost / 100));
    this.surgeFill.style.transform = `scaleX(${surgeFrac.toFixed(3)})`;
    this.surgeGhost.style.transform = `scaleX(${ghostFrac.toFixed(3)})`;
    this.surgePct.textContent = `${Math.round(world.player.boostEnergy)}%`;

    // 5. Objective strip (Relays in Phase 1-2 -> Stan Apex Cores in Phase 3)
    const relayMask = world.relays.reduce((acc, r, idx) => acc | (r.claimed ? 1 << idx : 0), 0);
    if (
      this.lastPhase !== world.phase ||
      this.lastRelaysMask !== relayMask ||
      this.lastCores !== world.boss.coresRemaining
    ) {
      this.lastPhase = world.phase;
      this.lastRelaysMask = relayMask;
      this.lastCores = world.boss.coresRemaining;

      if (world.phase < 3) {
        this.objectiveLabel.textContent = "GOLD RINGS";
        this.objectiveValue.textContent = `${claimedCount} / ${world.relays.length}`;
        this.objectiveHint.textContent =
          world.mode === "freeflight"
            ? "Explore freely or fly through gold rings"
            : "Fly through the next gold ring";
        this.relaySockets.classList.remove("is-hidden");
        this.bossCoresRow.classList.remove("is-active");
        this.relaySockets.innerHTML = world.relays
          .map((r) => makeRelayDiamondSvg(r.claimed))
          .join("");
      } else {
        this.objectiveLabel.textContent = "BOSS CRYSTALS";
        this.objectiveValue.textContent = `${world.boss.coresRemaining} / ${world.boss.totalCores}`;
        this.objectiveHint.textContent = "Shoot the glowing crystals around the T-Rex";
        this.relaySockets.classList.add("is-hidden");
        this.bossCoresRow.classList.add("is-active");
        let pips = "";
        for (let c = 0; c < world.boss.totalCores; c++) {
          pips += `<span class="boss-core-pip ${c < world.boss.coresRemaining ? "is-intact" : ""}"></span>`;
        }
        this.bossCoresRow.innerHTML = pips;
      }
    }

    // 6. Score & Combo
    const scoreInt = Math.round(world.score);
    if (this.lastScore !== scoreInt) {
      this.lastScore = scoreInt;
      this.scoreNum.textContent = scoreInt.toLocaleString();
    }
    if (this.lastCombo !== world.combo) {
      this.lastCombo = world.combo;
      this.comboReadout.textContent = world.combo > 1 ? `x${world.combo}` : "";
    }

    // 7. Airspeed (knots) & Altitude (meters)
    const knots = Math.round(world.player.speed * 3.4);
    if (this.lastSpeed !== knots) {
      this.lastSpeed = knots;
      this.speedVal.textContent = String(knots);
    }
    const alt = Math.round(world.player.pos.y);
    if (this.lastAlt !== alt) {
      this.lastAlt = alt;
      this.altVal.textContent = String(alt);
    }

    // 8. On-Screen Waypoint, Aim-Lock Reticle, Quick Controls & Callout Cues
    if (guidance && world.gameState === "playing" && guidance.hasTarget) {
      this.waypointEl.classList.add("is-visible");
      this.waypointEl.classList.toggle("is-offscreen", guidance.offscreen);
      this.waypointEl.classList.toggle("is-crystal", guidance.targetKind === "crystal");
      this.waypointEl.style.transform = `translate3d(${Math.round(guidance.screenX)}px, ${Math.round(guidance.screenY)}px, 0) translate(-50%, -50%)`;
      if (guidance.offscreen) {
        this.waypointArrow.style.transform = `rotate(${guidance.angleRad.toFixed(3)}rad)`;
      }
      this.waypointLabel.textContent = `${guidance.label} · ${guidance.distanceM}M`;
    } else {
      this.waypointEl.classList.remove("is-visible");
    }

    this.reticleWrap.classList.toggle(
      "is-locked",
      Boolean(guidance && world.gameState === "playing" && guidance.aimLocked)
    );

    const showQuickControls = world.gameState === "playing" && world.elapsedSec < 12;
    this.quickControlsEl.classList.toggle("is-visible", showQuickControls);

    const showCallout = world.gameState === "playing" && world.calloutTimer > 0 && world.calloutText !== "";
    this.calloutEl.classList.toggle("is-visible", showCallout);
    if (showCallout) {
      this.calloutTitle.textContent = world.calloutText;
      this.calloutSub.textContent = world.calloutSub;
    }

    const showThreatCue =
      world.gameState === "playing" &&
      Boolean(guidance?.incomingThreat) &&
      world.maneuverTimer <= 0;
    const showManeuver =
      world.gameState === "playing" &&
      ((world.maneuverTimer > 0 && world.maneuverCue !== "") || showThreatCue);
    this.maneuverCue.classList.toggle("is-visible", showManeuver);
    this.maneuverCue.classList.toggle("is-danger", showThreatCue);
    if (showThreatCue) {
      this.maneuverCue.textContent = "INCOMING! PRESS Q TO DODGE";
    } else if (showManeuver) {
      this.maneuverCue.textContent = world.maneuverCue;
    }

    // 9. Outcome Modal (frozen immutable snapshot on Victory or Defeat)
    if (world.gameState === "gameover" && world.runSummary && this.lastOutcome !== `${world.outcome}:${world.runSummary.score}`) {
      this.lastOutcome = `${world.outcome}:${world.runSummary.score}`;
      const sum = world.runSummary;
      const isWin = sum.outcome === "victory";
      this.outcomeTitle.textContent = isWin ? "You Win!" : "Flight Over";
      this.outcomeTitle.classList.toggle("is-defeat", !isWin);
      this.outcomeSub.textContent = isWin
        ? "You broke the shield and defeated the giant T-Rex!"
        : "Your health ran out. Give it another shot!";
      this.outcomeStat1Label.textContent = "SCORE / BEST";
      this.outcomeStat1Val.textContent = `${sum.score.toLocaleString()} / ${sum.bestScore.toLocaleString()}`;
      this.outcomeStat2Label.textContent = isWin ? "TIME" : "GOLD RINGS";
      this.outcomeStat2Val.textContent = isWin
        ? formatTime(sum.elapsedSec)
        : `${sum.relaysClaimed} / ${sum.totalRelays}`;
      this.outcomeStat3Label.textContent = isWin ? "BEST COMBO" : "CRYSTALS LEFT";
      this.outcomeStat3Val.textContent = isWin
        ? `x${sum.maxCombo}`
        : `${sum.totalCores - sum.coresDestroyed} / ${sum.totalCores}`;
      this.btnOutcomeReplay.textContent = isWin ? "Play Again" : "Try Again";
    } else if (world.gameState !== "gameover") {
      this.lastOutcome = "";
    }

    // 10. Heading-up Sky Radar
    if (world.gameState === "playing") {
      this.drawRadar(world);
    }
  }

  private drawRadar(world: SimWorldState): void {
    const ctx = this.radarCtx;
    const w = this.radarCanvas.width;
    const h = this.radarCanvas.height;
    const cx = w * 0.5;
    const cy = h * 0.5;
    const rad = cx - 6;
    const range = 220;

    ctx.clearRect(0, 0, w, h);

    // Subtle concentric range rings & crosshair
    ctx.strokeStyle = "rgba(244, 196, 83, 0.18)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, rad * 0.5, 0, Math.PI * 2);
    ctx.arc(cx, cy, rad, 0, Math.PI * 2);
    ctx.moveTo(cx, cy - rad);
    ctx.lineTo(cx, cy + rad);
    ctx.moveTo(cx - rad, cy);
    ctx.lineTo(cx + rad, cy);
    ctx.stroke();

    const p = world.player;
    const cosY = Math.cos(p.yaw);
    const sinY = Math.sin(p.yaw);

    const project = (wx: number, wz: number): [number, number] => {
      const dx = wx - p.pos.x;
      const dz = wz - p.pos.z;
      // Rotate into player-heading-up space (forward = -Z -> up on radar)
      const rx = dx * cosY - dz * sinY;
      const rz = dx * sinY + dz * cosY;
      const scale = rad / range;
      let px = rx * scale;
      let py = rz * scale;
      const len = Math.hypot(px, py);
      if (len > rad - 4) {
        px = (px / len) * (rad - 4);
        py = (py / len) * (rad - 4);
      }
      return [cx + px, cy + py];
    };

    // Plot Stan Citadel
    const [sx, sy] = project(CITADEL_POS.x, CITADEL_POS.z);
    ctx.fillStyle = world.phase === 3 ? "#ff5247" : "#f59e0b";
    ctx.beginPath();
    ctx.arc(sx, sy, 4.2, 0, Math.PI * 2);
    ctx.fill();

    // Plot unclaimed Golden TPU-8i Relays
    ctx.fillStyle = "#ffe18c";
    for (let i = 0; i < world.relays.length; i++) {
      const r = world.relays[i];
      if (r.claimed) continue;
      const [rx, ry] = project(r.pos.x, r.pos.z);
      ctx.save();
      ctx.translate(rx, ry);
      ctx.rotate(Math.PI * 0.25);
      ctx.fillRect(-3.2, -3.2, 6.4, 6.4);
      ctx.restore();
    }

    // Plot Enemies / Boss Cores
    for (let i = 0; i < world.enemies.length; i++) {
      const e = world.enemies[i];
      if (!e.alive || e.state === "ko") continue;
      const [ex, ey] = project(e.pos.x, e.pos.z);
      ctx.fillStyle = e.kind === "boss_core" ? "#ff3b30" : "#fb923c";
      ctx.beginPath();
      ctx.arc(ex, ey, e.kind === "boss_core" ? 3.5 : 2.5, 0, Math.PI * 2);
      ctx.fill();
    }

    // Player chevron in exact center pointing up
    ctx.fillStyle = "#fbf6eb";
    ctx.beginPath();
    ctx.moveTo(cx, cy - 5.5);
    ctx.lineTo(cx + 4.2, cy + 4);
    ctx.lineTo(cx, cy + 1.8);
    ctx.lineTo(cx - 4.2, cy + 4);
    ctx.closePath();
    ctx.fill();
  }
}
