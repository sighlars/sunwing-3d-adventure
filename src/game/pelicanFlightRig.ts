import * as THREE from "../../vendor/three.module.js";
import type { FlightState } from "./types";

interface WingSideRig {
  root: THREE.Group;
  innerPivot: THREE.Group;
  outerPivot: THREE.Group;
  tipProbe: THREE.Object3D;
}

const TRAIL_SEGMENTS = 18;

/**
 * Builds a sculptural, tapered 3-layer feathered avian gull-wing (`inner` + `outer` + `primaries`)
 * using beveled ExtrudeGeometry airfoil shapes so wings look seamless, thick, and organic from every angle.
 */
function buildSculptedAvianWing(
  side: -1 | 1,
  covertMat: THREE.Material,
  secondaryMat: THREE.Material,
  primaryMat: THREE.Material
): WingSideRig {
  const root = new THREE.Group();
  const innerPivot = new THREE.Group();
  root.add(innerPivot);

  // Inner airfoil wing (shoulder to wrist) — overlaps slightly inward (-0.22) so shoulders merge seamlessly into torso
  const innerShape = new THREE.Shape();
  innerShape.moveTo(-0.22, -0.36);
  innerShape.quadraticCurveTo(0.75, -0.48, 1.52, -0.32);
  innerShape.lineTo(1.56, 0.28);
  innerShape.quadraticCurveTo(0.78, 0.42, -0.22, 0.34);
  innerShape.closePath();

  const innerGeo = new THREE.ExtrudeGeometry(innerShape, {
    depth: 0.085,
    bevelEnabled: true,
    bevelThickness: 0.032,
    bevelSize: 0.028,
    bevelSegments: 2,
  });
  innerGeo.rotateX(Math.PI * 0.5);
  innerGeo.translate(0, 0.04, 0);
  if (side === -1) innerGeo.scale(-1, 1, 1);

  const innerMesh = new THREE.Mesh(innerGeo, covertMat);
  innerMesh.castShadow = true;
  innerPivot.add(innerMesh);

  // Subtle darker trailing secondary feathers overlapping inner wing
  const secBar = new THREE.Mesh(new THREE.BoxGeometry(1.42, 0.055, 0.22), secondaryMat);
  secBar.position.set(side * 0.78, -0.015, 0.36);
  innerPivot.add(secBar);

  // Outer wing (wrist to fanned primary tips)
  const outerPivot = new THREE.Group();
  outerPivot.position.set(side * 1.48, 0.01, -0.04);
  innerPivot.add(outerPivot);

  const outerShape = new THREE.Shape();
  outerShape.moveTo(0, -0.34);
  outerShape.quadraticCurveTo(0.78, -0.32, 1.62, -0.06);
  outerShape.quadraticCurveTo(1.48, 0.26, 0.85, 0.34);
  outerShape.lineTo(0, 0.28);
  outerShape.closePath();

  const outerGeo = new THREE.ExtrudeGeometry(outerShape, {
    depth: 0.06,
    bevelEnabled: true,
    bevelThickness: 0.022,
    bevelSize: 0.02,
    bevelSegments: 2,
  });
  outerGeo.rotateX(Math.PI * 0.5);
  outerGeo.translate(0, 0.03, 0);
  if (side === -1) outerGeo.scale(-1, 1, 1);

  const outerMesh = new THREE.Mesh(outerGeo, primaryMat);
  outerMesh.castShadow = true;
  outerPivot.add(outerMesh);

  // 4 fanned splayed primary flight feathers at the wingtip for unmistakable pelican silhouette!
  for (let f = 0; f < 4; f++) {
    const feather = new THREE.Mesh(new THREE.BoxGeometry(0.58 - f * 0.06, 0.032, 0.11), primaryMat);
    const angle = side * (-0.12 - f * 0.16);
    feather.position.set(side * (1.58 - f * 0.12), 0.01, 0.02 + f * 0.12);
    feather.rotation.y = angle;
    outerPivot.add(feather);
  }

  const tipProbe = new THREE.Object3D();
  tipProbe.position.set(side * 1.82, 0.01, 0.06);
  outerPivot.add(tipProbe);

  return { root, innerPivot, outerPivot, tipProbe };
}

