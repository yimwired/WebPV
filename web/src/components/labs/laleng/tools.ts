/**
 * The tools a hand would hold: they come in from the bottom edge of the screen,
 * follow the pointer on the griddle, and cast real shadows on what they cross.
 * The handles always run off towards the viewer's lower right, which is where an
 * arm would be.
 */

import * as THREE from "three";

export type MeshLibrary = Record<string, THREE.BufferGeometry>;

/** Off the screen, where a tool waits until its step comes round. */
const WINGS = new THREE.Vector3(1.5, -2.9, 0.5);
const GLIDE = 16;

export const LADLE_RADIUS = 0.19;
export const RAKE_HALF = 0.28;
const LADLE_HEADING = THREE.MathUtils.degToRad(-58);
const BOTTLE_LEAN = THREE.MathUtils.degToRad(52);
const BOTTLE_HEADING = THREE.MathUtils.degToRad(-58);

/**
 * Lines along a tool's length and light falling off towards its tip. Flat steel
 * mirrors a single direction of the room, so without these a blade is one flat grey
 * and reads as plastic.
 */
export function brushSteel(material: THREE.MeshStandardMaterial) {
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vToolPoint;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvToolPoint = position;");
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        varying vec3 vToolPoint;
        float brushLine(float at) { return fract(sin(floor(at) * 91.7) * 47453.5); }`,
      )
      .replace(
        "#include <roughnessmap_fragment>",
        `#include <roughnessmap_fragment>
        float brushed = brushLine(vToolPoint.y * 140.0) * 0.5 + brushLine(vToolPoint.y * 61.0 + 3.0) * 0.5;
        diffuseColor.rgb *= (0.95 + 0.1 * brushed) * (0.78 + 0.3 * smoothstep(-0.8, 0.8, vToolPoint.x + vToolPoint.y * 0.7));
        roughnessFactor = clamp(roughnessFactor + (brushed - 0.5) * 0.08, 0.04, 1.0);`,
      );
  };
  material.customProgramCacheKey = () => "laleng-steel";
}

function follow(current: number, target: number, rate: number, dt: number): number {
  return target + (current - target) * Math.exp(-rate * dt);
}

abstract class Tool {
  readonly group = new THREE.Group();
  /** where this tool wants to be; null sends it back to the wings */
  readonly goal = new THREE.Vector3();
  active = false;
  readonly at = WINGS.clone();
  /** geometry this tool built for itself; the shared mesh library is the engine's to free */
  private readonly built: THREE.BufferGeometry[] = [];

  protected own<T extends THREE.BufferGeometry>(geometry: T): T {
    this.built.push(geometry);
    return geometry;
  }

  dispose() {
    for (const geometry of this.built) geometry.dispose();
  }

  protected glide(dt: number, instant: boolean) {
    const goal = this.active ? this.goal : WINGS;
    const rate = instant ? 1000 : this.active ? GLIDE : 7;
    this.at.set(follow(this.at.x, goal.x, rate, dt), follow(this.at.y, goal.y, rate, dt), follow(this.at.z, goal.z, rate, dt));
    this.group.visible = this.active || this.at.distanceToSquared(WINGS) > 0.02;
    return this.group.visible;
  }

  get moving(): boolean {
    const goal = this.active ? this.goal : WINGS;
    return this.at.distanceToSquared(goal) > 0.00002;
  }

  protected addPart(geometry: THREE.BufferGeometry | undefined, material: THREE.Material, parent: THREE.Object3D = this.group): THREE.Mesh {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  }
}

export class Ladle extends Tool {
  private readonly tiltFrame = new THREE.Group();
  /** a world-horizontal disc: batter's surface stays level however the ladle tips */
  readonly surface: THREE.Mesh;
  /** the batter falling from the lip */
  readonly stream: THREE.Mesh;
  tilt = 0;
  tiltGoal = 0;
  /** 1 full, 0 empty */
  level = 1;
  streaming = 0;
  private readonly lip = new THREE.Vector3();
  private readonly midpoint = new THREE.Vector3();

  constructor(meshes: MeshLibrary, steel: THREE.Material, grip: THREE.Material, batter: THREE.Material) {
    super();
    this.group.rotation.z = LADLE_HEADING;
    this.group.add(this.tiltFrame);
    this.addPart(meshes.ladleBowl, steel, this.tiltFrame);
    this.addPart(meshes.ladleHandle, steel, this.tiltFrame);
    // A long wooden grip off the end of the steel, or a tipped ladle's handle stops short in mid-griddle.
    const gripGeometry = this.own(new THREE.CapsuleGeometry(0.036, 2.2, 4, 10));
    gripGeometry.rotateZ(Math.PI / 2);
    const gripPart = this.addPart(gripGeometry, grip, this.tiltFrame);
    gripPart.position.set(2.42, 0, 0.72);
    gripPart.rotation.y = -0.28;

    // Darker towards the rim, where the batter meets the steel, or it reads as a lid.
    const surface = this.own(new THREE.RingGeometry(0.001, 1, 40, 6));
    const rings = surface.attributes.position;
    const shades = new Float32Array(rings.count * 3);
    for (let i = 0; i < rings.count; i++) {
      const out = Math.hypot(rings.getX(i), rings.getY(i));
      shades.fill(1 - 0.34 * out * out * out * out, i * 3, i * 3 + 3);
    }
    surface.setAttribute("color", new THREE.BufferAttribute(shades, 3));
    this.surface = new THREE.Mesh(surface, batter);
    this.surface.frustumCulled = false;
    const streamGeometry = this.own(new THREE.CylinderGeometry(1, 1, 1, 10, 1, true));
    streamGeometry.rotateX(Math.PI / 2);
    streamGeometry.setAttribute("color", new THREE.BufferAttribute(new Float32Array(streamGeometry.attributes.position.count * 3).fill(1), 3));
    this.stream = new THREE.Mesh(streamGeometry, batter);
    this.stream.castShadow = true;
    this.stream.frustumCulled = false;
  }

  /** Puts the lip over a point on the griddle. */
  aim(x: number, y: number, height: number) {
    const reach = LADLE_RADIUS * Math.cos(this.tilt);
    this.goal.set(x + Math.cos(LADLE_HEADING) * reach, y + Math.sin(LADLE_HEADING) * reach, height);
  }

  update(dt: number, clock: number, targetX: number, targetY: number, instant: boolean) {
    this.tilt = follow(this.tilt, this.tiltGoal, instant ? 1000 : 9, dt);
    const showing = this.glide(dt, instant);
    this.group.position.copy(this.at);
    this.tiltFrame.rotation.y = -this.tilt;

    const r = LADLE_RADIUS - 0.007;
    const drop = Math.max(r * Math.sin(this.tilt), THREE.MathUtils.lerp(r * 0.97, 0.022, this.level));
    const radius = Math.sqrt(Math.max(r * r - drop * drop, 0));
    this.surface.visible = showing && this.level > 0.005 && radius > 0.01;
    this.surface.position.set(this.at.x, this.at.y, this.at.z - drop);
    this.surface.scale.setScalar(radius);

    this.streaming = follow(this.streaming, this.tiltGoal > 0.3 && this.level > 0.002 ? 1 : 0, instant ? 1000 : 12, dt);
    this.stream.visible = showing && this.streaming > 0.03;
    if (this.stream.visible) {
      const lean = this.tilt;
      const across = LADLE_RADIUS * Math.cos(lean);
      this.lip.set(this.at.x - Math.cos(LADLE_HEADING) * across, this.at.y - Math.sin(LADLE_HEADING) * across, this.at.z - LADLE_RADIUS * Math.sin(lean));
      const dx = targetX - this.lip.x;
      const dy = targetY - this.lip.y;
      const dz = -this.lip.z;
      const length = Math.hypot(dx, dy, dz);
      this.midpoint.set(this.lip.x + dx / 2, this.lip.y + dy / 2, this.lip.z + dz / 2);
      this.stream.position.copy(this.midpoint);
      this.stream.lookAt(this.lip);
      const width = (0.014 + 0.004 * Math.sin(clock * 19)) * this.streaming;
      this.stream.scale.set(width, width, length);
    }
  }
}

export class Rake extends Tool {
  angle = Math.PI;
  angleGoal = Math.PI;
  private readonly mesh: THREE.Mesh;

  constructor(meshes: MeshLibrary, wood: THREE.Material) {
    super();
    this.mesh = this.addPart(meshes.rake, wood);
    // The mesh's handle leaves along +Y; this flips it to run towards the viewer.
    this.group.rotation.z = this.angle;
  }

  /**
   * Points the bar across the direction of travel, choosing whichever of the two
   * equivalent angles keeps the handle towards the viewer. A hand does not spin a
   * rake right round because the stroke turned.
   */
  faceTravel(dx: number, dy: number) {
    if (dx * dx + dy * dy < 1e-7) return;
    let goal = Math.atan2(dy, dx) + Math.PI / 2;
    const handleY = (angle: number) => Math.cos(angle);
    if (handleY(goal) > 0.2) goal += Math.PI;
    while (goal - this.angle > Math.PI) goal -= Math.PI * 2;
    while (goal - this.angle < -Math.PI) goal += Math.PI * 2;
    this.angleGoal = goal;
  }

  update(dt: number, instant: boolean) {
    this.angle = follow(this.angle, this.angleGoal, instant ? 1000 : 14, dt);
    this.glide(dt, instant);
    this.group.position.copy(this.at);
    this.group.rotation.z = this.angle;
  }

  /** The bar's direction in the griddle's plane. */
  get barAngle(): number {
    return this.angle;
  }
}

export class Spatula extends Tool {
  private readonly frame = new THREE.Group();
  heading = THREE.MathUtils.degToRad(-58);
  lift = 0;

  constructor(meshes: MeshLibrary, steel: THREE.Material, wood: THREE.Material) {
    super();
    this.group.add(this.frame);
    this.addPart(meshes.spatulaBlade, steel, this.frame);
    this.addPart(meshes.spatulaHandle, wood, this.frame);
  }

  update(dt: number, instant: boolean) {
    this.glide(dt, instant);
    this.group.position.copy(this.at);
    this.group.rotation.z = this.heading;
    this.frame.rotation.y = -this.lift;
  }
}

/** A wide steel scraper, for clearing the griddle. A plain plate with a grip is all it needs to be. */
export class Scraper extends Tool {
  constructor(steel: THREE.Material, grip: THREE.Material) {
    super();
    const plate = this.own(new THREE.BoxGeometry(1.9, 0.14, 0.012));
    plate.translate(0, 0, 0.012);
    this.addPart(plate, steel);
    const handle = this.own(new THREE.CapsuleGeometry(0.035, 1.5, 4, 10));
    handle.translate(0, -0.9, 0.09);
    this.addPart(handle, grip);
  }

  update(dt: number, instant: boolean) {
    this.glide(dt, instant);
    this.group.position.copy(this.at);
  }
}

export class Bottle extends Tool {
  private readonly bodyMaterial: THREE.MeshStandardMaterial;
  private readonly capMaterial: THREE.MeshStandardMaterial;
  private readonly tip = new THREE.Group();

  constructor(meshes: MeshLibrary) {
    super();
    this.bodyMaterial = new THREE.MeshStandardMaterial({ roughness: 0.22, vertexColors: true });
    this.capMaterial = new THREE.MeshStandardMaterial({ roughness: 0.3, vertexColors: true });
    this.addPart(meshes.bottleBody, this.bodyMaterial, this.tip);
    this.addPart(meshes.bottleCap, this.capMaterial, this.tip);
    this.group.add(this.tip);
    const lean = new THREE.Vector3(Math.sin(BOTTLE_LEAN) * Math.cos(BOTTLE_HEADING), Math.sin(BOTTLE_LEAN) * Math.sin(BOTTLE_HEADING), Math.cos(BOTTLE_LEAN));
    this.tip.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), lean);
  }

  paint(body: string, cap: string) {
    this.bodyMaterial.color.set(body);
    this.capMaterial.color.set(cap);
  }

  update(dt: number, instant: boolean) {
    this.glide(dt, instant);
    this.group.position.copy(this.at);
  }

  override dispose() {
    super.dispose();
    this.bodyMaterial.dispose();
    this.capMaterial.dispose();
  }
}
