import test from "node:test";
import assert from "node:assert/strict";
import {
  BASE_CRUISE_SPEED,
  MAX_ATTACK_TOKENS,
  MIN_FLIGHT_ALTITUDE,
  applyPlayerDamage,
  createEmptyInput,
  createInitialSimState,
  findNextObjectiveTarget,
  hasAimLockTarget,
  resetRun,
  stepSimulation,
  toggleCameraMode,
} from "./sim";

test("player survives first 10 seconds with zero input and claims Dawn Arch straight ahead", () => {
  const world = createInitialSimState();
  resetRun(world, "quest");
  const input = createEmptyInput();

  let ringClaimed = false;
  for (let i = 0; i < 600; i++) {
    stepSimulation(world, input, 1 / 60);
    if (world.events.some((e) => e.type === "ring_claimed")) {
      ringClaimed = true;
    }
  }

  assert.equal(world.gameState, "playing");
  assert.equal(world.outcome, "none");
  assert.equal(world.player.hp, 5);
  assert.equal(ringClaimed, true, "Flying straight from spawn should glide right through Dawn Arch");
  assert.ok(world.score >= 500, "Claiming first ring awards score");
  assert.ok(world.player.pos.y >= MIN_FLIGHT_ALTITUDE);
});

test("diving accelerates speed and pulling up triggers slipstream surge", () => {
  const world = createInitialSimState();
  resetRun(world, "quest");
  const input = createEmptyInput();

  // Dive down for 1.5s
  input.pitchDown = true;
  for (let i = 0; i < 90; i++) {
    stepSimulation(world, input, 1 / 60);
  }
  assert.ok(world.player.speed > BASE_CRUISE_SPEED + 4, "Diving should accelerate airspeed");
  assert.ok(world.player.diveCharge > 0.58, "Sustained dive should build diveCharge");

  // Pull up to convert dive momentum into Slipstream Surge
  input.pitchDown = false;
  input.pitchUp = true;
  let surgeTriggered = false;
  for (let i = 0; i < 60; i++) {
    stepSimulation(world, input, 1 / 60);
    if (world.events.some((e) => e.type === "surge_triggered")) {
      surgeTriggered = true;
    }
  }
  assert.equal(surgeTriggered, true, "Pulling out of a steep dive should trigger Slipstream Surge");
  assert.ok(world.player.surgeTimer > 0);
});

test("barrel roll deflects incoming attacks and awards bonus score", () => {
  const world = createInitialSimState();
  resetRun(world, "quest");
  const input = createEmptyInput();

  input.justBarrelRolled = true;
  stepSimulation(world, input, 1 / 60);
  assert.ok(world.player.barrelRollTimer > 0.4);

  const damaged = applyPlayerDamage(world, 1);
  assert.equal(damaged, false, "Barrel roll should deflect incoming damage");
  assert.equal(world.player.hp, 5);
  assert.ok(world.events.some((e) => e.type === "barrel_deflect"));
  assert.ok(world.score >= 150);
});

test("claiming 3 relays triggers Phase 2 (Crimson Dusk) and 6 relays triggers Phase 3 (Eclipse Showdown)", () => {
  const world = createInitialSimState();
  resetRun(world, "quest");
  const input = createEmptyInput();

  // Teleport player through first 3 relays
  for (let r = 0; r < 3; r++) {
    world.player.pos = { ...world.relays[r].pos };
    stepSimulation(world, input, 1 / 60);
    world.hitstopTimer = 0;
  }

  assert.equal(world.phase, 2);
  assert.equal(world.boss.awakened, true);
  assert.equal(world.boss.shieldActive, true);
  assert.ok(
    world.enemies.some((e) => e.kind === "charger"),
    "Phase 2 should introduce Storm-Seeker Charger archetype"
  );

  // Teleport through remaining 3 relays
  for (let r = 3; r < 6; r++) {
    world.player.pos = { ...world.relays[r].pos };
    stepSimulation(world, input, 1 / 60);
    world.hitstopTimer = 0;
  }

  assert.equal(world.phase, 3);
  assert.equal(world.boss.shieldActive, false);
  assert.equal(world.boss.coresRemaining, 3);
  assert.equal(
    world.enemies.filter((e) => e.kind === "boss_core").length,
    3,
    "Phase 3 must spawn 3 orbiting Apex Cores around Stan"
  );
});

