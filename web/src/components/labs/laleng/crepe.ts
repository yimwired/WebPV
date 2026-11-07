/**
 * The crepe itself: one flat sheet of vertices whose look comes entirely from
 * the simulated fields and whose shape comes from one function, so tossing it,
 * folding it in half and rolling it into a cone are the same surface throughout
 * and nothing is swapped halfway.
 *
 * `deform` exists twice, in GLSL for the sheet and in TypeScript for whatever
 * rides on it. Change them together.
 */

import * as THREE from "three";

import { FIELD_EXTENT, FIELD_SIZE, SAUCE_SIZE, type Rect } from "./field";

/** Radius of the crease when folded in half: also half the gap between the two layers. */
const FOLD_BEND = 0.05;
/** sin of the finished cone's half angle: the half-moon wraps round about one and a quarter times. */
export const CONE_SIN = 0.4;
/** How far each turn of the cone sits outside the last, per radian. */
const CONE_SPIRAL = 0.009;

export interface CrepePose {
  /** the film's middle, in flat coordinates: what it turns about and rolls around */
  centerX: number;
  centerY: number;
  /** the toss: rotation about an axis in the griddle's plane, plus height and a floppy sag */
  axis: number;
  toss: number;
  lift: number;
  sag: number;
  /** the ripple that runs out from the middle when it lands */
  ripple: number;
  rippleClock: number;
  /** the rim peeling up off the griddle as the first side finishes */
  rimLift: number;
  radius: number;
  /** 0 flat, 1 folded in half */
  fold: number;
  /** 0 a half-moon, 1 a cone */
  roll: number;
}

export function restingPose(): CrepePose {
  return {
    centerX: 0,
    centerY: 0,
    axis: 0,
    toss: 0,
    lift: 0,
    sag: 0,
    ripple: 0,
    rippleClock: 0,
    rimLift: 0,
    radius: 0.86,
    fold: 0,
    roll: 0,
  };
}

const DEFORM_GLSL = /* glsl */ `
uniform vec2 uCenter;
uniform float uAxis, uToss, uLift, uSag, uRipple, uRippleClock, uRimLift, uRadius, uFold, uRoll;

vec3 crepeDeform(vec2 flatPoint) {
  vec2 d = flatPoint - uCenter;
  vec2 axis = vec2(cos(uAxis), sin(uAxis));
  vec2 across = vec2(-axis.y, axis.x);
  float a = dot(d, axis);
  float b = dot(d, across);
  float reach = length(d);
  vec3 q = vec3(axis * a + across * b * cos(uToss), b * sin(uToss));
  q.z += uLift + uSag * reach * reach;
  if (uRipple > 0.0) q.z += uRipple * sin(reach * 15.0 - uRippleClock * 24.0) * exp(-reach * 1.3);
  q.z += uRimLift * smoothstep(0.8, 1.02, reach / max(uRadius, 0.01));

  if (uFold > 0.0 && q.y > 0.0) {
    float phi = 3.14159265 * uFold;
    float arc = ${FOLD_BEND.toFixed(4)} * phi;
    float s = q.y;
    if (s < arc) {
      q.y = ${FOLD_BEND.toFixed(4)} * sin(s / ${FOLD_BEND.toFixed(4)});
      q.z += ${FOLD_BEND.toFixed(4)} * (1.0 - cos(s / ${FOLD_BEND.toFixed(4)}));
    } else {
      q.y = ${FOLD_BEND.toFixed(4)} * sin(phi) + (s - arc) * cos(phi);
      q.z += ${FOLD_BEND.toFixed(4)} * (1.0 - cos(phi)) + (s - arc) * sin(phi);
    }
  }

  if (uRoll > 0.0) {
    float r = length(q.xy);
    float theta = atan(q.x, -q.y);
    float sinA = mix(1.0, ${CONE_SIN.toFixed(4)}, uRoll);
    float cosA = sqrt(max(1.0 - sinA * sinA, 0.0));
    float psi = theta / sinA;
    float rho = r * sinA + ${CONE_SPIRAL.toFixed(4)} * psi * smoothstep(0.0, 0.2, r) * uRoll;
    vec3 radial = vec3(sin(psi), -cos(psi), 0.0);
    vec3 inward = vec3(-cosA * radial.xy, sinA);
    // Every layer closes up at the tip, or the flap would cross the axis and come out through the far wall.
    q = rho * radial + vec3(0.0, 0.0, r * cosA) + q.z * mix(1.0, smoothstep(0.0, 0.35, r), uRoll) * inward;
  }
  return q;
}
`;