/**
 * Hero Aerial Pelican Rig:
 * - Immediate composite soaring Pelican on frame 0
 * - Seamlessly hydrates torso/head/beak/Noogler-hat from bundled `pelican_hero_v3.glb`
 * - Anchors sculptural beveled multi-jointed gull-wings flush into shoulders (zero gaps!)
 * - Drives aerodynamic wingbeats, high-speed dive tuck, spinning propeller, barrel roll,
 *   and delicate tapered golden wingtip slipstream vortices.
 */
export class PelicanFlightRig {
  public readonly root: THREE.Group;
  private readonly bodyTiltGroup: THREE.Group;
  private readonly proceduralBody: THREE.Group;
  private glbBodyGroup: THREE.Group | null = null;

  private readonly leftWing: WingSideRig;
  private readonly rightWing: WingSideRig;
  private procPropeller!: THREE.Group;
  private glbPropeller: THREE.Object3D | null = null;
  private overdriveHalo!: THREE.Mesh;

  // Dual delicate wingtip slipstream ribbons in world space
  public readonly trailGroup: THREE.Group;
  private readonly leftTrailGeo: THREE.BufferGeometry;
  private readonly rightTrailGeo: THREE.BufferGeometry;
  private readonly leftTrailMat: THREE.MeshBasicMaterial;
  private readonly rightTrailMat: THREE.MeshBasicMaterial;
  private readonly leftHistory: THREE.Vector3[] = [];
  private readonly rightHistory: THREE.Vector3[] = [];
  private trailInitialized = false;

  // Scratch vectors (zero GC in render loop)
  private readonly _tipL = new THREE.Vector3();
  private readonly _tipR = new THREE.Vector3();
  private readonly _camUp = new THREE.Vector3(0, 1, 0);
  private readonly _side = new THREE.Vector3();
  private readonly _fwd = new THREE.Vector3();

  private readonly flashMaterials: THREE.MeshStandardMaterial[] = [];

