import * as THREE from "../../vendor/three.module.js";
import { CITADEL_POS, OCEAN_Y, RELAY_LAYOUT } from "./sim";
import type { GamePhase, RelayRing, StanBossState, Vec3 } from "./types";

interface RelayVisual {
  group: THREE.Group;
  outerRing: THREE.Mesh;
  innerHalo: THREE.Mesh;
  beacon: THREE.Mesh;
  waferMount: THREE.Group;
  ringMat: THREE.MeshStandardMaterial;
  haloMat: THREE.MeshBasicMaterial;
  beaconMat: THREE.MeshBasicMaterial;
}

interface SkyPalette {
  zenith: THREE.Color;
  mid: THREE.Color;
  horizon: THREE.Color;
  sun: THREE.Color;
  fog: THREE.Color;
  keyLight: THREE.Color;
  hemiSky: THREE.Color;
  hemiGround: THREE.Color;
  ocean: THREE.Color;
}

const PHASE_PALETTES: Record<GamePhase, SkyPalette> = {
  1: {
    zenith: new THREE.Color("#13254a"),
    mid: new THREE.Color("#455d87"),
    horizon: new THREE.Color("#f09a58"),
    sun: new THREE.Color("#fff0b5"),
    fog: new THREE.Color("#e89c68"),
    keyLight: new THREE.Color("#ffd494"),
    hemiSky: new THREE.Color("#88b3e6"),
    hemiGround: new THREE.Color("#523a32"),
    ocean: new THREE.Color("#18324c"),
  },
  2: {
    zenith: new THREE.Color("#10112b"),
    mid: new THREE.Color("#4f2848"),
    horizon: new THREE.Color("#d94b45"),
    sun: new THREE.Color("#ff8e4d"),
    fog: new THREE.Color("#b5484c"),
    keyLight: new THREE.Color("#ff9666"),
    hemiSky: new THREE.Color("#73538c"),
    hemiGround: new THREE.Color("#3b1c26"),
    ocean: new THREE.Color("#1c1a36"),
  },
  3: {
    zenith: new THREE.Color("#070b18"),
    mid: new THREE.Color("#25193d"),
    horizon: new THREE.Color("#d67e29"),
    sun: new THREE.Color("#ffe27a"),
    fog: new THREE.Color("#3e2645"),
    keyLight: new THREE.Color("#ffd275"),
    hemiSky: new THREE.Color("#59498a"),
    hemiGround: new THREE.Color("#241524"),
    ocean: new THREE.Color("#0f1529"),
  },
};

/**
 * Generates a tileable procedural rock/ocean micro-relief bump texture via HTML5 Canvas.
 */
