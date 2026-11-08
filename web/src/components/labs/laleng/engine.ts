/**
 * The griddle: one continuous scene from a word browning on the iron to a cone
 * held up to the viewer. It owns the transparent canvas over the page and nothing
 * else; the griddle, the bowls and the bill are ordinary DOM underneath, so they
 * are on screen before any of this has loaded.
 *
 * World units: griddle radius 1, griddle surface at z 0, camera at z 8. One world
 * unit at z 0 is exactly `stage.radius` CSS pixels, which is what lets a flat DOM
 * picture and a perspective camera agree.
 */

import * as THREE from "three";

import { CONE_SIN, CrepeSheet, deformPoint, restingPose, type CrepePose } from "./crepe";
import { GriddleField, type CrepeMeasure } from "./field";
import { LETTER_STROKES } from "./lettering";
import { portionSlots, SAUCE_BY_ID, TOPPINGS, type SauceId, type Slot, type ToppingId } from "./menu";
import { Toppings, type PieceGeometries } from "./pieces";
import { Sleeve } from "./sleeve";
import { StallSound } from "./sound";
import { Steam } from "./steam";
import { Bottle, brushSteel, Ladle, Rake, RAKE_HALF, Scraper, Spatula, type MeshLibrary } from "./tools";

export type Phase = "intro" | "scrape" | "pour" | "spread" | "cook" | "flip" | "tossing" | "fill" | "fold" | "roll" | "done";

export interface OrderReport {
  toppings: ToppingId[];
  sauces: SauceId[];
  /** the visitor raked it themselves, which is what earns the discount */
  byHand: boolean;
  /** 0 to 1: how close to a disc */
  roundness: number;
  /** multiples of the rake's own film */
  thickness: number;
  /** seconds from the batter touching the iron to the toss */
  cookSeconds: number;
  /** how brown the first side got: one is golden */
  browning: number;
}

export interface Stage {
  centerX: number;
  centerY: number;
  radius: number;
  /** where the finished cone is held: its middle, in CSS pixels */
  heroX: number;
  heroY: number;
  /** the share of the screen's height the finished cone takes, and the most it may be enlarged to do it */
  heroHeight: number;
  heroMaxScale: number;
}

export interface LalengOptions {
  /** the element that receives --stage-x, --stage-y and --stage-r */
  root: HTMLElement;
  reducedMotion: boolean;
  onPhase: (phase: Phase) => void;
  onOrder: (order: OrderReport) => void;
  /** which bottle is out of its place, so the page can show the gap it left */
  onHeld: (bottle: SauceId | null) => void;
  /** the family name of the display face, for the print on the sleeve */
  displayFont: string;
}

const ASSET_ROOT = "/lab-assets/laleng";
const STEP = 1 / 60;
const MAX_DPR = 2;
const SOFTWARE_RENDERER = /swiftshader|llvmpipe|softpipe|software|basic render/i;

/** Sits on the griddle where a tool waits for the pointer: lower right, over the rim. */
const REST_X = 0.78;
const REST_Y = -0.82;

const WRITE_SPEED = 3.1;
const WRITE_LINE = 0.03;
const LETTER_COOK_SECONDS = 6;

