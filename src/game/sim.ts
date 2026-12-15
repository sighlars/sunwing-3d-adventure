import type {
  CameraMode,
  EnemyEntity,
  FlightState,
  GameMode,
  GamePhase,
  GameState,
  InputState,
  Projectile,
  RelayRing,
  RunSummary,
  SimEvent,
  SimWorldState,
  Vec3,
} from "./types";

export const WORLD_RADIUS = 235;
export const OCEAN_Y = 0;
export const MIN_FLIGHT_ALTITUDE = 5.5;
export const MAX_FLIGHT_ALTITUDE = 98;
export const BASE_CRUISE_SPEED = 29;
export const BOOST_SPEED = 52;
export const MAX_DIVE_SPEED = 64;
export const MIN_SPEED = 18;
export const MAX_ATTACK_TOKENS = 3;

export const CITADEL_POS: Readonly<Vec3> = Object.freeze({ x: 0, y: 12, z: -125 });

/**
 * 6 monumentally placed Golden TPU-8i Solar Relay Sky-Rings forming a sweeping
 * scenic flight arc across the floating archipelago toward Stan's Sky-Citadel.
 * Ring 0 sits dead-ahead of the player's spawn so the opening sightline is electric.
 */
export const RELAY_LAYOUT: ReadonlyArray<{
  name: string;
  pos: Vec3;
  yaw: number;
}> = Object.freeze([
  { name: "Dawn Arch", pos: { x: 0, y: 27, z: 32 }, yaw: 0 },
  { name: "Canopy Gate", pos: { x: 74, y: 36, z: -16 }, yaw: -0.65 },
  { name: "Amber Spire", pos: { x: 96, y: 46, z: -102 }, yaw: -1.35 },
  { name: "Obsidian Rift", pos: { x: 24, y: 54, z: -195 }, yaw: -2.45 },
  { name: "Redwood Crown", pos: { x: -88, y: 42, z: -158 }, yaw: 2.15 },
  { name: "Solar Verge", pos: { x: -78, y: 32, z: -48 }, yaw: 0.78 },
]);

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function damp(current: number, target: number, lambda: number, dt: number): number {
  return lerp(current, target, 1 - Math.exp(-lambda * Math.max(0, dt)));
}

export function wrapAngle(rad: number): number {
  let a = (rad + Math.PI) % (Math.PI * 2);
  if (a < 0) a += Math.PI * 2;
  return a - Math.PI;
}

export function dist3(a: Vec3, b: Vec3): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return Math.hypot(dx, dy, dz);
}

/** Forward unit vector from yaw (0 = -Z) and pitch (+ = up) */
export function forwardFromYawPitch(yaw: number, pitch: number): Vec3 {
  const cp = Math.cos(pitch);
  return {
    x: -Math.sin(yaw) * cp,
    y: Math.sin(pitch),
    z: -Math.cos(yaw) * cp,
  };
}

export function createEmptyInput(): InputState {
  return {
    pitchUp: false,
    pitchDown: false,
    turnLeft: false,
    turnRight: false,
    boost: false,
    fire: false,
    barrelRoll: false,
    justFired: false,
    justBarrelRolled: false,
    justBoosted: false,
  };
}

export function createInitialPlayer(): FlightState {
  return {
    pos: { x: 0, y: 28, z: 112 },
    vel: { x: 0, y: 0, z: -BASE_CRUISE_SPEED },
    yaw: 0, // Facing directly -Z toward Dawn Arch & Colossus Stan!
    pitch: -0.015,
    roll: 0,
    speed: BASE_CRUISE_SPEED,
    targetSpeed: BASE_CRUISE_SPEED,
    boostEnergy: 100,
    boostGhost: 100,
    diveCharge: 0,
    surgeTimer: 0,
    barrelRollTimer: 0,
    barrelRollDir: 1,
    barrelRollCooldown: 0,
    invulnTimer: 0,
    flapPhase: 0,
    wingTuck: 0,
    fireCooldown: 0,
    hp: 5,
    maxHp: 5,
    hurtFlashTimer: 0,
  };
}

function createInitialRelays(): RelayRing[] {
  return RELAY_LAYOUT.map((r, idx) => ({
    id: idx + 1,
    name: r.name,
    pos: { ...r.pos },
    yaw: r.yaw,
    radius: 11.2,
    claimed: false,
    claimAnim: 0,
  }));
}

function spawnFlanker(id: number, angle: number, radius: number, alt: number): EnemyEntity {
  const cx = CITADEL_POS.x + Math.cos(angle) * radius;
  const cz = CITADEL_POS.z + Math.sin(angle) * radius;
  return {
    id,
    kind: "flanker",
    pos: { x: cx, y: alt, z: cz },
    vel: { x: 0, y: 0, z: 0 },
    yaw: angle + Math.PI * 0.5,
    pitch: 0,
    roll: 0,
    hp: 2,
    maxHp: 2,
    radius: 3.4,
    state: "orbit",
    stateTimer: 1.6 + (id % 3) * 0.9,
    telegraphProgress: 0,
    chargeDir: { x: 0, y: 0, z: -1 },
    orbitAngle: angle,
    orbitRadius: 40 + (id % 2) * 10,
    orbitHeightOffset: 4 + (id % 3) * 3,
    hasAttackToken: false,
    hitFlashTimer: 0,
    koTimer: 0,
    alive: true,
  };
}

function spawnCharger(id: number, angle: number, radius: number, alt: number): EnemyEntity {
  const cx = CITADEL_POS.x + Math.cos(angle) * radius;
  const cz = CITADEL_POS.z + Math.sin(angle) * radius;
  return {
    id,
    kind: "charger",
    pos: { x: cx, y: alt, z: cz },
    vel: { x: 0, y: 0, z: 0 },
    yaw: angle,
    pitch: 0,
    roll: 0,
    hp: 2,
    maxHp: 2,
    radius: 3.1,
    state: "patrol",
    stateTimer: 2.2 + (id % 3) * 0.7,
    telegraphProgress: 0,
    chargeDir: { x: 0, y: 0, z: -1 },
    orbitAngle: angle,
    orbitRadius: 56,
    orbitHeightOffset: 8,
    hasAttackToken: false,
    hitFlashTimer: 0,
    koTimer: 0,
    alive: true,
  };
}

