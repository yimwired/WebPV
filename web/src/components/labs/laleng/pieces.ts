/**
 * The toppings: instanced meshes that fly from a bowl, land on the crepe, ride it
 * through the fold, and come back out of the top of the cone as a bouquet.
 *
 * A piece's place on the crepe is stored in the crepe's flat coordinates and run
 * through `deformPoint` every frame, so it follows every shape the sheet takes.
 */

import * as THREE from "three";

import { deformPoint, type CrepePose } from "./crepe";
import { BOUQUET_ORDER, TOPPING_BY_ID, TOPPINGS, type Slot, type ToppingId } from "./menu";

const MAX_PER_KIND = 56;
const FLIGHT_TIME = 0.62;

/**
 * Where each kind stands in the cone's mouth, arranged the way a stall does it:
 * slices round the wall with their tips up like petals, the small things heaped in
 * the middle, cream on top. Radius and rise are fractions of the mouth's radius; a
 * negative lean tips a piece's face inwards, so its far end rises. Every radius keeps
 * a piece's far edge inside the wall.
 */
const BOUQUET_RINGS: Record<ToppingId, { limit: number; radius: number; rise: number; lean: number; turn: number; size: number }> = {
  strawberry: { limit: 7, radius: 0.7, rise: 0.08, lean: -0.8, turn: 0, size: 0.96 },
  banana: { limit: 3, radius: 0.5, rise: 0.12, lean: 0.5, turn: 1.1, size: 0.78 },
  threads: { limit: 2, radius: 0.42, rise: 0.14, lean: 0.3, turn: 2.2, size: 0.62 },
  blueberry: { limit: 5, radius: 0.48, rise: 0.22, lean: 0.2, turn: 0.5, size: 0.86 },
  mango: { limit: 4, radius: 0.34, rise: 0.28, lean: 0.35, turn: 1.7, size: 0.62 },
  cream: { limit: 4, radius: 0.34, rise: 0.24, lean: 0.4, turn: 0.2, size: 0.88 },
};

export type PieceGeometries = Record<ToppingId, THREE.BufferGeometry>;

interface Piece {
  kind: ToppingId;
  flatX: number;
  flatY: number;
  rest: number;
  spin: number;
  scale: number;
  leanX: number;
  leanY: number;
  /** seconds until it sets off */
  delay: number;
  /** 0 just left, 1 landed */
  flight: number;
  fromX: number;
  fromY: number;
  fromZ: number;
  /** for a piece going back to its bowl */
  returning: boolean;
  backX: number;
  backY: number;
  /** held in the visitor's hand, following the pointer */
  carried: boolean;
  carryX: number;
  carryY: number;
  /** a little bounce once down */
  settle: number;
  tumbleX: number;
  tumbleY: number;
  /** where it goes in the bouquet, when it has a place there */
  bouquet: number;
  bouquetX: number;
  bouquetY: number;
  bouquetZ: number;
  bouquetTilt: THREE.Quaternion | null;
  bouquetDelay: number;
  bouquetSize: number;
}

export interface LandingListener {
  (kind: ToppingId, flatX: number, flatY: number, reach: number, strength: number): void;
}

const UP = new THREE.Vector3(0, 0, 1);

/** How far a piece stands above its own origin when it sits in the bouquet, for draping sauce over the pile. */
const BOUQUET_TOPS: Record<ToppingId, number> = {
  strawberry: 0.03,
  banana: 0.02,
  blueberry: 0.04,
  mango: 0.055,
  cream: 0.13,
  threads: 0.035,
};
/**
 * The mound under the pieces. Its middle sits this far up the cone, and it is as wide
 * as the wall allows at that height: the wall's radius there is that same share of
 * the mouth's, less what the spiral of the turns takes.
 */
const FILLING_RISE = 0.92;
const FILLING_WIDTH = 0.72;
const FILLING_HEIGHT = 0.42;
/** The sauce's line, how far across the mouth it runs, and how long it takes once the pile is up. */
const RIBBON_RADIUS = 0.0052;
const RIBBON_REACH = 0.66;
const RIBBON_SECONDS = 0.9;

