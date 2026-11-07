/** Steam off the griddle: soft sprites from a small pool, drifting up towards the camera and fading. */

import * as THREE from "three";

const POOL = 28;

interface Puff {
  sprite: THREE.Sprite;
  age: number;
  life: number;
  driftX: number;
  driftY: number;
  rise: number;
  size: number;
  strength: number;
}

function softDisc(): THREE.Texture {
  const size = 128;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext("2d");
  if (context) {
    const gradient = context.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    gradient.addColorStop(0, "rgba(255,255,255,0.75)");
    gradient.addColorStop(0.42, "rgba(255,255,255,0.3)");
    gradient.addColorStop(1, "rgba(255,255,255,0)");
    context.fillStyle = gradient;
    context.fillRect(0, 0, size, size);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export class Steam {
  readonly group = new THREE.Group();
  private readonly texture = softDisc();
  private readonly puffs: Puff[] = [];
  private cursor = 0;

  constructor(private readonly random: () => number) {
    for (let i = 0; i < POOL; i++) {
      const material = new THREE.SpriteMaterial({
        map: this.texture,
        transparent: true,
        depthWrite: false,
        depthTest: false,
        opacity: 0,
        toneMapped: false,
      });
      const sprite = new THREE.Sprite(material);
      sprite.visible = false;
      sprite.renderOrder = 4;
      this.group.add(sprite);
      this.puffs.push({ sprite, age: 1, life: 1, driftX: 0, driftY: 0, rise: 0, size: 0, strength: 0 });
    }
  }

  emit(x: number, y: number, z: number, size: number, strength: number) {
    const puff = this.puffs[this.cursor];
    this.cursor = (this.cursor + 1) % POOL;
    puff.age = 0;
    puff.life = 1.3 + this.random() * 1.1;
    puff.driftX = 0.05 + (this.random() - 0.5) * 0.12;
    puff.driftY = 0.09 + (this.random() - 0.5) * 0.12;
    puff.rise = 0.5 + this.random() * 0.5;
    puff.size = size * (0.8 + this.random() * 0.5);
    puff.strength = strength;
    puff.sprite.position.set(x, y, z);
    puff.sprite.visible = true;
    (puff.sprite.material as THREE.SpriteMaterial).rotation = this.random() * Math.PI * 2;
  }

  /** A ring of puffs, for when the crepe lands. */
  burst(x: number, y: number, radius: number) {
    for (let i = 0; i < 12; i++) {
      const angle = (i / 12) * Math.PI * 2 + this.random() * 0.4;
      this.emit(x + Math.cos(angle) * radius, y + Math.sin(angle) * radius, 0.05, 0.42, 0.42);
    }
  }

  get active(): boolean {
    return this.puffs.some((puff) => puff.sprite.visible);
  }

  update(dt: number) {
    for (const puff of this.puffs) {
      if (!puff.sprite.visible) continue;
      puff.age += dt;
      const t = puff.age / puff.life;
      if (t >= 1) {
        puff.sprite.visible = false;
        continue;
      }
      puff.sprite.position.x += puff.driftX * dt;
      puff.sprite.position.y += puff.driftY * dt;
      puff.sprite.position.z += puff.rise * dt;
      puff.sprite.scale.setScalar(puff.size * (0.65 + t * 1.1));
      const fade = Math.min(t / 0.18, 1) * (1 - t) * (1 - t);
      (puff.sprite.material as THREE.SpriteMaterial).opacity = fade * puff.strength;
    }
  }

  dispose() {
    this.texture.dispose();
    for (const puff of this.puffs) (puff.sprite.material as THREE.SpriteMaterial).dispose();
  }
}