function spawnBossCores(startId: number): EnemyEntity[] {
  const cores: EnemyEntity[] = [];
  for (let i = 0; i < 3; i++) {
    const angle = (i * Math.PI * 2) / 3;
    const orbitRadius = 31;
    const alt = CITADEL_POS.y + 24 + (i % 2) * 7;
    cores.push({
      id: startId + i,
      kind: "boss_core",
      pos: {
        x: CITADEL_POS.x + Math.cos(angle) * orbitRadius,
        y: alt,
        z: CITADEL_POS.z + Math.sin(angle) * orbitRadius,
      },
      vel: { x: 0, y: 0, z: 0 },
      yaw: angle,
      pitch: 0,
      roll: 0,
      hp: 3,
      maxHp: 3,
      radius: 4.5,
      state: "orbit",
      stateTimer: 0,
      telegraphProgress: 0,
      chargeDir: { x: 0, y: 0, z: -1 },
      orbitAngle: angle,
      orbitRadius,
      orbitHeightOffset: 24 + (i % 2) * 7,
      hasAttackToken: false,
      hitFlashTimer: 0,
      koTimer: 0,
      alive: true,
    });
  }
  return cores;
}

export function createInitialSimState(bestScore = 0): SimWorldState {
  const world: SimWorldState = {
    gameState: "title",
    mode: "quest",
    phase: 1,
    cameraMode: "chase",
    outcome: "none",
    elapsedSec: 0,
    worldTimeSec: 0,
    hitstopTimer: 0,
    timeScale: 1,
    endBeatTimer: 0,
    cameraTrauma: 0,
    score: 0,
    bestScore,
    combo: 1,
    comboTimer: 0,
    maxCombo: 1,
    enemiesDowned: 0,
    damageTaken: 0,
    calloutText: "",
    calloutSub: "",
    calloutTimer: 0,
    maneuverCue: "",
    maneuverTimer: 0,
    player: createInitialPlayer(),
    relays: createInitialRelays(),
    enemies: [],
    projectiles: [],
    shockwaves: [],
    boss: {
      pos: { ...CITADEL_POS },
      awakened: false,
      shieldActive: true,
      coresRemaining: 3,
      totalCores: 3,
      attackPhase: "idle",
      attackTimer: 5.0,
      telegraphProgress: 0,
      roarIntensity: 0,
      defeatTimer: 0,
    },
    nextEntityId: 100,
    respawnTimer: 0,
    runSummary: null,
    events: [],
  };

  // Seed 2 scenic outer patrol flankers far from spawn so opening 12s stay welcoming
  world.enemies.push(spawnFlanker(world.nextEntityId++, 0.6, 86, 44));
  world.enemies.push(spawnFlanker(world.nextEntityId++, -2.2, 92, 46));
  return world;
}

export function resetRun(world: SimWorldState, mode: GameMode = world.mode): void {
  const best = Math.max(world.bestScore, world.score);
  const cam = world.cameraMode;
  const fresh = createInitialSimState(best);
  Object.assign(world, fresh);
  world.mode = mode;
  world.cameraMode = cam;
  world.gameState = "playing";
  world.calloutText = mode === "freeflight" ? "FREE FLIGHT" : "FLY THROUGH 6 GOLD RINGS";
  world.calloutSub =
    mode === "freeflight"
      ? "Fly freely and explore the sky islands"
      : "Follow the golden arrow to each ring";
  world.calloutTimer = 3.6;
}

export function setGameState(world: SimWorldState, next: GameState): void {
  world.gameState = next;
}

export function toggleCameraMode(world: SimWorldState): CameraMode {
  world.cameraMode = world.cameraMode === "chase" ? "cinema" : "chase";
  return world.cameraMode;
}

/**
 * Pure helper returning the next objective target in 3D space so the on-screen
 * directional waypoint and 3D world highlight always guide the player cleanly.
 */
export function findNextObjectiveTarget(world: SimWorldState): {
  kind: "ring" | "crystal";
  pos: Vec3;
  label: string;
} | null {
  if (world.outcome !== "none") return null;
  const p = world.player.pos;

  // Phase 1 & 2 (or Free Flight): guide toward the nearest unclaimed gold ring
  if (world.phase < 3) {
    let bestRing: RelayRing | null = null;
    let bestDist = Infinity;
    for (let i = 0; i < world.relays.length; i++) {
      const r = world.relays[i];
      if (r.claimed) continue;
      const d = dist3(p, r.pos);
      if (d < bestDist) {
        bestDist = d;
        bestRing = r;
      }
    }
    if (bestRing) {
      return { kind: "ring", pos: bestRing.pos, label: "NEXT RING" };
    }
    return null;
  }

  // Phase 3: guide toward the nearest intact boss crystal orbiting the giant T-Rex
  let bestCore: EnemyEntity | null = null;
  let bestDist = Infinity;
  for (let i = 0; i < world.enemies.length; i++) {
    const e = world.enemies[i];
    if (!e.alive || e.state === "ko" || e.kind !== "boss_core") continue;
    const d = dist3(p, e.pos);
    if (d < bestDist) {
      bestDist = d;
      bestCore = e;
    }
  }
  if (bestCore) {
    return { kind: "crystal", pos: bestCore.pos, label: "SHOOT CRYSTAL" };
  }
  return null;
}

/**
 * Pure helper returning true when an enemy drone or boss crystal sits inside
 * the player's forward auto-aim cone so the center reticle can show instant lock-on feedback.
 */