const POUR_RATE = 0.8;
/** The ladle pours over the cooking surface only, never onto the lip, held or tapped. */
const POUR_REACH = 0.97;
const AUTO_RAKE_SECONDS = 4.2;
/** After this much of the first side has cooked, the prompt to flip appears. */
const FLIP_READY = 0.62;
const TOSS_SECONDS = 1.08;
const CONE_TILT = THREE.MathUtils.degToRad(-60);
/** The bouquet stands this far above the cone's mouth, which is what a hero shot has to leave room for. */
const BOUQUET_HEIGHT = 0.24;
/** The hero's slow turn: an exact half circle, because the sleeve has a print on each side. */
const SHOW_TURN_SECONDS = 9;

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function smoothstep(edge0: number, edge1: number, value: number): number {
  const t = clamp01((value - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function easeInOut(t: number): number {
  return t * t * (3 - 2 * t);
}

function easeOutCubic(t: number): number {
  const u = 1 - t;
  return 1 - u * u * u;
}

/** A small seeded generator, so a scripted run looks the same each time. */
function mulberry32(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function loadMeshes(url: string): Promise<MeshLibrary> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: ${response.status}`);
  const buffer = await response.arrayBuffer();
  const headerLength = new DataView(buffer).getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, headerLength))) as Record<
    string,
    { vertices: number; indices: number; position: number; normal: number; uv: number; ao: number; index: number }
  >;
  const base = 4 + headerLength;
  const library: MeshLibrary = {};
  for (const [name, entry] of Object.entries(header)) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(buffer, base + entry.position, entry.vertices * 3), 3));
    geometry.setAttribute("normal", new THREE.BufferAttribute(new Int8Array(buffer, base + entry.normal, entry.vertices * 3), 3, true));
    geometry.setAttribute("uv", new THREE.BufferAttribute(new Uint16Array(buffer, base + entry.uv, entry.vertices * 2), 2, true));
    // Each vertex's baked occlusion goes in as a grey vertex colour, which three multiplies in without a custom shader.
    const occlusion = new Uint8Array(buffer, base + entry.ao, entry.vertices);
    const colors = new Uint8Array(entry.vertices * 3);
    for (let i = 0; i < entry.vertices; i++) colors.fill(occlusion[i], i * 3, i * 3 + 3);
    geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3, true));
    geometry.setIndex(new THREE.BufferAttribute(new Uint16Array(buffer, base + entry.index, entry.indices), 1));
    library[name] = geometry;
  }
  return library;
}

export class LalengEngine {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(30, 1, 0.1, 40);
  private readonly sun: THREE.DirectionalLight;
  private readonly backLight: THREE.DirectionalLight;
  private readonly catcher: THREE.Mesh;
  private readonly catcherMaterial: THREE.ShadowMaterial;
  private readonly environment: THREE.Texture;

  /** moves and tilts the crepe with everything on it */
  private readonly carrier = new THREE.Group();
  /** turns the finished cone about its own axis */
  private readonly spinner = new THREE.Group();

  readonly field = new GriddleField();
  private readonly sheet: CrepeSheet;
  readonly pose: CrepePose = restingPose();

  private toppings: Toppings | null = null;
  private ladle: Ladle | null = null;
  private rake: Rake | null = null;
  private spatula: Spatula | null = null;
  private scraper: Scraper | null = null;
  private bottle: Bottle | null = null;
  private sleeve: Sleeve | null = null;
  private atlas: THREE.Texture | null = null;
  private readonly steam: Steam;
  private readonly random = mulberry32(20261108);
  private meshLibrary: MeshLibrary | null = null;
  private materials: THREE.Material[] = [];

  readonly sound = new StallSound();
  phase: Phase = "intro";
  ready = false;

  private width = 1;
  private height = 1;
  private stage: Stage = { centerX: 0, centerY: 0, radius: 300, heroX: 0, heroY: 0, heroHeight: 0.78, heroMaxScale: 3 };
  private stageGoal: Stage | null = null;
  private frameRequest = 0;
  private lastFrame = 0;
  private accumulator = 0;
  private clock = 0;
  private disposed = false;
  private hidden = false;
  /** seconds of being idle: the loop keeps going a moment after everything has settled */
  private calm = 0;
  private testing = false;

  private fieldDirty = true;
  private measure: CrepeMeasure = { area: 0, centerX: 0, centerY: 0, radius: 0, roundness: 0, thickness: 0, cook: 0, poured: 0 };
  private measureClock = 0;
  private measured = 0;

  // The pointer, in world units, and whether it is over the griddle at all.
  private pointerX = REST_X;
  private pointerY = REST_Y;
  private pointerOn = false;
  private pressed = false;
  private pressClock = 0;
  private pressStartX = 0;
  private pressStartY = 0;
  private lastActivity = 0;

  // The opening word.
  private penStroke = 0;
  private penAlong = 0;
  private penDone = false;
  private letterCook = 0;
  private strokeLengths: number[] = [];

  private scrapeY = 1.15;

  private ladleLeft = 1;
  private autoPour = false;
  private autoPourClock = 0;
  private autoPourX = 0;
  private autoPourY = 0;
  private pouredSoFar = false;
  private cookClock = 0;
  private sideBSeconds = 0;

  private rakeX = 0;
  private rakeY = 0;
  private rakeDown = false;
  private raked = 0;
  private autoRake = -1;
  private byHand = false;
  private idleAfterRake = 0;
  private cookSpeed = 1;
  private edgeDebt = 0;

  private tossClock = 0;

  private readonly usedSauce = new Set<SauceId>();
  private heldBottle: SauceId | null = null;
  private drawing = false;
  private lastDrawX = 0;
  private lastDrawY = 0;
  private drizzle: { sauce: SauceId; along: number; hadBottle: SauceId | null } | null = null;
  private carryKind: ToppingId | null = null;
  private carryBackX = 0;
  private carryBackY = 0;

  private foldGoal = 0;
  private foldStart = 0;
  private foldDrag = false;
  private rollGoal = 0;
  private rollDrag = false;
  private rollTravel = 0;
  private settleClock = 0;
  private gathered = false;
  private bouquetLive = false;

  private heroClock = 0;
  private heroStartX = 0;
  private heroStartY = 0;
  private heroStartZ = 0;
  private sleeveClock = 0;
  private spinVelocity = 0;
  private spinDragging = false;
  private idleTurn = 0;
  private lastSpinX = 0;
  private plannedFlat = new THREE.Vector2();

  // The shop doing it all itself.
  private autoPlay = false;
  private autoWait = 0;
  private autoScript = 0;

  private readonly scratch = new THREE.Vector3();

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly options: LalengOptions,
    private readonly context: WebGL2RenderingContext,
  ) {
    this.renderer = new THREE.WebGLRenderer({ canvas, context, alpha: true, antialias: true });
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    const info = context.getExtension("WEBGL_debug_renderer_info");
    const rendererName = info ? String(context.getParameter(info.UNMASKED_RENDERER_WEBGL)) : "";
    const lowPower = SOFTWARE_RENDERER.test(rendererName);

    this.camera.position.set(0, 0, 8);

    // The room as a reflection: a soft warm ceiling and the same window the griddle was rendered under.
    const room = new THREE.Scene();
    room.background = new THREE.Color(0.25, 0.24, 0.22);
    const panels: readonly (readonly [number, number, number, number, number, number, number, number])[] = [
      // width, height, x, y, z, then colour. The window the griddle was rendered under.
      [6, 5, -4, 5, 7, 7, 6.6, 5.9],
      // A long strip overhead: anything flat and polished catches a streak of it rather than one grey.
      [3.4, 16, 1.1, 0.3, 9, 1.75, 1.7, 1.6],
      // The dark side of the room, opposite the window.
      [6, 12, 7, -3, 5, 0.03, 0.03, 0.03],
      // The counter, bouncing warm light up from below.
      [24, 24, 0, 0, -7, 0.62, 0.58, 0.48],
    ];
    const pieces = panels.map(([width, height, x, y, z, r, g, b]) => {
      const panel = new THREE.Mesh(
        new THREE.PlaneGeometry(width, height),
        new THREE.MeshBasicMaterial({ color: new THREE.Color(r, g, b), side: THREE.DoubleSide }),
      );
      panel.position.set(x, y, z);
      panel.lookAt(0, 0, 0);
      room.add(panel);
      return panel;
    });
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.environment = pmrem.fromScene(room, 0.02).texture;
    pmrem.dispose();
    for (const panel of pieces) {
      panel.geometry.dispose();
      (panel.material as THREE.Material).dispose();
    }
    this.scene.environment = this.environment;
    this.scene.environmentIntensity = 0.75;

    // The same sun as the rendered sprites: upper left, so every shadow on the page falls one way.
    this.sun = new THREE.DirectionalLight(0xfff0dc, 1.9);
    this.sun.position.set(-0.42, 0.55, 0.72).normalize().multiplyScalar(9);
    this.sun.castShadow = !lowPower;
    this.sun.shadow.mapSize.setScalar(2048);
    this.sun.shadow.camera.left = -4.4;
    this.sun.shadow.camera.right = 4.4;
    this.sun.shadow.camera.top = 4.4;
    this.sun.shadow.camera.bottom = -4.4;
    this.sun.shadow.camera.near = 0.5;
    this.sun.shadow.camera.far = 22;
    this.sun.shadow.radius = 5;
    this.sun.shadow.bias = -0.0005;
    this.sun.shadow.normalBias = 0.012;
    this.scene.add(this.sun);

    this.backLight = new THREE.DirectionalLight(0xffcf8f, 0);
    this.backLight.position.set(4, 3, -1.5);
    this.scene.add(this.backLight);

    this.catcherMaterial = new THREE.ShadowMaterial({ opacity: 0.42, color: 0x14100c });
    this.catcher = new THREE.Mesh(new THREE.PlaneGeometry(14, 14), this.catcherMaterial);
    this.catcher.position.z = -0.004;
    this.catcher.receiveShadow = true;
    this.scene.add(this.catcher);

    this.sheet = new CrepeSheet(this.renderer, this.field.pixels, this.field.saucePixels);
    this.spinner.add(this.sheet.mesh);
    this.carrier.add(this.spinner);
    this.scene.add(this.carrier);

    this.steam = new Steam(this.random);
    this.scene.add(this.steam.group);

    this.strokeLengths = LETTER_STROKES.map((stroke) => {
      let length = 0;
      for (let i = 2; i < stroke.length; i += 2) length += Math.hypot(stroke[i] - stroke[i - 2], stroke[i + 1] - stroke[i - 1]);
      return length;
    });

    // The word is written with the sheet turned over, so the side that browns is the one on show.
    this.pose.toss = Math.PI;

    this.resize();
    this.onVisibility = this.onVisibility.bind(this);
    document.addEventListener("visibilitychange", this.onVisibility);
  }

  // ---------------------------------------------------------------------
  // Loading
  // ---------------------------------------------------------------------

  async load(): Promise<void> {
    const [meshes, atlas] = await Promise.all([
      loadMeshes(`${ASSET_ROOT}/meshes.bin`),
      new THREE.TextureLoader().loadAsync(`${ASSET_ROOT}/atlas.webp`),
    ]);
    if (this.disposed) {
      // Unmounted while these were on their way: dispose() ran before they had an owner.
      atlas.dispose();
      for (const geometry of Object.values(meshes)) geometry.dispose();
      return;
    }
    this.meshLibrary = meshes;
    atlas.colorSpace = THREE.SRGBColorSpace;
    atlas.flipY = false;
    atlas.anisotropy = 4;
    atlas.needsUpdate = true;
    this.atlas = atlas;

    const steel = new THREE.MeshStandardMaterial({ color: 0xe6e3dc, metalness: 1, roughness: 0.24, vertexColors: true, side: THREE.DoubleSide });
    brushSteel(steel);
    // Parts built here have no baked occlusion, and a missing colour attribute reads as black.
    const plainSteel = new THREE.MeshStandardMaterial({ color: 0xe6e3dc, metalness: 1, roughness: 0.24 });
    brushSteel(plainSteel);
    const wood = new THREE.MeshStandardMaterial({ map: atlas, roughness: 0.62, vertexColors: true });
    const plainWood = new THREE.MeshStandardMaterial({ color: 0xb48a50, roughness: 0.58 });
    const batter = new THREE.MeshStandardMaterial({ color: 0xf7e6b6, emissive: 0x352a12, roughness: 0.14, vertexColors: true });
    this.materials.push(steel, plainSteel, wood, plainWood, batter);

    const pieceGeometries = Object.fromEntries(TOPPINGS.map((topping) => [topping.id, meshes[topping.id]])) as PieceGeometries;
    this.toppings = new Toppings(
      pieceGeometries,
      atlas,
      (_kind, flatX, flatY, reach, strength) => {
        this.field.paintShade(flatX, flatY, reach * 1.15, strength);
        this.fieldDirty = true;
        if (strength > 0) this.sound.drop();
      },
      this.random,
    );
    this.spinner.add(this.toppings.group);

    this.ladle = new Ladle(meshes, steel, plainWood, batter);
    this.rake = new Rake(meshes, wood);
    this.spatula = new Spatula(meshes, steel, wood);
    this.scraper = new Scraper(plainSteel, plainWood);
    this.bottle = new Bottle(meshes);
    this.scene.add(this.ladle.group, this.ladle.surface, this.ladle.stream, this.rake.group, this.spatula.group, this.scraper.group, this.bottle.group);

    await document.fonts.load(`118px ${this.options.displayFont}`, "ละเลง").catch(() => undefined);
    if (this.disposed) return;
    this.sleeve = new Sleeve(CONE_SIN, this.options.displayFont);
    this.spinner.add(this.sleeve.group);

    this.bottle.paint("#efe0b8", "#f7efdc");
    this.ready = true;
    if (this.options.reducedMotion) this.writeWholeWord();
    this.wake();
  }

  /** The whole opening word at once, for a visitor who asked for no motion. */
  private writeWholeWord() {
    this.penDone = true;
    for (const stroke of LETTER_STROKES) {
      for (let i = 2; i < stroke.length; i += 2) this.writeSegment(stroke[i - 2], stroke[i - 1], stroke[i], stroke[i + 1]);
    }
    for (let i = 0; i < 40; i++) this.field.flow(1);
    for (let t = 0; t < LETTER_COOK_SECONDS; t += 0.1) this.field.cook(0.1, "A", 2.4);
    this.letterCook = LETTER_COOK_SECONDS;
    this.fieldDirty = true;
  }

  private writeSegment(x0: number, y0: number, x1: number, y1: number) {
    const length = Math.hypot(x1 - x0, y1 - y0);
    const stamps = Math.max(1, Math.ceil(length / 0.012));
    for (let i = 1; i <= stamps; i++) {
      const t = i / stamps;
      // Negative y: the sheet is shown turned over, so a letter has to go on mirrored to read straight.
      this.field.pour(x0 + (x1 - x0) * t, -(y0 + (y1 - y0) * t), (WRITE_LINE * length) / stamps, 0.03);
    }
    this.fieldDirty = true;
  }

  // ---------------------------------------------------------------------
  // Layout
  // ---------------------------------------------------------------------

  /** Moves the griddle to a new place on the page, sliding unless told otherwise. */
  setStage(next: Stage, animate: boolean) {
    if (animate && !this.options.reducedMotion) {
      this.stageGoal = next;
    } else {
      this.stage = next;
      this.stageGoal = null;
      this.applyStage();
    }
    this.wake();
  }

  private applyStage() {
    const { centerX, centerY, radius } = this.stage;
    const style = this.options.root.style;
    style.setProperty("--stage-x", `${centerX}px`);
    style.setProperty("--stage-y", `${centerY}px`);
    style.setProperty("--stage-r", `${radius}px`);
    // A world unit at z = 0 has to come out at exactly the griddle's pixel radius.
    this.camera.fov = THREE.MathUtils.radToDeg(2 * Math.atan(this.height / (2 * radius) / 8));
    this.camera.aspect = this.width / this.height;
    this.camera.setViewOffset(this.width, this.height, this.width / 2 - centerX, this.height / 2 - centerY, this.width, this.height);
    this.camera.updateProjectionMatrix();
  }

  resize() {
    this.width = Math.max(this.canvas.clientWidth, 1);
    this.height = Math.max(this.canvas.clientHeight, 1);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, MAX_DPR));
    this.renderer.setSize(this.width, this.height, false);
    this.applyStage();
    this.wake();
  }

  private toWorldX(clientX: number): number {
    return (clientX - this.stage.centerX) / this.stage.radius;
  }

  private toWorldY(clientY: number): number {
    return (this.stage.centerY - clientY) / this.stage.radius;
  }

  // ---------------------------------------------------------------------
  // The steps a visitor moves through
  // ---------------------------------------------------------------------

  private setPhase(phase: Phase) {
    if (this.phase === phase) return;
    this.phase = phase;
    this.options.onPhase(phase);
    this.lastActivity = this.clock;
    this.autoWait = 0;
    this.wake();
  }

  /** The griddle's opening button: scrape the word off, and hand over the ladle. */
  start() {
    if (this.phase !== "intro") return;
    this.sound.scrape();
    this.scrapeY = 1.15;
    if (this.options.reducedMotion) {
      this.finishScrape();
    } else {
      this.setPhase("scrape");
    }
  }

  /** The stall's own run: every step done for the visitor, at a watchable pace. */
  playAll() {
    this.autoPlay = true;
    this.autoScript = 0;
    if (this.phase === "intro") this.start();
    this.wake();
  }

  private finishScrape() {
    this.field.clear();
    this.fieldDirty = true;
    this.pose.toss = 0;
    this.ladleLeft = 1;
    if (this.ladle) this.ladle.level = 1;
    this.setPhase("pour");
  }

  /** The "let the shop do it" link: finishes whichever step is showing. */
  skip() {
    switch (this.phase) {
      case "pour":
        this.autoPour = true;
        this.autoPourClock = 0;
        this.autoPourX = 0;
        this.autoPourY = 0;
        break;
      case "spread":
        if (this.autoRake < 0) this.autoRake = 0;
        break;
      case "cook":
        this.cookSpeed = 7;
        break;
      case "flip":
        this.toss(this.random() * Math.PI * 2);
        break;
      case "fill":
        this.beginFold();
        break;
      case "fold":
        this.foldDrag = false;
        this.foldGoal = 1;
        break;
      case "roll":
        this.rollDrag = false;
        this.rollGoal = 1;
        break;
    }
    this.wake();
  }

  beginFold() {
    if (this.phase !== "fill") return;
    this.pickBottle(null);
    this.setPhase("fold");
  }

  restart() {
    this.field.clear();
    this.fieldDirty = true;
    this.toppings?.clear();
    this.usedSauce.clear();
    Object.assign(this.pose, restingPose());
    this.carrier.position.set(0, 0, 0);
    this.carrier.rotation.set(0, 0, 0);
    this.spinner.rotation.set(0, 0, 0);
    this.sheet.mesh.visible = true;
    this.sleeve?.reset();
    this.catcherMaterial.opacity = 0.42;
    this.backLight.intensity = 0;
    this.ladleLeft = 1;
    if (this.ladle) this.ladle.level = 1;
    this.autoPour = false;
    this.pouredSoFar = false;
    this.sideBSeconds = 0;
    this.cookClock = 0;
    this.cookSpeed = 1;
    this.raked = 0;
    this.rakeDown = false;
    this.autoRake = -1;
    this.byHand = false;
    this.foldGoal = 0;
    this.foldDrag = false;
    this.rollGoal = 0;
    this.rollDrag = false;
    this.rollTravel = 0;
    this.settleClock = 0;
    this.gathered = false;
    this.bouquetLive = false;
    this.heroClock = 0;
    this.sleeveClock = 0;
    this.spinVelocity = 0;
    this.spinDragging = false;
    this.idleTurn = 0;
    this.autoPlay = false;
    this.autoScript = 0;
    this.pressed = false;
    this.drawing = false;
    this.drizzle = null;
    this.carryKind = null;
    this.heldBottle = null;
    this.options.onHeld(null);
    this.measure = this.field.measure();
    this.setPhase("pour");
  }

  // ---------------------------------------------------------------------
  // Pointer
  // ---------------------------------------------------------------------

  pointerEnter() {
    this.pointerOn = true;
    this.wake();
  }

  pointerLeave() {
    if (this.pressed) return;
    this.pointerOn = false;
    this.wake();
  }

  pointerDown(clientX: number, clientY: number) {
    const x = this.toWorldX(clientX);
    const y = this.toWorldY(clientY);
    this.pointerX = x;
    this.pointerY = y;
    this.pointerOn = true;
    this.pressed = true;
    this.pressClock = this.clock;
    this.pressStartX = x;
    this.pressStartY = y;
    this.lastActivity = this.clock;

    switch (this.phase) {
      case "pour":
        this.autoPour = false;
        break;
      case "spread":
        if (this.autoRake < 0) {
          this.rakeDown = true;
          this.rakeX = x;
          this.rakeY = y;
          if (this.rake) this.rake.at.set(x, y, this.rake.at.z);
          this.byHand = true;
        }
        break;
      case "flip":
        if (Math.hypot(x - this.measure.centerX, y - this.measure.centerY) <= this.measure.radius * 1.15) {
          // Toss it about the line across the press: pressing near an edge lifts that edge.
          this.toss(Math.atan2(y - this.measure.centerY, x - this.measure.centerX) + Math.PI / 2);
        }
        break;
      case "fill":
        if (this.heldBottle) {
          this.drawing = true;
          this.lastDrawX = x;
          this.lastDrawY = y;
          this.sound.squeeze();
        }
        break;
      case "fold":
        this.foldDrag = true;
        this.foldStart = this.pose.fold;
        break;
      case "roll":
        this.rollDrag = true;
        this.rollTravel = this.pose.roll * 3;
        break;
      case "done":
        this.spinDragging = true;
        this.lastSpinX = clientX;
        this.spinVelocity = 0;
        break;
    }
    this.wake();
  }

  pointerMove(clientX: number, clientY: number) {
    const x = this.toWorldX(clientX);
    const y = this.toWorldY(clientY);
    const movedX = x - this.pointerX;
    const movedY = y - this.pointerY;
    this.pointerX = x;
    this.pointerY = y;

    if (this.pressed) {
      this.lastActivity = this.clock;
      if (this.phase === "fold" && this.foldDrag) {
        const reach = Math.max(this.measure.radius, 0.3) * 1.5;
        this.foldGoal = clamp01(this.foldStart + Math.abs(y - this.pressStartY) / reach);
      } else if (this.phase === "roll" && this.rollDrag) {
        this.rollTravel += Math.hypot(movedX, movedY);
        this.rollGoal = clamp01(this.rollTravel / 3);
      } else if (this.phase === "done" && this.spinDragging) {
        const delta = clientX - this.lastSpinX;
        this.lastSpinX = clientX;
        this.spinner.rotation.z += delta * 0.011;
        this.spinVelocity = delta * 0.011 * 60;
        // Once it has been handled, it stays where the visitor left it.
        this.idleTurn = SHOW_TURN_SECONDS;
      }
    }
    if (this.carryKind) this.toppings?.moveCarry(x, y);
    this.wake();
  }

  pointerUp() {
    if (!this.pressed) return;
    this.pressed = false;
    this.rakeDown = false;
    this.drawing = false;
    this.spinDragging = false;

    if (this.phase === "pour") {
      // A tap pours the whole ladle where it landed rather than a mean little drip.
      const held = this.clock - this.pressClock;
      const onSurface = Math.hypot(this.pressStartX, this.pressStartY) < POUR_REACH;
      if (held < 0.22 && this.ladleLeft > 0.6 && onSurface) {
        this.autoPour = true;
        this.autoPourClock = 0;
        this.autoPourX = this.pressStartX;
        this.autoPourY = this.pressStartY;
      }
    }
    if (this.phase === "fold" && this.foldDrag) {
      this.foldDrag = false;
      this.foldGoal = this.pose.fold > 0.45 ? 1 : 0;
    }
    if (this.phase === "roll" && this.rollDrag) {
      this.rollDrag = false;
      this.rollGoal = this.pose.roll > 0.3 ? 1 : 0;
    }
    this.wake();
  }

  // ---------------------------------------------------------------------
  // Toppings and sauce, as the page asks for them
  // ---------------------------------------------------------------------

  /** Flat coordinates of a point on the griddle: the toss turned the sheet over about its axis. */
  private griddleToFlat(worldX: number, worldY: number, out: THREE.Vector2): THREE.Vector2 {
    const { pose } = this;
    const dx = worldX - this.carrier.position.x;
    const dy = worldY - this.carrier.position.y;
    const ax = Math.cos(pose.axis);
    const ay = Math.sin(pose.axis);
    const along = dx * ax + dy * ay;
    const across = -dx * ay + dy * ax;
    return out.set(pose.centerX + ax * along + ay * across, pose.centerY + ay * along - ax * across);
  }

  private placeOnCrepe(worldX: number, worldY: number): [number, number] {
    // Slide towards the middle until the piece sits on the crepe, whatever shape it came out.
    const { centerX, centerY } = this.measure;
    let x = worldX;
    let y = worldY;
    for (let i = 0; i < 12; i++) {
      this.griddleToFlat(x, y, this.plannedFlat);
      if (this.field.heightAt(this.plannedFlat.x, this.plannedFlat.y) > 0.3 || i === 11) break;
      x += (centerX - x) * 0.12;
      y += (centerY - y) * 0.12;
    }
    return [this.plannedFlat.x, this.plannedFlat.y];
  }

  /**
   * A tap on a bowl: its whole portion goes on in a designed ring, and a second tap takes every
   * piece of that topping back, a handful dropped by hand included. The bill charges for whatever
   * is on the crepe, so the tap has to be able to clear all of it.
   */
  toggleTopping(id: ToppingId, clientX: number, clientY: number): boolean {
    if (this.phase !== "fill" || !this.toppings) return false;
    const fromX = this.toWorldX(clientX);
    const fromY = this.toWorldY(clientY);
    const instant = this.options.reducedMotion;
    const wasOn = this.toppings.has(id);
    if (wasOn) {
      this.toppings.removeKind(id, fromX, fromY, instant);
    } else {
      const radius = Math.max(this.measure.radius, 0.3);
      const { centerX, centerY } = this.measure;
      this.toppings.addPortion(
        id,
        portionSlots(id),
        fromX,
        fromY,
        (slot: Slot) => this.placeOnCrepe(centerX + slot.x * radius, centerY + slot.y * radius),
        instant,
      );
    }
    this.reportOrder();
    this.wake();
    return !wasOn;
  }

  /** A drag out of a bowl: a handful goes wherever it is dropped, unarranged. */
  beginCarry(id: ToppingId, clientX: number, clientY: number) {
    if (this.phase !== "fill" || !this.toppings) return;
    this.carryKind = id;
    this.carryBackX = this.toWorldX(clientX);
    this.carryBackY = this.toWorldY(clientY);
    this.toppings.beginCarry(id, this.carryBackX, this.carryBackY, id === "cream" || id === "threads" ? 1 : 5);
    this.wake();
  }

  moveCarry(clientX: number, clientY: number) {
    if (!this.carryKind) return;
    this.toppings?.moveCarry(this.toWorldX(clientX), this.toWorldY(clientY));
    this.wake();
  }

  endCarry(clientX: number, clientY: number) {
    if (!this.carryKind || !this.toppings) return;
    const x = this.toWorldX(clientX);
    const y = this.toWorldY(clientY);
    const onCrepe = Math.hypot(x - this.measure.centerX, y - this.measure.centerY) < this.measure.radius;
    this.toppings.endCarry(
      onCrepe ? (dx, dy) => this.placeOnCrepe(x + dx, y + dy) : null,
      this.carryBackX,
      this.carryBackY,
    );
    this.carryKind = null;
    this.reportOrder();
    this.wake();
  }

  /** A carry the browser cancelled, by a system gesture or a palm: the handful goes back to its bowl. */
  cancelCarry() {
    if (!this.carryKind || !this.toppings) return;
    this.toppings.endCarry(null, this.carryBackX, this.carryBackY);
    this.carryKind = null;
    this.reportOrder();
    this.wake();
  }

  /**
   * Picks a bottle up to draw with, or puts it down with null. During the shop's drizzle the page
   * shows the drizzle's bottle as the one in hand, so a pick is read against that and takes over:
   * the drizzle stops where it got to. Left running, it handed back the old bottle when it ended.
   */
  pickBottle(sauce: SauceId | null) {
    if (this.phase !== "fill" && sauce !== null) return;
    const inHand = this.drizzle ? this.drizzle.sauce : this.heldBottle;
    this.drizzle = null;
    this.heldBottle = inHand === sauce ? null : sauce;
    if (this.heldBottle) {
      const { body, cap } = SAUCE_BY_ID[this.heldBottle];
      this.bottle?.paint(body, cap);
    }
    this.options.onHeld(this.heldBottle);
    this.wake();
  }

  /** The keyboard's way, and the button's: the shop runs a zigzag across the crepe. */
  drizzleFor(sauce: SauceId) {
    if (this.phase !== "fill" || this.drizzle) return;
    const previous = this.heldBottle;
    this.drizzle = { sauce, along: 0, hadBottle: previous };
    const { body, cap } = SAUCE_BY_ID[sauce];
    this.bottle?.paint(body, cap);
    this.options.onHeld(sauce);
    this.wake();
  }

  private squeeze(sauce: SauceId, x0: number, y0: number, x1: number, y1: number) {
    const from = this.griddleToFlat(x0, y0, new THREE.Vector2());
    const to = this.griddleToFlat(x1, y1, new THREE.Vector2());
    const length = from.distanceTo(to);
    if (length < 0.0005) return;
    if (this.field.heightAt(to.x, to.y) < 0.25) return;
    const channel = SAUCE_BY_ID[sauce].channel;
    this.field.sauceStroke(channel, from.x, from.y, to.x, to.y, 0.0098, length * 21);
    if (!this.usedSauce.has(sauce)) {
      this.usedSauce.add(sauce);
      this.reportOrder();
    }
  }

  private reportOrder() {
    const toppings = TOPPINGS.filter((topping) => this.toppings?.has(topping.id)).map((topping) => topping.id);
    this.options.onOrder({
      toppings,
      sauces: [...this.usedSauce],
      byHand: this.byHand,
      roundness: this.measure.roundness,
      thickness: this.measure.thickness,
      cookSeconds: this.cookClock,
      browning: this.measure.cook,
    });
  }

  // ---------------------------------------------------------------------
  // The toss
  // ---------------------------------------------------------------------

  private toss(axisAngle: number) {
    if (this.phase !== "flip") return;
    this.takeMeasure();
    const { pose, measure } = this;
    pose.centerX = measure.centerX;
    pose.centerY = measure.centerY;
    pose.axis = axisAngle;
    pose.radius = measure.radius;
    this.carrier.position.set(measure.centerX, measure.centerY, 0);
    this.tossClock = 0;
    this.sound.whoosh();
    if (this.options.reducedMotion) this.tossClock = 1;
    this.setPhase("tossing");
  }

  private landToss() {
    const { pose } = this;
    pose.toss = Math.PI;
    pose.lift = 0;
    pose.sag = 0;
    pose.rimLift = 0;
    if (!this.options.reducedMotion) {
      pose.ripple = 0.03;
      pose.rippleClock = 0;
    }
    this.steam.burst(this.measure.centerX, this.measure.centerY, this.measure.radius * 0.95);
    this.sound.flop();
    this.reportOrder();
    this.setPhase("fill");
  }

  // ---------------------------------------------------------------------
  // The fixed-rate simulation
  // ---------------------------------------------------------------------

  private takeMeasure() {
    this.measure = this.field.measure();
    this.measured = this.clock;
  }

  private simulate(dt: number) {
    const { field } = this;
    switch (this.phase) {
      case "intro":
        this.simulateIntro(dt);
        break;
      case "scrape":
        this.scrapeY -= dt * 2.5;
        field.scrape(0, -1, this.scrapeY + 0.05);
        this.fieldDirty = true;
        if (this.scrapeY < -1.2) this.finishScrape();
        break;
      case "pour":
        this.simulatePour(dt);
        break;
      case "spread":
        this.simulateSpread(dt);
        break;
      case "cook":
      case "flip":
        this.simulateCook(dt);
        break;
      case "fill":
        if (this.sideBSeconds < 12) {
          this.sideBSeconds += dt;
          field.cook(dt, "B", 1.3);
          this.fieldDirty = true;
        }
        break;
    }
    if (this.phase === "fill") this.simulateDrizzle(dt);
    if (this.drawing && this.heldBottle) {
      if (Math.hypot(this.pointerX - this.lastDrawX, this.pointerY - this.lastDrawY) > 0.002) {
        this.squeeze(this.heldBottle, this.lastDrawX, this.lastDrawY, this.pointerX, this.pointerY);
        this.lastDrawX = this.pointerX;
        this.lastDrawY = this.pointerY;
      }
    }
    field.settleSauce(dt);
    this.measureClock += dt;
  }

  private simulateIntro(dt: number) {
    if (!this.ready) return;
    const { field } = this;
    if (!this.penDone) {
      let budget = dt * WRITE_SPEED;
      while (budget > 0 && this.penStroke < LETTER_STROKES.length) {
        const stroke = LETTER_STROKES[this.penStroke];
        const point = this.pointOnStroke(stroke, this.penAlong);
        const left = this.strokeLengths[this.penStroke] - this.penAlong;
        const go = Math.min(budget, left);
        const next = this.pointOnStroke(stroke, this.penAlong + go);
        this.writeSegment(point[0], point[1], next[0], next[1]);
        this.penAlong += go;
        budget -= go;
        if (this.penAlong >= this.strokeLengths[this.penStroke] - 1e-5) {
          this.penStroke += 1;
          this.penAlong = 0;
          // The pen lifts and hops to the next stroke at a hand's speed.
          budget = Math.min(budget, dt * 0.2);
        }
      }
      if (this.penStroke >= LETTER_STROKES.length) this.penDone = true;
    }
    field.flow(1);
    if (this.letterCook < LETTER_COOK_SECONDS) {
      this.letterCook += dt;
      field.cook(dt, "A", 2.4);
      this.fieldDirty = true;
      if (this.random() < dt * 5) {
        const stroke = LETTER_STROKES[Math.floor(this.random() * LETTER_STROKES.length)];
        const at = Math.floor((this.random() * stroke.length) / 2) * 2;
        this.steam.emit(stroke[at], stroke[at + 1], 0.04, 0.26, 0.22);
      }
    }
  }

  private pointOnStroke(stroke: readonly number[], along: number): [number, number] {
    let walked = 0;
    for (let i = 2; i < stroke.length; i += 2) {
      const length = Math.hypot(stroke[i] - stroke[i - 2], stroke[i + 1] - stroke[i - 1]);
      if (walked + length >= along) {
        const t = (along - walked) / Math.max(length, 1e-6);
        return [stroke[i - 2] + (stroke[i] - stroke[i - 2]) * t, stroke[i - 1] + (stroke[i + 1] - stroke[i - 1]) * t];
      }
      walked += length;
    }
    return [stroke[stroke.length - 2], stroke[stroke.length - 1]];
  }

  private pourPoint(): [number, number] {
    if (this.autoPour) {
      const turn = this.autoPourClock * 7;
      const reach = 0.04 + this.autoPourClock * 0.03;
      return [this.autoPourX + Math.cos(turn) * reach, this.autoPourY + Math.sin(turn) * reach];
    }
    return [this.pointerX, this.pointerY];
  }

  private simulatePour(dt: number) {
    const { field } = this;
    if (this.autoPour) this.autoPourClock += dt;
    const pouring = (this.autoPour || (this.pressed && Math.hypot(this.pointerX, this.pointerY) < POUR_REACH)) && this.ladleLeft > 0;
    if (pouring) {
      const amount = Math.min(dt * POUR_RATE, this.ladleLeft);
      const [x, y] = this.pourPoint();
      field.pour(x, y, amount, 0.055);
      this.ladleLeft -= amount;
      if (this.ladle) this.ladle.level = this.ladleLeft;
      this.pouredSoFar = true;
      this.fieldDirty = true;
    }
    if (this.pouredSoFar) {
      field.flow(2);
      field.cook(dt, "A", 0.2);
      this.cookClock += dt;
      this.fieldDirty = true;
    }
    if (this.pouredSoFar && this.ladleLeft <= 1e-4) {
      this.autoPour = false;
      if (this.ladle) this.ladle.tiltGoal = 0;
      this.setPhase("spread");
      this.takeMeasure();
      this.rakeX = this.measure.centerX;
      this.rakeY = this.measure.centerY;
    }
  }

  /**
   * Surface tension pulling the edge round. A third of the steps is plenty, since the edge moves far
   * slower than the frame rate; under a hotter fire it gets the same share per amount of cooking,
   * or turning the heat up would leave a ragged crepe.
   */
  private relaxEdge(speed = 1) {
    this.edgeDebt += speed / 3;
    while (this.edgeDebt >= 1) {
      this.field.relaxEdge();
      this.edgeDebt -= 1;
    }
  }

  private simulateSpread(dt: number) {
    const { field, rake } = this;
    field.flow(2);
    this.relaxEdge();
    field.cook(dt, "A", 0.25);
    this.cookClock += dt;
    this.fieldDirty = true;

    let goalX = this.pointerX;
    let goalY = this.pointerY;
    if (this.autoRake >= 0) {
      // A spiral from the middle out, the way the stall's own hand does it.
      this.autoRake += dt;
      const t = clamp01(this.autoRake / AUTO_RAKE_SECONDS);
      const angle = this.autoRake * 8;
      const radius = 0.05 + 0.68 * t;
      goalX = this.measure.centerX * (1 - t) + Math.cos(angle) * radius;
      goalY = this.measure.centerY * (1 - t) + Math.sin(angle) * radius;
    }
    const raking = this.rakeDown || this.autoRake >= 0;
    if (raking && rake) {
      const dx = goalX - this.rakeX;
      const dy = goalY - this.rakeY;
      const reach = Math.hypot(dx, dy);
      // A rake drags against the batter: it follows quickly but it is not teleported.
      const step = Math.min(reach, dt * 7.5);
      if (step > 1e-4) {
        const toX = this.rakeX + (dx / reach) * step;
        const toY = this.rakeY + (dy / reach) * step;
        rake.faceTravel(dx, dy);
        field.rake(this.rakeX, this.rakeY, toX, toY, rake.barAngle, RAKE_HALF, this.measure.centerX, this.measure.centerY);
        this.rakeX = toX;
        this.rakeY = toY;
        this.raked += step;
        this.lastActivity = this.clock;
      }
    } else if (rake) {
      this.rakeX = goalX;
      this.rakeY = goalY;
      rake.faceTravel(goalX - rake.at.x, goalY - rake.at.y);
    }

    if (this.measureClock > 0.25) {
      this.measureClock = 0;
      this.takeMeasure();
    }

    const finishedByShop = this.autoRake >= AUTO_RAKE_SECONDS;
    const idle = this.clock - this.lastActivity;
    const setHard = this.measure.cook > 0.5;
    // A visitor who lets go of a small thick crepe has made their choice, and the bill will say so.
    const patience = this.measure.radius > 0.56 ? 1.2 : 3.5;
    if (finishedByShop || setHard || (!this.pressed && this.raked > 0 && idle > patience)) {
      this.autoRake = -1;
      this.rakeDown = false;
      this.takeMeasure();
      this.setPhase("cook");
    }
  }

  private simulateCook(dt: number) {
    const { field, pose } = this;
    field.flow(1);
    if (this.measure.cook < 0.55) this.relaxEdge(this.cookSpeed);
    field.cook(dt, "A", this.cookSpeed);
    this.cookClock += dt;
    this.fieldDirty = true;
    if (this.measureClock > 0.2) {
      this.measureClock = 0;
      this.takeMeasure();
    }
    const cook = this.measure.cook;
    pose.rimLift = 0.035 * smoothstep(0.42, 0.9, cook);

    // Wisps while it is still wet, dying off as the film dries out.
    const wet = 1 - smoothstep(0.25, 0.9, cook);
    if (this.random() < dt * (2 + wet * 12)) {
      const angle = this.random() * Math.PI * 2;
      const reach = Math.sqrt(this.random()) * this.measure.radius;
      this.steam.emit(this.measure.centerX + Math.cos(angle) * reach, this.measure.centerY + Math.sin(angle) * reach, 0.03, 0.34, 0.1 + wet * 0.2);
    }
    if (this.phase === "cook" && cook >= FLIP_READY) {
      this.cookSpeed = 1;
      this.setPhase("flip");
    }
  }

  /** The shop's zigzag, from the far side of the crepe to the near. */
  private simulateDrizzle(dt: number) {
    if (!this.drizzle) return;
    const { sauce } = this.drizzle;
    const before = this.drizzlePoint(this.drizzle.along);
    this.drizzle.along += dt / 1.5;
    const after = this.drizzlePoint(this.drizzle.along);
    this.squeeze(sauce, before[0], before[1], after[0], after[1]);
    if (this.drizzle.along >= 1) {
      const previous = this.drizzle.hadBottle;
      this.drizzle = null;
      if (previous) {
        const { body, cap } = SAUCE_BY_ID[previous];
        this.bottle?.paint(body, cap);
      }
      this.options.onHeld(previous);
    }
  }

  private drizzlePoint(t: number): [number, number] {
    const { centerX, centerY, radius } = this.measure;
    const side = -Math.cos(t * 7 * Math.PI);
    const y = 0.74 - 1.48 * t;
    const width = Math.sqrt(Math.max(1 - y * y, 0)) * 0.84;
    return [centerX + side * width * radius, centerY + y * radius];
  }

  // ---------------------------------------------------------------------
  // Everything that animates at frame rate
  // ---------------------------------------------------------------------

  /** One tick of the whole scene. The checks call this directly so a run is repeatable. */
  advance(dt: number) {
    this.clock += dt;
    this.stepStage(dt);
    this.accumulator += dt;
    let steps = 0;
    while (this.accumulator >= STEP && steps < 5) {
      this.simulate(STEP);
      this.accumulator -= STEP;
      steps++;
    }
    if (steps === 5) this.accumulator = 0;
    this.animateCrepe(dt);
    this.animateTools(dt);
    this.toppings?.update(dt, this.pose, this.carrier.position.x, this.carrier.position.y, this.bouquetLive, this.options.reducedMotion);
    this.steam.update(dt);
    this.runScript(dt);
    this.updateSound();
  }

  private stepStage(dt: number) {
    const goal = this.stageGoal;
    if (!goal) return;
    const blend = 1 - Math.exp(-dt * 6.5);
    const s = this.stage;
    const next: Stage = {
      centerX: s.centerX + (goal.centerX - s.centerX) * blend,
      centerY: s.centerY + (goal.centerY - s.centerY) * blend,
      radius: s.radius + (goal.radius - s.radius) * blend,
      heroX: goal.heroX,
      heroY: goal.heroY,
      heroHeight: goal.heroHeight,
      heroMaxScale: goal.heroMaxScale,
    };
    if (Math.abs(next.centerX - goal.centerX) + Math.abs(next.centerY - goal.centerY) + Math.abs(next.radius - goal.radius) < 0.2) {
      this.stage = goal;
      this.stageGoal = null;
    } else {
      this.stage = next;
    }
    this.applyStage();
  }

  private animateCrepe(dt: number) {
    const { pose } = this;
    const instant = this.options.reducedMotion;

    if (this.phase === "tossing") {
      this.tossClock += dt / TOSS_SECONDS;
      const p = clamp01(this.tossClock);
      // Up fast, slowing at the top, falling onto its other face.
      pose.toss = Math.PI * easeInOut(p);
      pose.lift = 1.05 * 4 * p * (1 - p);
      // A soft sheet: it hangs from wherever it is held on the way up and billows on the way down.
      pose.sag = -0.42 * Math.sin(p * Math.PI) * Math.cos(p * Math.PI * 1.4);
      pose.rimLift *= 1 - p;
      if (p >= 1) this.landToss();
    }
    if (pose.ripple > 0) {
      pose.rippleClock += dt;
      pose.ripple *= Math.exp(-dt * 5.2);
      if (pose.ripple < 0.0006) pose.ripple = 0;
    }

    if (this.phase === "fold" || (this.phase === "roll" && pose.fold < 1)) {
      const rate = this.foldDrag ? 22 : 5.6;
      pose.fold = instant ? this.foldGoal : pose.fold + (this.foldGoal - pose.fold) * (1 - Math.exp(-rate * dt));
      if (!this.foldDrag && this.foldGoal === 0 && pose.fold < 0.002) pose.fold = 0;
      if (!this.foldDrag && this.foldGoal === 1 && pose.fold > 0.985) {
        pose.fold = 1;
        this.settleClock += dt;
        if (this.settleClock > 0.18 || instant) {
          this.settleClock = 0;
          this.setPhase("roll");
        }
      }
    }

    if (this.phase === "roll" || this.phase === "done") {
      const rate = this.rollDrag ? 18 : 3.1;
      pose.roll = instant ? this.rollGoal : pose.roll + (this.rollGoal - pose.roll) * (1 - Math.exp(-rate * dt));
      if (pose.roll > 0.995) pose.roll = 1;
      if (!this.rollDrag && this.rollGoal === 0 && pose.roll < 0.002) pose.roll = 0;

      if (pose.roll > 0.8 && !this.gathered) {
        this.gathered = true;
        const reach = Math.max(this.measure.radius, 0.4);
        const mouthRadius = reach * CONE_SIN;
        const mouthHeight = reach * Math.sqrt(1 - CONE_SIN * CONE_SIN);
        this.toppings?.gatherBouquet(mouthRadius, mouthHeight);
        this.toppings?.drizzleBouquet(
          [...this.usedSauce].map((id) => SAUCE_BY_ID[id].body),
          mouthRadius,
          mouthHeight,
        );
        this.bouquetLive = true;
      }

      const eased = easeInOut(pose.roll);
      if (this.phase === "roll") {
        this.carrier.rotation.x = CONE_TILT * eased;
        this.carrier.position.set(
          pose.centerX * (1 - eased),
          pose.centerY * (1 - eased) - 0.42 * eased,
          0.42 * eased,
        );
      }
      if (this.phase === "roll" && pose.roll >= 1) {
        this.takeHeroFrom();
        this.setPhase("done");
      }
    }

    if (this.phase === "done") this.animateHero(dt);

    this.sheet.apply(pose);
  }

  private takeHeroFrom() {
    this.heroStartX = this.carrier.position.x;
    this.heroStartY = this.carrier.position.y;
    this.heroStartZ = this.carrier.position.z;
    this.heroClock = 0;
    this.sleeveClock = 0;
    this.idleTurn = 0;
    this.sound.stamp();
    this.reportOrder();
  }

  private animateHero(dt: number) {
    const instant = this.options.reducedMotion;
    this.heroClock = instant ? 1 : Math.min(1, this.heroClock + dt / 1.15);
    const t = easeInOut(this.heroClock);
    // The cone is drawn nearer the camera, so its screen place is found by undoing the perspective.
    const { radius, centerX, centerY, heroX, heroY } = this.stage;
    const reach = Math.max(this.measure.radius, 0.4);
    const length = reach * Math.sqrt(1 - CONE_SIN * CONE_SIN) + BOUQUET_HEIGHT;
    const upright = Math.sin(-CONE_TILT);
    // The same hero shot whatever size of crepe came out, up to a limit. The 1.1 is the bouquet's perspective.
    const scale = Math.min(this.stage.heroMaxScale, (this.stage.heroHeight * this.height) / (radius * length * upright * 1.1));
    const z = 8 - 8 / scale;
    const worldX = (heroX - centerX) / (radius * scale);
    const worldY = (centerY - heroY) / (radius * scale);
    // The middle of the whole thing, tip to cream, is what should land on the hero point. The cream end
    // leans towards the camera and looks the bigger for it, so the cone goes a little below the middle.
    this.carrier.position.set(
      this.heroStartX + (worldX - this.heroStartX) * t,
      this.heroStartY + (worldY - length * 0.54 * upright - this.heroStartY) * t,
      this.heroStartZ + (z - this.heroStartZ) * t,
    );
    this.catcherMaterial.opacity = 0.42 * (1 - t);
    this.backLight.intensity = 1.6 * t;

    this.sleeveClock += dt;
    if (this.sleeve) {
      this.sleeve.setRise(instant ? 1 : easeOutCubic(clamp01((this.sleeveClock - 0.75) / 0.8)));
      this.sleeve.setSize(Math.max(this.measure.radius, 0.4));
    }

    if (!this.spinDragging) {
      this.spinner.rotation.z += this.spinVelocity * dt;
      this.spinVelocity *= Math.exp(-dt * 2.4);
      if (!instant && this.idleTurn < SHOW_TURN_SECONDS && this.heroClock >= 1) {
        // A slow turn to show it off, then it stops and lets the page sleep.
        const before = easeInOut(this.idleTurn / SHOW_TURN_SECONDS);
        this.idleTurn = Math.min(SHOW_TURN_SECONDS, this.idleTurn + dt);
        this.spinner.rotation.z += Math.PI * (easeInOut(this.idleTurn / SHOW_TURN_SECONDS) - before);
      }
    }

    if (!instant && this.sleeveClock < 4.2 && this.random() < dt * 3) {
      this.scratch.set(0, 0, Math.max(this.measure.radius, 0.4) * 0.9);
      this.spinner.localToWorld(this.scratch);
      this.steam.emit(this.scratch.x, this.scratch.y, this.scratch.z, 0.3, 0.16);
    }
  }

  private animateTools(dt: number) {
    const { ladle, rake, spatula, scraper, bottle, phase, pose } = this;
    if (!ladle || !rake || !spatula || !scraper || !bottle) return;
    const instant = this.options.reducedMotion;

    // The opening word's bottle, then the scraper.
    const writing = phase === "intro" && !this.penDone && this.ready;
    const drizzling = this.drizzle !== null;
    const drawing = phase === "fill" && this.heldBottle !== null;
    bottle.active = writing || drizzling || drawing;
    if (writing) {
      const stroke = LETTER_STROKES[Math.min(this.penStroke, LETTER_STROKES.length - 1)];
      const [x, y] = this.pointOnStroke(stroke, this.penAlong);
      bottle.goal.set(x, y, 0.1);
    } else if (this.drizzle) {
      const [x, y] = this.drizzlePoint(this.drizzle.along);
      bottle.goal.set(x, y, 0.12);
    } else if (drawing) {
      const x = this.pointerOn ? this.pointerX : REST_X;
      const y = this.pointerOn ? this.pointerY : REST_Y;
      bottle.goal.set(x, y, this.drawing ? 0.055 : 0.2);
    }
    bottle.update(dt, instant);

    scraper.active = phase === "scrape";
    if (scraper.active) scraper.goal.set(0, this.scrapeY, 0.01);
    if (phase === "scrape" && scraper.at.distanceToSquared(scraper.goal) > 1) scraper.at.copy(scraper.goal).setY(1.5);
    scraper.update(dt, instant);

    ladle.active = phase === "pour";
    if (ladle.active) {
      const pouring = this.autoPour || this.pressed;
      const [x, y] = this.autoPour || this.pointerOn ? this.pourPoint() : [REST_X, REST_Y];
      ladle.tiltGoal = pouring && this.ladleLeft > 0 ? 0.9 : 0.05;
      ladle.aim(x, y, pouring ? 0.46 : 0.42);
    }
    const [streamX, streamY] = this.pourPoint();
    ladle.update(dt, this.clock, streamX, streamY, instant);

    rake.active = phase === "spread";
    if (rake.active) {
      const raking = this.rakeDown || this.autoRake >= 0;
      if (raking) {
        rake.goal.set(this.rakeX, this.rakeY, 0.0);
      } else if (this.pointerOn) {
        rake.goal.set(this.pointerX, this.pointerY, 0.14);
      } else {
        rake.goal.set(REST_X, REST_Y, 0.14);
      }
    }
    rake.update(dt, instant);

    spatula.active = phase === "flip" || phase === "fold";
    if (spatula.active) {
      if (phase === "flip") {
        const x = this.pointerOn ? this.pointerX : REST_X;
        const y = this.pointerOn ? this.pointerY : REST_Y;
        spatula.goal.set(x, y, 0.12);
        spatula.lift = 0;
      } else {
        // In the fold it stays under the flap's edge, carrying it over.
        const reach = Math.max(this.measure.radius, 0.3);
        const flat = this.griddleToFlat(this.carrier.position.x, this.carrier.position.y + reach, this.plannedFlat);
        deformPoint(pose, flat.x, flat.y, -0.02, this.scratch);
        spatula.goal.set(this.scratch.x + this.carrier.position.x, this.scratch.y + this.carrier.position.y, this.scratch.z + 0.02);
        spatula.lift = pose.fold * 0.4;
      }
    }
    spatula.update(dt, instant);
  }

  /** Runs the shop's own performance: each step gets a beat to be seen, then goes on to the next. */
  private runScript(dt: number) {
    if (!this.autoPlay) return;
    this.autoWait += dt;
    switch (this.phase) {
      case "pour":
        if (this.autoWait > 0.8 && !this.autoPour) this.skip();
        break;
      case "spread":
        if (this.autoWait > 0.35 && this.autoRake < 0) this.skip();
        break;
      case "cook":
        if (this.autoWait > 0.8) this.cookSpeed = 3.2;
        break;
      case "flip":
        if (this.autoWait > 0.9) this.skip();
        break;
      case "fill": {
        const beat = this.autoWait;
        const script: readonly ToppingId[] = ["strawberry", "banana", "blueberry", "cream"];
        if (this.autoScript < script.length && beat > 0.5 + this.autoScript * 0.75) {
          const id = script[this.autoScript];
          this.autoScript += 1;
          // A visitor can add a fruit while the shop works; a toggle would take theirs back off.
          if (!this.toppings?.has(id)) {
            const bowl = document.querySelector<HTMLElement>(`[data-bowl="${id}"]`);
            const rect = bowl?.getBoundingClientRect();
            this.toggleTopping(id, rect ? rect.left + rect.width / 2 : 0, rect ? rect.top + rect.height / 2 : this.height);
          }
        } else if (this.autoScript === script.length && beat > 3.9) {
          this.autoScript += 1;
          this.drizzleFor("chocolate");
        } else if (this.autoScript > script.length && !this.drizzle && beat > 6.2) {
          this.autoScript = 0;
          this.beginFold();
        }
        break;
      }
      case "fold":
        if (this.autoWait > 0.35) this.skip();
        break;
      case "roll":
        if (this.autoWait > 0.35) this.skip();
        break;
      case "done":
        this.autoPlay = false;
        break;
    }
  }

  private updateSound() {
    const frying = this.phase === "pour" || this.phase === "spread" || this.phase === "cook" || this.phase === "flip";
    if (frying && this.pouredSoFar) {
      this.sound.setSizzle(0.5 + 0.5 * (1 - smoothstep(0.3, 1.1, this.measure.cook)));
    } else if (this.phase === "fill") {
      this.sound.setSizzle(0.25);
    } else if (this.phase === "intro" && this.letterCook < LETTER_COOK_SECONDS && this.letterCook > 0) {
      this.sound.setSizzle(0.3);
    } else {
      this.sound.setSizzle(0);
    }
  }

  private uploadFields() {
    if (this.fieldDirty) {
      this.field.writePixels();
      this.sheet.fieldMap.needsUpdate = true;
      this.fieldDirty = false;
    }
    const sauce = this.field.takeSauceDirty();
    if (sauce) this.sheet.uploadSauce(this.renderer, sauce);
  }

  renderNow() {
    this.uploadFields();
    this.renderer.render(this.scene, this.camera);
  }

  // ---------------------------------------------------------------------
  // The loop: it sleeps whenever nothing on the griddle can change
  // ---------------------------------------------------------------------

  private get settled(): boolean {
    if (!this.ready) return false;
    if (this.stageGoal) return false;
    if (this.pressed || this.drawing || this.carryKind || this.drizzle) return false;
    if (this.steam.active || this.toppings?.busy) return false;
    if (this.pose.ripple > 0) return false;
    const tools = [this.ladle, this.rake, this.spatula, this.scraper, this.bottle];
    if (tools.some((tool) => tool?.moving)) return false;
    if (this.autoPlay) return false;
    switch (this.phase) {
      case "intro":
        return this.penDone && this.letterCook >= LETTER_COOK_SECONDS;
      case "pour":
        return !this.pouredSoFar && !this.autoPour;
      case "flip":
        return this.clock - this.lastActivity > 30;
      case "fill":
        return this.calm > 13;
      case "fold":
        return !this.foldDrag && this.foldGoal === 0 && this.pose.fold === 0;
      case "roll":
        return !this.rollDrag && this.rollGoal === 0 && this.pose.roll === 0;
      case "done":
        return this.heroClock >= 1 && (this.idleTurn >= SHOW_TURN_SECONDS || this.options.reducedMotion) && Math.abs(this.spinVelocity) < 0.002 && this.sleeveClock > 4.4;
      default:
        return false;
    }
  }

  wake() {
    if (this.disposed || this.hidden || this.testing || this.frameRequest) return;
    this.lastFrame = 0;
    this.frameRequest = requestAnimationFrame(this.frame);
  }

  private readonly frame = (now: number) => {
    this.frameRequest = 0;
    if (this.disposed || this.hidden || this.testing) return;
    const dt = this.lastFrame === 0 ? STEP : Math.min((now - this.lastFrame) / 1000, 0.05);
    this.lastFrame = now;
    this.calm = this.phase === "fill" ? this.calm + dt : 0;
    this.advance(dt);
    this.renderNow();
    if (!this.settled) this.frameRequest = requestAnimationFrame(this.frame);
  };

  private onVisibility() {
    this.hidden = document.visibilityState === "hidden";
    if (!this.hidden) this.wake();
  }

  /** Takes the clock out of the browser's hands, so a check can step it exactly. */
  freezeForTesting() {
    this.testing = true;
    if (this.frameRequest) cancelAnimationFrame(this.frameRequest);
    this.frameRequest = 0;
  }

  /** Where the finished cone lands, in CSS pixels: its tip, the top of its bouquet and the two sides of its mouth. */
  private coneOnScreen() {
    const reach = Math.max(this.measure.radius, 0.4);
    const mouthHeight = reach * Math.sqrt(1 - CONE_SIN * CONE_SIN);
    const toScreen = (x: number, z: number) => {
      this.scratch.set(x, 0, z);
      this.carrier.localToWorld(this.scratch);
      this.scratch.project(this.camera);
      return { x: ((this.scratch.x + 1) / 2) * this.width, y: ((1 - this.scratch.y) / 2) * this.height };
    };
    return {
      tip: toScreen(0, 0),
      top: toScreen(0, mouthHeight + BOUQUET_HEIGHT),
      left: toScreen(-reach * CONE_SIN, mouthHeight),
      right: toScreen(reach * CONE_SIN, mouthHeight),
    };
  }

  /** What the checks read, since a canvas has no DOM to query. */
  snapshot() {
    return {
      phase: this.phase,
      ready: this.ready,
      poured: this.measure.poured,
      roundness: this.measure.roundness,
      radius: this.measure.radius,
      thickness: this.measure.thickness,
      cook: this.measure.cook,
      fold: this.pose.fold,
      roll: this.pose.roll,
      toss: this.pose.toss,
      spin: this.spinner.rotation.z,
      asleep: this.frameRequest === 0,
      ladle: this.ladleLeft,
      measuredAt: this.measured,
      stage: this.stage,
      cone: this.coneOnScreen(),
    };
  }

  dispose() {
    this.disposed = true;
    if (this.frameRequest) cancelAnimationFrame(this.frameRequest);
    document.removeEventListener("visibilitychange", this.onVisibility);
    this.sheet.dispose();
    this.steam.dispose();
    this.toppings?.dispose();
    for (const tool of [this.ladle, this.rake, this.spatula, this.scraper, this.bottle]) tool?.dispose();
    this.sleeve?.dispose();
    this.atlas?.dispose();
    for (const material of this.materials) material.dispose();
    if (this.meshLibrary) for (const geometry of Object.values(this.meshLibrary)) geometry.dispose();
    this.catcher.geometry.dispose();
    this.catcherMaterial.dispose();
    this.environment.dispose();
    this.sound.dispose();
    this.renderer.dispose();
  }
}

/** Null when the browser has no WebGL2, which the page answers with a plain picture and a note. */
export function createLaleng(canvas: HTMLCanvasElement, options: LalengOptions): LalengEngine | null {
  const context = canvas.getContext("webgl2", { alpha: true, antialias: true, premultipliedAlpha: true });
  if (!context) return null;
  return new LalengEngine(canvas, options, context);
}
