/**
 * The paper sleeve the finished cone is handed over in. It is a cone of the same
 * angle as the crepe's, printed on a canvas with the stall's own lettering, and it
 * slides up from below once the crepe is rolled.
 */

import * as THREE from "three";

const SHEET_WIDTH = 1024;
const SHEET_HEIGHT = 512;

function paintSheet(face: string): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = SHEET_WIDTH;
  canvas.height = SHEET_HEIGHT;
  const context = canvas.getContext("2d");
  if (context) {
    context.fillStyle = "#f4ecd8";
    context.fillRect(0, 0, SHEET_WIDTH, SHEET_HEIGHT);

    // The paper's own fibre, or it reads as plastic.
    for (let i = 0; i < 2600; i++) {
      context.fillStyle = `rgba(120,96,60,${0.018 + Math.random() * 0.03})`;
      context.fillRect(Math.random() * SHEET_WIDTH, Math.random() * SHEET_HEIGHT, 1 + Math.random() * 7, 1);
    }

    // A checked band at the rim, of the sort a market stall's wrapping has.
    const band = 34;
    for (let x = 0; x < SHEET_WIDTH; x += band) {
      for (let row = 0; row < 2; row++) {
        if ((Math.floor(x / band) + row) % 2 === 0) continue;
        context.fillStyle = "#b5241d";
        context.fillRect(x, 16 + row * band, band, band);
      }
    }
    context.fillStyle = "#b5241d";
    context.fillRect(0, 96, SHEET_WIDTH, 5);
    context.fillRect(0, 108, SHEET_WIDTH, 2);

    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillStyle = "#b5241d";
    context.font = `100px ${face}, serif`;
    context.fillText("ละเลง", SHEET_WIDTH * 0.25, 216);
    context.fillText("ละเลง", SHEET_WIDTH * 0.75, 216);
    context.fillStyle = "#6e2a1a";
    context.font = `34px ${face}, serif`;
    context.fillText("ร้อนอยู่นะ ถือดีๆ", SHEET_WIDTH * 0.25, 312);
    context.fillText("ร้อนอยู่นะ ถือดีๆ", SHEET_WIDTH * 0.75, 312);

    // A little scatter of crosses below, so the paper is not empty near the tip.
    context.fillStyle = "#b5241d";
    for (let y = 380; y < SHEET_HEIGHT; y += 44) {
      for (let x = (y / 44) % 2 === 0 ? 0 : 32; x < SHEET_WIDTH; x += 64) {
        context.fillRect(x + 8, y + 2, 12, 3);
        context.fillRect(x + 12.5, y - 2.5, 3, 12);
      }
    }
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  texture.wrapS = THREE.RepeatWrapping;
  return texture;
}

export class Sleeve {
  readonly group = new THREE.Group();
  private readonly mesh: THREE.Mesh;
  private readonly material: THREE.MeshStandardMaterial;
  private readonly texture: THREE.CanvasTexture;
  private readonly slope: number;
  private size = -1;

  constructor(coneSin: number, face: string) {
    this.slope = coneSin / Math.sqrt(1 - coneSin * coneSin);
    this.texture = paintSheet(face);
    this.material = new THREE.MeshStandardMaterial({
      map: this.texture,
      roughness: 0.82,
      side: THREE.DoubleSide,
    });
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), this.material);
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
    this.group.add(this.mesh);
    this.group.visible = false;
  }

  /** Fits the sleeve to a cone rolled from a crepe of this radius. */
  setSize(crepeRadius: number) {
    if (Math.abs(this.size - crepeRadius) < 0.001) return;
    this.size = crepeRadius;
    const height = crepeRadius * 0.92 * 0.66;
    const rows = 12;
    const columns = 48;
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];
    for (let r = 0; r <= rows; r++) {
      const h = (r / rows) * height;
      for (let c = 0; c <= columns; c++) {
        const a = (c / columns) * Math.PI * 2;
        // Sitting clear of the crepe's outermost turn.
        const radius = h * this.slope + 0.05;
        // A sheet cut on the slant: one side of its mouth rides higher than the other.
        const slant = (r / rows) * 0.12 * crepeRadius * Math.sin(a + 0.8);
        positions.push(Math.cos(a) * radius, Math.sin(a) * radius, h + slant);
        uvs.push(c / columns, 0.04 + (r / rows) * 0.92);
      }
    }
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < columns; c++) {
        const a = r * (columns + 1) + c;
        const b = a + 1;
        const d = a + columns + 1;
        const e = d + 1;
        indices.push(a, b, e, a, e, d);
      }
    }
    const geometry = this.mesh.geometry;
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
  }

  /** 0 hidden under the griddle's edge of things, 1 all the way up. */
  setRise(amount: number) {
    this.group.visible = amount > 0.001;
    this.mesh.position.z = -(1 - amount) * Math.max(this.size, 0.4);
  }

  reset() {
    this.group.visible = false;
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.texture.dispose();
  }
}