export function hasAimLockTarget(world: SimWorldState): boolean {
  const p = world.player;
  const fwd = forwardFromYawPitch(p.yaw, p.pitch);
  for (let i = 0; i < world.enemies.length; i++) {
    const e = world.enemies[i];
    if (!e.alive || e.state === "ko") continue;
    const dx = e.pos.x - p.pos.x;
    const dy = e.pos.y - p.pos.y;
    const dz = e.pos.z - p.pos.z;
    const d = Math.hypot(dx, dy, dz);
    if (d < 4 || d > 155) continue;
    const dot = (dx * fwd.x + dy * fwd.y + dz * fwd.z) / d;
    if (dot > 0.94) return true;
  }
  return false;
}

function emit(world: SimWorldState, ev: SimEvent): void {
  world.events.push(ev);
}

function addScore(world: SimWorldState, basePoints: number): void {
  const pts = Math.round(basePoints * world.combo);
  world.score += pts;
  if (world.score > world.bestScore) {
    world.bestScore = world.score;
  }
  world.combo = Math.min(8, world.combo + 1);
  if (world.combo > world.maxCombo) {
    world.maxCombo = world.combo;
  }
  world.comboTimer = 8.5;
}

function countAttackTokens(world: SimWorldState): number {
  let count = 0;
  for (let i = 0; i < world.enemies.length; i++) {
    if (world.enemies[i].alive && world.enemies[i].hasAttackToken) {
      count++;
    }
  }
  return count;
}

function createRunSnapshot(world: SimWorldState, outcome: "victory" | "defeat"): RunSummary {
  const relaysClaimed = world.relays.filter((r) => r.claimed).length;
  const coresDestroyed = world.boss.totalCores - world.boss.coresRemaining;
  return {
    outcome,
    mode: world.mode,
    score: Math.round(world.score),
    bestScore: Math.round(Math.max(world.bestScore, world.score)),
    elapsedSec: world.elapsedSec,
    relaysClaimed,
    totalRelays: world.relays.length,
    coresDestroyed,
    totalCores: world.boss.totalCores,
    enemiesDowned: world.enemiesDowned,
    maxCombo: world.maxCombo,
    damageTaken: world.damageTaken,
  };
}

function triggerDefeat(world: SimWorldState): void {
  if (world.outcome !== "none") return;
  world.outcome = "defeat";
  world.timeScale = 0.28;
  world.endBeatTimer = 0.58;
  world.cameraTrauma = 1.0;
  world.runSummary = createRunSnapshot(world, "defeat");
  emit(world, { type: "defeat", pos: { ...world.player.pos } });
}

function triggerVictory(world: SimWorldState): void {
  if (world.outcome !== "none") return;
  world.outcome = "victory";
  world.boss.attackPhase = "defeated";
  world.boss.defeatTimer = 0.01;
  world.timeScale = 0.35;
  world.endBeatTimer = 1.15;
  world.cameraTrauma = 0.95;
  // Clear hostile bullets/shockwaves on victory
  for (let i = 0; i < world.projectiles.length; i++) {
    if (!world.projectiles[i].fromPlayer) world.projectiles[i].alive = false;
  }
  for (let i = 0; i < world.shockwaves.length; i++) {
    world.shockwaves[i].alive = false;
  }
  addScore(world, 2500);
  world.runSummary = createRunSnapshot(world, "victory");
  world.calloutText = "YOU WIN!";
  world.calloutSub = "You defeated the giant T-Rex!";
  world.calloutTimer = 3.5;
  emit(world, { type: "victory", pos: { ...world.boss.pos } });
}

export function applyPlayerDamage(world: SimWorldState, amount: number, sourcePos?: Vec3): boolean {
  if (world.mode === "freeflight") return false;
  if (world.outcome !== "none") return false;
  const p = world.player;
  if (p.barrelRollTimer > 0.1) {
    // Barrel roll deflects incoming attacks cleanly!
    world.maneuverCue = "BLOCKED! +150";
    world.maneuverTimer = 1.0;
    addScore(world, 150);
    emit(world, { type: "barrel_deflect", pos: { ...p.pos } });
    return false;
  }
  if (p.invulnTimer > 0) return false;

  p.hp = Math.max(0, p.hp - amount);
  world.damageTaken += amount;
  p.invulnTimer = 1.25;
  p.hurtFlashTimer = 0.28;
  world.combo = 1;
  world.comboTimer = 0;
  world.hitstopTimer = 0.055;
  world.cameraTrauma = Math.min(1, world.cameraTrauma + 0.68);
  emit(world, { type: "player_hurt", pos: sourcePos ? { ...sourcePos } : { ...p.pos }, value: amount });

  if (p.hp <= 0) {
    triggerDefeat(world);
  }
  return true;
}

function advancePhaseIfNeeded(world: SimWorldState): void {
  const claimed = world.relays.filter((r) => r.claimed).length;
  let nextPhase: GamePhase = 1;
  if (claimed >= world.relays.length) {
    nextPhase = 3;
  } else if (claimed >= 3) {
    nextPhase = 2;
  }

  if (nextPhase !== world.phase) {
    world.phase = nextPhase;
    world.cameraTrauma = Math.min(1, world.cameraTrauma + 0.42);
    if (nextPhase === 2) {
      world.boss.awakened = true;
      world.boss.attackTimer = 3.2;
      world.calloutText = "HALFWAY THERE · 3 RINGS LEFT";
      world.calloutSub = "Watch for red drones — Click or press F to shoot";
      world.calloutTimer = 4.0;
      // Add a Storm-Seeker Charger and another Flanker
      if (world.mode === "quest") {
        world.enemies.push(spawnCharger(world.nextEntityId++, 1.2, 85, 52));
        world.enemies.push(spawnFlanker(world.nextEntityId++, -0.9, 78, 42));
      }
    } else if (nextPhase === 3) {
      world.boss.awakened = true;
      world.boss.shieldActive = false;
      world.boss.attackTimer = 2.6;
      world.player.boostEnergy = 100;
      world.player.surgeTimer = 4.5;
      world.calloutText = "SHIELD BROKEN! BOSS FIGHT";
      world.calloutSub = "Shoot the 3 glowing crystals orbiting the giant T-Rex";
      world.calloutTimer = 4.5;
      world.maneuverCue = "FULL BOOST!";
      world.maneuverTimer = 2.4;
      // Spawn the 3 orbiting Boss Cores around Stan's Citadel
      const cores = spawnBossCores(world.nextEntityId);
      world.nextEntityId += cores.length;
      world.enemies.push(...cores);
      world.boss.coresRemaining = cores.length;
      if (world.mode === "quest") {
        world.enemies.push(spawnCharger(world.nextEntityId++, -1.8, 72, 54));
      }
    }
    emit(world, { type: "phase_changed", value: nextPhase, label: world.calloutText });
  }
}

