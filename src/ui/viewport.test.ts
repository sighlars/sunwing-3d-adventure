import test from "node:test";
import assert from "node:assert/strict";
import { shouldAutoRotateMobile, mapRotatedPointerDelta } from "./viewport";
import { classifyRequestFailure, OFFLINE_ERROR_MESSAGE } from "../net/leaderboardClient";

test("shouldAutoRotateMobile rotates portrait phones and touch handsets", () => {
  assert.equal(shouldAutoRotateMobile(390, 844, true), true);
  assert.equal(shouldAutoRotateMobile(390, 844, false), true);
  assert.equal(shouldAutoRotateMobile(430, 932, true), true);
  assert.equal(shouldAutoRotateMobile(700, 1000, true), true);
});

test("shouldAutoRotateMobile does not rotate landscape screens, desktops, or large tablets", () => {
  assert.equal(shouldAutoRotateMobile(844, 390, true), false);
  assert.equal(shouldAutoRotateMobile(1440, 900, false), false);
  assert.equal(shouldAutoRotateMobile(768, 1024, false), false);
  assert.equal(shouldAutoRotateMobile(820, 1180, true), false);
  assert.equal(shouldAutoRotateMobile(0, 844, true), false);
});

test("mapRotatedPointerDelta passes through unrotated coordinates", () => {
  assert.deepEqual(mapRotatedPointerDelta(25, -12, false), { dx: 25, dy: -12 });
});

test("mapRotatedPointerDelta inverse-maps +90deg CW rotated screen deltas to landscape axes", () => {
  // Moving thumb toward landscape RIGHT is screen +Y
  assert.deepEqual(mapRotatedPointerDelta(0, 30, true), { dx: 30, dy: 0 });
  // Moving thumb toward landscape LEFT is screen -Y
  assert.deepEqual(mapRotatedPointerDelta(0, -30, true), { dx: -30, dy: 0 });
  // Moving thumb toward landscape UP (-localY) is screen +X
  assert.deepEqual(mapRotatedPointerDelta(20, 0, true), { dx: 0, dy: -20 });
  // Moving thumb toward landscape DOWN (+localY) is screen -X
  assert.deepEqual(mapRotatedPointerDelta(-20, 0, true), { dx: 0, dy: 20 });
});

test("classifyRequestFailure distinguishes offline, timeout, and unreachable server", () => {
  const offline = classifyRequestFailure(new TypeError("Failed to fetch"), true);
  assert.equal(offline.code, "OFFLINE");
  assert.equal(offline.error, OFFLINE_ERROR_MESSAGE);

  const abortErr = new Error("The operation was aborted.");
  abortErr.name = "AbortError";
  const timeout = classifyRequestFailure(abortErr, false);
  assert.equal(timeout.code, "NETWORK_ERROR");
  assert.match(timeout.error, /timed out/i);

  const network = classifyRequestFailure(new TypeError("Failed to fetch"), false);
  assert.equal(network.code, "NETWORK_ERROR");
  assert.match(network.error, /Can't connect to the leaderboard server/i);
});