test("destroying all 3 Apex Cores triggers victory snapshot and transitions to gameover after finale beat", () => {
  const world = createInitialSimState();
  resetRun(world, "quest");
  const input = createEmptyInput();

  // Advance to Phase 3
  for (let r = 0; r < 6; r++) {
    world.player.pos = { ...world.relays[r].pos };
    stepSimulation(world, input, 1 / 60);
    world.hitstopTimer = 0;
  }

  // Dive-ram each orbiting Apex Core at surge speed
  const cores = world.enemies.filter((e) => e.kind === "boss_core");
  assert.equal(cores.length, 3);
  for (const core of cores) {
    world.player.speed = 48;
    world.player.surgeTimer = 2.0;
    world.player.pos = { ...core.pos };
    stepSimulation(world, input, 1 / 60);
    world.hitstopTimer = 0;
  }

  assert.equal(world.outcome, "victory");
  assert.ok(world.runSummary !== null);
  assert.equal(world.runSummary?.outcome, "victory");
  assert.equal(world.runSummary?.coresDestroyed, 3);

  // Advance past end beat timer -> gameover modal state
  for (let i = 0; i < 90; i++) {
    stepSimulation(world, input, 1 / 60);
  }
  assert.equal(world.gameState, "gameover");
});

test("defeat is reachable when player HP drops to 0 and attack tokens stay capped", () => {
  const world = createInitialSimState();
  resetRun(world, "quest");
  const input = createEmptyInput();

  for (let hit = 0; hit < 5; hit++) {
    world.player.invulnTimer = 0;
    world.hitstopTimer = 0;
    applyPlayerDamage(world, 1);
  }

  assert.equal(world.player.hp, 0, "HP must reach 0 without hidden clamps");
  assert.equal(world.outcome, "defeat");
  assert.equal(world.runSummary?.outcome, "defeat");

  for (let i = 0; i < 60; i++) {
    stepSimulation(world, input, 1 / 60);
  }
  assert.equal(world.gameState, "gameover");

  // Clean restart restores full vitality and keeps best score
  const prevBest = world.bestScore;
  resetRun(world, "quest");
  assert.equal(world.gameState, "playing");
  assert.equal(world.player.hp, 5);
  assert.equal(world.bestScore, prevBest);
  assert.equal(toggleCameraMode(world), "cinema");
  assert.equal(toggleCameraMode(world), "chase");
  assert.ok(MAX_ATTACK_TOKENS >= 2 && MAX_ATTACK_TOKENS <= 5);
});

test("waypoint helper guides to next gold ring then boss crystal, and aim-lock detects target ahead", () => {
  const world = createInitialSimState();
  resetRun(world, "quest");
  const input = createEmptyInput();

  const firstTarget = findNextObjectiveTarget(world);
  assert.ok(firstTarget !== null);
  assert.equal(firstTarget?.kind, "ring");
  assert.equal(firstTarget?.label, "NEXT RING");

  // Claim all 6 rings -> next target must switch to a Boss Crystal
  for (let r = 0; r < 6; r++) {
    world.player.pos = { ...world.relays[r].pos };
    stepSimulation(world, input, 1 / 60);
    world.hitstopTimer = 0;
  }
  const bossTarget = findNextObjectiveTarget(world);
  assert.ok(bossTarget !== null);
  assert.equal(bossTarget?.kind, "crystal");
  assert.equal(bossTarget?.label, "SHOOT CRYSTAL");

  // Place player facing directly at the boss crystal -> aim-lock should engage
  world.player.pos = {
    x: bossTarget!.pos.x,
    y: bossTarget!.pos.y,
    z: bossTarget!.pos.z + 35,
  };
  world.player.yaw = 0;
  world.player.pitch = 0;
  assert.equal(hasAimLockTarget(world), true);
});

test("analog mobile thumbstick axes steer yaw, bank roll, and pitch smoothly", () => {
  const world = createInitialSimState();
  resetRun(world, "quest");
  const input = createEmptyInput();
  input.turnAxis = 0.6; // smooth partial left turn
  input.pitchAxis = 0.5; // smooth partial climb

  for (let i = 0; i < 30; i++) {
    stepSimulation(world, input, 1 / 60);
  }

  assert.ok(world.player.yaw > 0.3, "Positive turnAxis should steer smoothly left");
  assert.ok(world.player.roll > 0.25, "Positive turnAxis should bank wings proportionally");
  assert.ok(world.player.pitch > 0.2, "Positive pitchAxis should pitch smoothly upward");
});