function stepPlayerFlight(world: SimWorldState, input: InputState, dt: number): void {
  const p = world.player;
  const turnInput = (input.turnLeft ? 1 : 0) - (input.turnRight ? 1 : 0);
  const pitchInput = (input.pitchUp ? 1 : 0) - (input.pitchDown ? 1 : 0);

  // Barrel roll trigger (edge-triggered, Q key)
  if (p.barrelRollCooldown > 0) p.barrelRollCooldown = Math.max(0, p.barrelRollCooldown - dt);
  if (input.justBarrelRolled && p.barrelRollCooldown <= 0 && p.barrelRollTimer <= 0) {
    p.barrelRollTimer = 0.56;
    p.barrelRollDir = turnInput !== 0 ? Math.sign(turnInput) : 1;
    p.barrelRollCooldown = 1.35;
    p.invulnTimer = Math.max(p.invulnTimer, 0.48);
    world.maneuverCue = "DODGE ROLL";
    world.maneuverTimer = 0.9;
    emit(world, { type: "barrel_roll", pos: { ...p.pos } });
  }
  if (p.barrelRollTimer > 0) {
    p.barrelRollTimer = Math.max(0, p.barrelRollTimer - dt);
  }

  // Smooth arcade banking & pitch control
  const yawRate = 1.55;
  p.yaw = wrapAngle(p.yaw + turnInput * yawRate * dt);

  const targetPitch = pitchInput !== 0 ? clamp(p.pitch + pitchInput * 1.45 * dt, -0.72, 0.72) : damp(p.pitch, 0.0, 1.35, dt);
  p.pitch = clamp(targetPitch, -0.74, 0.74);

  const desiredRoll = clamp(turnInput * 0.68, -0.75, 0.75);
  p.roll = damp(p.roll, desiredRoll, 7.5, dt);

  // Dive-to-pullup momentum conversion (kinetic dive builds charge, pulling up unleashes Dive Boost!)
  if (p.pitch < -0.18) {
    p.diveCharge = clamp(p.diveCharge + (-p.pitch - 0.12) * 1.85 * dt, 0, 1);
  } else {
    if (p.diveCharge > 0.48 && p.pitch > 0.04) {
      p.surgeTimer = Math.max(p.surgeTimer, 2.2);
      p.boostEnergy = Math.min(100, p.boostEnergy + 22);
      p.diveCharge = 0;
      world.maneuverCue = "DIVE BOOST!";
      world.maneuverTimer = 1.4;
      world.cameraTrauma = Math.min(1, world.cameraTrauma + 0.18);
      emit(world, { type: "surge_triggered", pos: { ...p.pos } });
    } else {
      p.diveCharge = Math.max(0, p.diveCharge - 0.35 * dt);
    }
  }

  // Boost / Wingbeat Surge
  const isBoosting = (input.boost && p.boostEnergy > 4) || p.surgeTimer > 0;
  if (p.surgeTimer > 0) {
    p.surgeTimer = Math.max(0, p.surgeTimer - dt);
  }
  if (input.boost && p.surgeTimer <= 0) {
    p.boostEnergy = Math.max(0, p.boostEnergy - 28 * dt);
    if (input.justBoosted && p.boostEnergy > 6) {
      world.maneuverCue = "BOOST!";
      world.maneuverTimer = 0.85;
    }
  } else {
    const regenRate = world.phase === 3 ? 24 : 15;
    p.boostEnergy = Math.min(100, p.boostEnergy + regenRate * dt);
  }
  p.boostGhost = damp(p.boostGhost, p.boostEnergy, 3.2, dt);

  // Speed target combines cruise, dive gravity acceleration, and boost
  const diveAccel = -Math.sin(p.pitch) * 19;
  const phaseBonus = world.phase === 3 ? 4 : 0;
  const desiredSpeed = clamp(
    (isBoosting ? BOOST_SPEED : BASE_CRUISE_SPEED) + diveAccel + phaseBonus,
    MIN_SPEED,
    MAX_DIVE_SPEED
  );
  p.targetSpeed = desiredSpeed;
  p.speed = damp(p.speed, desiredSpeed, isBoosting ? 5.2 : 3.0, dt);

  // Velocity & position integration
  const fwd = forwardFromYawPitch(p.yaw, p.pitch);
  p.vel.x = fwd.x * p.speed;
  p.vel.y = fwd.y * p.speed;
  p.vel.z = fwd.z * p.speed;

  p.pos.x += p.vel.x * dt;
  p.pos.y += p.vel.y * dt;
  p.pos.z += p.vel.z * dt;

  // Gentle ocean-skim cushion (never unfair instant death from skimming water)
  if (p.pos.y < MIN_FLIGHT_ALTITUDE) {
    p.pos.y = MIN_FLIGHT_ALTITUDE;
    if (p.pitch < 0.04) p.pitch = damp(p.pitch, 0.08, 12, dt);
    // Water skimming charges boost slightly!
    p.boostEnergy = Math.min(100, p.boostEnergy + 12 * dt);
  } else if (p.pos.y > MAX_FLIGHT_ALTITUDE) {
    p.pos.y = MAX_FLIGHT_ALTITUDE;
    if (p.pitch > -0.04) p.pitch = damp(p.pitch, -0.08, 10, dt);
  }

  // Soft horizon boundary turn-back so the player never flies into an empty void
  const distFromCenter = Math.hypot(p.pos.x, p.pos.z + 60);
  if (distFromCenter > WORLD_RADIUS) {
    const toCenterYaw = Math.atan2(-p.pos.x, -(p.pos.z + 60));
    // Note: forward is (-sin(yaw), -cos(yaw)), so desired yaw has sin(y) = -dx, cos(y) = -dz
    const desiredReturnYaw = Math.atan2(p.pos.x, p.pos.z + 60);
    const diff = wrapAngle(desiredReturnYaw - p.yaw);
    p.yaw = wrapAngle(p.yaw + clamp(diff, -2.2 * dt, 2.2 * dt));
    const clampScale = WORLD_RADIUS / Math.max(distFromCenter, 0.001);
    p.pos.x *= clampScale;
    p.pos.z = (p.pos.z + 60) * clampScale - 60;
    void toCenterYaw;
  }

  // Wing flap cadence & aerodynamic wing tuck
  const flapFreq = isBoosting ? 7.8 : p.pitch > 0.14 ? 5.6 : 2.3;
  p.flapPhase += flapFreq * dt;
  const desiredTuck = clamp((p.speed - 36) / 24, 0, 1) * (p.pitch < -0.1 ? 1.0 : 0.45);
  p.wingTuck = damp(p.wingTuck, desiredTuck, 6.5, dt);

  // Timers
  if (p.invulnTimer > 0) p.invulnTimer = Math.max(0, p.invulnTimer - dt);
  if (p.hurtFlashTimer > 0) p.hurtFlashTimer = Math.max(0, p.hurtFlashTimer - dt);
  if (p.fireCooldown > 0) p.fireCooldown = Math.max(0, p.fireCooldown - dt);

  // Sonic Quill Pulse firing (edge or held with crisp cooldown)
  if ((input.justFired || input.fire) && p.fireCooldown <= 0) {
    p.fireCooldown = world.phase === 3 ? 0.16 : 0.22;
    const shotSpeed = p.speed + 92;
    // Soft aim-assist toward closest enemy inside a generous 18° forward cone
    const aimDir = { ...fwd };
    let bestDot = 0.94;
    let bestTarget: EnemyEntity | null = null;
    for (let i = 0; i < world.enemies.length; i++) {
      const e = world.enemies[i];
      if (!e.alive || e.state === "ko") continue;
      const dx = e.pos.x - p.pos.x;
      const dy = e.pos.y - p.pos.y;
      const dz = e.pos.z - p.pos.z;
      const d = Math.hypot(dx, dy, dz);
      if (d < 4 || d > 155) continue;
      const dot = (dx * fwd.x + dy * fwd.y + dz * fwd.z) / d;
      if (dot > bestDot) {
        bestDot = dot;
        bestTarget = e;
      }
    }
    if (bestTarget) {
      const dx = bestTarget.pos.x - p.pos.x;
      const dy = bestTarget.pos.y - p.pos.y;
      const dz = bestTarget.pos.z - p.pos.z;
      const d = Math.hypot(dx, dy, dz) || 1;
      aimDir.x = dx / d;
      aimDir.y = dy / d;
      aimDir.z = dz / d;
    }

    const proj: Projectile = {
      id: world.nextEntityId++,
      fromPlayer: true,
      pos: {
        x: p.pos.x + aimDir.x * 3.0,
        y: p.pos.y + aimDir.y * 3.0 - 0.2,
        z: p.pos.z + aimDir.z * 3.0,
      },
      vel: {
        x: aimDir.x * shotSpeed,
        y: aimDir.y * shotSpeed,
        z: aimDir.z * shotSpeed,
      },
      radius: 1.5,
      ttl: 1.75,
      maxTtl: 1.75,
      damage: 1,
      alive: true,
    };
    world.projectiles.push(proj);
    emit(world, { type: "player_fire", pos: { ...proj.pos } });
  }
}