function createNoiseBumpTexture(size = 128, contrast = 1): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const img = ctx.createImageData(size, size);
  let seed = 0x51a7c9;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < size * size; i++) {
    const v = Math.floor(128 + (rand() - 0.5) * 110 * contrast);
    img.data[i * 4] = v;
    img.data[i * 4 + 1] = v;
    img.data[i * 4 + 2] = v;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

/**
 * Builds a lightweight procedural Studio/Sky RoomEnvironment texture via PMREMGenerator
 * so metallic gold TPU rings, bronze Stan T-Rex, and glass canopies reflect luminous skies.
 */
export function createSkyEnvironmentTexture(
  renderer: THREE.WebGLRenderer
): THREE.Texture {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(0x283652);

  // Warm sunset horizon panel
  const warmPanel = new THREE.Mesh(
    new THREE.PlaneGeometry(24, 10),
    new THREE.MeshBasicMaterial({ color: 0xffb86c, side: THREE.DoubleSide })
  );
  warmPanel.position.set(0, 4, -14);
  envScene.add(warmPanel);

  // Cool twilight zenith panel
  const coolPanel = new THREE.Mesh(
    new THREE.PlaneGeometry(24, 24),
    new THREE.MeshBasicMaterial({ color: 0x4b74b8, side: THREE.DoubleSide })
  );
  coolPanel.position.set(0, 14, 0);
  coolPanel.rotation.x = Math.PI * 0.5;
  envScene.add(coolPanel);

  // Accent rim panel
  const rimPanel = new THREE.Mesh(
    new THREE.PlaneGeometry(16, 8),
    new THREE.MeshBasicMaterial({ color: 0xffe4a8, side: THREE.DoubleSide })
  );
  rimPanel.position.set(14, 6, 4);
  rimPanel.rotation.y = -Math.PI * 0.5;
  envScene.add(rimPanel);

  const rt = pmrem.fromScene(envScene, 0.04);
  pmrem.dispose();
  return rt.texture;
}

/**
 * Builds the entire monumental Twilight Floating Archipelago:
 * - Dynamic 3-phase GLSL gradient sky dome + glowing solar corona
 * - Shimmering twilight ocean + drifting instanced cloud-sea banks
 * - 8 sculpted floating terracotta/basalt sky-monoliths crowned with bundled campus sanctuaries & trees
 * - Central Sky-Citadel Spire crowned by colossal articulated Stan T-Rex (`stan_trex_v5.glb`)
 * - 6 Golden TPU-8i Solar Relay Sky-Rings (`tpu_8i.glb`)
 */
export class ArchipelagoWorld {
  public readonly group: THREE.Group;
  private readonly skyUniforms: {
    uZenith: { value: THREE.Color };
    uMid: { value: THREE.Color };
    uHorizon: { value: THREE.Color };
    uSunColor: { value: THREE.Color };
    uSunDir: { value: THREE.Vector3 };
    uEclipse: { value: number };
  };

  private readonly oceanMat: THREE.MeshStandardMaterial;
  private readonly cloudInstanced: THREE.InstancedMesh;
  private readonly cloudBasePos: { x: number; y: number; z: number; s: number; speed: number }[] = [];
  private readonly relayVisuals: RelayVisual[] = [];
  private readonly islandAnchors: { group: THREE.Group; baseY: number; phase: number }[] = [];

  // Colossus Stan & Citadel
  private readonly citadelGroup: THREE.Group;
  private readonly stanMount: THREE.Group;
  private readonly stanFallback: THREE.Group;
  private stanNeckHead: THREE.Object3D | null = null;
  private stanLowerJaw: THREE.Object3D | null = null;
  private stanThroatGlow!: THREE.Mesh;
  private stanShieldMesh!: THREE.Mesh;
  private stanShieldMat!: THREE.MeshBasicMaterial;
  private stanBaseYaw = 0;

  // Dynamic sky color blending state
  private readonly curFog = PHASE_PALETTES[1].fog.clone();
  private readonly curKey = PHASE_PALETTES[1].keyLight.clone();
  private readonly curHemiSky = PHASE_PALETTES[1].hemiSky.clone();
  private readonly curHemiGnd = PHASE_PALETTES[1].hemiGround.clone();
  private readonly _mat4 = new THREE.Matrix4();
  private readonly _pos = new THREE.Vector3();
  private readonly _quat = new THREE.Quaternion();
  private readonly _scale = new THREE.Vector3();

  // Cached GLB prototypes for enemies (Waymo Sky-Skimmer)
  public waymoPrototype: THREE.Object3D | null = null;

  constructor(scene: THREE.Scene) {
    this.group = new THREE.Group();
    this.group.name = "Sunwing_Archipelago_World";
    scene.add(this.group);

    // 1. Dynamic Procedural Sunset/Twilight/Eclipse Sky Dome
    this.skyUniforms = {
      uZenith: { value: PHASE_PALETTES[1].zenith.clone() },
      uMid: { value: PHASE_PALETTES[1].mid.clone() },
      uHorizon: { value: PHASE_PALETTES[1].horizon.clone() },
      uSunColor: { value: PHASE_PALETTES[1].sun.clone() },
      uSunDir: { value: new THREE.Vector3(-0.22, 0.21, -0.95).normalize() },
      uEclipse: { value: 0.0 },
    };

    const skyMat = new THREE.ShaderMaterial({
      uniforms: this.skyUniforms,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      vertexShader: `
        varying vec3 vWorldDir;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldDir = normalize(position);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 uZenith;
        uniform vec3 uMid;
        uniform vec3 uHorizon;
        uniform vec3 uSunColor;
        uniform vec3 uSunDir;
        uniform float uEclipse;
        varying vec3 vWorldDir;

        void main() {
          vec3 dir = normalize(vWorldDir);
          float h = clamp(dir.y, 0.0, 1.0);
          vec3 col = mix(uHorizon, uMid, smoothstep(0.0, 0.28, h));
          col = mix(col, uZenith, smoothstep(0.22, 0.82, h));

          float sunDot = max(dot(dir, normalize(uSunDir)), 0.0);
          float halo = pow(sunDot, 12.0) * 0.42 + pow(sunDot, 90.0) * 0.55;
          float disc = smoothstep(0.9965, 0.9982, sunDot);
          float eclipseCore = smoothstep(0.9972, 0.9985, sunDot) * uEclipse;
          float corona = pow(sunDot, 42.0) * 0.9 * uEclipse;

          col += uSunColor * (halo + disc * (1.0 - uEclipse * 0.85) + corona);
          col = mix(col, vec3(0.03, 0.04, 0.09), eclipseCore * 0.92);

          // Subtle twilight horizon haze band
          float band = exp(-abs(dir.y) * 9.5) * 0.16;
          col += uHorizon * band;

          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    const skyDome = new THREE.Mesh(new THREE.SphereGeometry(760, 32, 20), skyMat);
    this.group.add(skyDome);

    // 2. Shimmering Reflective Twilight Ocean Plane
    const bumpTex = createNoiseBumpTexture(128, 1.1);
    bumpTex.repeat.set(36, 36);
    this.oceanMat = new THREE.MeshStandardMaterial({
      color: PHASE_PALETTES[1].ocean.clone(),
      roughness: 0.22,
      metalness: 0.65,
      bumpMap: bumpTex,
      bumpScale: 0.35,
      envMapIntensity: 1.1,
    });
    const ocean = new THREE.Mesh(new THREE.CircleGeometry(720, 48), this.oceanMat);
    ocean.rotation.x = -Math.PI * 0.5;
    ocean.position.y = OCEAN_Y;
    ocean.receiveShadow = true;
    this.group.add(ocean);

    // 3. Instanced Smooth Sunset Cloud-Sea Banks (framed around mid/outer archipelago so ocean sun-path gleams!)
    const cloudGeo = new THREE.SphereGeometry(1, 14, 10);
    const cloudMat = new THREE.MeshStandardMaterial({
      color: 0xf7d8c6,
      roughness: 0.94,
      metalness: 0.0,
      transparent: true,
      opacity: 0.44,
    });
    const cloudCount = 60;
    this.cloudInstanced = new THREE.InstancedMesh(cloudGeo, cloudMat, cloudCount);
    this.cloudInstanced.frustumCulled = false;
    let seed = 0x1337beef;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let i = 0; i < cloudCount; i++) {
      const ang = (i / cloudCount) * Math.PI * 2 + rand() * 0.35;
      // Keep the central Dawn Arch corridor open over the sunlit ocean!
      const rad = 118 + rand() * 290;
      const x = Math.cos(ang) * rad;
      const z = -65 + Math.sin(ang) * rad;
      const y = 3.2 + rand() * 9.5;
      const s = 9 + rand() * 14;
      this.cloudBasePos.push({ x, y, z, s, speed: 0.55 + rand() * 0.95 });
      this._pos.set(x, y, z);
      this._scale.set(s * 1.95, s * 0.36, s * 1.15);
      this._mat4.compose(this._pos, this._quat, this._scale);
      this.cloudInstanced.setMatrixAt(i, this._mat4);
    }
    this.cloudInstanced.instanceMatrix.needsUpdate = true;
    this.group.add(this.cloudInstanced);

    // 4. Sculpted Monumental Floating Terracotta & Basalt Sky-Monoliths
    const rockBump = createNoiseBumpTexture(128, 1.4);
    rockBump.repeat.set(3, 3);
    this.buildFloatingArchipelagoIslands(rockBump);

    // 5. Central Sky-Citadel Spire + Colossus Stan T-Rex
    this.citadelGroup = new THREE.Group();
    this.citadelGroup.position.set(CITADEL_POS.x, 0, CITADEL_POS.z);
    this.group.add(this.citadelGroup);

    this.stanMount = new THREE.Group();
    this.stanFallback = this.buildCitadelAndStanFallback(rockBump);
    this.citadelGroup.add(this.stanMount);
    this.stanMount.add(this.stanFallback);

    // 6. 6 Golden TPU-8i Solar Relay Sky-Rings
    this.buildRelaySkyRings();
  }

  private buildFloatingArchipelagoIslands(rockBump: THREE.CanvasTexture): void {
    const stoneMat = new THREE.MeshStandardMaterial({
      color: 0x3a3747,
      roughness: 0.88,
      metalness: 0.08,
      bumpMap: rockBump,
      bumpScale: 0.4,
    });
    const capMat = new THREE.MeshStandardMaterial({
      color: 0x725b49,
      roughness: 0.82,
      metalness: 0.04,
      bumpMap: rockBump,
      bumpScale: 0.25,
    });
    const grassMat = new THREE.MeshStandardMaterial({
      color: 0x4f7848,
      roughness: 0.85,
      metalness: 0.02,
    });
    const goldTrimMat = new THREE.MeshStandardMaterial({
      color: 0xe6b85c,
      roughness: 0.28,
      metalness: 0.82,
    });

    const islands = [
      { x: -64, y: 18, z: 42, r: 17, h: 24, hasArch: true },
      { x: 76, y: 22, z: 12, r: 21, h: 28, hasArch: false },
      { x: 112, y: 30, z: -78, r: 19, h: 32, hasArch: true },
      { x: 52, y: 34, z: -212, r: 22, h: 34, hasArch: false },
      { x: -82, y: 28, z: -184, r: 20, h: 30, hasArch: true },
      { x: -116, y: 20, z: -72, r: 18, h: 25, hasArch: false },
      { x: -145, y: 42, z: -145, r: 26, h: 42, hasArch: false },
      { x: 148, y: 44, z: -156, r: 25, h: 40, hasArch: false },
    ];

    islands.forEach((cfg, idx) => {
      const isl = new THREE.Group();
      isl.position.set(cfg.x, cfg.y, cfg.z);

      // Tapered floating rock underside (games_3d.md: never boxy blocks!)
      const cone = new THREE.Mesh(
        new THREE.ConeGeometry(cfg.r, cfg.h, 7),
        stoneMat
      );
      cone.rotation.x = Math.PI;
      cone.position.y = -cfg.h * 0.5;
      cone.castShadow = true;
      cone.receiveShadow = true;
      isl.add(cone);

      // Terracotta rim terrace
      const rim = new THREE.Mesh(
        new THREE.CylinderGeometry(cfg.r * 1.04, cfg.r * 0.96, 2.4, 7),
        capMat
      );
      rim.position.y = 0.8;
      rim.receiveShadow = true;
      isl.add(rim);

      // Sunlit sanctuary meadow top
      const turf = new THREE.Mesh(
        new THREE.CylinderGeometry(cfg.r * 0.92, cfg.r * 0.98, 0.7, 7),
        grassMat
      );
      turf.position.y = 2.15;
      turf.receiveShadow = true;
      isl.add(turf);

      // Gilded monolith ring band
      const band = new THREE.Mesh(
        new THREE.TorusGeometry(cfg.r * 1.05, 0.28, 6, 14),
        goldTrimMat
      );
      band.rotation.x = Math.PI * 0.5;
      band.position.y = 1.4;
      isl.add(band);

      // Architectural sanctuary pavilion / monolith arch (3-part composite)
      if (cfg.hasArch) {
        for (const s of [-1, 1]) {
          const pillar = new THREE.Mesh(
            new THREE.CylinderGeometry(1.1, 1.45, 13, 6),
            capMat
          );
          pillar.position.set(s * (cfg.r * 0.42), 8.6, 0);
          pillar.castShadow = true;
          isl.add(pillar);
        }
        const lintel = new THREE.Mesh(
          new THREE.BoxGeometry(cfg.r * 1.05, 1.8, 3.2),
          goldTrimMat
        );
        lintel.position.set(0, 15.6, 0);
        isl.add(lintel);
      }

      // Stylized sculpted cypress silhouettes (3-part composite trees on every island)
      for (let t = 0; t < 3; t++) {
        const ang = idx * 1.3 + t * 2.1;
        const tr = cfg.r * 0.56;
        const treeGroup = new THREE.Group();
        treeGroup.position.set(Math.cos(ang) * tr, 2.4, Math.sin(ang) * tr);
        const trunk = new THREE.Mesh(
          new THREE.CylinderGeometry(0.28, 0.42, 3.4, 6),
          capMat
        );
        trunk.position.y = 1.7;
        const crown1 = new THREE.Mesh(new THREE.ConeGeometry(2.1, 6.2, 7), grassMat);
        crown1.position.y = 5.4;
        const crown2 = new THREE.Mesh(new THREE.ConeGeometry(1.5, 4.4, 7), grassMat);
        crown2.position.y = 8.4;
        treeGroup.add(trunk, crown1, crown2);
        isl.add(treeGroup);
      }

      this.group.add(isl);
      this.islandAnchors.push({ group: isl, baseY: cfg.y, phase: idx * 0.95 });
    });
  }

  private buildCitadelAndStanFallback(rockBump: THREE.CanvasTexture): THREE.Group {
    const obsidianMat = new THREE.MeshStandardMaterial({
      color: 0x262634,
      roughness: 0.78,
      metalness: 0.25,
      bumpMap: rockBump,
      bumpScale: 0.45,
    });
    const bronzeGoldMat = new THREE.MeshStandardMaterial({
      color: 0xc9964a,
      roughness: 0.32,
      metalness: 0.82,
    });
    const magmaMat = new THREE.MeshBasicMaterial({
      color: 0xff6b2b,
    });

    // Stepped Sky-Citadel Spire rising directly out of the ocean to y = 12
    const baseSpire = new THREE.Mesh(new THREE.CylinderGeometry(24, 34, 8, 8), obsidianMat);
    baseSpire.position.y = 4;
    baseSpire.receiveShadow = true;
    this.citadelGroup.add(baseSpire);

    const upperDeck = new THREE.Mesh(new THREE.CylinderGeometry(18, 23, 4.5, 8), obsidianMat);
    upperDeck.position.y = 9.8;
    upperDeck.receiveShadow = true;
    this.citadelGroup.add(upperDeck);

    const crownRing = new THREE.Mesh(new THREE.TorusGeometry(19.2, 0.55, 8, 24), bronzeGoldMat);
    crownRing.rotation.x = Math.PI * 0.5;
    crownRing.position.y = 12.1;
    this.citadelGroup.add(crownRing);

    // 4 towering obsidian obelisks framing Stan's Citadel
    for (let i = 0; i < 4; i++) {
      const ang = (i * Math.PI) / 2 + Math.PI / 4;
      const obelisk = new THREE.Mesh(new THREE.ConeGeometry(2.2, 22, 4), obsidianMat);
      obelisk.position.set(Math.cos(ang) * 21, 16, Math.sin(ang) * 21);
      obelisk.castShadow = true;
      this.citadelGroup.add(obelisk);
    }

    // Golden protective barrier dome around Stan (shatters in Phase 3!)
    this.stanShieldMat = new THREE.MeshBasicMaterial({
      color: 0xfbbf24,
      wireframe: true,
      transparent: true,
      opacity: 0.26,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.stanShieldMesh = new THREE.Mesh(
      new THREE.IcosahedronGeometry(30, 1),
      this.stanShieldMat
    );
    this.stanShieldMesh.position.set(0, 26, 0);
    this.citadelGroup.add(this.stanShieldMesh);

    // Glowing volcanic roar core inside Stan's jaws
    this.stanThroatGlow = new THREE.Mesh(
      new THREE.SphereGeometry(2.6, 14, 12),
      new THREE.MeshBasicMaterial({
        color: 0xff5a1f,
        transparent: true,
        opacity: 0.0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    this.stanThroatGlow.position.set(0, 32, 8);
    this.citadelGroup.add(this.stanThroatGlow);

    // Position Stan mount directly atop the citadel deck
    this.stanMount.position.set(0, 12, 0);

    // Monumental 6-part composite fallback bronze T-Rex silhouette until GLB swaps in
    const fallback = new THREE.Group();
    const torso = new THREE.Mesh(new THREE.BoxGeometry(7.2, 8.5, 13.5), bronzeGoldMat);
    torso.position.set(0, 13.5, 0);
    torso.rotation.x = 0.28;
    fallback.add(torso);

    const tail = new THREE.Mesh(new THREE.ConeGeometry(3.2, 18, 6), bronzeGoldMat);
    tail.rotation.x = -Math.PI * 0.45;
    tail.position.set(0, 11.5, -13);
    fallback.add(tail);

    for (const s of [-1, 1]) {
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(2.1, 1.6, 11, 8), bronzeGoldMat);
      leg.position.set(s * 3.4, 5.5, -0.5);
      fallback.add(leg);
    }

    const skull = new THREE.Mesh(new THREE.BoxGeometry(5.2, 5.0, 9.2), bronzeGoldMat);
    skull.position.set(0, 21.5, 8.2);
    fallback.add(skull);

    const coreEye = new THREE.Mesh(new THREE.SphereGeometry(1.1, 10, 8), magmaMat);
    coreEye.position.set(0, 22.0, 12.6);
    fallback.add(coreEye);

    return fallback;
  }

  private buildRelaySkyRings(): void {
    RELAY_LAYOUT.forEach((cfg) => {
      const group = new THREE.Group();
      group.position.set(cfg.pos.x, cfg.pos.y, cfg.pos.z);
      group.rotation.y = cfg.yaw;

      const ringMat = new THREE.MeshStandardMaterial({
        color: 0xf4c453,
        emissive: 0x92540a,
        emissiveIntensity: 0.42,
        roughness: 0.22,
        metalness: 0.88,
      });
      const outerRing = new THREE.Mesh(new THREE.TorusGeometry(11.2, 0.72, 12, 36), ringMat);
      group.add(outerRing);

      // Inner luminous halo ring for instant long-range readability
      const haloMat = new THREE.MeshBasicMaterial({
        color: 0xffe484,
        transparent: true,
        opacity: 0.55,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const innerHalo = new THREE.Mesh(new THREE.TorusGeometry(9.6, 0.24, 8, 32), haloMat);
      group.add(innerHalo);

      // Subtle vertical twilight sunbeam beacon so distant rings read gently without harsh cones
      const beaconMat = new THREE.MeshBasicMaterial({
        color: 0xffd27a,
        transparent: true,
        opacity: 0.085,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const beacon = new THREE.Mesh(new THREE.CylinderGeometry(0.65, 2.2, 105, 12, 1, true), beaconMat);
      beacon.position.y = 24;
      group.add(beacon);

      // Center mount for the shimmering TPU-8i golden wafer
      const waferMount = new THREE.Group();
      const fallbackWafer = new THREE.Mesh(
        new THREE.BoxGeometry(2.6, 3.3, 0.45),
        new THREE.MeshStandardMaterial({
          color: 0xe8be63,
          emissive: 0xb47918,
          emissiveIntensity: 0.5,
          roughness: 0.18,
          metalness: 0.92,
        })
      );
      waferMount.add(fallbackWafer);
      group.add(waferMount);

      this.group.add(group);
      this.relayVisuals.push({
        group,
        outerRing,
        innerHalo,
        beacon,
        waferMount,
        ringMat,
        haloMat,
        beaconMat,
      });
    });
  }

  private worldGlbsPromise: Promise<void> | null = null;

  /**
   * Progressively hydrates the archipelago with bundled GLB models in priority order,
   * yielding between models so initial load and active flight stay smooth and non-blocking.
   */
  public loadWorldGlbs(): Promise<void> {
    if (this.worldGlbsPromise) return this.worldGlbsPromise;
    this.worldGlbsPromise = this.streamWorldGlbs();
    return this.worldGlbsPromise;
  }

  private async streamWorldGlbs(): Promise<void> {
    let loader: InstanceType<typeof import("../../vendor/GLTFLoader.js").GLTFLoader>;
    try {
      const { GLTFLoader } = await import("../../vendor/GLTFLoader.js");
      loader = new GLTFLoader();
    } catch {
      return;
    }
    const yieldFrame = () =>
      new Promise<void>((resolve) => {
        window.setTimeout(resolve, 40);
      });
    const safeLoad = async (slug: string): Promise<THREE.Group | null> => {
      try {
        const gltf = (await loader.loadAsync(`/assets/glb/${slug}.glb`)) as {
          scene: THREE.Group;
        };
        return gltf?.scene ?? null;
      } catch {
        return null;
      }
    };

    // 1. Smallest & first visible in flight: TPU-8i Wafers inside all 6 Sky-Rings (625 KB)
    const tpuScene = await safeLoad("tpu_8i");
    if (tpuScene) {
      for (const rv of this.relayVisuals) {
        rv.waferMount.clear();
        const wafer = tpuScene.clone(true);
        wafer.scale.setScalar(4.8);
        wafer.traverse((obj: THREE.Object3D) => {
          const mesh = obj as THREE.Mesh;
          if (mesh.isMesh && mesh.material instanceof THREE.MeshStandardMaterial) {
            const cloned = mesh.material.clone();
            cloned.emissive = new THREE.Color(0x8c5a10);
            cloned.emissiveIntensity = 0.35;
            mesh.material = cloned;
          }
        });
        rv.waferMount.add(wafer);
      }
    }
    await yieldFrame();

    // 2. Central Boss: Colossal Articulated Stan T-Rex (1.5 MB)
    const stanScene = await safeLoad("stan_trex_v5");
    if (stanScene) {
      const stanWrap = new THREE.Group();
      const body = stanScene.getObjectByName("Stan_Body_V5") || stanScene;
      const bodyClone = body.clone(true);
      bodyClone.traverse((obj: THREE.Object3D) => {
        const mesh = obj as THREE.Mesh;
        if (mesh.isMesh) {
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          if (mesh.material instanceof THREE.MeshStandardMaterial) {
            const cloned = mesh.material.clone();
            cloned.color.multiplyScalar(1.15);
            cloned.metalness = Math.max(cloned.metalness, 0.55);
            cloned.roughness = Math.min(cloned.roughness, 0.45);
            mesh.material = cloned;
          }
        }
      });
      stanWrap.add(bodyClone);
      stanWrap.scale.setScalar(5.8);
      stanWrap.position.y = -3.1;
      this.stanNeckHead = stanWrap.getObjectByName("Stan_Neck_Head_V5") ?? null;
      this.stanLowerJaw = stanWrap.getObjectByName("Stan_Lower_Jaw_V5") ?? null;

      this.stanMount.add(stanWrap);
      this.stanFallback.visible = false;
    }
    await yieldFrame();

    // 3. Sky-Skimmer Sentinel prototype (1.6 MB)
    const waymoScene = await safeLoad("waymo_gen6_v4");
    if (waymoScene) {
      this.waymoPrototype = waymoScene;
    }
    await yieldFrame();

    // 4. Distant Sanctuary Canopies (3.6 MB — loaded last)
    const canopyScene = await safeLoad("gradient_canopy_v6");
    if (canopyScene) {
      const targetIndices = [1, 4];
      for (const idx of targetIndices) {
        const anchor = this.islandAnchors[idx];
        if (!anchor) continue;
        const canopy = canopyScene.clone(true);
        canopy.scale.setScalar(0.22);
        canopy.position.set(0, 2.3, 0);
        anchor.group.add(canopy);
      }
    }
  }

  public update(
    timeSec: number,
    dt: number,
    phase: GamePhase,
    relays: RelayRing[],
    boss: StanBossState,
    playerPos: Vec3,
    scene: THREE.Scene,
    keyLight: THREE.DirectionalLight,
    hemiLight: THREE.HemisphereLight
  ): void {
    const pal = PHASE_PALETTES[phase];
    const blend = Math.min(1, dt * 1.4);

    // Smooth atmospheric lighting & sky-shader transition across all 3 phases
    this.skyUniforms.uZenith.value.lerp(pal.zenith, blend);
    this.skyUniforms.uMid.value.lerp(pal.mid, blend);
    this.skyUniforms.uHorizon.value.lerp(pal.horizon, blend);
    this.skyUniforms.uSunColor.value.lerp(pal.sun, blend);
    this.skyUniforms.uEclipse.value = THREE.MathUtils.lerp(
      this.skyUniforms.uEclipse.value,
      phase === 3 ? 1.0 : 0.0,
      blend
    );

    this.curFog.lerp(pal.fog, blend);
    this.curKey.lerp(pal.keyLight, blend);
    this.curHemiSky.lerp(pal.hemiSky, blend);
    this.curHemiGnd.lerp(pal.hemiGround, blend);
    this.oceanMat.color.lerp(pal.ocean, blend);

    if (scene.fog instanceof THREE.FogExp2) {
      scene.fog.color.copy(this.curFog);
    }
    keyLight.color.copy(this.curKey);
    hemiLight.color.copy(this.curHemiSky);
    hemiLight.groundColor.copy(this.curHemiGnd);

    // Subtle ocean ripple drift
    if (this.oceanMat.bumpMap) {
      this.oceanMat.bumpMap.offset.x = timeSec * 0.014;
      this.oceanMat.bumpMap.offset.y = timeSec * 0.01;
    }

    // Gentle cloud-sea drift
    for (let i = 0; i < this.cloudBasePos.length; i++) {
      const c = this.cloudBasePos[i];
      this._pos.set(
        c.x + Math.sin(timeSec * 0.06 * c.speed + i) * 10,
        c.y + Math.cos(timeSec * 0.14 + i) * 1.1,
        c.z
      );
      this._scale.set(c.s * 1.9, c.s * 0.42, c.s * 1.25);
      this._mat4.compose(this._pos, this._quat, this._scale);
      this.cloudInstanced.setMatrixAt(i, this._mat4);
    }
    this.cloudInstanced.instanceMatrix.needsUpdate = true;

    // Gentle levitation bob on floating monoliths
    for (let i = 0; i < this.islandAnchors.length; i++) {
      const isl = this.islandAnchors[i];
      isl.group.position.y = isl.baseY + Math.sin(timeSec * 0.45 + isl.phase) * 0.9;
    }

    // Identify the nearest unclaimed ring so it glows brightest as the active visual beacon
    let nearestRingIdx = -1;
    let nearestRingDistSq = Infinity;
    for (let i = 0; i < relays.length; i++) {
      if (relays[i].claimed) continue;
      const rdx = relays[i].pos.x - playerPos.x;
      const rdy = relays[i].pos.y - playerPos.y;
      const rdz = relays[i].pos.z - playerPos.z;
      const dSq = rdx * rdx + rdy * rdy + rdz * rdz;
      if (dSq < nearestRingDistSq) {
        nearestRingDistSq = dSq;
        nearestRingIdx = i;
      }
    }

    // Animate 6 Golden Sky-Rings
    for (let i = 0; i < this.relayVisuals.length && i < relays.length; i++) {
      const rv = this.relayVisuals[i];
      const r = relays[i];
      const isNext = i === nearestRingIdx;
      rv.outerRing.rotation.z = timeSec * (isNext ? 0.9 : 0.55) + i;
      rv.innerHalo.rotation.z = -timeSec * (isNext ? 1.8 : 1.1);
      rv.waferMount.rotation.y = timeSec * 1.45 + i;
      rv.waferMount.position.y = Math.sin(timeSec * 2.2 + i) * 0.65;

      if (r.claimed) {
        rv.ringMat.color.setHex(0x38bdf8);
        rv.ringMat.emissive.setHex(0x0c4a6e);
        rv.ringMat.emissiveIntensity = 0.25;
        rv.haloMat.opacity = 0.14;
        rv.beaconMat.opacity = 0.03;
        rv.waferMount.visible = false;
        rv.outerRing.scale.setScalar(1);
      } else {
        rv.ringMat.color.setHex(isNext ? 0xffe07d : 0xf4c453);
        rv.ringMat.emissive.setHex(isNext ? 0xd97706 : 0x92540a);
        rv.ringMat.emissiveIntensity = (isNext ? 0.72 : 0.42) + Math.sin(timeSec * 3.5 + i) * 0.18;
        rv.haloMat.opacity = (isNext ? 0.78 : 0.45) + Math.sin(timeSec * 4 + i) * 0.14;
        rv.beaconMat.opacity = isNext ? 0.14 : 0.06;
        rv.waferMount.visible = true;
        const pulse = isNext ? 1 + Math.sin(timeSec * 3.8) * 0.035 : 1;
        rv.outerRing.scale.setScalar(pulse);
      }
    }

    // Animate Colossus Stan T-Rex tracking, jaw roar, shield dome, and defeat topple
    const dx = playerPos.x - CITADEL_POS.x;
    const dz = playerPos.z - CITADEL_POS.z;
    const targetYaw = Math.atan2(dx, dz);
    this.stanBaseYaw = THREE.MathUtils.lerp(this.stanBaseYaw, targetYaw, Math.min(1, dt * 1.2));
    this.stanMount.rotation.y = this.stanBaseYaw;

    if (boss.attackPhase === "defeated") {
      // Dramatic slow-mo Colossus topple
      const f = Math.min(1, boss.defeatTimer * 0.75);
      this.stanMount.rotation.x = f * 0.65;
      this.stanMount.position.y = 12 - f * 9.5;
    } else {
      this.stanMount.rotation.x = 0;
      this.stanMount.position.y = 12;
      if (this.stanNeckHead) {
        this.stanNeckHead.rotation.x = -0.14 - boss.roarIntensity * 0.28 + Math.sin(timeSec * 1.1) * 0.04;
      }
      if (this.stanLowerJaw) {
        this.stanLowerJaw.rotation.x = boss.roarIntensity * 0.68 + boss.telegraphProgress * 0.32;
      }
    }

    // Stan shield dome visibility
    this.stanShieldMesh.visible = boss.shieldActive && boss.attackPhase !== "defeated";
    this.stanShieldMesh.rotation.y = timeSec * 0.22;
    this.stanShieldMat.opacity = boss.awakened ? 0.34 : 0.18;

    // Stan molten roar glow in throat/jaws
    const throatMat = this.stanThroatGlow.material as THREE.MeshBasicMaterial;
    const roarGlow = Math.max(boss.telegraphProgress, boss.roarIntensity);
    throatMat.opacity = roarGlow * 0.85;
    const glowScale = 0.7 + roarGlow * 1.9;
    this.stanThroatGlow.scale.setScalar(glowScale);
  }
}