/** The same shape as the GLSL above, for anything that rides on the crepe. */
export function deformPoint(
  pose: CrepePose,
  flatX: number,
  flatY: number,
  height: number,
  out: THREE.Vector3,
  outUp?: THREE.Vector3,
): THREE.Vector3 {
  const place = (x: number, y: number, h: number, target: THREE.Vector3) => {
    const dx = x - pose.centerX;
    const dy = y - pose.centerY;
    const ax = Math.cos(pose.axis);
    const ay = Math.sin(pose.axis);
    const a = dx * ax + dy * ay;
    const b = -dx * ay + dy * ax;
    const reach = Math.hypot(dx, dy);
    const cosToss = Math.cos(pose.toss);
    const qx = ax * a - ay * b * cosToss;
    let qy = ay * a + ax * b * cosToss;
    let qz = b * Math.sin(pose.toss) + pose.lift + pose.sag * reach * reach;
    if (pose.ripple > 0) qz += pose.ripple * Math.sin(reach * 15 - pose.rippleClock * 24) * Math.exp(-reach * 1.3);
    // Whatever rides on the crepe sits on the side facing up once it has been tossed.
    qz += h;
    if (pose.fold > 0 && qy > 0) {
      const phi = Math.PI * pose.fold;
      const arc = FOLD_BEND * phi;
      const s = qy;
      if (s < arc) {
        qy = FOLD_BEND * Math.sin(s / FOLD_BEND);
        qz += FOLD_BEND * (1 - Math.cos(s / FOLD_BEND));
      } else {
        qy = FOLD_BEND * Math.sin(phi) + (s - arc) * Math.cos(phi);
        qz += FOLD_BEND * (1 - Math.cos(phi)) + (s - arc) * Math.sin(phi);
      }
    }
    if (pose.roll > 0) {
      const r = Math.hypot(qx, qy);
      const theta = Math.atan2(qx, -qy);
      const sinA = 1 + (CONE_SIN - 1) * pose.roll;
      const cosA = Math.sqrt(Math.max(1 - sinA * sinA, 0));
      const psi = theta / sinA;
      const fade = Math.min(1, r / 0.2);
      const rho = r * sinA + CONE_SPIRAL * psi * fade * fade * (3 - 2 * fade) * pose.roll;
      const rx = Math.sin(psi);
      const ry = -Math.cos(psi);
      const closing = Math.min(1, r / 0.35);
      const layer = qz * (1 + (closing * closing * (3 - 2 * closing) - 1) * pose.roll);
      target.set(rho * rx - layer * cosA * rx, rho * ry - layer * cosA * ry, r * cosA + layer * sinA);
    } else {
      target.set(qx, qy, qz);
    }
    return target;
  };
  place(flatX, flatY, height, out);
  if (outUp) {
    const above = new THREE.Vector3();
    place(flatX, flatY, height + 0.02, above);
    outUp.subVectors(above, out).normalize();
  }
  return out;
}

const CUBIC_GLSL = /* glsl */ `
vec4 sampleCubic(sampler2D map, vec2 uv, vec2 size) {
  vec2 st = uv * size - 0.5;
  vec2 cell = floor(st);
  vec2 f = st - cell;
  vec2 f2 = f * f;
  vec2 f3 = f2 * f;
  vec2 w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0;
  vec2 w1 = (4.0 - 6.0 * f2 + 3.0 * f3) / 6.0;
  vec2 w2 = (1.0 + 3.0 * f + 3.0 * f2 - 3.0 * f3) / 6.0;
  vec2 w3 = f3 / 6.0;
  vec2 g0 = w0 + w1;
  vec2 g1 = w2 + w3;
  vec2 h0 = (cell - 0.5 + w1 / g0 + 0.5) / size;
  vec2 h1 = (cell + 1.5 + w3 / g1 + 0.5) / size;
  return g0.y * (g0.x * texture2D(map, vec2(h0.x, h0.y)) + g1.x * texture2D(map, vec2(h1.x, h0.y)))
       + g1.y * (g0.x * texture2D(map, vec2(h0.x, h1.y)) + g1.x * texture2D(map, vec2(h1.x, h1.y)));
}
`;