function stepRelays(world: SimWorldState, dt: number): void {
  const p = world.player;
  for (let i = 0; i < world.relays.length; i++) {
    const r = world.relays[i];
    if (r.claimed) {
      r.claimAnim = Math.min(1, r.claimAnim + dt * 2.2);
      continue;
    }
    const d = dist3(p.pos, r.pos);
    if (d <= r.radius + 2.4) {
      r.claimed = true;
      r.claimAnim = 0.01;
      p.boostEnergy = 100;
      p.surgeTimer = Math.max(p.surgeTimer, 2.8);
      if (p.hp < p.maxHp) {
        p.hp = Math.min(p.maxHp, p.hp + 1);
      }
      world.hitstopTimer = 0.04;
      world.cameraTrauma = Math.min(1, world.cameraTrauma + 0.34);
      addScore(world, 500);
      const totalClaimed = world.relays.filter((x) => x.claimed).length;
      world.maneuverCue = `RING ${totalClaimed} / ${world.relays.length}!`;
      world.maneuverTimer = 1.6;
      emit(world, {
        type: "ring_claimed",
        pos: { ...r.pos },
        value: totalClaimed,
        label: r.name,
      });
      advancePhaseIfNeeded(world);
    }
  }
}

function damageEnemy(world: SimWorldState, enemy: EnemyEntity, damage: number): void {
  if (!enemy.alive || enemy.state === "ko") return;
  enemy.hp -= damage;
  enemy.hitFlashTimer = 0.09;
  if (enemy.hp <= 0) {
    enemy.hp = 0;
    enemy.state = "ko";
    enemy.koTimer = 0.42;
    enemy.hasAttackToken = false;
    world.hitstopTimer = enemy.kind === "boss_core" ? 0.065 : 0.04;
    world.cameraTrauma = Math.min(
      1,
      world.cameraTrauma + (enemy.kind === "boss_core" ? 0.65 : 0.35)
    );
    world.enemiesDowned += 1;

    if (enemy.kind === "boss_core") {
      world.boss.coresRemaining = Math.max(0, world.boss.coresRemaining - 1);
      addScore(world, 1000);
      world.maneuverCue =
        world.boss.coresRemaining > 0
          ? `CRYSTAL BROKEN! ${world.boss.coresRemaining} LEFT`
          : "FINAL CRYSTAL BROKEN!";
      world.maneuverTimer = 2.0;
      emit(world, {
        type: "boss_core_destroyed",
        pos: { ...enemy.pos },
        value: world.boss.coresRemaining,
      });
      if (world.boss.coresRemaining === 0) {
        triggerVictory(world);
      }
    } else {
      addScore(world, enemy.kind === "charger" ? 350 : 250);
      world.player.boostEnergy = Math.min(100, world.player.boostEnergy + 18);
      emit(world, { type: "enemy_destroyed", pos: { ...enemy.pos } });
    }
  } else {
    emit(world, { type: "enemy_hit", pos: { ...enemy.pos } });
  }
}