  constructor() {
    this.root = new THREE.Group();
    this.root.name = "Sunwing_Pelican_Root";

    this.bodyTiltGroup = new THREE.Group();
    this.root.add(this.bodyTiltGroup);

    // Shared avian plumage materials (warm ivory coverts + slate-charcoal flight primaries)
    const covertMat = new THREE.MeshStandardMaterial({
      color: 0xf7f1e3,
      roughness: 0.72,
      metalness: 0.04,
      emissive: 0x261a0c,
      emissiveIntensity: 0.08,
    });
    const secondaryMat = new THREE.MeshStandardMaterial({
      color: 0xd9d2c5,
      roughness: 0.76,
      metalness: 0.04,
    });
    const primaryMat = new THREE.MeshStandardMaterial({
      color: 0x1e2536,
      roughness: 0.62,
      metalness: 0.1,
    });
    this.flashMaterials.push(covertMat, primaryMat);

    this.proceduralBody = this.buildProceduralBody(covertMat);
    this.bodyTiltGroup.add(this.proceduralBody);

    // Sculpted seamless gull-wings anchored snugly into torso shoulders
    this.leftWing = buildSculptedAvianWing(-1, covertMat, secondaryMat, primaryMat);
    this.leftWing.root.position.set(-0.34, 0.16, -0.15);
    this.rightWing = buildSculptedAvianWing(1, covertMat, secondaryMat, primaryMat);
    this.rightWing.root.position.set(0.34, 0.16, -0.15);
    this.bodyTiltGroup.add(this.leftWing.root, this.rightWing.root);

    // Subtle Solar Overdrive aura ring (visible during Surge / Phase 3)
    const haloGeo = new THREE.TorusGeometry(1.32, 0.036, 10, 36);
    const haloMat = new THREE.MeshBasicMaterial({
      color: 0xffd166,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.overdriveHalo = new THREE.Mesh(haloGeo, haloMat);
    this.overdriveHalo.position.set(0, 0.08, -0.1);
    this.bodyTiltGroup.add(this.overdriveHalo);

    // Delicate wingtip vortex trails
    this.trailGroup = new THREE.Group();
    this.trailGroup.name = "Sunwing_Wingtip_Trails";
    this.leftTrailGeo = this.createRibbonGeometry();
    this.rightTrailGeo = this.createRibbonGeometry();
    this.leftTrailMat = new THREE.MeshBasicMaterial({
      color: 0xffe4a0,
      transparent: true,
      opacity: 0.24,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.rightTrailMat = this.leftTrailMat.clone();

    const leftRibbon = new THREE.Mesh(this.leftTrailGeo, this.leftTrailMat);
    const rightRibbon = new THREE.Mesh(this.rightTrailGeo, this.rightTrailMat);
    leftRibbon.frustumCulled = false;
    rightRibbon.frustumCulled = false;
    this.trailGroup.add(leftRibbon, rightRibbon);

    for (let i = 0; i < TRAIL_SEGMENTS; i++) {
      this.leftHistory.push(new THREE.Vector3());
      this.rightHistory.push(new THREE.Vector3());
    }
  }

  private createRibbonGeometry(): THREE.BufferGeometry {
    const geo = new THREE.BufferGeometry();
    const positions = new Float32Array(TRAIL_SEGMENTS * 2 * 3);
    const indices: number[] = [];
    for (let i = 0; i < TRAIL_SEGMENTS - 1; i++) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      indices.push(a, b, c, b, d, c);
    }
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geo.setIndex(indices);
    return geo;
  }

  private buildProceduralBody(featherMat: THREE.MeshStandardMaterial): THREE.Group {
    const group = new THREE.Group();
    const beakMat = new THREE.MeshStandardMaterial({
      color: 0xf3a43b,
      roughness: 0.35,
      metalness: 0.05,
    });
    const pouchMat = new THREE.MeshStandardMaterial({
      color: 0xf7b955,
      emissive: 0x5c2c06,
      emissiveIntensity: 0.25,
      roughness: 0.45,
      metalness: 0.02,
    });
    const eyeMat = new THREE.MeshStandardMaterial({
      color: 0x111520,
      roughness: 0.08,
      metalness: 0.2,
    });
    this.flashMaterials.push(beakMat);

    // 1. Streamlined torso
    const torso = new THREE.Mesh(new THREE.SphereGeometry(0.58, 18, 14), featherMat);
    torso.scale.set(0.9, 0.8, 1.98);
    torso.castShadow = true;
    group.add(torso);

    // 2. Neck & Head
    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.34, 0.82, 12), featherMat);
    neck.position.set(0, 0.32, -0.96);
    neck.rotation.x = Math.PI * 0.32;
    group.add(neck);

    const head = new THREE.Mesh(new THREE.SphereGeometry(0.32, 14, 12), featherMat);
    head.position.set(0, 0.58, -1.32);
    head.scale.set(0.9, 0.92, 1.15);
    group.add(head);

    // 3. Long pelican bill + golden gular pouch
    const upperBill = new THREE.Mesh(new THREE.ConeGeometry(0.14, 1.18, 10), beakMat);
    upperBill.rotation.x = -Math.PI * 0.5;
    upperBill.scale.set(1.15, 1.0, 0.62);
    upperBill.position.set(0, 0.56, -1.98);
    group.add(upperBill);

    const pouch = new THREE.Mesh(new THREE.SphereGeometry(0.24, 12, 10), pouchMat);
    pouch.scale.set(0.75, 0.78, 2.2);
    pouch.position.set(0, 0.40, -1.82);
    group.add(pouch);

    for (const s of [-1, 1]) {
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.065, 10, 8), eyeMat);
      eye.position.set(s * 0.22, 0.65, -1.46);
      group.add(eye);
    }