const SHADE_GLSL = /* glsl */ `
uniform sampler2D tField;
uniform sampler2D tSauce;
uniform sampler2D tDetail;
uniform float uRoll;
varying vec2 vFlat;
varying vec2 vFieldUv;

float crepeRoughness;
vec3 crepeBump;

#define SRGB(r, g, b) pow(vec3(r, g, b), vec3(2.2))

/** Browning from pale to burnt, in the colours measured off photographs of real crepes. */
vec3 brownRamp(float t) {
  vec3 c = mix(SRGB(0.965, 0.905, 0.745), SRGB(0.945, 0.845, 0.590), smoothstep(0.0, 0.34, t));
  c = mix(c, SRGB(0.905, 0.745, 0.425), smoothstep(0.30, 0.62, t));
  c = mix(c, SRGB(0.790, 0.565, 0.270), smoothstep(0.58, 0.96, t));
  c = mix(c, SRGB(0.590, 0.365, 0.150), smoothstep(0.92, 1.34, t));
  c = mix(c, SRGB(0.320, 0.180, 0.080), smoothstep(1.3, 1.9, t));
  return mix(c, SRGB(0.105, 0.065, 0.040), smoothstep(1.85, 2.6, t));
}

/** The side that met the griddle first: butter yellow, browner in soft patches, stippled all over. */
vec3 firstSide(float cook, float patches, vec4 fine, float thin) {
  float tone = cook * (0.4 + 0.72 * patches);
  float stipple = fine.r * 0.75 + fine.a * 0.25;
  tone += stipple * (0.05 + 0.5 * smoothstep(0.38, 1.05, tone));
  tone += thin * 0.36 * cook;
  // The lacy rim catches first but only burns if the whole crepe has been forgotten.
  return brownRamp(min(tone, 0.82 + cook * 0.5));
}

/** The side that went down second: paler, with scattered freckles where a bubble met the iron. */
vec3 secondSide(float cook, float firstCook, float patches, vec4 fine, vec4 dots, float thin) {
  float freckle = smoothstep(0.5, 0.95, dots.g * 0.66 + fine.g * 0.22 + patches * 0.2) * smoothstep(0.15, 0.8, cook);
  float tone = cook * (0.34 + 0.34 * patches) + freckle * 0.24 + thin * 0.42 * cook;
  tone += fine.r * (0.02 + 0.3 * smoothstep(0.45, 1.0, tone));
  vec3 c = brownRamp(min(tone, 0.9));
  // Thin batter lets the first side's colour through.
  return mix(c, brownRamp(firstCook * 0.8), 0.1 + thin * 0.2);
}

void shadeCrepe(inout vec4 diffuseColor, bool firstSideFacing) {
  // A negative bias, because the stipple is the point and minifying it greys it out.
  vec4 fine = texture2D(tDetail, vFlat * 1.35, -0.9);
  vec4 dots = texture2D(tDetail, vFlat * 2.3 + 0.17);
  float patchesNear = texture2D(tDetail, vFlat * 0.61 + 0.43).g;
  vec4 broad = texture2D(tDetail, vFlat * 0.27 + 0.31);
  float patches = patchesNear * 0.52 + broad.g * 0.33 + fine.g * 0.15;
  vec2 wander = (vec2(fine.g, broad.g) - 0.5) * 0.0065;
  vec2 uv = vFieldUv + wander;
  vec2 size = vec2(${FIELD_SIZE}.0);
  vec4 field = sampleCubic(tField, uv, size);
  float h = field.r;
  float cookA = field.g;
  float cookB = field.b;

  float edgeWidth = max(fwidth(h) * 1.2, 0.012);
  float solid = smoothstep(0.14 - edgeWidth, 0.14 + edgeWidth, h);
  if (solid <= 0.002) discard;

  // The film thins out towards its edge over a wider band than the edge itself, and browns and goes lacy there.
  float reach = 5.0 / ${FIELD_SIZE}.0;
  float around = texture2D(tField, uv + vec2(reach, 0.0)).r + texture2D(tField, uv - vec2(reach, 0.0)).r
               + texture2D(tField, uv + vec2(0.0, reach)).r + texture2D(tField, uv - vec2(0.0, reach)).r;
  float rim = 1.0 - smoothstep(0.35, 1.0, around * 0.25);
  float thin = max(1.0 - smoothstep(0.16, 0.9, h), rim * 0.82);
  float wet = 1.0 - smoothstep(0.1, 0.42, cookA);
  float setting = smoothstep(0.1, 0.42, cookA);

  // Pinholes: bubbles that burst and left a hole, mostly where the film is thinnest.
  float pore = fine.b;
  float pores = smoothstep(0.55, 0.92, pore) * setting;
  // They close as it rolls: held up against a dark room, a pinhole reads as a speck of dirt.
  float holes = smoothstep(0.76, 0.9, pore) * smoothstep(0.32, 0.88, thin) * setting * (1.0 - smoothstep(0.0, 0.5, uRoll));

  vec3 color;
  float rough;
  if (firstSideFacing) {
    color = firstSide(cookA, patches, fine, thin);
    color *= 1.0 - pores * 0.2;
    rough = 0.72 - 0.12 * smoothstep(0.8, 1.5, cookA);
  } else {
    vec3 raw = SRGB(0.93, 0.84, 0.645);
    vec3 cooked = secondSide(cookB, cookA, patches, fine, dots, thin);
    // Before the toss the top is still batter setting: wet, then matte, with the browning below showing through.
    float showThrough = smoothstep(0.2, 1.3, cookA) * (0.2 + thin * 0.5);
    vec3 settled = mix(cooked, brownRamp(cookA * (0.45 + 0.85 * broad.g)), showThrough);
    color = mix(settled, raw, wet);
    color *= 1.0 - pores * 0.16;
    rough = mix(0.74, 0.17, wet * wet);
  }

  // Raw batter is thin enough at its edge to see the iron through.
  float body = mix(1.0, 1.0 - exp(-h * 3.2), wet);
  float alpha = solid * body * (1.0 - holes);

  // The bump map: the film's own relief, then the fine net, then pore rims.
  float texel = 1.0 / ${FIELD_SIZE}.0;
  float hx = texture2D(tField, uv + vec2(texel, 0.0)).r - texture2D(tField, uv - vec2(texel, 0.0)).r;
  float hy = texture2D(tField, uv + vec2(0.0, texel)).r - texture2D(tField, uv - vec2(0.0, texel)).r;
  // Divided by the depth, because a puddle's own slope is steep and batter still lies flat and shiny.
  vec2 slope = vec2(hx, hy) * mix(0.15, 0.07, setting) / (1.0 + h * 0.8);
  float fineStep = 1.0 / 512.0;
  vec2 fineUv = vFlat * 1.35;
  float fx = texture2D(tDetail, fineUv + vec2(fineStep, 0.0)).r - texture2D(tDetail, fineUv - vec2(fineStep, 0.0)).r;
  float fy = texture2D(tDetail, fineUv + vec2(0.0, fineStep)).r - texture2D(tDetail, fineUv - vec2(0.0, fineStep)).r;
  slope += vec2(fx, fy) * 0.09 * setting;
  float px = texture2D(tDetail, fineUv + vec2(fineStep, 0.0)).b - texture2D(tDetail, fineUv - vec2(fineStep, 0.0)).b;
  float py = texture2D(tDetail, fineUv + vec2(0.0, fineStep)).b - texture2D(tDetail, fineUv - vec2(0.0, fineStep)).b;
  slope -= vec2(px, py) * 0.16 * setting;

  // Sauce sits only on the side that was facing up when it was squeezed.
  if (firstSideFacing) {
    vec2 sauceSize = vec2(${SAUCE_SIZE}.0);
    vec3 sauce = sampleCubic(tSauce, vFieldUv, sauceSize).rgb;
    float total = sauce.r + sauce.g + sauce.b;
    if (total > 0.004) {
      float width = max(fwidth(total) * 1.1, 0.008);
      float cover = smoothstep(0.075 - width, 0.075 + width, total);
      // The crepe darkens right beside a bead, which is what lifts it off the surface.
      color *= 1.0 - smoothstep(0.004, 0.075, total) * (1.0 - cover) * 0.3;
      // Whichever is thickest at this point is on top.
      vec3 share = sauce * sauce * sauce;
      share /= max(share.r + share.g + share.b, 1e-6);
      float depth = 1.0 - exp(-total * 7.0);
      vec3 chocolate = mix(SRGB(0.40, 0.20, 0.09), SRGB(0.135, 0.060, 0.030), depth);
      vec3 milk = mix(SRGB(0.97, 0.90, 0.72), SRGB(0.985, 0.955, 0.86), depth);
      vec3 berry = mix(SRGB(0.80, 0.13, 0.13), SRGB(0.47, 0.025, 0.06), depth);
      vec3 sauceColor = chocolate * share.r + milk * share.g + berry * share.b;
      float opacity = cover * (0.9 + 0.1 * depth);
      color = mix(color, sauceColor, opacity);
      rough = mix(rough, 0.14 + 0.05 * share.g, cover);
      float sauceTexel = 1.0 / ${SAUCE_SIZE}.0;
      vec3 sx = texture2D(tSauce, vFieldUv + vec2(sauceTexel, 0.0)).rgb - texture2D(tSauce, vFieldUv - vec2(sauceTexel, 0.0)).rgb;
      vec3 sy = texture2D(tSauce, vFieldUv + vec2(0.0, sauceTexel)).rgb - texture2D(tSauce, vFieldUv - vec2(0.0, sauceTexel)).rgb;
      slope = mix(slope, vec2(sx.r + sx.g + sx.b, sy.r + sy.g + sy.b) * 3.1, cover);
      alpha = max(alpha, cover * solid);
    }
  }

  // The contact shade painted under whatever has landed on it.
  color *= 1.0 - field.a * 0.55;

  diffuseColor = vec4(color, alpha);
  crepeRoughness = rough;
  crepeBump = vec3(slope, 0.0);
}
`;