function stepEnemies(world: SimWorldState, dt: number): void {
  const p = world.player;
  const activeTokens = countAttackTokens(world);
  let tokensUsed = activeTokens;

  for (let i = 0; i < world.enemies.length; i++) {
    const e = world.enemies[i];
    if (!e.alive) continue;

    if (e.hitFlashTimer > 0) e.hitFlashTimer = Math.max(0, e.hitFlashTimer - dt);

    // KO topple/dissolve transition (0.42s, never instant splice!)
    if (e.state === "ko") {
      e.koTimer -= dt;
      e.pos.y -= 14 * dt;
      e.roll += 7.5 * dt;
      e.pitch -= 2.2 * dt;
      if (e.koTimer <= 0) {
        e.alive = false;
      }
      continue;
    }

    // Policy 1: Boss Apex Core — orbits Stan's Citadel Spire at varying altitudes
    if (e.kind === "boss_core") {
      e.orbitAngle += 0.58 * dt;
      e.pos.x = CITADEL_POS.x + Math.cos(e.orbitAngle) * e.orbitRadius;
      e.pos.z = CITADEL_POS.z + Math.sin(e.orbitAngle) * e.orbitRadius;
      e.pos.y =
        CITADEL_POS.y +
        e.orbitHeightOffset +
        Math.sin(world.elapsedSec * 1.9 + e.id) * 4.5;
      e.yaw = -e.orbitAngle;

      // High-speed Dive-Ram destroys/damages core directly!
      if (dist3(p.pos, e.pos) < e.radius + 3.4) {
        if (p.speed >= 36 || p.surgeTimer > 0 || p.barrelRollTimer > 0) {
          damageEnemy(world, e, 3);
          p.invulnTimer = Math.max(p.invulnTimer, 0.65);
        } else {
          damageEnemy(world, e, 1);
          applyPlayerDamage(world, 1, e.pos);
        }
      }
      continue;
    }

    // Free flight mode keeps drones peaceful & scenic
    const hostileAllowed = world.mode === "quest" && world.elapsedSec > 8.0;

    // Policy 2: Flanker (Waymo Sky-Skimmer Sentinel) — Orbits player corridor, telegraphs 0.6s, fires bolt
    if (e.kind === "flanker") {
      e.orbitAngle += 0.62 * dt;
      const desiredX = p.pos.x + Math.cos(e.orbitAngle) * e.orbitRadius;
      const desiredZ = p.pos.z + Math.sin(e.orbitAngle) * e.orbitRadius;
      const desiredY = clamp(p.pos.y + e.orbitHeightOffset, 14, 76);

      const moveSpeed = world.phase >= 2 ? 26 : 21;
      const dx = desiredX - e.pos.x;
      const dy = desiredY - e.pos.y;
      const dz = desiredZ - e.pos.z;
      const d = Math.hypot(dx, dy, dz) || 1;
      e.vel.x = damp(e.vel.x, (dx / d) * moveSpeed, 2.5, dt);
      e.vel.y = damp(e.vel.y, (dy / d) * moveSpeed, 2.5, dt);
      e.vel.z = damp(e.vel.z, (dz / d) * moveSpeed, 2.5, dt);
      e.pos.x += e.vel.x * dt;
      e.pos.y += e.vel.y * dt;
      e.pos.z += e.vel.z * dt;

      // Face player when telegraphing, otherwise face velocity
      const toPlayerX = p.pos.x - e.pos.x;
      const toPlayerY = p.pos.y - e.pos.y;
      const toPlayerZ = p.pos.z - e.pos.z;
      const playerDist = Math.hypot(toPlayerX, toPlayerY, toPlayerZ) || 1;
      e.yaw = Math.atan2(-toPlayerX, -toPlayerZ);
      e.roll = damp(e.roll, 0.35, 4, dt);

      e.stateTimer -= dt;
      if (e.state === "orbit") {
        e.telegraphProgress = 0;
        if (
          hostileAllowed &&
          e.stateTimer <= 0 &&
          playerDist < 95 &&
          tokensUsed < MAX_ATTACK_TOKENS
        ) {
          e.state = "telegraph";
          e.stateTimer = 0.65;
          e.hasAttackToken = true;
          tokensUsed++;
          emit(world, { type: "enemy_telegraph", pos: { ...e.pos } });
        }
      } else if (e.state === "telegraph") {
        e.telegraphProgress = clamp(1 - e.stateTimer / 0.65, 0, 1);
        if (e.stateTimer <= 0) {
          const boltSpeed = 62;
          world.projectiles.push({
            id: world.nextEntityId++,
            fromPlayer: false,
            pos: { ...e.pos },
            vel: {
              x: (toPlayerX / playerDist) * boltSpeed,
              y: (toPlayerY / playerDist) * boltSpeed,
              z: (toPlayerZ / playerDist) * boltSpeed,
            },
            radius: 1.6,
            ttl: 2.6,
            maxTtl: 2.6,
            damage: 1,
            alive: true,
          });
          emit(world, { type: "enemy_fire", pos: { ...e.pos } });
          e.state = "recover";
          e.stateTimer = world.phase >= 2 ? 2.8 : 3.9;
          e.telegraphProgress = 0;
          e.hasAttackToken = false;
          tokensUsed = Math.max(0, tokensUsed - 1);
        }
      } else if (e.state === "recover") {
        if (e.stateTimer <= 0) {
          e.state = "orbit";
          e.stateTimer = 1.6;
        }
      }
    }

    // Policy 3: Charger (Storm-Seeker Dart) — Positions on flank, 0.65s laser lock telegraph, straight-line high-speed charge
    if (e.kind === "charger") {
      const toPlayerX = p.pos.x - e.pos.x;
      const toPlayerY = p.pos.y - e.pos.y;
      const toPlayerZ = p.pos.z - e.pos.z;
      const playerDist = Math.hypot(toPlayerX, toPlayerY, toPlayerZ) || 1;

      e.stateTimer -= dt;
      if (e.state === "patrol") {
        e.telegraphProgress = 0;
        e.orbitAngle -= 0.48 * dt;
        const desiredX = p.pos.x + Math.cos(e.orbitAngle) * 58;
        const desiredZ = p.pos.z + Math.sin(e.orbitAngle) * 58;
        const desiredY = clamp(p.pos.y + 8, 18, 78);
        e.pos.x = damp(e.pos.x, desiredX, 1.8, dt);
        e.pos.y = damp(e.pos.y, desiredY, 1.8, dt);
        e.pos.z = damp(e.pos.z, desiredZ, 1.8, dt);
        e.yaw = Math.atan2(-toPlayerX, -toPlayerZ);

        if (
          hostileAllowed &&
          e.stateTimer <= 0 &&
          playerDist < 105 &&
          tokensUsed < MAX_ATTACK_TOKENS
        ) {
          e.state = "telegraph";
          e.stateTimer = 0.65;
          e.hasAttackToken = true;
          tokensUsed++;
          e.chargeDir = {
            x: toPlayerX / playerDist,
            y: toPlayerY / playerDist,
            z: toPlayerZ / playerDist,
          };
          emit(world, { type: "enemy_telegraph", pos: { ...e.pos } });
        }
      } else if (e.state === "telegraph") {
        e.telegraphProgress = clamp(1 - e.stateTimer / 0.65, 0, 1);
        // Track gently during first half of telegraph, then lock line-of-sight so player can dodge
        if (e.telegraphProgress < 0.55) {
          e.chargeDir = {
            x: toPlayerX / playerDist,
            y: toPlayerY / playerDist,
            z: toPlayerZ / playerDist,
          };
        }
        e.yaw = Math.atan2(-e.chargeDir.x, -e.chargeDir.z);
        if (e.stateTimer <= 0) {
          e.state = "charge";
          e.stateTimer = 1.25;
          e.telegraphProgress = 0;
        }
      } else if (e.state === "charge") {
        const dashSpeed = 68;
        e.pos.x += e.chargeDir.x * dashSpeed * dt;
        e.pos.y = clamp(e.pos.y + e.chargeDir.y * dashSpeed * dt, 8, 88);
        e.pos.z += e.chargeDir.z * dashSpeed * dt;
        e.roll += 6.0 * dt;
        if (e.stateTimer <= 0) {
          e.state = "recover";
          e.stateTimer = 2.4;
          e.hasAttackToken = false;
          tokensUsed = Math.max(0, tokensUsed - 1);
        }
      } else if (e.state === "recover") {
        e.roll = damp(e.roll, 0, 5, dt);
        if (e.stateTimer <= 0) {
          e.state = "patrol";
          e.stateTimer = 1.8;
        }
      }
    }

    // Player-vs-Enemy ram collision: Dive-Boost or Barrel Roll shatters drones, otherwise damages player!
    const dPlayer = dist3(p.pos, e.pos);
    if (dPlayer < e.radius + 2.6) {
      if (p.speed >= 42 || p.surgeTimer > 0 || p.barrelRollTimer > 0) {
        damageEnemy(world, e, e.maxHp);
        p.invulnTimer = Math.max(p.invulnTimer, 0.4);
      } else {
        applyPlayerDamage(world, 1, e.pos);
        damageEnemy(world, e, 1);
      }
    }
  }

  // Prune dead non-boss enemies and keep sky populated in quest mode
  world.enemies = world.enemies.filter((e) => e.alive);
  if (world.mode === "quest" && world.outcome === "none") {
    const activeDrones = world.enemies.filter((e) => e.kind !== "boss_core").length;
    const targetDrones = world.phase === 1 ? 2 : world.phase === 2 ? 4 : 3;
    if (activeDrones < targetDrones) {
      world.respawnTimer += dt;
      if (world.respawnTimer >= 5.5) {
        world.respawnTimer = 0;
        const spawnAngle = (world.nextEntityId * 1.9) % (Math.PI * 2);
        if (world.phase >= 2 && world.nextEntityId % 2 === 0) {
          world.enemies.push(spawnCharger(world.nextEntityId++, spawnAngle, 92, 48));
        } else {
          world.enemies.push(spawnFlanker(world.nextEntityId++, spawnAngle, 86, 44));
        }
      }
    }
  }
}

