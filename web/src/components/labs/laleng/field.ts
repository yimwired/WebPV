/**
 * The griddle's surface, simulated on the CPU so the page can measure what the
 * visitor made: how round, how thin, how long it cooked.
 *
 * Batter is a thin film. It moves by the lubrication equation, whose mobility
 * goes with the cube of the thickness, so a fresh puddle slumps quickly and a
 * film at crepe thickness barely moves on its own, the way real batter needs a
 * rake to reach the rim. Its front stays a sharp edge rather than fading out.
 *
 * Everything is stored in the crepe's own flat coordinates, which do not change
 * when it is tossed or folded: the mesh carries the texture along with it.
 *
 * World units: the griddle's radius is 1, about 18 cm.
 */

/** Cells across the batter field. A cell is about 1.4 mm. */
export const FIELD_SIZE = 256;
/** Cells across the sauce field: a sauce line is far narrower than a crepe. */
export const SAUCE_SIZE = 512;
/** Half the width of the square the fields cover, in world units. */
export const FIELD_EXTENT = 1.02;
/** Past this radius is the griddle's raised lip, which holds batter back. */
const GRIDDLE_LIP = 0.975;
const CELL = (2 * FIELD_EXTENT) / FIELD_SIZE;

/** The thickness the rake leaves behind. Every other thickness is in terms of this one. */
export const FILM = 1;
/** One ladle spreads to a crepe of this radius at film thickness. */
export const IDEAL_RADIUS = 0.86;
/** Cell volume of one ladle of batter. */
export const LADLE_VOLUME = (Math.PI * IDEAL_RADIUS * IDEAL_RADIUS * FILM) / (CELL * CELL);

/** Mobility of the film per step at thickness 1, and the most any face may carry for stability. */
const MOBILITY = 0.0065;
const MAX_CONDUCTANCE = 0.21;
/** A cell starts to stiffen at this much cooking and can no longer flow at the second. */
const SET_START = 0.3;
const SET_END = 0.52;
/** Below this the field counts as bare griddle. */
export const BARE = 0.08;

/** How far the edge's surface tension reaches, in cells, and how thick a film counts as fully there. */
const EDGE_REACH = 5;
const EDGE_FULL = 0.35;

/** Cooking per second at film thickness with the griddle at full heat. One is golden. */
const COOK_RATE = 1 / 13;
/** How dark the first side may go, so a forgotten crepe ends up toasted rather than black. */
const COOK_LIMIT_A = 1.62;
/** The second side stops short of golden: the griddle is turned down once it is flipped. */
const COOK_LIMIT_B = 0.96;

export const SAUCE_KINDS = 3;

export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface CrepeMeasure {
  /** area covered, in world units squared */
  area: number;
  /** the middle of the film, in world units */
  centerX: number;
  centerY: number;
  /** radius of the circle with the same area */
  radius: number;
  /** overlap between the film and that circle: 1 is a perfect disc */
  roundness: number;
  /** mean thickness over the film, where 1 is the rake's own */
  thickness: number;
  /** mean cooking of the first side, over the film */
  cook: number;
  /** how much of the ladle has reached the griddle */
  poured: number;
}