    // 4. Iconic 4-color Noogler cap + spinning propeller
    const capGroup = new THREE.Group();
    capGroup.position.set(0, 0.84, -1.28);
    capGroup.rotation.x = -0.14;
    const capColors = [0x4285f4, 0xea4335, 0xfbbc05, 0x34a853];
    for (let i = 0; i < 4; i++) {
      const panel = new THREE.Mesh(
        new THREE.SphereGeometry(0.26, 8, 8, (i * Math.PI) / 2, Math.PI / 2, 0, Math.PI * 0.52),
        new THREE.MeshStandardMaterial({ color: capColors[i], roughness: 0.55 })
      );
      capGroup.add(panel);
    }
    this.procPropeller = new THREE.Group();
    this.procPropeller.position.set(0, 0.28, 0);
    const blade = new THREE.Mesh(
      new THREE.BoxGeometry(0.46, 0.025, 0.08),
      new THREE.MeshStandardMaterial({ color: 0xfbbc05, roughness: 0.28, metalness: 0.35 })
    );
    this.procPropeller.add(blade);
    capGroup.add(this.procPropeller);
    group.add(capGroup);

    // 5. Tail fan & tucked feet
    const tail = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.08, 0.96), featherMat);
    tail.position.set(0, 0.08, 1.36);
    tail.rotation.x = 0.06;
    group.add(tail);

    for (const s of [-1, 1]) {
      const foot = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.06, 0.42), beakMat);
      foot.position.set(s * 0.22, -0.32, 0.92);
      group.add(foot);
    }

    return group;
  }

  /**
   * Hydrates the high-detail torso, head, beak, gular pouch, and Noogler propeller hat from
   * `pelican_hero_v3.glb` while keeping the sculptural beveled gull-wings anchored seamlessly.
   */
  public async loadHeroGlb(): Promise<void> {
    try {
      const [{ GLTFLoader }, { clone: cloneSkeleton }] = await Promise.all([
        import("../../vendor/GLTFLoader.js"),
        import("../../vendor/SkeletonUtils.js"),
      ]);
      const loader = new GLTFLoader();
      const gltf = (await loader.loadAsync("/assets/glb/pelican_hero_v3.glb")) as {
        scene: THREE.Group;
      };
      if (!gltf?.scene) return;

      const src = gltf.scene;
      const armature = src.getObjectByName("Pelican_Armature");
      if (!armature) return;

      const upgradeMat = (mat: THREE.Material, meshName: string): THREE.Material => {
        if (!(mat instanceof THREE.MeshStandardMaterial)) return mat;
        const lower = `${mat.name || ""} ${meshName}`.toLowerCase();
        if (lower.includes("shadow")) {
          mat.visible = false;
          return mat;
        }
        const m = new THREE.MeshStandardMaterial({
          color: mat.color ? mat.color.clone() : new THREE.Color(0xffffff),
          map: mat.map || null,
          normalMap: mat.normalMap || null,
          roughnessMap: mat.roughnessMap || null,
          roughness: lower.includes("eye") ? 0.06 : mat.roughnessMap ? 0.92 : 0.72,
          metalness: lower.includes("propeller") ? 0.2 : 0.02,
          emissive: new THREE.Color(lower.includes("pouch") ? 0x4a2204 : 0x1a120a),
          emissiveIntensity: lower.includes("pouch") ? 0.25 : 0.06,
          side: THREE.DoubleSide,
        });
        this.flashMaterials.push(m);
        return m;
      };

      const cloneMeshClean = (node: THREE.Object3D | undefined): THREE.Object3D | null => {
        if (!node) return null;
        const c = node.clone(true);
        c.position.set(0, 0, 0);
        c.rotation.set(0, 0, 0);
        c.scale.set(1, 1, 1);
        c.traverse((obj: THREE.Object3D) => {
          const mesh = obj as THREE.Mesh;
          if (mesh.isMesh) {
            if (/shadow|blob/i.test(mesh.name)) {
              mesh.visible = false;
              return;
            }
            mesh.castShadow = true;
            mesh.receiveShadow = false;
            if (Array.isArray(mesh.material)) {
              mesh.material = mesh.material.map((mm: THREE.Material) => upgradeMat(mm, mesh.name));
            } else if (mesh.material) {
              mesh.material = upgradeMat(mesh.material, mesh.name);
            }
          }
        });
        return c;
      };

      const bodyClone = cloneSkeleton(armature);
      bodyClone.traverse((obj: THREE.Object3D) => {
        const mesh = obj as THREE.Mesh;
        if (mesh.isMesh) {
          if (/shadow|blob/i.test(mesh.name)) {
            mesh.visible = false;
            return;
          }
          mesh.castShadow = true;
          mesh.receiveShadow = false;
          if (Array.isArray(mesh.material)) {
            mesh.material = mesh.material.map((mm: THREE.Material) => upgradeMat(mm, mesh.name));
          } else if (mesh.material) {
            mesh.material = upgradeMat(mesh.material, mesh.name);
          }
        }
      });

      const heroWrap = new THREE.Group();
      heroWrap.name = "Pelican_GLB_Body";
      heroWrap.rotation.y = Math.PI; // Original faces +Z -> -Z forward
      heroWrap.rotation.x = -0.92; // Sleek horizontal soaring posture
      heroWrap.position.set(0, -0.45, 0.55);
      heroWrap.scale.setScalar(1.55);
      heroWrap.add(bodyClone);

      const headBone = bodyClone.getObjectByName("Head");
      const hatMesh = cloneMeshClean(src.getObjectByName("Pelican_Noogler_Hat"));
      const propMesh = cloneMeshClean(
        src.getObjectByName("Pelican_Propeller") || src.getObjectByName("Pelican_Noogler_Propeller")
      );
      if (headBone && hatMesh) {
        const hatPivot = new THREE.Group();
        hatPivot.position.set(0, 0.16, 0.02);
        hatPivot.rotation.set(0.24, 0, 0);
        hatPivot.add(hatMesh);
        if (propMesh) {
          const propPivot = new THREE.Group();
          propPivot.position.set(0, 0.095, 0.015);
          propPivot.add(propMesh);
          hatPivot.add(propPivot);
          this.glbPropeller = propPivot;
        }
        headBone.add(hatPivot);
      }

      this.glbBodyGroup = heroWrap;
      this.bodyTiltGroup.add(heroWrap);
      this.proceduralBody.visible = false;
      // Anchor wing shoulders deep and flush into the GLB torso flanks (zero air gap)
      this.leftWing.root.position.set(-0.16, -0.02, 0.14);
      this.rightWing.root.position.set(0.16, -0.02, 0.14);
    } catch {
      // Procedural body stays active seamlessly
    }
  }

  public update(player: FlightState, phase: number, dt: number): void {
    this.root.position.set(player.pos.x, player.pos.y, player.pos.z);

    const barrelFrac = player.barrelRollTimer > 0 ? 1 - player.barrelRollTimer / 0.56 : 0;
    const barrelSpin = barrelFrac > 0 ? barrelFrac * Math.PI * 2 * player.barrelRollDir : 0;

    this.root.rotation.order = "YXZ";
    this.root.rotation.y = player.yaw;
    this.root.rotation.x = player.pitch;
    this.root.rotation.z = player.roll + barrelSpin;

    // Wingbeat kinematics: broad majestic flaps when climbing/boosting, sleek swept dihedral when diving
    const flapSin = Math.sin(player.flapPhase);
    const flapAmp = THREE.MathUtils.lerp(0.30, 0.07, player.wingTuck);
    const sweepBack = THREE.MathUtils.lerp(0.06, 0.52, player.wingTuck);
    const outerLag = Math.sin(player.flapPhase - 0.65) * flapAmp * 0.85;

    this.leftWing.innerPivot.rotation.z = -flapSin * flapAmp - 0.08;
    this.leftWing.innerPivot.rotation.y = -sweepBack;
    this.leftWing.outerPivot.rotation.z = -outerLag + 0.14;
    this.leftWing.outerPivot.rotation.y = -sweepBack * 0.4;

    this.rightWing.innerPivot.rotation.z = flapSin * flapAmp + 0.08;
    this.rightWing.innerPivot.rotation.y = sweepBack;
    this.rightWing.outerPivot.rotation.z = outerLag - 0.14;
    this.rightWing.outerPivot.rotation.y = sweepBack * 0.4;

    // Airspeed-driven Noogler hat propeller spin
    const propSpin = player.speed * 0.55 * dt;
    this.procPropeller.rotation.y += propSpin;
    if (this.glbPropeller) {
      this.glbPropeller.rotation.y += propSpin;
    }

    // Overdrive / Surge halo pulse
    const overdriveStrength =
      player.surgeTimer > 0 ? 0.58 : phase === 3 ? 0.32 : player.speed > 42 ? 0.18 : 0;
    const haloMat = this.overdriveHalo.material as THREE.MeshBasicMaterial;
    haloMat.opacity = THREE.MathUtils.lerp(haloMat.opacity, overdriveStrength, Math.min(1, dt * 8));
    this.overdriveHalo.rotation.z += dt * 3.2;

    // Brief emissive flash on damage
    const isHurt = player.hurtFlashTimer > 0;
    for (let i = 0; i < this.flashMaterials.length; i++) {
      const m = this.flashMaterials[i];
      if (isHurt) {
        m.emissive.setHex(0xff3b2f);
        m.emissiveIntensity = 0.65;
      } else {
        m.emissive.setHex(0x1a120a);
        m.emissiveIntensity = phase === 3 ? 0.16 : 0.06;
      }
    }

    // Update delicate tapered golden wingtip vortices
    this.root.updateMatrixWorld(true);
    this.leftWing.tipProbe.getWorldPosition(this._tipL);
    this.rightWing.tipProbe.getWorldPosition(this._tipR);

    if (!this.trailInitialized) {
      for (let i = 0; i < TRAIL_SEGMENTS; i++) {
        this.leftHistory[i].copy(this._tipL);
        this.rightHistory[i].copy(this._tipR);
      }
      this.trailInitialized = true;
    } else {
      for (let i = TRAIL_SEGMENTS - 1; i > 0; i--) {
        this.leftHistory[i].copy(this.leftHistory[i - 1]);
        this.rightHistory[i].copy(this.rightHistory[i - 1]);
      }
      this.leftHistory[0].copy(this._tipL);
      this.rightHistory[0].copy(this._tipR);
    }

    const trailBoost = player.surgeTimer > 0 || player.speed > 40 ? 1.0 : 0.35;
    const targetOpacity = phase === 3 ? 0.34 : 0.12 + trailBoost * 0.16;
    this.leftTrailMat.opacity = targetOpacity;
    this.rightTrailMat.opacity = targetOpacity;
    this.leftTrailMat.color.setHex(player.surgeTimer > 0 || phase === 3 ? 0xffd166 : 0xfff0c8);
    this.rightTrailMat.color.copy(this.leftTrailMat.color);

    const ribbonWidth = 0.042 + trailBoost * 0.032;
    this.writeRibbon(this.leftTrailGeo, this.leftHistory, ribbonWidth);
    this.writeRibbon(this.rightTrailGeo, this.rightHistory, ribbonWidth);
    void this.glbBodyGroup;
  }

  public resetTrails(): void {
    this.trailInitialized = false;
  }

  private writeRibbon(
    geo: THREE.BufferGeometry,
    history: THREE.Vector3[],
    baseWidth: number
  ): void {
    const attr = geo.getAttribute("position") as THREE.BufferAttribute;
    const arr = attr.array as Float32Array;
    for (let i = 0; i < TRAIL_SEGMENTS; i++) {
      const curr = history[i];
      const next = history[Math.min(i + 1, TRAIL_SEGMENTS - 1)];
      this._fwd.subVectors(curr, next);
      if (this._fwd.lengthSq() < 1e-5) {
        this._fwd.set(0, 0, -1);
      } else {
        this._fwd.normalize();
      }
      this._side.crossVectors(this._fwd, this._camUp);
      if (this._side.lengthSq() < 1e-5) {
        this._side.set(1, 0, 0);
      } else {
        this._side.normalize();
      }

      const taper = Math.pow(1 - i / (TRAIL_SEGMENTS - 1), 1.45);
      const halfW = baseWidth * taper;
      const idx = i * 6;
      arr[idx] = curr.x - this._side.x * halfW;
      arr[idx + 1] = curr.y - this._side.y * halfW;
      arr[idx + 2] = curr.z - this._side.z * halfW;
      arr[idx + 3] = curr.x + this._side.x * halfW;
      arr[idx + 4] = curr.y + this._side.y * halfW;
      arr[idx + 5] = curr.z + this._side.z * halfW;
    }
    attr.needsUpdate = true;
  }
}