function stepBossStan(world: SimWorldState, dt: number): void {
  const b = world.boss;
  if (b.attackPhase === "defeated") {
    b.defeatTimer += dt;
    b.roarIntensity = Math.max(0, 1 - b.defeatTimer * 0.7);
    return;
  }

  if (!b.awakened || world.mode === "freeflight") {
    b.roarIntensity = damp(b.roarIntensity, 0, 4, dt);
    return;
  }

  b.attackTimer -= dt;
  if (b.attackPhase === "idle") {
    b.telegraphProgress = 0;
    b.roarIntensity = damp(b.roarIntensity, 0, 5, dt);
    if (b.attackTimer <= 0) {
      b.attackPhase = "telegraph";
      b.attackTimer = 0.85;
      emit(world, { type: "boss_telegraph", pos: { ...b.pos } });
    }
  } else if (b.attackPhase === "telegraph") {
    b.telegraphProgress = clamp(1 - b.attackTimer / 0.85, 0, 1);
    b.roarIntensity = b.telegraphProgress * 0.45;
    if (b.attackTimer <= 0) {
      b.attackPhase = "roar";
      b.attackTimer = 1.2;
      b.telegraphProgress = 0;
      b.roarIntensity = 1.0;
      world.cameraTrauma = Math.min(1, world.cameraTrauma + 0.36);

      // Launch expanding Seismic Shockwave Ring at player's current altitude band
      const bandY = clamp(world.player.pos.y, 16, 66);
      world.shockwaves.push({
        id: world.nextEntityId++,
        origin: { x: b.pos.x, y: bandY, z: b.pos.z },
        radius: 14,
        maxRadius: 215,
        speed: world.phase === 3 ? 62 : 52,
        thickness: 6.5,
        y: bandY,
        hitPlayer: false,
        alive: true,
      });
      emit(world, { type: "boss_roar", pos: { ...b.pos } });
    }
  } else if (b.attackPhase === "roar") {
    b.roarIntensity = clamp(b.attackTimer / 1.2, 0, 1);
    if (b.attackTimer <= 0) {
      b.attackPhase = "idle";
      b.attackTimer = world.phase === 3 ? 4.4 : 6.4;
    }
  }
}