/**
 * Bakes the tiling detail once at load: fine net in R, drifting clouds in G,
 * pores in B, a coarser net in A. Baked on the GPU because it takes a few
 * milliseconds there and costs nothing to download.
 */
function bakeDetail(renderer: THREE.WebGLRenderer): THREE.WebGLRenderTarget {
  const target = new THREE.WebGLRenderTarget(1024, 1024, {
    type: THREE.UnsignedByteType,
    format: THREE.RGBAFormat,
    wrapS: THREE.RepeatWrapping,
    wrapT: THREE.RepeatWrapping,
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
    generateMipmaps: true,
    depthBuffer: false,
    colorSpace: THREE.NoColorSpace,
  });
  const material = new THREE.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }",
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      vec2 hash22(vec2 p) {
        vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
        q += dot(q, q.yzx + 33.33);
        return fract((q.xx + q.yz) * q.zy);
      }
      // Gradient noise rather than value noise: value noise lines its blobs up with the grid,
      // and on a crepe those straight edges read at once as a texture.
      float noise(vec2 uv, float period) {
        vec2 st = uv * period;
        vec2 i = floor(st);
        vec2 f = fract(st);
        vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
        vec2 ga = hash22(mod(i, period)) * 2.0 - 1.0;
        vec2 gb = hash22(mod(i + vec2(1.0, 0.0), period)) * 2.0 - 1.0;
        vec2 gc = hash22(mod(i + vec2(0.0, 1.0), period)) * 2.0 - 1.0;
        vec2 gd = hash22(mod(i + vec2(1.0, 1.0), period)) * 2.0 - 1.0;
        float a = dot(ga, f);
        float b = dot(gb, f - vec2(1.0, 0.0));
        float c = dot(gc, f - vec2(0.0, 1.0));
        float d = dot(gd, f - vec2(1.0, 1.0));
        return mix(mix(a, b, u.x), mix(c, d, u.x), u.y) * 0.9 + 0.5;
      }
      float fbm(vec2 uv, float period) {
        float sum = 0.0;
        float amp = 0.5;
        for (int i = 0; i < 5; i++) {
          sum += amp * noise(uv, period);
          period *= 2.0;
          amp *= 0.5;
        }
        return sum / 0.97;
      }
      // Returns the nearest and second nearest feature distances, and the nearest cell's random value.
      vec3 worley(vec2 uv, float period) {
        vec2 st = uv * period;
        vec2 i = floor(st);
        vec2 f = fract(st);
        float f1 = 9.0;
        float f2 = 9.0;
        float id = 0.0;
        for (int y = -1; y <= 1; y++) {
          for (int x = -1; x <= 1; x++) {
            vec2 g = vec2(float(x), float(y));
            vec2 h = hash22(mod(i + g, period));
            vec2 r = g + h - f;
            float d = dot(r, r);
            if (d < f1) { f2 = f1; f1 = d; id = h.x; }
            else if (d < f2) { f2 = d; }
          }
        }
        return vec3(sqrt(f1), sqrt(f2), id);
      }
      void main() {
        vec2 warp = vec2(fbm(vUv + 0.13, 6.0), fbm(vUv + 0.57, 6.0)) - 0.5;
        vec2 tear = vec2(fbm(vUv + 0.31, 22.0), fbm(vUv + 0.77, 22.0)) - 0.5;
        vec3 fineCells = worley(vUv + tear * 0.012, 58.0);
        float fineNet = 1.0 - smoothstep(0.0, 0.52, fineCells.y - fineCells.x);
        vec3 coarseCells = worley(vUv + tear * 0.03, 23.0);
        float coarseNet = 1.0 - smoothstep(0.0, 0.2, coarseCells.y - coarseCells.x);
        float clouds = smoothstep(0.22, 0.78, fbm(vUv + warp * 0.22 + tear * 0.03, 7.0));
        vec3 poreCells = worley(vUv, 74.0);
        float wanted = step(0.74, poreCells.z);
        float pore = wanted * (1.0 - smoothstep(0.0, 0.36 * (0.45 + poreCells.z * 0.55), poreCells.x));
        gl_FragColor = vec4(fineNet, clouds, pore, coarseNet);
      }
    `,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  const camera = new THREE.Camera();
  const previous = renderer.getRenderTarget();
  renderer.setRenderTarget(target);
  renderer.render(quad, camera);
  renderer.setRenderTarget(previous);
  material.dispose();
  quad.geometry.dispose();
  return target;
}

function fieldTexture(data: Float32Array, size: number): THREE.DataTexture {
  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.FloatType);
  texture.internalFormat = "RGBA16F";
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.generateMipmaps = false;
  texture.colorSpace = THREE.NoColorSpace;
  texture.needsUpdate = true;
  return texture;
}

export class CrepeSheet {
  readonly mesh: THREE.Mesh;
  readonly fieldMap: THREE.DataTexture;
  readonly sauceMap: THREE.DataTexture;
  readonly detail: THREE.WebGLRenderTarget;
  private readonly uniforms: Record<string, THREE.IUniform>;
  private readonly material: THREE.MeshStandardMaterial;
  private readonly shadowMaterial: THREE.MeshDepthMaterial;

  constructor(renderer: THREE.WebGLRenderer, fieldPixels: Float32Array, saucePixels: Float32Array) {
    this.detail = bakeDetail(renderer);
    this.fieldMap = fieldTexture(fieldPixels, FIELD_SIZE);
    this.sauceMap = fieldTexture(saucePixels, SAUCE_SIZE);

    this.uniforms = {
      tField: { value: this.fieldMap },
      tSauce: { value: this.sauceMap },
      tDetail: { value: this.detail.texture },
      uCenter: { value: new THREE.Vector2() },
      uAxis: { value: 0 },
      uToss: { value: 0 },
      uLift: { value: 0 },
      uSag: { value: 0 },
      uRipple: { value: 0 },
      uRippleClock: { value: 0 },
      uRimLift: { value: 0 },
      uRadius: { value: 0.86 },
      uFold: { value: 0 },
      uRoll: { value: 0 },
    };

    const extent = FIELD_EXTENT;
    const geometry = new THREE.PlaneGeometry(extent * 2, extent * 2, 180, 180);

    this.material = new THREE.MeshStandardMaterial({
      side: THREE.DoubleSide,
      transparent: true,
      roughness: 0.7,
      metalness: 0,
      // Two passes would flip gl_FrontFacing in the second, and the shader tells the two sides apart by it.
      forceSinglePass: true,
    });
    this.material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.uniforms);
      shader.vertexShader = shader.vertexShader
        .replace(
          "#include <common>",
          `#include <common>
          varying vec2 vFlat;
          varying vec2 vFieldUv;
          ${DEFORM_GLSL}`,
        )
        .replace(
          "#include <beginnormal_vertex>",
          `vec2 flatPoint = position.xy;
          vec3 deformed = crepeDeform(flatPoint);
          vec3 towardX = crepeDeform(flatPoint + vec2(0.006, 0.0)) - deformed;
          vec3 towardY = crepeDeform(flatPoint + vec2(0.0, 0.006)) - deformed;
          vec3 objectNormal = normalize(cross(towardX, towardY));`,
        )
        .replace(
          "#include <begin_vertex>",
          `vec3 transformed = deformed;
          vFlat = flatPoint;
          vFieldUv = (flatPoint + ${extent.toFixed(4)}) / ${(extent * 2).toFixed(4)};`,
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          `#include <common>
          ${CUBIC_GLSL}
          ${SHADE_GLSL}`,
        )
        .replace("#include <map_fragment>", "shadeCrepe(diffuseColor, !gl_FrontFacing);")
        .replace("#include <roughnessmap_fragment>", "float roughnessFactor = crepeRoughness;")
        .replace(
          "#include <normal_fragment_maps>",
          `{
            vec3 dp1 = dFdx(-vViewPosition);
            vec3 dp2 = dFdy(-vViewPosition);
            vec2 duv1 = dFdx(vFlat);
            vec2 duv2 = dFdy(vFlat);
            vec3 dp2perp = cross(dp2, normal);
            vec3 dp1perp = cross(normal, dp1);
            vec3 tangent = dp2perp * duv1.x + dp1perp * duv2.x;
            vec3 bitangent = dp2perp * duv1.y + dp1perp * duv2.y;
            float scale = inversesqrt(max(dot(tangent, tangent), dot(bitangent, bitangent)));
            normal = normalize(normal - faceDirection * (crepeBump.x * tangent + crepeBump.y * bitangent) * scale);
          }`,
        );
    };
    // The material compiles once: everything that changes goes through its uniforms.
    this.material.customProgramCacheKey = () => "laleng-crepe";

    this.shadowMaterial = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side: THREE.DoubleSide });
    this.shadowMaterial.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.uniforms);
      shader.vertexShader = shader.vertexShader
        .replace(
          "#include <common>",
          `#include <common>
          varying vec2 vFieldUv;
          ${DEFORM_GLSL}`,
        )
        .replace(
          "#include <begin_vertex>",
          `vec3 transformed = crepeDeform(position.xy);
          vFieldUv = (position.xy + ${extent.toFixed(4)}) / ${(extent * 2).toFixed(4)};`,
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          `#include <common>
          uniform sampler2D tField;
          varying vec2 vFieldUv;`,
        )
        .replace("#include <map_fragment>", "if (texture2D(tField, vFieldUv).r < 0.2) discard;");
    };

    this.mesh = new THREE.Mesh(geometry, this.material);
    this.mesh.customDepthMaterial = this.shadowMaterial;
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.mesh.renderOrder = 1;
  }

  /**
   * Sends only the rectangle of sauce that changed: the whole field is four
   * megabytes, and a line being drawn touches a few hundred bytes of it each frame.
   */
  uploadSauce(renderer: THREE.WebGLRenderer, rect: Rect) {
    const properties = renderer.properties.get(this.sauceMap) as { __webglTexture?: WebGLTexture };
    const handle = properties.__webglTexture;
    const gl = renderer.getContext() as WebGL2RenderingContext;
    if (!handle) {
      // Not on the GPU yet: the first render uploads all of it anyway.
      this.sauceMap.needsUpdate = true;
      return;
    }
    const width = rect.x1 - rect.x0 + 1;
    const height = rect.y1 - rect.y0 + 1;
    renderer.state.bindTexture(gl.TEXTURE_2D, handle);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, SAUCE_SIZE);
    gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, rect.x0);
    gl.pixelStorei(gl.UNPACK_SKIP_ROWS, rect.y0);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, rect.x0, rect.y0, width, height, gl.RGBA, gl.FLOAT, this.sauceMap.image.data as Float32Array);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
    gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
    gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
  }

  apply(pose: CrepePose) {
    const u = this.uniforms;
    (u.uCenter.value as THREE.Vector2).set(pose.centerX, pose.centerY);
    u.uAxis.value = pose.axis;
    u.uToss.value = pose.toss;
    u.uLift.value = pose.lift;
    u.uSag.value = pose.sag;
    u.uRipple.value = pose.ripple;
    u.uRippleClock.value = pose.rippleClock;
    u.uRimLift.value = pose.rimLift;
    u.uRadius.value = pose.radius;
    u.uFold.value = pose.fold;
    u.uRoll.value = pose.roll;
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.shadowMaterial.dispose();
    this.fieldMap.dispose();
    this.sauceMap.dispose();
    this.detail.dispose();
  }
}