function smoothstep(edge0: number, edge1: number, value: number): number {
  const t = Math.min(1, Math.max(0, (value - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function easeOutBack(t: number): number {
  const c = 1.7;
  const u = t - 1;
  return 1 + (c + 1) * u * u * u + c * u * u;
}

export class Toppings {
  readonly group = new THREE.Group();
  private readonly meshes = new Map<ToppingId, THREE.InstancedMesh>();
  private pieces: Piece[] = [];

  private readonly position = new THREE.Vector3();
  private readonly up = new THREE.Vector3();
  private readonly target = new THREE.Vector3();
  private readonly quaternion = new THREE.Quaternion();
  private readonly spinTurn = new THREE.Quaternion();
  private readonly leanTurn = new THREE.Quaternion();
  private readonly axis = new THREE.Vector3();
  private readonly size = new THREE.Vector3();
  private readonly matrix = new THREE.Matrix4();
  private readonly counts = new Map<ToppingId, number>();

  /** What fills the cone's mouth under the pieces, or they stand on nothing. */
  private readonly filling: THREE.Mesh;
  private readonly fillingMaterial: THREE.MeshStandardMaterial;
  private fillingGrowth = -1;
  private fillingRest = 0;
  private readonly ribbons: THREE.Mesh<THREE.TubeGeometry, THREE.MeshStandardMaterial>[] = [];
  private ribbonClock = -1;

  constructor(
    geometries: PieceGeometries,
    atlas: THREE.Texture,
    private readonly onLand: LandingListener,
    private readonly random: () => number,
  ) {
    for (const topping of TOPPINGS) {
      const material = new THREE.MeshStandardMaterial({
        map: atlas,
        vertexColors: true,
        roughness: topping.roughness,
        metalness: 0,
      });
      const mesh = new THREE.InstancedMesh(geometries[topping.id], material, MAX_PER_KIND);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      mesh.count = 0;
      this.meshes.set(topping.id, mesh);
      this.group.add(mesh);
    }

    const mound = new THREE.SphereGeometry(1, 40, 24);
    const points = mound.attributes.position;
    for (let i = 0; i < points.count; i++) {
      const x = points.getX(i);
      const y = points.getY(i);
      const z = points.getZ(i);
      // Lumps, because a smooth dome in a heap of fruit reads as a ball.
      const lump = 1 + 0.05 * Math.sin(x * 6.1 + z * 3.3) * Math.sin(y * 5.3 - z * 2.1) + 0.025 * Math.sin(x * 14 + y * 11);
      points.setXYZ(i, x * lump, y * lump, z * lump);
    }
    mound.computeVertexNormals();
    this.fillingMaterial = new THREE.MeshStandardMaterial({ roughness: 0.62 });
    this.filling = new THREE.Mesh(mound, this.fillingMaterial);
    this.filling.receiveShadow = true;
    this.filling.visible = false;
    this.group.add(this.filling);
  }

  private blank(kind: ToppingId): Piece {
    return {
      kind,
      flatX: 0,
      flatY: 0,
      rest: TOPPING_BY_ID[kind].rest,
      spin: 0,
      scale: 1,
      leanX: 0,
      leanY: 0,
      delay: 0,
      flight: 0,
      fromX: 0,
      fromY: 0,
      fromZ: 0.3,
      returning: false,
      backX: 0,
      backY: 0,
      carried: false,
      carryX: 0,
      carryY: 0,
      settle: 1,
      tumbleX: (this.random() - 0.5) * 2,
      tumbleY: (this.random() - 0.5) * 2,
      bouquet: 0,
      bouquetX: 0,
      bouquetY: 0,
      bouquetZ: 0,
      bouquetTilt: null,
      bouquetDelay: 0,
      bouquetSize: 1,
    };
  }

  private room(kind: ToppingId): number {
    let used = 0;
    for (const piece of this.pieces) if (piece.kind === kind) used++;
    return MAX_PER_KIND - used;
  }

  /**
   * Sends a portion from a bowl to the crepe. `place` turns a slot into flat
   * coordinates, moving it inwards if the crepe does not reach that far.
   */
  addPortion(
    kind: ToppingId,
    slots: readonly Slot[],
    fromX: number,
    fromY: number,
    place: (slot: Slot) => [number, number],
    instant: boolean,
  ) {
    const count = Math.min(slots.length, this.room(kind));
    for (let i = 0; i < count; i++) {
      const slot = slots[i];
      const [flatX, flatY] = place(slot);
      const piece = this.blank(kind);
      piece.flatX = flatX;
      piece.flatY = flatY;
      piece.spin = slot.spin;
      piece.scale = slot.scale;
      piece.rest += slot.raise;
      piece.leanX = slot.leanX;
      piece.leanY = slot.leanY;
      piece.fromX = fromX + (this.random() - 0.5) * 0.2;
      piece.fromY = fromY + (this.random() - 0.5) * 0.2;
      piece.delay = instant ? 0 : i * 0.032;
      piece.flight = instant ? 1 : 0;
      if (instant) this.land(piece);
      this.pieces.push(piece);
    }
  }

  /** Sends every piece of a kind back where it came from: ringed portions and dropped handfuls alike. */
  removeKind(kind: ToppingId, backX: number, backY: number, instant: boolean) {
    let index = 0;
    for (const piece of this.pieces) {
      if (piece.kind !== kind || piece.returning || piece.carried) continue;
      // Only a piece that has landed left a shade to lift; lifting one still in the air would pale its neighbours'.
      if (piece.flight >= 1) this.onLand(kind, piece.flatX, piece.flatY, TOPPING_BY_ID[kind].reach, -this.shadeStrength(kind));
      piece.returning = true;
      piece.backX = backX + (this.random() - 0.5) * 0.2;
      piece.backY = backY + (this.random() - 0.5) * 0.2;
      piece.delay = instant ? 0 : index * 0.018;
      piece.flight = instant ? 1 : 0;
      index++;
    }
  }

  /** Lifts a few pieces out of a bowl into the visitor's hand. */
  beginCarry(kind: ToppingId, x: number, y: number, count: number) {
    for (let i = 0; i < Math.min(count, this.room(kind)); i++) {
      const piece = this.blank(kind);
      piece.carried = true;
      const angle = (i / count) * Math.PI * 2 + this.random();
      const spread = 0.05 + this.random() * 0.07;
      piece.carryX = Math.cos(angle) * spread;
      piece.carryY = Math.sin(angle) * spread;
      piece.fromX = x;
      piece.fromY = y;
      piece.fromZ = 0.5;
      piece.spin = this.random() * Math.PI * 2;
      piece.flight = 1;
      this.pieces.push(piece);
    }
  }

  moveCarry(x: number, y: number) {
    for (const piece of this.pieces) {
      if (!piece.carried) continue;
      piece.fromX = x;
      piece.fromY = y;
    }
  }

  /** Lets go of the handful: onto the crepe through `place`, or back to the bowl if `place` refuses. */
  endCarry(place: ((dx: number, dy: number) => [number, number] | null) | null, backX: number, backY: number) {
    for (const piece of this.pieces) {
      if (!piece.carried) continue;
      piece.carried = false;
      piece.fromX += piece.carryX;
      piece.fromY += piece.carryY;
      const landing = place ? place(piece.carryX, piece.carryY) : null;
      if (landing) {
        piece.flatX = landing[0];
        piece.flatY = landing[1];
        piece.flight = 0;
        piece.delay = this.random() * 0.06;
      } else {
        piece.returning = true;
        piece.backX = backX;
        piece.backY = backY;
        piece.flight = 0;
      }
    }
  }

  /** Any piece of this kind currently on the crepe or on its way there. */
  has(kind: ToppingId): boolean {
    return this.pieces.some((piece) => piece.kind === kind && !piece.returning && !piece.carried);
  }

  get carrying(): boolean {
    return this.pieces.some((piece) => piece.carried);
  }

  get busy(): boolean {
    if (this.ribbonClock >= 0 && this.ribbonClock < 1) return true;
    return this.pieces.some((piece) => piece.flight < 1 || piece.settle < 1 || piece.carried || (piece.bouquetTilt !== null && piece.bouquet < 1));
  }

  clear() {
    this.pieces = [];
    for (const mesh of this.meshes.values()) mesh.count = 0;
    this.filling.visible = false;
    this.fillingGrowth = -1;
    this.removeRibbons();
  }

  private removeRibbons() {
    for (const ribbon of this.ribbons) {
      this.group.remove(ribbon);
      ribbon.geometry.dispose();
      ribbon.material.dispose();
    }
    this.ribbons.length = 0;
    this.ribbonClock = -1;
  }

  /** Chooses which pieces rise out of the cone's mouth, and where they end up. */
  gatherBouquet(mouthRadius: number, mouthHeight: number) {
    let order = 0;
    for (const kind of BOUQUET_ORDER) {
      const group = this.pieces.filter((piece) => piece.kind === kind && !piece.returning);
      const ring = BOUQUET_RINGS[kind];
      const count = Math.min(ring.limit, group.length);
      // The first cream of a portion is the big swirl, and it goes in the middle.
      const centered = kind === "cream" ? 1 : 0;
      for (let i = 0; i < count; i++) {
        // Thinned evenly, so a big portion still shows pieces from all round the crepe.
        const piece = group[Math.floor((i * group.length) / count)];
        const angle = ring.turn + ((i - centered) / Math.max(count - centered, 1)) * Math.PI * 2;
        const reach = i < centered ? 0 : ring.radius * mouthRadius;
        const lean = i < centered ? 0 : ring.lean;
        piece.bouquetX = Math.cos(angle) * reach;
        piece.bouquetY = Math.sin(angle) * reach;
        piece.bouquetZ = mouthHeight * 0.96 + ring.rise * mouthRadius;
        piece.bouquetSize = ring.size;
        if (kind === "strawberry") piece.spin = angle + Math.PI / 2;
        const tilted = this.up.set(Math.cos(angle) * lean, Math.sin(angle) * lean, 1).normalize();
        piece.bouquetTilt = new THREE.Quaternion().setFromUnitVectors(UP, tilted);
        piece.bouquetDelay = order * 0.03;
        piece.bouquet = 0;
        order++;
      }
    }
    if (order === 0) return;

    const hasCream = this.pieces.some((piece) => piece.kind === "cream" && !piece.returning);
    this.fillingMaterial.color.set(hasCream ? 0xf7f1e2 : 0xc08f4c);
    this.fillingRest = mouthHeight * FILLING_RISE;
    this.filling.position.set(0, 0, this.fillingRest * 0.5);
    this.filling.scale.set(mouthRadius * FILLING_WIDTH, mouthRadius * FILLING_WIDTH, mouthRadius * FILLING_HEIGHT);
    this.filling.visible = true;
    this.fillingGrowth = 0;
  }

  /**
   * Whatever was squeezed on the flat crepe ended up inside the cone, so each sauce
   * also runs in a line over the finished pile. The line follows the tops of the
   * pieces that actually went in, smoothed, and is drawn out along its length.
   */
  drizzleBouquet(colors: readonly string[], mouthRadius: number, mouthHeight: number) {
    this.removeRibbons();
    const standing = this.pieces.filter((piece) => piece.bouquetTilt !== null);
    if (standing.length === 0) return;

    colors.slice(0, 3).forEach((color, index) => {
      const turn = index * 1.05 + 0.4;
      const samples = 72;
      const heights: number[] = [];
      const flat: [number, number][] = [];
      for (let i = 0; i <= samples; i++) {
        const t = i / samples;
        const along = 2 * t - 1;
        const across = Math.sin(t * Math.PI * 6) * Math.sqrt(Math.max(1 - along * along, 0));
        const x = (Math.cos(turn) * along - Math.sin(turn) * across) * mouthRadius * RIBBON_REACH;
        const y = (Math.sin(turn) * along + Math.cos(turn) * across) * mouthRadius * RIBBON_REACH;
        const out = Math.hypot(x, y) / (mouthRadius * FILLING_WIDTH);
        let height = mouthHeight * FILLING_RISE + mouthRadius * FILLING_HEIGHT * Math.sqrt(Math.max(1 - out * out, 0));
        for (const piece of standing) {
          const size = piece.scale * piece.bouquetSize;
          const away = Math.hypot(x - piece.bouquetX, y - piece.bouquetY) / (TOPPING_BY_ID[piece.kind].reach * size);
          if (away < 1) {
            height = Math.max(height, piece.bouquetZ + BOUQUET_TOPS[piece.kind] * size * Math.sqrt(1 - away * away));
          }
        }
        heights.push(height);
        flat.push([x, y]);
      }
      const points = flat.map(([x, y], i) => {
        let sum = 0;
        let weight = 0;
        for (let j = Math.max(0, i - 3); j <= Math.min(samples, i + 3); j++) {
          sum += heights[j];
          weight++;
        }
        return new THREE.Vector3(x, y, sum / weight + RIBBON_RADIUS);
      });
      const geometry = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), 240, RIBBON_RADIUS, 7, false);
      geometry.setDrawRange(0, 0);
      const ribbon = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color, roughness: 0.2 }));
      ribbon.castShadow = true;
      ribbon.frustumCulled = false;
      this.ribbons.push(ribbon);
      this.group.add(ribbon);
    });
    this.ribbonClock = 0;
  }

  private shadeStrength(kind: ToppingId): number {
    return kind === "cream" || kind === "threads" ? 0.22 : 0.42;
  }

  private land(piece: Piece) {
    const topping = TOPPING_BY_ID[piece.kind];
    this.onLand(piece.kind, piece.flatX, piece.flatY, topping.reach, this.shadeStrength(piece.kind));
    piece.settle = 0;
  }

  /** `rising` is true once the crepe has become a cone: the bouquet's time. */
  update(dt: number, pose: CrepePose, originX: number, originY: number, rising: boolean, instant: boolean) {
    const hidden = 1 - smoothstep(0.42, 0.82, pose.fold);
    const counts = this.counts;
    counts.clear();

    // Whoever has gone home leaves the list; everyone else draws.
    this.pieces = this.pieces.filter((piece) => !(piece.returning && piece.flight >= 1));

    for (const piece of this.pieces) {
      if (piece.delay > 0) {
        piece.delay -= dt;
      } else if (piece.flight < 1) {
        piece.flight = Math.min(1, piece.flight + dt / FLIGHT_TIME);
        if (piece.flight >= 1 && !piece.returning) this.land(piece);
      } else if (piece.settle < 1) {
        piece.settle = Math.min(1, piece.settle + dt / 0.24);
      }
      this.draw(piece, pose, originX, originY, hidden, rising, dt, instant);
    }

    for (const [id, mesh] of this.meshes) {
      mesh.count = counts.get(id) ?? 0;
      mesh.instanceMatrix.needsUpdate = true;
    }

    if (this.fillingGrowth >= 0 && this.fillingGrowth < 1) {
      this.fillingGrowth = instant ? 1 : Math.min(1, this.fillingGrowth + dt / 0.5);
      // It rises from inside the cone, so nothing has to fade.
      const swell = this.fillingGrowth * this.fillingGrowth * (3 - 2 * this.fillingGrowth);
      this.filling.position.z = this.fillingRest - (1 - swell) * this.fillingRest * 0.5;
    }
    if (this.ribbonClock >= 0 && this.ribbonClock < 1 && !this.bouquetRising()) {
      this.ribbonClock = instant ? 1 : Math.min(1, this.ribbonClock + dt / RIBBON_SECONDS);
      for (const ribbon of this.ribbons) {
        const whole = ribbon.geometry.index?.count ?? 0;
        // In whole rings of the tube, or the end of the line is a torn triangle.
        const ring = 7 * 6;
        ribbon.geometry.setDrawRange(0, Math.floor((whole / ring) * this.ribbonClock) * ring);
      }
    }
  }

  private bouquetRising(): boolean {
    return this.pieces.some((piece) => piece.bouquetTilt !== null && piece.bouquet < 1);
  }

  private draw(piece: Piece, pose: CrepePose, originX: number, originY: number, hidden: number, rising: boolean, dt: number, instant: boolean) {
    const { position, up, target, quaternion, spinTurn, leanTurn, axis, size } = this;
    let scale = piece.scale;

    if (piece.carried) {
      position.set(piece.fromX + piece.carryX - originX, piece.fromY + piece.carryY - originY, piece.fromZ);
      quaternion.setFromAxisAngle(axis.set(piece.tumbleX, piece.tumbleY, 0.6).normalize(), piece.spin);
    } else if (piece.returning) {
      deformPoint(pose, piece.flatX, piece.flatY, piece.rest, target);
      const t = piece.flight * piece.flight * (3 - 2 * piece.flight);
      position.set(
        target.x + (piece.backX - originX - target.x) * t,
        target.y + (piece.backY - originY - target.y) * t,
        target.z + Math.sin(t * Math.PI) * 0.6 + (0.1 - target.z) * t,
      );
      quaternion.setFromAxisAngle(axis.set(piece.tumbleX, piece.tumbleY, 0.3).normalize(), t * 5 + piece.spin);
    } else if (rising && piece.bouquetTilt) {
      if (piece.bouquetDelay > 0) {
        piece.bouquetDelay -= dt;
      } else {
        piece.bouquet = instant ? 1 : Math.min(1, piece.bouquet + dt / 0.5);
      }
      if (piece.bouquet <= 0) {
        scale = 0;
      } else {
        const grown = easeOutBack(piece.bouquet);
        position.set(piece.bouquetX, piece.bouquetY, piece.bouquetZ - (1 - piece.bouquet) * 0.2);
        spinTurn.setFromAxisAngle(UP, piece.spin);
        quaternion.copy(piece.bouquetTilt).multiply(spinTurn);
        scale = piece.scale * grown * piece.bouquetSize;
      }
    } else if (rising) {
      scale = 0;
    } else {
      deformPoint(pose, piece.flatX, piece.flatY, piece.rest, target, up);
      spinTurn.setFromAxisAngle(UP, piece.spin);
      quaternion.setFromUnitVectors(UP, up).multiply(leanTurn.setFromEuler(new THREE.Euler(piece.leanX, piece.leanY, 0))).multiply(spinTurn);
      if (piece.flight < 1) {
        // Off the rim of the bowl, up in an arc, turning over on the way.
        const t = piece.flight;
        const eased = t * t * (3 - 2 * t);
        const fromX = piece.fromX - originX;
        const fromY = piece.fromY - originY;
        position.set(
          fromX + (target.x - fromX) * eased,
          fromY + (target.y - fromY) * eased,
          piece.fromZ + (target.z - piece.fromZ) * eased + Math.sin(t * Math.PI) * 0.78,
        );
        spinTurn.setFromAxisAngle(axis.set(piece.tumbleX, piece.tumbleY, 0.2).normalize(), (1 - eased) * 7.5);
        quaternion.premultiply(spinTurn);
      } else {
        position.copy(target);
        if (piece.settle < 1) scale *= 1 + 0.16 * Math.sin(piece.settle * Math.PI) * (1 - piece.settle);
      }
      scale *= hidden;
    }

    if (scale <= 0.001) return;
    const mesh = this.meshes.get(piece.kind);
    if (!mesh) return;
    const index = this.counts.get(piece.kind) ?? 0;
    if (index >= MAX_PER_KIND) return;
    this.matrix.compose(position, quaternion, size.setScalar(scale));
    mesh.setMatrixAt(index, this.matrix);
    this.counts.set(piece.kind, index + 1);
  }

  dispose() {
    for (const mesh of this.meshes.values()) {
      (mesh.material as THREE.Material).dispose();
      mesh.dispose();
    }
    this.removeRibbons();
    this.filling.geometry.dispose();
    this.fillingMaterial.dispose();
  }
}
