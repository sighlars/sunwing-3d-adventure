export type GameState = "title" | "playing" | "paused" | "gameover";
export type GameMode = "quest" | "freeflight";
export type GamePhase = 1 | 2 | 3;
export type CameraMode = "chase" | "cinema";
export type RunOutcome = "none" | "victory" | "defeat";

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface InputState {
  pitchUp: boolean;
  pitchDown: boolean;
  turnLeft: boolean;
  turnRight: boolean;
  /** Continuous analog steering from mobile thumbstick (-1 right .. +1 left) */
  turnAxis: number;
  /** Continuous analog pitch from mobile thumbstick (-1 dive .. +1 climb) */
  pitchAxis: number;
  boost: boolean;
  fire: boolean;
  barrelRoll: boolean;
  /** Single-frame edges consumed by simulation */
  justFired: boolean;
  justBarrelRolled: boolean;
  justBoosted: boolean;
}

export interface FlightState {
  pos: Vec3;
  vel: Vec3;
  yaw: number;
  pitch: number;
  roll: number;
  speed: number;
  targetSpeed: number;
  /** 0..100 Solar Surge boost reserve */
  boostEnergy: number;
  /** Trailing display value for smooth drain feedback */
  boostGhost: number;
  /** 0..1 intensity of dive-to-pullup slipstream boost */
  diveCharge: number;
  /** Active slipstream surge timer (seconds) */
  surgeTimer: number;
  /** Active barrel roll timer (seconds), > 0 means rolling */
  barrelRollTimer: number;
  /** Direction of barrel roll (-1 or +1) */
  barrelRollDir: number;
  /** Cooldown before next barrel roll */
  barrelRollCooldown: number;
  /** Brief post-hit or barrel-roll invulnerability */
  invulnTimer: number;
  /** Active flap animation phase */
  flapPhase: number;
  /** 0..1 wing tuck factor when diving fast */
  wingTuck: number;
  /** Fire cooldown timer */
  fireCooldown: number;
  /** Current health (0..maxHp) */
  hp: number;
  maxHp: number;
  /** Recently damaged flash timer */
  hurtFlashTimer: number;
}

export interface RelayRing {
  id: number;
  name: string;
  pos: Vec3;
  yaw: number;
  radius: number;
  claimed: boolean;
  claimAnim: number;
}

export type EnemyKind = "flanker" | "charger" | "boss_core";
export type EnemyBehaviorState =
  | "patrol"
  | "orbit"
  | "telegraph"
  | "charge"
  | "recover"
  | "ko";

export interface EnemyEntity {
  id: number;
  kind: EnemyKind;
  pos: Vec3;
  vel: Vec3;
  yaw: number;
  pitch: number;
  roll: number;
  hp: number;
  maxHp: number;
  radius: number;
  state: EnemyBehaviorState;
  stateTimer: number;
  /** 0..1 telegraph charge progress for visual + audio windup */
  telegraphProgress: number;
  /** Locked target direction during charger telegraph/dash */
  chargeDir: Vec3;
  /** Orbit angle around player or citadel */
  orbitAngle: number;
  orbitRadius: number;
  orbitHeightOffset: number;
  hasAttackToken: boolean;
  hitFlashTimer: number;
  koTimer: number;
  alive: boolean;
}

export interface Projectile {
  id: number;
  fromPlayer: boolean;
  pos: Vec3;
  vel: Vec3;
  radius: number;
  ttl: number;
  maxTtl: number;
  damage: number;
  alive: boolean;
}

export interface ShockwaveRing {
  id: number;
  origin: Vec3;
  radius: number;
  maxRadius: number;
  speed: number;
  thickness: number;
  /** Altitude of the horizontal shockwave band */
  y: number;
  hitPlayer: boolean;
  alive: boolean;
}

export interface StanBossState {
  pos: Vec3;
  awakened: boolean;
  shieldActive: boolean;
  coresRemaining: number;
  totalCores: number;
  /** 'idle' | 'telegraph' | 'roar' | 'defeated' */
  attackPhase: "idle" | "telegraph" | "roar" | "defeated";
  attackTimer: number;
  telegraphProgress: number;
  roarIntensity: number;
  defeatTimer: number;
}

export type SimEventType =
  | "ring_claimed"
  | "phase_changed"
  | "player_fire"
  | "barrel_roll"
  | "barrel_deflect"
  | "enemy_telegraph"
  | "enemy_fire"
  | "enemy_hit"
  | "enemy_destroyed"
  | "boss_telegraph"
  | "boss_roar"
  | "boss_core_destroyed"
  | "player_hurt"
  | "surge_triggered"
  | "victory"
  | "defeat";

export interface SimEvent {
  type: SimEventType;
  pos?: Vec3;
  value?: number;
  label?: string;
}

export interface RunSummary {
  outcome: RunOutcome;
  mode: GameMode;
  score: number;
  bestScore: number;
  elapsedSec: number;
  relaysClaimed: number;
  totalRelays: number;
  coresDestroyed: number;
  totalCores: number;
  enemiesDowned: number;
  maxCombo: number;
  damageTaken: number;
}

export interface SimWorldState {
  gameState: GameState;
  mode: GameMode;
  phase: GamePhase;
  cameraMode: CameraMode;
  outcome: RunOutcome;
  /** Elapsed simulation time during active play (seconds) */
  elapsedSec: number;
  /** Continuous world clock for ambient motion & title flyover */
  worldTimeSec: number;
  /** Active hitstop freeze timer (real-time seconds) */
  hitstopTimer: number;
  /** Smooth slow-mo time scale (1.0 normal, dips on victory/defeat finale) */
  timeScale: number;
  /** Delay before showing end modal on victory/defeat */
  endBeatTimer: number;
  /** Camera shake trauma 0..1 */
  cameraTrauma: number;
  /** Score & combo */
  score: number;
  bestScore: number;
  combo: number;
  comboTimer: number;
  maxCombo: number;
  enemiesDowned: number;
  damageTaken: number;
  /** Callout banner text & timer */
  calloutText: string;
  calloutSub: string;
  calloutTimer: number;
  /** Active maneuver cue */
  maneuverCue: string;
  maneuverTimer: number;
  /** Player flight state */
  player: FlightState;
  /** 6 Golden TPU-8i Solar Relay Sky-Rings */
  relays: RelayRing[];
  /** Active aerial enemies & boss cores */
  enemies: EnemyEntity[];
  /** Active projectiles */
  projectiles: Projectile[];
  /** Active boss shockwave rings */
  shockwaves: ShockwaveRing[];
  /** Central Stan Colossus state */
  boss: StanBossState;
  /** Next entity ID counter */
  nextEntityId: number;
  /** Enemy respawn timer */
  respawnTimer: number;
  /** Immutable end-of-run snapshot */
  runSummary: RunSummary | null;
  /** Events emitted during the last step (cleared each step) */
  events: SimEvent[];
}

export interface GuidanceState {
  hasTarget: boolean;
  targetKind: "ring" | "crystal" | "none";
  label: string;
  distanceM: number;
  screenX: number;
  screenY: number;
  offscreen: boolean;
  angleRad: number;
  aimLocked: boolean;
  incomingThreat: boolean;
}