function smoothstep(edge0: number, edge1: number, value: number): number {
  const t = Math.min(1, Math.max(0, (value - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/** A small repeatable hash, so a griddle's hot spots are the same on every visit. */
function hash2(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

function valueNoise(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy);
  const b = hash2(ix + 1, iy);
  const c = hash2(ix, iy + 1);
  const d = hash2(ix + 1, iy + 1);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

export class GriddleField {
  readonly height = new Float32Array(FIELD_SIZE * FIELD_SIZE);
  readonly cookA = new Float32Array(FIELD_SIZE * FIELD_SIZE);
  readonly cookB = new Float32Array(FIELD_SIZE * FIELD_SIZE);
  /** Soft contact shading painted under whatever lands on the crepe. */
  readonly shade = new Float32Array(FIELD_SIZE * FIELD_SIZE);
  /** What is uploaded each frame: height, first side, second side, shade. */
  readonly pixels = new Float32Array(FIELD_SIZE * FIELD_SIZE * 4);
  /** One channel per sauce, in the same flat coordinates as the crepe. */
  readonly saucePixels = new Float32Array(SAUCE_SIZE * SAUCE_SIZE * 4);

  /** Cells that have touched batter, so an idle griddle costs nothing. */
  private wet: Rect = { x0: FIELD_SIZE, y0: FIELD_SIZE, x1: -1, y1: -1 };
  /** Sauce cells changed since the last upload, and those still settling. */
  private sauceDirty: Rect | null = null;
  private sauceActive: Rect | null = null;
  private sauceSettle = 0;

  private readonly flowDelta = new Float32Array(FIELD_SIZE * FIELD_SIZE);
  private readonly footprint = new Float32Array(FIELD_SIZE * FIELD_SIZE);
  private readonly footprintBlur = new Float32Array(FIELD_SIZE * FIELD_SIZE);
  private readonly sauceDelta = new Float32Array(SAUCE_SIZE * SAUCE_SIZE * 4);
  /** Griddle heat: a burner ring, plus the hot and cool spots any griddle has. */
  private readonly heat = new Float32Array(FIELD_SIZE * FIELD_SIZE);
  /** Slows the front unevenly, so a film's edge wanders instead of tracing the grid. */
  private readonly drag = new Float32Array(FIELD_SIZE * FIELD_SIZE);
  /** The rake's bar is not perfectly straight: a few shallow grooves it draws in the film. */
  private readonly bar = new Float32Array(64);

  volume = 0;

  constructor() {
    for (let y = 0; y < FIELD_SIZE; y++) {
      for (let x = 0; x < FIELD_SIZE; x++) {
        const wx = this.toWorld(x);
        const wy = this.toWorld(y);
        const r = Math.hypot(wx, wy);
        const i = x + y * FIELD_SIZE;
        const ring = Math.exp(-(((r - 0.5) / 0.42) ** 2));
        const spots = valueNoise(wx * 3.1 + 7, wy * 3.1 + 2) - 0.5;
        this.heat[i] = r > GRIDDLE_LIP ? 0 : 0.72 + 0.34 * ring + 0.26 * spots;
        const fine = valueNoise(wx * 34, wy * 34) * 0.6 + valueNoise(wx * 13 + 4, wy * 13) * 0.4;
        this.drag[i] = r > GRIDDLE_LIP ? 0 : 0.35 + 0.65 * fine;
      }
    }
    for (let i = 0; i < this.bar.length; i++) {
      const a = valueNoise(i * 0.61, 3.3) - 0.5;
      const b = valueNoise(i * 2.3, 9.1) - 0.5;
      this.bar[i] = 0.1 * a + 0.05 * b;
    }
  }

  toWorld(cell: number): number {
    return ((cell + 0.5) / FIELD_SIZE) * 2 * FIELD_EXTENT - FIELD_EXTENT;
  }

  private toCell(world: number): number {
    return ((world + FIELD_EXTENT) / (2 * FIELD_EXTENT)) * FIELD_SIZE - 0.5;
  }

  private growWet(x: number, y: number, margin: number) {
    const wet = this.wet;
    wet.x0 = Math.max(1, Math.min(wet.x0, x - margin));
    wet.y0 = Math.max(1, Math.min(wet.y0, y - margin));
    wet.x1 = Math.min(FIELD_SIZE - 2, Math.max(wet.x1, x + margin));
    wet.y1 = Math.min(FIELD_SIZE - 2, Math.max(wet.y1, y + margin));
  }

  clear() {
    this.height.fill(0);
    this.cookA.fill(0);
    this.cookB.fill(0);
    this.shade.fill(0);
    this.flowDelta.fill(0);
    this.saucePixels.fill(0);
    this.sauceDelta.fill(0);
    this.wet = { x0: FIELD_SIZE, y0: FIELD_SIZE, x1: -1, y1: -1 };
    this.sauceDirty = { x0: 0, y0: 0, x1: SAUCE_SIZE - 1, y1: SAUCE_SIZE - 1 };
    this.sauceActive = null;
    this.sauceSettle = 0;
    this.volume = 0;
  }

  /** Adds batter around a point. Returns how much went in, in ladles. */
  pour(wx: number, wy: number, ladles: number, radius = 0.05): number {
    const cx = this.toCell(wx);
    const cy = this.toCell(wy);
    const r = radius / CELL;
    const reach = Math.ceil(r * 2.2);
    let weightSum = 0;
    for (let dy = -reach; dy <= reach; dy++) {
      for (let dx = -reach; dx <= reach; dx++) {
        const x = Math.round(cx) + dx;
        const y = Math.round(cy) + dy;
        if (x < 1 || y < 1 || x >= FIELD_SIZE - 1 || y >= FIELD_SIZE - 1) continue;
        if (this.drag[x + y * FIELD_SIZE] === 0) continue;
        const d2 = (x - cx) ** 2 + (y - cy) ** 2;
        weightSum += Math.exp(-d2 / (r * r));
      }
    }
    if (weightSum === 0) return 0;
    const cells = (ladles * LADLE_VOLUME) / weightSum;
    for (let dy = -reach; dy <= reach; dy++) {
      for (let dx = -reach; dx <= reach; dx++) {
        const x = Math.round(cx) + dx;
        const y = Math.round(cy) + dy;
        if (x < 1 || y < 1 || x >= FIELD_SIZE - 1 || y >= FIELD_SIZE - 1) continue;
        const i = x + y * FIELD_SIZE;
        if (this.drag[i] === 0) continue;
        const d2 = (x - cx) ** 2 + (y - cy) ** 2;
        this.height[i] += cells * Math.exp(-d2 / (r * r));
      }
    }
    this.volume += ladles;
    this.growWet(Math.round(cx), Math.round(cy), reach + 2);
    return ladles;
  }

  /**
   * Drags the rake's bar from one pose to the next, bulldozing whatever stands
   * proud of the gap ahead of it and a little outwards, the way a tilted bar
   * sends batter towards the rim. Volume is conserved: what the bar takes it
   * sets down again in front of itself.
   */
  rake(
    fromX: number,
    fromY: number,
    toX: number,
    toY: number,
    angle: number,
    halfLength: number,
    centerX = 0,
    centerY = 0,
  ) {
    const travel = Math.hypot(toX - fromX, toY - fromY);
    if (travel < 1e-5) return;
    const steps = Math.max(1, Math.ceil(travel / (CELL * 0.75)));
    const samples = Math.ceil((2 * halfLength) / (CELL * 0.7));
    const ax = Math.cos(angle);
    const ay = Math.sin(angle);
    const dirX = (toX - fromX) / travel;
    const dirY = (toY - fromY) / travel;
    const { height, cookA, drag, bar } = this;

    for (let step = 1; step <= steps; step++) {
      const t = step / steps;
      const px = fromX + (toX - fromX) * t;
      const py = fromY + (toY - fromY) * t;
      for (let s = 0; s <= samples; s++) {
        const along = (s / samples) * 2 - 1;
        const bx = px + ax * along * halfLength;
        const by = py + ay * along * halfLength;
        const cellX = Math.round(this.toCell(bx));
        const cellY = Math.round(this.toCell(by));
        if (cellX < 2 || cellY < 2 || cellX >= FIELD_SIZE - 2 || cellY >= FIELD_SIZE - 2) continue;
        const i = cellX + cellY * FIELD_SIZE;
        if (drag[i] === 0) continue;
        const set = smoothstep(SET_START, SET_END, cookA[i]);
        if (set > 0.9) continue;

        const groove = bar[Math.floor((s / samples) * (bar.length - 1))];
        const gap = FILM * (1 + groove);
        const excess = height[i] - gap;
        if (excess <= 0) continue;
        const take = excess * 0.92 * (1 - set);

        // Outwards from the crepe's middle, so circling the griddle widens the film.
        const rx = bx - centerX;
        const ry = by - centerY;
        const rr = Math.hypot(rx, ry) || 1;
        let pushX = 0.7 * dirX + rx / rr;
        let pushY = 0.7 * dirY + ry / rr;
        const pushLength = Math.hypot(pushX, pushY);
        pushX /= pushLength;
        pushY /= pushLength;
        const targetX = Math.round(this.toCell(bx + pushX * CELL * 2.2));
        const targetY = Math.round(this.toCell(by + pushY * CELL * 2.2));
        const target = targetX + targetY * FIELD_SIZE;
        if (target < 0 || target >= height.length || drag[target] === 0) continue;
        height[i] -= take;
        height[target] += take;
        this.growWet(targetX, targetY, 3);
      }
    }
  }

  /**
   * Surface tension, the cheap way: blur the film's footprint and keep what the blur
   * still calls inside. That is threshold dynamics, which moves an edge by its
   * curvature, so the whiskers a rake leaves draw back into the sheet and the slots
   * between them close, while a lobe the visitor really made stays where it is.
   * What the edge gives up goes back into the sheet, so volume is conserved.
   */
  relaxEdge(rate = 0.3) {
    const { x0, y0, x1, y1 } = this.wet;
    if (x1 < x0) return;
    const margin = EDGE_REACH * 2 + 1;
    const left = Math.max(1, x0 - margin);
    const top = Math.max(1, y0 - margin);
    const right = Math.min(FIELD_SIZE - 2, x1 + margin);
    const bottom = Math.min(FIELD_SIZE - 2, y1 + margin);
    const { height, cookA, drag, footprint, footprintBlur } = this;

    for (let y = top; y <= bottom; y++) {
      for (let x = left; x <= right; x++) {
        const i = x + y * FIELD_SIZE;
        const h = height[i] / EDGE_FULL;
        footprint[i] = h > 1 ? 1 : h;
      }
    }
    this.boxBlur(footprint, footprintBlur, left, top, right, bottom);
    this.boxBlur(footprintBlur, footprint, left, top, right, bottom);

    let surplus = 0;
    let interior = 0;
    for (let y = top; y <= bottom; y++) {
      for (let x = left; x <= right; x++) {
        const i = x + y * FIELD_SIZE;
        const h = height[i];
        if (drag[i] === 0 || cookA[i] >= SET_END) continue;
        const blurred = footprint[i];
        if (blurred >= 0.995) {
          interior += h;
          continue;
        }
        const now = h >= EDGE_FULL ? 1 : h / EDGE_FULL;
        const wanted = smoothstep(0.36, 0.64, blurred);
        let next = h;
        if (wanted < now) {
          next = h + ((h * wanted) / now - h) * rate;
        } else if (wanted > now) {
          next = h + (Math.max(h, wanted * FILM * 0.8) - h) * rate;
          if (next > BARE) this.growWet(x, y, 2);
        }
        surplus += h - next;
        height[i] = next;
      }
    }
    if (interior <= 0 || surplus === 0) return;
    const scale = 1 + surplus / interior;
    for (let y = top; y <= bottom; y++) {
      for (let x = left; x <= right; x++) {
        const i = x + y * FIELD_SIZE;
        if (footprint[i] >= 0.995 && drag[i] !== 0 && cookA[i] < SET_END) height[i] *= scale;
      }
    }
  }

  /** A box filter over a rectangle: rows into a scratch array, then columns into the target. */
  private boxBlur(source: Float32Array, target: Float32Array, left: number, top: number, right: number, bottom: number) {
    const size = FIELD_SIZE;
    const span = 2 * EDGE_REACH + 1;
    const rows = this.flowDelta;
    for (let y = top; y <= bottom; y++) {
      const row = y * size;
      let sum = 0;
      for (let x = left - EDGE_REACH; x <= right + EDGE_REACH; x++) {
        if (x + EDGE_REACH <= right && x + EDGE_REACH >= left) sum += source[row + x + EDGE_REACH];
        if (x - EDGE_REACH - 1 >= left && x - EDGE_REACH - 1 <= right) sum -= source[row + x - EDGE_REACH - 1];
        if (x >= left && x <= right) rows[row + x] = sum / span;
      }
    }
    for (let x = left; x <= right; x++) {
      let sum = 0;
      for (let y = top - EDGE_REACH; y <= bottom + EDGE_REACH; y++) {
        if (y + EDGE_REACH <= bottom && y + EDGE_REACH >= top) sum += rows[x + (y + EDGE_REACH) * size];
        if (y - EDGE_REACH - 1 >= top && y - EDGE_REACH - 1 <= bottom) sum -= rows[x + (y - EDGE_REACH - 1) * size];
        if (y >= top && y <= bottom) target[x + y * size] = sum / span;
      }
    }
    // The rows borrowed the flow's scratch array, which has to be zero between steps.
    for (let y = top; y <= bottom; y++) rows.fill(0, left + y * size, right + 1 + y * size);
  }

  /** One step of the film slumping under its own weight. */
  flow(steps = 1) {
    const { x0, y0, x1, y1 } = this.wet;
    if (x1 < x0) return;
    const { height, cookA, drag, flowDelta } = this;
    const size = FIELD_SIZE;
    for (let step = 0; step < steps; step++) {
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const i = x + y * size;
          const here = height[i];
          const right = height[i + 1];
          const down = height[i + size];
          if (here === 0 && right === 0 && down === 0) continue;
          const freeHere = (1 - smoothstep(SET_START, SET_END, cookA[i])) * drag[i];
          if (right !== here && drag[i + 1] > 0) {
            const mean = (here + right) * 0.5;
            const free = freeHere * (1 - smoothstep(SET_START, SET_END, cookA[i + 1])) * drag[i + 1];
            const flux = Math.min(MOBILITY * mean * mean * mean * free, MAX_CONDUCTANCE) * (here - right);
            flowDelta[i] -= flux;
            flowDelta[i + 1] += flux;
          }
          if (down !== here && drag[i + size] > 0) {
            const mean = (here + down) * 0.5;
            const free = freeHere * (1 - smoothstep(SET_START, SET_END, cookA[i + size])) * drag[i + size];
            const flux = Math.min(MOBILITY * mean * mean * mean * free, MAX_CONDUCTANCE) * (here - down);
            flowDelta[i] -= flux;
            flowDelta[i + size] += flux;
          }
        }
      }
      let minX = x1;
      let minY = y1;
      let maxX = x0;
      let maxY = y0;
      for (let y = y0 - 1; y <= y1 + 1; y++) {
        for (let x = x0 - 1; x <= x1 + 1; x++) {
          const i = x + y * size;
          const delta = flowDelta[i];
          if (delta !== 0) {
            height[i] = Math.max(0, height[i] + delta);
            flowDelta[i] = 0;
          }
          if (height[i] > 0.002) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }
      if (maxX >= minX) {
        this.wet.x0 = Math.max(1, Math.min(this.wet.x0, minX - 1));
        this.wet.y0 = Math.max(1, Math.min(this.wet.y0, minY - 1));
        this.wet.x1 = Math.min(size - 2, Math.max(this.wet.x1, maxX + 1));
        this.wet.y1 = Math.min(size - 2, Math.max(this.wet.y1, maxY + 1));
      }
    }
  }

  /**
   * Cooks whatever is on the griddle. A thin film cooks faster than a thick one,
   * and the side against the griddle is the one that browns.
   */
  cook(dt: number, side: "A" | "B", speed = 1) {
    const { x0, y0, x1, y1 } = this.wet;
    if (x1 < x0) return;
    const { height, heat } = this;
    const field = side === "A" ? this.cookA : this.cookB;
    const limit = side === "A" ? COOK_LIMIT_A : COOK_LIMIT_B;
    const rate = dt * COOK_RATE * speed;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const i = x + y * FIELD_SIZE;
        const h = height[i];
        if (h < BARE) continue;
        const next = field[i] + (rate * heat[i]) / (0.62 + 0.38 * h);
        field[i] = next > limit ? limit : next;
      }
    }
  }

  /** A soft dark patch where something has landed on the crepe. */
  paintShade(wx: number, wy: number, radius: number, strength: number) {
    const cx = this.toCell(wx);
    const cy = this.toCell(wy);
    const r = radius / CELL;
    const reach = Math.ceil(r * 1.8);
    for (let dy = -reach; dy <= reach; dy++) {
      for (let dx = -reach; dx <= reach; dx++) {
        const x = Math.round(cx) + dx;
        const y = Math.round(cy) + dy;
        if (x < 0 || y < 0 || x >= FIELD_SIZE || y >= FIELD_SIZE) continue;
        const i = x + y * FIELD_SIZE;
        const d2 = (x - cx) ** 2 + (y - cy) ** 2;
        this.shade[i] = Math.min(1, Math.max(0, this.shade[i] + strength * Math.exp(-d2 / (r * r))));
      }
    }
  }

  /** Clears everything on the far side of a line, the way a scraper's edge takes a griddle clean. */
  scrape(normalX: number, normalY: number, distance: number) {
    const { height, cookA, cookB } = this;
    for (let y = 0; y < FIELD_SIZE; y++) {
      const wy = this.toWorld(y);
      for (let x = 0; x < FIELD_SIZE; x++) {
        if (normalX * this.toWorld(x) + normalY * wy > distance) {
          const i = x + y * FIELD_SIZE;
          height[i] = 0;
          cookA[i] = 0;
          cookB[i] = 0;
        }
      }
    }
  }

  /** The film's thickness at a point, in flat coordinates. */
  heightAt(wx: number, wy: number): number {
    const x = Math.round(this.toCell(wx));
    const y = Math.round(this.toCell(wy));
    if (x < 0 || y < 0 || x >= FIELD_SIZE || y >= FIELD_SIZE) return 0;
    return this.height[x + y * FIELD_SIZE];
  }

  /** Fills the upload buffer from the working arrays. */
  writePixels() {
    const { height, cookA, cookB, shade, pixels } = this;
    const count = height.length;
    for (let i = 0, p = 0; i < count; i++, p += 4) {
      pixels[p] = height[i];
      pixels[p + 1] = cookA[i];
      pixels[p + 2] = cookB[i];
      pixels[p + 3] = shade[i];
    }
  }

  /** Squeezes a bead of sauce along a segment, in flat crepe coordinates. */
  sauceStroke(kind: number, fromX: number, fromY: number, toX: number, toY: number, width: number, amount: number) {
    const scale = SAUCE_SIZE / (2 * FIELD_EXTENT);
    const ax = (fromX + FIELD_EXTENT) * scale;
    const ay = (fromY + FIELD_EXTENT) * scale;
    const bx = (toX + FIELD_EXTENT) * scale;
    const by = (toY + FIELD_EXTENT) * scale;
    const r = width * scale;
    const length = Math.hypot(bx - ax, by - ay);
    const stamps = Math.max(1, Math.ceil(length / (r * 0.35)));
    const reach = Math.ceil(r * 1.9);
    const pixels = this.saucePixels;
    const perStamp = amount / stamps;

    for (let stamp = 1; stamp <= stamps; stamp++) {
      const t = stamp / stamps;
      const cx = ax + (bx - ax) * t;
      const cy = ay + (by - ay) * t;
      const icx = Math.round(cx);
      const icy = Math.round(cy);
      for (let dy = -reach; dy <= reach; dy++) {
        const y = icy + dy;
        if (y < 1 || y >= SAUCE_SIZE - 1) continue;
        for (let dx = -reach; dx <= reach; dx++) {
          const x = icx + dx;
          if (x < 1 || x >= SAUCE_SIZE - 1) continue;
          const d2 = (x - cx) ** 2 + (y - cy) ** 2;
          const weight = Math.exp(-d2 / (r * r)) * perStamp;
          if (weight < 1e-4) continue;
          const p = (x + y * SAUCE_SIZE) * 4;
          // A fresh line sits on top of what is there and pushes it aside.
          for (let k = 0; k < SAUCE_KINDS; k++) {
            if (k !== kind) pixels[p + k] *= 1 - Math.min(0.5, weight * 2.4);
          }
          pixels[p + kind] += weight;
        }
      }
      this.markSauce(icx - reach - 1, icy - reach - 1, icx + reach + 1, icy + reach + 1);
    }
    this.sauceSettle = 0.5;
  }

  private markSauce(x0: number, y0: number, x1: number, y1: number) {
    const clamp = (value: number) => Math.max(1, Math.min(SAUCE_SIZE - 2, value));
    const grow = (rect: Rect | null): Rect =>
      rect
        ? {
            x0: Math.min(rect.x0, clamp(x0)),
            y0: Math.min(rect.y0, clamp(y0)),
            x1: Math.max(rect.x1, clamp(x1)),
            y1: Math.max(rect.y1, clamp(y1)),
          }
        : { x0: clamp(x0), y0: clamp(y0), x1: clamp(x1), y1: clamp(y1) };
    this.sauceDirty = grow(this.sauceDirty);
    this.sauceActive = grow(this.sauceActive);
  }

  /** Lets fresh sauce round itself into a bead and slump a little, then stops paying for it. */
  settleSauce(dt: number) {
    if (this.sauceSettle <= 0 || !this.sauceActive) return;
    this.sauceSettle -= dt;
    const { x0, y0, x1, y1 } = this.sauceActive;
    const size = SAUCE_SIZE;
    const pixels = this.saucePixels;
    const delta = this.sauceDelta;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const p = (x + y * size) * 4;
        for (let k = 0; k < SAUCE_KINDS; k++) {
          const here = pixels[p + k];
          const right = pixels[p + 4 + k];
          const down = pixels[p + size * 4 + k];
          if (here === 0 && right === 0 && down === 0) continue;
          const meanR = (here + right) * 0.5;
          const meanD = (here + down) * 0.5;
          const fluxR = Math.min(1.1 * meanR * meanR, 0.12) * (here - right);
          const fluxD = Math.min(1.1 * meanD * meanD, 0.12) * (here - down);
          delta[p + k] -= fluxR + fluxD;
          delta[p + 4 + k] += fluxR;
          delta[p + size * 4 + k] += fluxD;
        }
      }
    }
    for (let y = y0; y <= y1 + 1; y++) {
      for (let x = x0; x <= x1 + 1; x++) {
        const p = (x + y * size) * 4;
        for (let k = 0; k < SAUCE_KINDS; k++) {
          if (delta[p + k] !== 0) {
            pixels[p + k] = Math.max(0, pixels[p + k] + delta[p + k]);
            delta[p + k] = 0;
          }
        }
      }
    }
    this.sauceDirty = this.sauceDirty
      ? {
          x0: Math.min(this.sauceDirty.x0, x0),
          y0: Math.min(this.sauceDirty.y0, y0),
          x1: Math.max(this.sauceDirty.x1, x1 + 1),
          y1: Math.max(this.sauceDirty.y1, y1 + 1),
        }
      : { x0, y0, x1: x1 + 1, y1: y1 + 1 };
    if (this.sauceSettle <= 0) this.sauceActive = null;
  }

  /** The sauce cells to upload since last asked, or null when nothing changed. */
  takeSauceDirty(): Rect | null {
    const rect = this.sauceDirty;
    this.sauceDirty = null;
    return rect;
  }

  /** How much of a sauce is on the crepe, in cells of bead. The checks read it to see a line was drawn. */
  sauceAmount(kind: number): number {
    const pixels = this.saucePixels;
    let sum = 0;
    for (let p = kind; p < pixels.length; p += 4) sum += pixels[p];
    return sum;
  }

  /**
   * Takes the film's measure: how much there is, where its middle is, and how
   * close it came to a disc of the same area.
   */
  measure(): CrepeMeasure {
    const { x0, y0, x1, y1 } = this.wet;
    const { height, cookA } = this;
    let cells = 0;
    let sumX = 0;
    let sumY = 0;
    let sumH = 0;
    let sumCook = 0;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const i = x + y * FIELD_SIZE;
        if (height[i] < BARE * 3) continue;
        cells++;
        sumX += x;
        sumY += y;
        sumH += height[i];
        sumCook += cookA[i];
      }
    }
    if (cells === 0) {
      return { area: 0, centerX: 0, centerY: 0, radius: 0, roundness: 0, thickness: 0, cook: 0, poured: this.volume };
    }
    const meanX = sumX / cells;
    const meanY = sumY / cells;
    const radiusCells = Math.sqrt(cells / Math.PI);
    let overlap = 0;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        if (height[x + y * FIELD_SIZE] < BARE * 3) continue;
        if ((x - meanX) ** 2 + (y - meanY) ** 2 <= radiusCells * radiusCells) overlap++;
      }
    }
    return {
      area: cells * CELL * CELL,
      centerX: this.toWorld(meanX),
      centerY: this.toWorld(meanY),
      radius: radiusCells * CELL,
      roundness: overlap / (2 * cells - overlap),
      thickness: sumH / cells,
      cook: sumCook / cells,
      poured: this.volume,
    };
  }
}