function stepProjectilesAndShockwaves(world: SimWorldState, dt: number): void {
  const p = world.player;

  for (let i = 0; i < world.projectiles.length; i++) {
    const proj = world.projectiles[i];
    if (!proj.alive) continue;

    proj.ttl -= dt;
    if (proj.ttl <= 0) {
      proj.alive = false;
      continue;
    }

    proj.pos.x += proj.vel.x * dt;
    proj.pos.y += proj.vel.y * dt;
    proj.pos.z += proj.vel.z * dt;

    if (proj.pos.y < OCEAN_Y) {
      proj.alive = false;
      continue;
    }

    if (proj.fromPlayer) {
      for (let j = 0; j < world.enemies.length; j++) {
        const e = world.enemies[j];
        if (!e.alive || e.state === "ko") continue;
        if (dist3(proj.pos, e.pos) <= e.radius + proj.radius) {
          proj.alive = false;
          damageEnemy(world, e, proj.damage);
          break;
        }
      }
    } else {
      if (dist3(proj.pos, p.pos) <= proj.radius + 2.4) {
        proj.alive = false;
        applyPlayerDamage(world, proj.damage, proj.pos);
      }
    }
  }
  world.projectiles = world.projectiles.filter((pr) => pr.alive);

  for (let i = 0; i < world.shockwaves.length; i++) {
    const sw = world.shockwaves[i];
    if (!sw.alive) continue;
    sw.radius += sw.speed * dt;
    if (sw.radius >= sw.maxRadius) {
      sw.alive = false;
      continue;
    }
    if (!sw.hitPlayer) {
      const horizDist = Math.hypot(p.pos.x - sw.origin.x, p.pos.z - sw.origin.z);
      const vertDist = Math.abs(p.pos.y - sw.y);
      if (Math.abs(horizDist - sw.radius) <= sw.thickness * 0.72 && vertDist <= 6.2) {
        sw.hitPlayer = true;
        applyPlayerDamage(world, 1, p.pos);
      }
    }
  }
  world.shockwaves = world.shockwaves.filter((s) => s.alive);
}

/**
 * Advances the entire SUNWING simulation by one clamped frame delta.
 * Pure & deterministic — runs identically in browser and Node unit tests.
 */
export function stepSimulation(
  world: SimWorldState,
  input: InputState,
  rawDt: number
): void {
  const dt = clamp(Number.isFinite(rawDt) ? rawDt : 1 / 60, 0, 0.05);
  world.events.length = 0;
  world.worldTimeSec += dt;

  // Decay camera trauma & UI callouts in real time
  world.cameraTrauma = Math.max(0, world.cameraTrauma - 1.45 * dt);
  if (world.calloutTimer > 0) world.calloutTimer = Math.max(0, world.calloutTimer - dt);
  if (world.maneuverTimer > 0) world.maneuverTimer = Math.max(0, world.maneuverTimer - dt);

  if (world.gameState === "title") {
    // Gentle scenic soaring loop for live title flyover
    const t = world.worldTimeSec;
    world.player.pos.x = Math.sin(t * 0.24) * 32;
    world.player.pos.y = 30 + Math.sin(t * 0.6) * 3.5;
    world.player.pos.z = 72 + Math.cos(t * 0.24) * 26;
    world.player.yaw = Math.atan2(-Math.cos(t * 0.24) * 32, Math.sin(t * 0.24) * 26);
    world.player.roll = Math.cos(t * 0.24) * 0.26;
    world.player.pitch = Math.cos(t * 0.6) * 0.08;
    world.player.flapPhase += 2.6 * dt;
    return;
  }

  if (world.gameState !== "playing") {
    return;
  }

  // Handle brief cinematic victory/defeat beat before opening outcome modal
  if (world.outcome !== "none") {
    world.endBeatTimer -= dt;
    if (world.endBeatTimer <= 0) {
      world.gameState = "gameover";
      return;
    }
  }

  // Sim-level hitstop: freeze simulation physics while real-time shake/flash still tick
  if (world.hitstopTimer > 0) {
    world.hitstopTimer = Math.max(0, world.hitstopTimer - dt);
    return;
  }

  const simDt = dt * world.timeScale;
  world.elapsedSec += simDt;

  if (world.comboTimer > 0) {
    world.comboTimer = Math.max(0, world.comboTimer - simDt);
    if (world.comboTimer === 0) {
      world.combo = 1;
    }
  }

  stepPlayerFlight(world, input, simDt);
  stepRelays(world, simDt);
  stepEnemies(world, simDt);
  stepBossStan(world, simDt);
  stepProjectilesAndShockwaves(world, simDt);

  // Clear single-frame edge triggers after consumption
  input.justFired = false;
  input.justBarrelRolled = false;
  input.justBoosted = false;
}
