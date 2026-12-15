import * as THREE from "../../vendor/three.module.js";
import { PelicanFlightRig } from "./pelicanFlightRig";
import { ArchipelagoWorld, createSkyEnvironmentTexture } from "./worldBuilder";
import {
  CITADEL_POS,
  clamp,
  dist3,
  findNextObjectiveTarget,
  forwardFromYawPitch,
  hasAimLockTarget,
} from "./sim";
import type { EnemyEntity, GuidanceState, SimEvent, SimWorldState, Vec3 } from "./types";

interface PooledParticle {
  active: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
  life: number;
  size: number;
  color: THREE.Color;
}

interface EnemyVisual {
  group: THREE.Group;
  telegraphBeam: THREE.Mesh;
  telegraphMat: THREE.MeshBasicMaterial;
  coreMaterials: THREE.MeshStandardMaterial[];
  upgradedWithWaymo: boolean;
}

const PARTICLE_POOL_SIZE = 280;

export function detectSoftwareWebGL(): boolean {
  try {
    const probe = document.createElement("canvas");
    const gl = probe.getContext("webgl2") || probe.getContext("webgl");
    if (!gl) return true;
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || "");
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

/**
 * Full 3D Sunwing Renderer:
 * - Modern ACESFilmic PBR pipeline + procedural sky RoomEnvironment reflections
 * - Software-WebGL guard (`isSoftwareGl` -> pixelRatio 1, no shadow map, `afterDraw` fenceSync pacing)
 * - Zero-GC pooled particle ring buffer (`InstancedMesh`), dynamic enemies with visible telegraph beams,
 *   expanding Stan seismic shockwave rings, and exponentially damped Cinematic Director cameras.
 */
export class SunwingRenderer {
  public readonly isSoftwareGl: boolean;
  public readonly renderer: THREE.WebGLRenderer;
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;
  public readonly world: ArchipelagoWorld;
  public readonly pelican: PelicanFlightRig;

  private readonly keyLight: THREE.DirectionalLight;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly rimLight: THREE.DirectionalLight;

  // Dynamic entity visual registries
  private readonly enemyGroup = new THREE.Group();
  private readonly enemyVisuals = new Map<number, EnemyVisual>();
  private readonly projectileGroup = new THREE.Group();
  private readonly projectileMeshes = new Map<number, THREE.Mesh>();
  private readonly shockwaveGroup = new THREE.Group();
  private readonly shockwaveMeshes = new Map<number, THREE.Mesh>();

  // Shared geometries & materials for projectiles / shockwaves
  private readonly playerBoltGeo = new THREE.ConeGeometry(0.45, 3.6, 6);
  private readonly playerBoltMat = new THREE.MeshBasicMaterial({ color: 0xffe066 });
  private readonly enemyBoltGeo = new THREE.OctahedronGeometry(1.15, 0);
  private readonly enemyBoltMat = new THREE.MeshBasicMaterial({ color: 0xff453a });
  private readonly shockwaveGeo = new THREE.TorusGeometry(1, 0.14, 10, 48);

  // Zero-GC Pooled Particle Ring Buffer (`InstancedMesh`)
  private readonly particleMesh: THREE.InstancedMesh;
  private readonly particles: PooledParticle[] = [];
  private particleCursor = 0;

  // Camera smoothing state
  private readonly camPos = new THREE.Vector3(0, 35, 132);
  private readonly camLook = new THREE.Vector3(0, 28, 80);
  private cameraInitialized = false;

  // Pre-allocated scratch math helpers (zero per-frame GC)
  private readonly _v1 = new THREE.Vector3();
  private readonly _v2 = new THREE.Vector3();
  private readonly _v3 = new THREE.Vector3();
  private readonly _q1 = new THREE.Quaternion();
  private readonly _m4 = new THREE.Matrix4();
  private readonly _up = new THREE.Vector3(0, 1, 0);
  private readonly _scale = new THREE.Vector3();
  private readonly _proj = new THREE.Vector3();
  private readonly _guidance: GuidanceState = {
    hasTarget: false,
    targetKind: "none",
    label: "",
    distanceM: 0,
    screenX: 0,
    screenY: 0,
    offscreen: false,
    angleRad: 0,
    aimLocked: false,
    incomingThreat: false,
  };

  private frameId = 0;
  private disposed = false;

  constructor(private readonly container: HTMLElement) {
    this.isSoftwareGl = detectSoftwareWebGL();

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: "high-performance",
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    const isMobileViewport =
      Math.min(window.innerWidth, window.innerHeight) <= 820 ||
      window.matchMedia?.("(pointer: coarse)").matches;
    this.renderer.setPixelRatio(
      this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, isMobileViewport ? 1.5 : 2)
    );
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.setSize(container.clientWidth || window.innerWidth, container.clientHeight || window.innerHeight);

    const canvas = this.renderer.domElement;
    canvas.className = "sunwing-canvas";
    canvas.setAttribute("data-testid", "game-canvas");
    canvas.setAttribute("aria-label", "SUNWING 3D Aerial Sky Arena");
    container.innerHTML = "";
    container.appendChild(canvas);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color("#13254a");
    this.scene.fog = new THREE.FogExp2("#e89c68", 0.0021);
    this.scene.environment = createSkyEnvironmentTexture(this.renderer);

    this.camera = new THREE.PerspectiveCamera(
      60,
      (container.clientWidth || window.innerWidth) / Math.max(1, container.clientHeight || window.innerHeight),
      0.5,
      1400
    );

    // Warm/cool 3-point atmospheric sun + twilight hemisphere + horizon rim light
    this.hemiLight = new THREE.HemisphereLight("#88b3e6", "#523a32", 1.15);
    this.scene.add(this.hemiLight);

    this.keyLight = new THREE.DirectionalLight("#ffd494", 2.35);
    this.keyLight.position.set(-80, 95, -240);
    if (!this.isSoftwareGl) {
      const shadowRes = isMobileViewport ? 512 : 1024;
      this.keyLight.castShadow = true;
      this.keyLight.shadow.mapSize.set(shadowRes, shadowRes);
      this.keyLight.shadow.camera.near = 10;
      this.keyLight.shadow.camera.far = 520;
      const d = 160;
      this.keyLight.shadow.camera.left = -d;
      this.keyLight.shadow.camera.right = d;
      this.keyLight.shadow.camera.top = d;
      this.keyLight.shadow.camera.bottom = -d;
      this.keyLight.shadow.bias = -0.0005;
      this.keyLight.shadow.normalBias = 0.03;
    }
    this.scene.add(this.keyLight);

    this.rimLight = new THREE.DirectionalLight("#7aa2ff", 0.85);
    this.rimLight.position.set(110, 48, 130);
    this.scene.add(this.rimLight);

    // Mount world & soaring Pelican rig
    this.world = new ArchipelagoWorld(this.scene);
    this.pelican = new PelicanFlightRig();
    this.scene.add(this.pelican.root);
    this.scene.add(this.pelican.trailGroup);
    this.scene.add(this.enemyGroup, this.projectileGroup, this.shockwaveGroup);

    // Rotate bolt geometry so cone points forward along -Z
    this.playerBoltGeo.rotateX(-Math.PI * 0.5);
    this.shockwaveGeo.rotateX(Math.PI * 0.5);

    // Pooled particle InstancedMesh
    const pGeo = new THREE.OctahedronGeometry(0.45, 0);
    const pMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.9,
    });
    this.particleMesh = new THREE.InstancedMesh(pGeo, pMat, PARTICLE_POOL_SIZE);
    this.particleMesh.frustumCulled = false;
    this.scene.add(this.particleMesh);

    for (let i = 0; i < PARTICLE_POOL_SIZE; i++) {
      this.particles.push({
        active: false,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        age: 0,
        life: 1,
        size: 1,
        color: new THREE.Color(0xffd166),
      });
      this._m4.makeScale(0, 0, 0);
      this.particleMesh.setMatrixAt(i, this._m4);
      this.particleMesh.setColorAt(i, this.particles[i].color);
    }
    this.particleMesh.instanceMatrix.needsUpdate = true;
    if (this.particleMesh.instanceColor) this.particleMesh.instanceColor.needsUpdate = true;

    // Context loss resilience
    canvas.addEventListener("webglcontextlost", (ev: Event) => {
      ev.preventDefault();
    });

    // Reveal the WebGL canvas smoothly after first paint over the matching CSS sunset backdrop
    window.requestAnimationFrame(() => {
      canvas.classList.add("is-ready");
    });

    // Stream the hero Pelican GLB gently after initial paint, then background-stream world GLBs on idle
    window.setTimeout(() => {
      void this.pelican.loadHeroGlb().finally(() => {
        window.setTimeout(() => {
          void this.world.loadWorldGlbs();
        }, 1200);
      });
    }, 220);
  }

  public ensureWorldGlbsLoaded(): void {
    void this.world.loadWorldGlbs();
  }

  public resize(): void {
    const w = this.container.clientWidth || window.innerWidth;
    const h = Math.max(1, this.container.clientHeight || window.innerHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  /**
   * Paces continuous rendering safely on software WebGL via `gl.fenceSync` + 80ms breathing room
   * while running full 60Hz `requestAnimationFrame` on hardware GPUs.
   */
  public scheduleNextFrame(tick: () => void): void {
    if (this.disposed) return;
    if (!this.isSoftwareGl) {
      this.frameId = window.requestAnimationFrame(tick);
      return;
    }

    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    if (typeof gl.fenceSync === "function") {
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (this.disposed) {
          if (sync) gl.deleteSync(sync);
          return;
        }
        const st = sync ? gl.getSyncParameter(sync, gl.SYNC_STATUS) : gl.SIGNALED;
        if (st === gl.UNSIGNALED) {
          this.frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          this.frameId = window.setTimeout(tick, 80);
        }
      };
      this.frameId = window.setTimeout(poll, 5);
    } else {
      this.frameId = window.setTimeout(tick, 90);
    }
  }

  public spawnBurst(pos: Vec3, count: number, hexColor: number, speed = 22, size = 0.85): void {
    for (let i = 0; i < count; i++) {
      const p = this.particles[this.particleCursor];
      this.particleCursor = (this.particleCursor + 1) % PARTICLE_POOL_SIZE;
      p.active = true;
      p.pos.set(pos.x, pos.y, pos.z);
      // Deterministic golden-angle spherical distribution
      const phi = Math.acos(1 - (2 * ((i + 0.5) / Math.max(1, count))));
      const theta = Math.PI * (1 + Math.sqrt(5)) * (i + this.particleCursor);
      const spd = speed * (0.45 + ((i * 37) % 100) / 110);
      p.vel.set(
        Math.sin(phi) * Math.cos(theta) * spd,
        Math.cos(phi) * spd + 3,
        Math.sin(phi) * Math.sin(theta) * spd
      );
      p.age = 0;
      p.life = 0.45 + ((i * 19) % 10) * 0.055;
      p.size = size * (0.65 + ((i * 13) % 10) * 0.08);
      p.color.setHex(hexColor);
    }
  }

  public handleEvents(events: SimEvent[]): void {
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (!ev.pos) continue;
      if (ev.type === "ring_claimed") {
        this.spawnBurst(ev.pos, 26, 0xffd166, 30, 1.15);
      } else if (ev.type === "enemy_destroyed") {
        this.spawnBurst(ev.pos, 20, 0xff6b35, 26, 1.0);
      } else if (ev.type === "boss_core_destroyed") {
        this.spawnBurst(ev.pos, 32, 0xffc857, 36, 1.45);
      } else if (ev.type === "enemy_hit") {
        this.spawnBurst(ev.pos, 7, 0xfff3b0, 14, 0.65);
      } else if (ev.type === "player_hurt") {
        this.spawnBurst(ev.pos, 14, 0xff3b30, 18, 0.85);
      } else if (ev.type === "barrel_deflect" || ev.type === "surge_triggered") {
        this.spawnBurst(ev.pos, 14, 0xffe066, 20, 0.75);
      } else if (ev.type === "victory") {
        this.spawnBurst({ x: CITADEL_POS.x, y: 36, z: CITADEL_POS.z }, 42, 0xffd166, 44, 1.7);
      }
    }
  }

  private createEnemyVisual(enemy: EnemyEntity): EnemyVisual {
    const group = new THREE.Group();
    const coreMaterials: THREE.MeshStandardMaterial[] = [];

    if (enemy.kind === "boss_core") {
      // Sculpted Apex Core Relic: glowing molten crystal + twin orbiting brass rings
      const crystalMat = new THREE.MeshStandardMaterial({
        color: 0xffc857,
        emissive: 0xff4d1a,
        emissiveIntensity: 0.9,
        roughness: 0.15,
        metalness: 0.5,
      });
      const brassMat = new THREE.MeshStandardMaterial({
        color: 0xe6b85c,
        roughness: 0.25,
        metalness: 0.88,
      });
      coreMaterials.push(crystalMat);

      const crystal = new THREE.Mesh(new THREE.OctahedronGeometry(3.2, 0), crystalMat);
      const ringA = new THREE.Mesh(new THREE.TorusGeometry(4.6, 0.32, 8, 24), brassMat);
      const ringB = new THREE.Mesh(new THREE.TorusGeometry(5.3, 0.24, 8, 24), brassMat);
      ringB.rotation.x = Math.PI * 0.5;
      group.add(crystal, ringA, ringB);
    } else if (enemy.kind === "charger") {
      // Storm-Seeker Dart: sleek 5-part obsidian & crimson-amber arrowhead craft
      const hullMat = new THREE.MeshStandardMaterial({
        color: 0x1e2230,
        roughness: 0.38,
        metalness: 0.72,
      });
      const accentMat = new THREE.MeshStandardMaterial({
        color: 0xff6b2b,
        emissive: 0xd9381e,
        emissiveIntensity: 0.75,
        roughness: 0.22,
        metalness: 0.4,
      });
      coreMaterials.push(hullMat, accentMat);

      const nose = new THREE.Mesh(new THREE.ConeGeometry(1.15, 5.2, 5), hullMat);
      nose.rotation.x = -Math.PI * 0.5;
      const wingL = new THREE.Mesh(new THREE.BoxGeometry(4.8, 0.18, 1.8), hullMat);
      wingL.position.set(0, 0, 0.8);
      const dorsal = new THREE.Mesh(new THREE.BoxGeometry(0.22, 1.5, 2.2), accentMat);
      dorsal.position.set(0, 0.65, 1.0);
      const engineGlow = new THREE.Mesh(new THREE.SphereGeometry(0.75, 10, 8), accentMat);
      engineGlow.position.set(0, 0, 2.6);
      group.add(nose, wingL, dorsal, engineGlow);
    } else {
      // Waymo Sky-Skimmer Sentinel Flanker: sleek hover-craft with glowing twin stabilizers
      const hullMat = new THREE.MeshStandardMaterial({
        color: 0xdbe2ec,
        roughness: 0.28,
        metalness: 0.45,
      });
      const canopyMat = new THREE.MeshStandardMaterial({
        color: 0x161b28,
        roughness: 0.12,
        metalness: 0.85,
      });
      const glowMat = new THREE.MeshStandardMaterial({
        color: 0xff4d4f,
        emissive: 0xe63946,
        emissiveIntensity: 0.8,
        roughness: 0.2,
      });
      coreMaterials.push(hullMat, glowMat);

      const chassis = new THREE.Mesh(new THREE.BoxGeometry(2.4, 1.05, 4.4), hullMat);
      const dome = new THREE.Mesh(new THREE.SphereGeometry(1.15, 12, 10), canopyMat);
      dome.scale.set(0.95, 0.55, 1.45);
      dome.position.set(0, 0.55, -0.1);
      const lidar = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.52, 0.42, 12), glowMat);
      lidar.position.set(0, 1.18, -0.1);
      const wingL = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.14, 1.2), glowMat);
      wingL.position.set(-2.1, -0.1, 0.4);
      const wingR = wingL.clone();
      wingR.position.x = 2.1;
      group.add(chassis, dome, lidar, wingL, wingR);
    }

    // High-contrast 3D Telegraph Laser Lock Beam (points along -Z ahead of enemy)
    const telegraphMat = new THREE.MeshBasicMaterial({
      color: 0xff3b30,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const beamGeo = new THREE.CylinderGeometry(0.14, 0.48, 72, 8);
    beamGeo.rotateX(Math.PI * 0.5);
    beamGeo.translate(0, 0, -36);
    const telegraphBeam = new THREE.Mesh(beamGeo, telegraphMat);
    group.add(telegraphBeam);

    this.enemyGroup.add(group);
    return {
      group,
      telegraphBeam,
      telegraphMat,
      coreMaterials,
      upgradedWithWaymo: false,
    };
  }

  private syncDynamicEntities(world: SimWorldState, dt: number): void {
    // 1. Enemies
    const liveEnemyIds = new Set<number>();
    for (let i = 0; i < world.enemies.length; i++) {
      const e = world.enemies[i];
      liveEnemyIds.add(e.id);
      let vis = this.enemyVisuals.get(e.id);
      if (!vis) {
        vis = this.createEnemyVisual(e);
        this.enemyVisuals.set(e.id, vis);
      }

      // Upgrade flanker with bundled `waymo_gen6_v4.glb` hull once loaded!
      if (e.kind === "flanker" && !vis.upgradedWithWaymo && this.world.waymoPrototype) {
        vis.upgradedWithWaymo = true;
        const waymoClone = this.world.waymoPrototype.clone(true);
        waymoClone.scale.setScalar(1.05);
        waymoClone.position.set(0, -0.65, 0);
        waymoClone.rotation.y = Math.PI;
        vis.group.add(waymoClone);
      }

      vis.group.position.set(e.pos.x, e.pos.y, e.pos.z);
      vis.group.rotation.order = "YXZ";
      vis.group.rotation.y = e.yaw;
      vis.group.rotation.x = e.pitch;
      vis.group.rotation.z = e.roll;

      if (e.kind === "boss_core") {
        vis.group.children[0].rotation.y += dt * 1.8;
        vis.group.children[1].rotation.x += dt * 2.1;
        vis.group.children[2].rotation.y -= dt * 1.7;
      }

      // KO shrink & dissolve feedback
      if (e.state === "ko") {
        const s = Math.max(0.05, e.koTimer / 0.42);
        vis.group.scale.setScalar(s);
      } else {
        vis.group.scale.setScalar(1);
      }

      // Visible telegraph laser lock beam
      if (e.telegraphProgress > 0) {
        vis.telegraphBeam.visible = true;
        vis.telegraphMat.opacity = 0.25 + e.telegraphProgress * 0.65;
        vis.telegraphBeam.scale.set(
          1 + e.telegraphProgress * 1.1,
          1 + e.telegraphProgress * 1.1,
          1
        );
      } else {
        vis.telegraphBeam.visible = false;
      }

      // White hit-flash on impact
      const flash = e.hitFlashTimer > 0;
      for (let m = 0; m < vis.coreMaterials.length; m++) {
        if (flash) {
          vis.coreMaterials[m].emissive.setHex(0xffffff);
          vis.coreMaterials[m].emissiveIntensity = 1.6;
        } else if (e.kind === "boss_core") {
          vis.coreMaterials[m].emissive.setHex(0xff4d1a);
          vis.coreMaterials[m].emissiveIntensity = 0.9;
        } else {
          vis.coreMaterials[m].emissive.setHex(e.telegraphProgress > 0 ? 0xff2d20 : 0x501410);
          vis.coreMaterials[m].emissiveIntensity = e.telegraphProgress > 0 ? 1.1 : 0.25;
        }
      }
    }

    for (const [id, vis] of this.enemyVisuals) {
      if (!liveEnemyIds.has(id)) {
        this.enemyGroup.remove(vis.group);
        this.enemyVisuals.delete(id);
      }
    }

    // 2. Projectiles
    const liveProjIds = new Set<number>();
    for (let i = 0; i < world.projectiles.length; i++) {
      const pr = world.projectiles[i];
      liveProjIds.add(pr.id);
      let mesh = this.projectileMeshes.get(pr.id);
      if (!mesh) {
        mesh = new THREE.Mesh(
          pr.fromPlayer ? this.playerBoltGeo : this.enemyBoltGeo,
          pr.fromPlayer ? this.playerBoltMat : this.enemyBoltMat
        );
        this.projectileGroup.add(mesh);
        this.projectileMeshes.set(pr.id, mesh);
      }
      mesh.position.set(pr.pos.x, pr.pos.y, pr.pos.z);
      if (pr.fromPlayer) {
        this._v1.set(pr.pos.x + pr.vel.x, pr.pos.y + pr.vel.y, pr.pos.z + pr.vel.z);
        mesh.lookAt(this._v1);
      } else {
        mesh.rotation.y += dt * 7;
        mesh.rotation.x += dt * 5;
      }
    }
    for (const [id, mesh] of this.projectileMeshes) {
      if (!liveProjIds.has(id)) {
        this.projectileGroup.remove(mesh);
        this.projectileMeshes.delete(id);
      }
    }

    // 3. Expanding Stan Seismic Shockwave Rings
    const liveSwIds = new Set<number>();
    for (let i = 0; i < world.shockwaves.length; i++) {
      const sw = world.shockwaves[i];
      liveSwIds.add(sw.id);
      let mesh = this.shockwaveMeshes.get(sw.id);
      if (!mesh) {
        const mat = new THREE.MeshBasicMaterial({
          color: 0xff6b2b,
          transparent: true,
          opacity: 0.85,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        mesh = new THREE.Mesh(this.shockwaveGeo, mat);
        this.shockwaveGroup.add(mesh);
        this.shockwaveMeshes.set(sw.id, mesh);
      }
      mesh.position.set(sw.origin.x, sw.y, sw.origin.z);
      mesh.scale.set(sw.radius, 2.2, sw.radius);
      const fade = clamp(1 - sw.radius / sw.maxRadius, 0, 1);
      (mesh.material as THREE.MeshBasicMaterial).opacity = fade * 0.82;
    }
    for (const [id, mesh] of this.shockwaveMeshes) {
      if (!liveSwIds.has(id)) {
        this.shockwaveGroup.remove(mesh);
        (mesh.material as THREE.Material).dispose();
        this.shockwaveMeshes.delete(id);
      }
    }
  }

  private updateParticles(dt: number): void {
    let dirty = false;
    for (let i = 0; i < PARTICLE_POOL_SIZE; i++) {
      const p = this.particles[i];
      if (!p.active) continue;
      dirty = true;
      p.age += dt;
      if (p.age >= p.life) {
        p.active = false;
        this._m4.makeScale(0, 0, 0);
        this.particleMesh.setMatrixAt(i, this._m4);
        continue;
      }
      p.pos.addScaledVector(p.vel, dt);
      p.vel.multiplyScalar(Math.max(0, 1 - dt * 1.9));
      const s = p.size * (1 - p.age / p.life);
      this._scale.setScalar(Math.max(0.01, s));
      this._m4.compose(p.pos, this._q1, this._scale);
      this.particleMesh.setMatrixAt(i, this._m4);
      this.particleMesh.setColorAt(i, p.color);
    }
    if (dirty) {
      this.particleMesh.instanceMatrix.needsUpdate = true;
      if (this.particleMesh.instanceColor) this.particleMesh.instanceColor.needsUpdate = true;
    }
  }

  private updateCamera(world: SimWorldState, dt: number): void {
    const p = world.player;

    const isPortrait = this.camera.aspect < 0.85;

    if (world.gameState === "title") {
      // Sweeping hero flyover: on desktop Pelican sits right-center opposite title; on portrait phones it soars high above the lower title block!
      const t = world.worldTimeSec;
      const fwd = forwardFromYawPitch(p.yaw, p.pitch);
      const rightX = Math.cos(p.yaw);
      const rightZ = -Math.sin(p.yaw);
      const sway = Math.sin(t * 0.45) * 2.2;
      if (isPortrait) {
        this._v1.set(
          p.pos.x - fwd.x * 11.2 - rightX * (1.8 + sway * 0.35),
          p.pos.y + 1.4 + Math.sin(t * 0.6) * 0.6,
          p.pos.z - fwd.z * 11.2 - rightZ * (1.8 + sway * 0.35)
        );
        // Aim slightly below the Pelican so it frames proudly in the upper-middle sky above the title & Play button
        this._v2.set(
          p.pos.x + fwd.x * 14,
          p.pos.y - 3.6,
          p.pos.z + fwd.z * 14
        );
      } else {
        this._v1.set(
          p.pos.x - fwd.x * 8.6 - rightX * (4.4 + sway * 0.4),
          p.pos.y + 2.3 + Math.sin(t * 0.6) * 0.8,
          p.pos.z - fwd.z * 8.6 - rightZ * (4.4 + sway * 0.4)
        );
        // Aim slightly left of the Pelican so it sits cleanly in the right two-thirds opposite the title lockup
        this._v2.set(
          p.pos.x + fwd.x * 16 - rightX * 3.8,
          p.pos.y + 0.6,
          p.pos.z + fwd.z * 16 - rightZ * 3.8
        );
      }
      if (!this.cameraInitialized) {
        this.camPos.copy(this._v1);
        this.camLook.copy(this._v2);
        this.cameraInitialized = true;
      } else {
        const k = 1 - Math.exp(-3.6 * dt);
        this.camPos.lerp(this._v1, k);
        this.camLook.lerp(this._v2, k);
      }
      this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, isPortrait ? 60 : 52, Math.min(1, dt * 4));
      this.camera.updateProjectionMatrix();
      this.camera.position.copy(this.camPos);
      this.camera.lookAt(this.camLook);
      return;
    }

    // Active gameplay camera (Chase or Cinematic Hero Wing-Cam)
    const fwd = forwardFromYawPitch(p.yaw, p.pitch);
    this._v3.set(fwd.x, fwd.y, fwd.z);
    // Right vector in world horizontal plane
    const rightX = Math.cos(p.yaw);
    const rightZ = -Math.sin(p.yaw);

    if (world.cameraMode === "cinema") {
      // Dramatic low-angle wing-hero cinema shot sweeping across the Pelican's silhouette
      const sweep = Math.sin(world.elapsedSec * 0.45) * 3.5;
      const dist = isPortrait ? 13.8 : 11.5;
      this._v1.set(
        p.pos.x - fwd.x * dist + rightX * (6.2 + sweep),
        p.pos.y - fwd.y * 5.0 + 2.4,
        p.pos.z - fwd.z * dist + rightZ * (6.2 + sweep)
      );
      this._v2.set(
        p.pos.x + fwd.x * 34,
        p.pos.y + fwd.y * 24 + 1.0,
        p.pos.z + fwd.z * 34
      );
    } else {
      // Crisp, exhilarating Chase Cam with slight elevation and generous forward horizon sightline
      const boostLag = p.surgeTimer > 0 ? 3.2 : 0;
      const distBack = (isPortrait ? 17.2 : 14.5) + boostLag;
      this._v1.set(
        p.pos.x - fwd.x * distBack,
        Math.max(4.5, p.pos.y - fwd.y * distBack + (isPortrait ? 4.6 : 4.2)),
        p.pos.z - fwd.z * distBack
      );
      this._v2.set(
        p.pos.x + fwd.x * 42,
        p.pos.y + fwd.y * 32 + 1.4,
        p.pos.z + fwd.z * 42
      );
    }

    const followAlpha = 1 - Math.exp(-7.2 * dt);
    this.camPos.lerp(this._v1, followAlpha);
    this.camLook.lerp(this._v2, 1 - Math.exp(-10.5 * dt));

    // Speed-reactive FOV kick (wider base FOV on portrait phones so full wingspan & rings stay visible!)
    const speedNorm = clamp((p.speed - 26) / 34, 0, 1);
    const baseFov = (world.cameraMode === "cinema" ? 56 : 60) + (isPortrait ? 8 : 0);
    const desiredFov = baseFov + speedNorm * 16 + (p.surgeTimer > 0 ? 4 : 0);
    if (Math.abs(this.camera.fov - desiredFov) > 0.05) {
      this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, desiredFov, Math.min(1, dt * 6));
      this.camera.updateProjectionMatrix();
    }

    // Decaying trauma^2 camera shake
    const shake = world.cameraTrauma * world.cameraTrauma;
    const shakeX = shake > 0.001 ? Math.sin(world.worldTimeSec * 47.0) * shake * 1.4 : 0;
    const shakeY = shake > 0.001 ? Math.cos(world.worldTimeSec * 53.0) * shake * 1.1 : 0;

    this.camera.position.set(this.camPos.x + shakeX, this.camPos.y + shakeY, this.camPos.z);
    this.camera.lookAt(this.camLook);
    // Subtle horizon banking roll in chase cam for thrilling flight feel
    this.camera.rotateZ(-p.roll * 0.16);
  }

  public snapCameraToGameplay(world: SimWorldState): void {
    const p = world.player;
    const fwd = forwardFromYawPitch(p.yaw, p.pitch);
    this.camPos.set(p.pos.x - fwd.x * 14.5, p.pos.y + 4.2, p.pos.z - fwd.z * 14.5);
    this.camLook.set(p.pos.x + fwd.x * 42, p.pos.y + 1.4, p.pos.z + fwd.z * 42);
    this.cameraInitialized = true;
    this.pelican.resetTrails();
  }

  public renderFrame(world: SimWorldState, dt: number): void {
    this.handleEvents(world.events);
    this.pelican.update(world.player, world.phase, dt);
    this.world.update(
      world.worldTimeSec,
      dt,
      world.phase,
      world.relays,
      world.boss,
      world.player.pos,
      this.scene,
      this.keyLight,
      this.hemiLight
    );
    this.syncDynamicEntities(world, dt);
    this.updateParticles(dt);
    this.updateCamera(world, dt);
    this.renderer.render(this.scene, this.camera);
  }

  /**
   * Projects the next objective (next Gold Ring or nearest Boss Crystal) into 2D screen space
   * and evaluates aim-lock & incoming attack telegraphs for instant zero-confusion player guidance.
   */
  public computeGuidance(world: SimWorldState): GuidanceState {
    const g = this._guidance;
    if (world.gameState !== "playing") {
      g.hasTarget = false;
      g.targetKind = "none";
      g.aimLocked = false;
      g.incomingThreat = false;
      return g;
    }

    g.aimLocked = hasAimLockTarget(world);

    // Check whether an enemy or the boss is actively winding up an attack right now
    let threat = world.mode === "quest" && world.boss.attackPhase === "telegraph";
    if (!threat && world.mode === "quest") {
      for (let i = 0; i < world.enemies.length; i++) {
        const e = world.enemies[i];
        if (e.alive && e.telegraphProgress > 0.25) {
          threat = true;
          break;
        }
      }
    }
    g.incomingThreat = threat;

    const target = findNextObjectiveTarget(world);
    if (!target) {
      g.hasTarget = false;
      g.targetKind = "none";
      return g;
    }

    const vw = this.container.clientWidth || window.innerWidth;
    const vh = Math.max(1, this.container.clientHeight || window.innerHeight);

    this._proj.set(target.pos.x, target.pos.y, target.pos.z);
    // Test whether target is in front of the camera in camera-view space
    const camSpaceZ = this._proj.clone().applyMatrix4(this.camera.matrixWorldInverse).z;
    const isBehind = camSpaceZ >= -0.5;

    this._proj.project(this.camera);
    let sx = (this._proj.x * 0.5 + 0.5) * vw;
    let sy = (-this._proj.y * 0.5 + 0.5) * vh;

    if (isBehind) {
      // Mirror NDC direction when target is behind the camera so edge arrow points the shortest turn direction
      sx = vw - sx;
      sy = vh - sy;
    }

    const isNarrow = vw <= 820;
    const marginX = Math.min(72, vw * 0.16);
    const marginTop = isNarrow ? 196 : 104;
    const marginBottom = isNarrow ? 168 : 92;
    const offscreen =
      isBehind ||
      sx < marginX ||
      sx > vw - marginX ||
      sy < marginTop ||
      sy > vh - marginBottom;

    const cx = vw * 0.5;
    const cy = vh * 0.5;
    const dx = sx - cx;
    const dy = sy - cy;
    const angleRad = Math.atan2(dy, dx);

    if (offscreen) {
      // Intersect ray from screen center with the safe inner frame rectangle
      const halfW = Math.max(40, vw * 0.5 - marginX);
      const halfHTop = Math.max(40, cy - marginTop);
      const halfHBot = Math.max(40, vh - marginBottom - cy);
      const cos = Math.cos(angleRad);
      const sin = Math.sin(angleRad);
      const tx = Math.abs(cos) > 1e-4 ? halfW / Math.abs(cos) : Infinity;
      const ty = sin < -1e-4 ? halfHTop / -sin : sin > 1e-4 ? halfHBot / sin : Infinity;
      const t = Math.min(tx, ty);
      sx = cx + cos * t;
      sy = cy + sin * t;
    }

    g.hasTarget = true;
    g.targetKind = target.kind;
    g.label = target.label;
    g.distanceM = Math.max(1, Math.round(dist3(world.player.pos, target.pos)));
    g.screenX = sx;
    g.screenY = sy;
    g.offscreen = offscreen;
    g.angleRad = angleRad;
    return g;
  }

  public dispose(): void {
    this.disposed = true;
    window.cancelAnimationFrame(this.frameId);
    window.clearTimeout(this.frameId);
    this.renderer.dispose();
  }
}
