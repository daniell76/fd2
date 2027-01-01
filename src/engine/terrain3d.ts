import * as THREE from 'three';
import type { ChapterData } from '../types';

export type Ch1Biome = 'ocean' | 'sand' | 'grass' | 'mud' | 'cobble' | 'cliff';

export interface Ch1Terrain3DResult {
  group: THREE.Group;
  oceanMesh: THREE.Mesh;
  oceanMat: THREE.MeshStandardMaterial;
  oceanBaseY: Float32Array;
  grassMesh: THREE.InstancedMesh | null;
  isLandOutsidePlayable: (ex: number, ey: number) => boolean;
}

function hash2(x: number, y: number): number {
  const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

function smoothNoise(x: number, y: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const a = hash2(xi, yi);
  const b = hash2(xi + 1, yi);
  const c = hash2(xi, yi + 1);
  const d = hash2(xi + 1, yi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

function fbm(x: number, y: number): number {
  return (
    0.55 * smoothNoise(x, y) +
    0.30 * smoothNoise(x * 2.03 + 11.7, y * 2.03 + 5.3) +
    0.15 * smoothNoise(x * 4.11 + 23.1, y * 4.11 + 17.9)
  );
}

export function classifyCh1Tile(tid: number): Ch1Biome {
  if (tid === 49 || (tid >= 100 && tid <= 114)) return 'ocean';
  if (tid === 50 || (tid >= 64 && tid <= 79) || (tid >= 96 && tid <= 99)) return 'sand';
  if (tid === 53 || (tid >= 144 && tid <= 165)) return 'mud';
  if (tid >= 120 && tid <= 143) return 'cobble';
  if (tid >= 82 && tid <= 95) return 'cliff';
  return 'grass';
}

/**
 * Builds a true 3D sculpted coastal island terrain for Chapter 1 (`ch_00.json`):
 *  - Seamless +12-tile outer coastal skirt with organic Gaussian-blended biome transitions
 *    (ZERO hard square edges or disconnected tiles!)
 *  - Displaced 3D seabed + sloped sandy shoreline + raised west cliff ridge + rolling outer hills
 *  - High-res painterly PBR albedo + bump + roughness maps (no flat 2D pixel sprites on the ground!)
 *  - GPU-instanced 3D cobblestones, 3D swaying grass tufts, 3D cliff boulders & mud pebbles
 *  - Vertex-animated translucent 3D ocean surface
 */
export function buildChapter1Terrain3D(
  chapter: ChapterData,
  maxAnisotropy: number
): Ch1Terrain3DResult {
  const group = new THREE.Group();
  const W = chapter.width;
  const H = chapter.height;
  const PAD = 12;
  const extW = W + PAD * 2;
  const extH = H + PAD * 2;

  // 1. Build continuous biome weight grids (ocean/sand/grass/mud/cobble/cliff) over the extended 48x48 world
  //    Using smooth distance tapering outside [0..W-1, 0..H-1] so land edges taper organically into
  //    sandy beaches -> turquoise shallows -> deep ocean with ZERO jagged staircase blocks!
  const gridN = extW * extH;
  const wOcean = new Float32Array(gridN);
  const wSand = new Float32Array(gridN);
  const wGrass = new Float32Array(gridN);
  const wMud = new Float32Array(gridN);
  const wCobble = new Float32Array(gridN);
  const wCliff = new Float32Array(gridN);

  const idxOf = (gx: number, gy: number) => gy * extW + gx;

  for (let gy = 0; gy < extH; gy++) {
    for (let gx = 0; gx < extW; gx++) {
      const ex = gx - PAD;
      const ey = gy - PAD;
      const i = idxOf(gx, gy);

      if (ex >= 0 && ex < W && ey >= 0 && ey < H) {
        const b = classifyCh1Tile(chapter.cells[ey][ex][0]);
        if (b === 'ocean') wOcean[i] = 1;
        else if (b === 'sand') wSand[i] = 1;
        else if (b === 'mud') wMud[i] = 1;
        else if (b === 'cobble') wCobble[i] = 1;
        else if (b === 'cliff') {
          wCliff[i] = 1;
          wGrass[i] = 0.35;
        } else {
          wGrass[i] = 1;
        }
      } else {
        // Out-of-bounds extension: smoothly taper any land edge into coastal headland -> sand -> ocean!
        const cx = Math.max(0, Math.min(W - 1, ex));
        const cy = Math.max(0, Math.min(H - 1, ey));
        const dx = ex < 0 ? -ex : ex >= W ? ex - (W - 1) : 0;
        const dy = ey < 0 ? -ey : ey >= H ? ey - (H - 1) : 0;
        const dist = Math.hypot(dx, dy);
        const edgeBiome = classifyCh1Tile(chapter.cells[cy][cx][0]);
        const n = (fbm(ex * 0.22 + 3.1, ey * 0.22 + 7.4) - 0.5) * 2.2;

        if (edgeBiome === 'ocean') {
          wOcean[i] = 1;
        } else if (edgeBiome === 'sand') {
          if (dist + n < 1.3) wSand[i] = 1;
          else wOcean[i] = 1;
        } else {
          // Land edge (grass / mud / cliff): organically extend ~3.8 tiles as wooded headland,
          // then ~1.5 tiles of sandy beach, then seamlessly into deep ocean!
          const dEff = dist + n;
          if (dEff < 3.6) {
            wGrass[i] = 1;
            if (edgeBiome === 'cliff' && dEff < 1.8) wCliff[i] = 0.7;
          } else if (dEff < 5.2) {
            wSand[i] = 1;
          } else {
            wOcean[i] = 1;
          }
        }
      }
    }
  }

  // Smoothly box-blur biome weights (2 passes) so transitions between grass, sand, mud, cobble, and ocean are organic!
  const blurField = (src: Float32Array): Float32Array => {
    const tmp = new Float32Array(src.length);
    const out = new Float32Array(src.length);
    for (let y = 0; y < extH; y++) {
      for (let x = 0; x < extW; x++) {
        let sum = 0;
        let cnt = 0;
        for (let ox = -1; ox <= 1; ox++) {
          const nx = Math.max(0, Math.min(extW - 1, x + ox));
          const wt = ox === 0 ? 2 : 1;
          sum += src[idxOf(nx, y)] * wt;
          cnt += wt;
        }
        tmp[idxOf(x, y)] = sum / cnt;
      }
    }
    for (let y = 0; y < extH; y++) {
      for (let x = 0; x < extW; x++) {
        let sum = 0;
        let cnt = 0;
        for (let oy = -1; oy <= 1; oy++) {
          const ny = Math.max(0, Math.min(extH - 1, y + oy));
          const wt = oy === 0 ? 2 : 1;
          sum += tmp[idxOf(x, ny)] * wt;
          cnt += wt;
        }
        out[idxOf(x, y)] = sum / cnt;
      }
    }
    return out;
  };

  const bOcean = blurField(wOcean);
  const bSand = blurField(wSand);
  const bGrass = blurField(wGrass);
  const bMud = blurField(wMud);
  const bCobble = blurField(wCobble);
  const bCliff = blurField(wCliff);

  // Bilinear sampler for any world coordinate (wx, wz) in [-PAD .. W+PAD]
  const sampleField = (field: Float32Array, wx: number, wz: number): number => {
    const fx = Math.max(0, Math.min(extW - 1.001, wx + PAD - 0.5));
    const fz = Math.max(0, Math.min(extH - 1.001, wz + PAD - 0.5));
    const x0 = Math.floor(fx);
    const z0 = Math.floor(fz);
    const tx = fx - x0;
    const tz = fz - z0;
    const v00 = field[idxOf(x0, z0)];
    const v10 = field[idxOf(x0 + 1, z0)];
    const v01 = field[idxOf(x0, z0 + 1)];
    const v11 = field[idxOf(x0 + 1, z0 + 1)];
    return (v00 * (1 - tx) + v10 * tx) * (1 - tz) + (v01 * (1 - tx) + v11 * tx) * tz;
  };

  // 2. Bake High-Resolution Painterly PBR Albedo + Bump Maps (1024x1024)
  const TEX_SZ = 1024;
  const albedoCanvas = document.createElement('canvas');
  albedoCanvas.width = TEX_SZ;
  albedoCanvas.height = TEX_SZ;
  const aCtx = albedoCanvas.getContext('2d')!;
  const aImg = aCtx.createImageData(TEX_SZ, TEX_SZ);

  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = TEX_SZ;
  bumpCanvas.height = TEX_SZ;
  const bCtx = bumpCanvas.getContext('2d')!;
  const bImg = bCtx.createImageData(TEX_SZ, TEX_SZ);

  for (let py = 0; py < TEX_SZ; py++) {
    const wz = (py / TEX_SZ) * extH - PAD;
    for (let px = 0; px < TEX_SZ; px++) {
      const wx = (px / TEX_SZ) * extW - PAD;
      // Subtle organic domain warp so biome borders curve naturally instead of looking grid-aligned
      const warpX = (fbm(wx * 0.55 + 4.2, wz * 0.55 + 1.8) - 0.5) * 0.55;
      const warpZ = (fbm(wx * 0.55 + 19.3, wz * 0.55 + 11.1) - 0.5) * 0.55;
      const swx = wx + warpX;
      const swz = wz + warpZ;

      const fo = sampleField(bOcean, swx, swz);
      const fs = sampleField(bSand, swx, swz);
      const fg = sampleField(bGrass, swx, swz);
      const fm = sampleField(bMud, swx, swz);
      const fc = sampleField(bCobble, swx, swz);
      const fr = sampleField(bCliff, swx, swz);
      const sum = fo + fs + fg + fm + fc + fr + 1e-5;

      const nMacro = fbm(wx * 0.65, wz * 0.65);
      const nMicro = fbm(wx * 3.8 + 7.1, wz * 3.8 + 2.9);
      const nGrain = hash2(px, py);

      // Biome painterly colors
      // Ocean seabed (deep turquoise -> navy)
      const oR = 16 + nMacro * 18;
      const oG = 58 + nMacro * 42;
      const oB = 112 + nMacro * 44;

      // Golden warm beach sand with wet darkening near ocean
      const wet = Math.min(1, fo * 2.4);
      const sR = (214 + (nMicro - 0.5) * 26) * (1 - wet * 0.28);
      const sG = (190 + (nMicro - 0.5) * 24) * (1 - wet * 0.26);
      const sB = (142 + (nMicro - 0.5) * 20) * (1 - wet * 0.22);

      // Lush sunlit emerald/moss meadow grass
      const gR = 66 + nMacro * 34 + (nMicro - 0.5) * 22;
      const gG = 118 + nMacro * 44 + (nMicro - 0.5) * 28;
      const gB = 42 + nMacro * 16 + (nMicro - 0.5) * 14;

      // Rich damp earthen mudland / dirt road with warm ochre & dark loam patches
      const mR = 116 + nMacro * 32 + (nMicro - 0.5) * 34;
      const mG = 84 + nMacro * 22 + (nMicro - 0.5) * 24;
      const mB = 54 + nMacro * 14 + (nMicro - 0.5) * 18;

      // Cobblestone / pebble stone road bed (warm grey mortar + varied river stones)
      const cR = 114 + (nMicro - 0.5) * 42;
      const cG = 112 + (nMicro - 0.5) * 38;
      const cB = 104 + (nMicro - 0.5) * 34;

      // Craggy dark-brown/slate rocky cliff ridge & fissures
      const rR = 88 + (nMicro - 0.5) * 38;
      const rG = 78 + (nMicro - 0.5) * 32;
      const rB = 68 + (nMicro - 0.5) * 26;

      const R = (oR * fo + sR * fs + gR * fg + mR * fm + cR * fc + rR * fr) / sum;
      const G = (oG * fo + sG * fs + gG * fg + mG * fm + cG * fc + rG * fr) / sum;
      const B = (oB * fo + sB * fs + gB * fg + mB * fm + cB * fc + rB * fr) / sum;

      // Shoreline white surf foam line right where ocean meets sand/land
      const foamBand = Math.max(0, 1 - Math.abs(fo - 0.48) * 7.5) * (0.45 + nMicro * 0.55);

      const off = (py * TEX_SZ + px) * 4;
      aImg.data[off] = Math.min(255, Math.max(0, Math.round(R + foamBand * 115)));
      aImg.data[off + 1] = Math.min(255, Math.max(0, Math.round(G + foamBand * 125)));
      aImg.data[off + 2] = Math.min(255, Math.max(0, Math.round(B + foamBand * 135)));
      aImg.data[off + 3] = 255;

      // Bump height (cobble/mud/cliff have stronger relief, ocean is smooth)
      const hVal =
        (30 * fo +
          95 * fs +
          (128 + (nMicro - 0.5) * 60 + (nGrain - 0.5) * 22) * fg +
          (135 + (nMicro - 0.5) * 95 + (nGrain - 0.5) * 32) * fm +
          (150 + (nMicro - 0.5) * 110) * fc +
          (185 + (nMicro - 0.5) * 120) * fr) /
        sum;
      const hv = Math.min(255, Math.max(0, Math.round(hVal)));
      bImg.data[off] = hv;
      bImg.data[off + 1] = hv;
      bImg.data[off + 2] = hv;
      bImg.data[off + 3] = 255;
    }
  }
  aCtx.putImageData(aImg, 0, 0);
  bCtx.putImageData(bImg, 0, 0);

  const groundTex = new THREE.CanvasTexture(albedoCanvas);
  groundTex.colorSpace = THREE.SRGBColorSpace;
  groundTex.anisotropy = Math.min(8, maxAnisotropy);
  groundTex.minFilter = THREE.LinearMipmapLinearFilter;
  groundTex.magFilter = THREE.LinearFilter;

  const bumpTex = new THREE.CanvasTexture(bumpCanvas);
  bumpTex.minFilter = THREE.LinearMipmapLinearFilter;
  bumpTex.magFilter = THREE.LinearFilter;

  // 3. Displaced 3D Sculpted Island Mesh (96x96 segments)
  const segs = 96;
  const terrainGeo = new THREE.PlaneGeometry(extW, extH, segs, segs);
  terrainGeo.rotateX(-Math.PI / 2);
  const pos = terrainGeo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const wx = pos.getX(i) + W * 0.5;
    const wz = pos.getZ(i) + H * 0.5;
    const fo = sampleField(bOcean, wx, wz);
    const fs = sampleField(bSand, wx, wz);
    const fr = sampleField(bCliff, wx, wz);
    const inPlayable = wx >= 0 && wx <= W && wz >= 0 && wz <= H;

    let y = 0;
    if (fo > 0.08) {
      // Smoothly dip seabed below water level (-0.42m)
      y -= Math.min(1, fo * 1.25) * 0.44;
    } else if (fs > 0.3) {
      // Gentle beach slope near shoreline
      y -= fs * 0.03;
    }
    // Raised 3D rocky ridge on west cliff tiles (`^`)
    if (fr > 0.15) {
      y += fr * (0.28 + fbm(wx * 1.6, wz * 1.6) * 0.18);
    }
    // Gentle rolling outer headlands outside playable [0..24, 0..24]
    if (!inPlayable && fo < 0.25) {
      const landFactor = Math.max(0, 1 - fo * 3.5 - fs * 0.8);
      y += landFactor * (0.14 + fbm(wx * 0.32, wz * 0.32) * 0.32);
    }
    pos.setY(i, y);
  }
  terrainGeo.computeVertexNormals();

  const terrainMat = new THREE.MeshStandardMaterial({
    map: groundTex,
    bumpMap: bumpTex,
    bumpScale: 0.22,
    roughness: 0.88,
    metalness: 0.04,
  });
  const terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
  terrainMesh.position.set(W * 0.5, 0, H * 0.5);
  terrainMesh.receiveShadow = true;
  group.add(terrainMesh);

  // 4. Vertex-Animated Translucent 3D Tropical Ocean Water
  const oceanGeo = new THREE.PlaneGeometry(extW + 56, extH + 56, 48, 48);
  oceanGeo.rotateX(-Math.PI / 2);
  const oPos = oceanGeo.attributes.position;
  const oceanBaseY = new Float32Array(oPos.count);
  for (let i = 0; i < oPos.count; i++) {
    oceanBaseY[i] = oPos.getY(i);
  }
  const oceanMat = new THREE.MeshStandardMaterial({
    color: 0x0ea5e9,
    emissive: 0x0c4a6e,
    emissiveIntensity: 0.38,
    roughness: 0.14,
    metalness: 0.32,
    transparent: true,
    opacity: 0.74,
  });
  const oceanMesh = new THREE.Mesh(oceanGeo, oceanMat);
  oceanMesh.position.set(W * 0.5, -0.09, H * 0.5);
  oceanMesh.receiveShadow = true;
  group.add(oceanMesh);

  // 5. Real 3D Instanced Surface Geometry (Cobblestones, Mud Pebbles, Cliff Boulders, Grass Tufts!)
  const dummy = new THREE.Object3D();

  // 5a. 3D Cobblestone / Pebble Road Flagstones (`C` tiles)
  const cobbleMatrices: THREE.Matrix4[] = [];
  const cobbleColors: THREE.Color[] = [];
  const stonePalette = [0x9ca3af, 0x8b8e93, 0xa8a29e, 0x78716c, 0xb4afa7];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (classifyCh1Tile(chapter.cells[y][x][0]) !== 'cobble') continue;
      for (let k = 0; k < 6; k++) {
        const r1 = hash2(x * 17 + k, y * 23);
        const r2 = hash2(y * 19, x * 29 + k);
        const r3 = hash2(x + k * 7, y + k * 11);
        const sx = 0.16 + r3 * 0.13;
        const sz = 0.13 + r1 * 0.11;
        const sy = 0.035 + r2 * 0.025;
        dummy.position.set(x + 0.14 + r1 * 0.72, sy * 0.45, y + 0.14 + r2 * 0.72);
        dummy.rotation.set(0, r3 * Math.PI, 0);
        dummy.scale.set(sx, sy, sz);
        dummy.updateMatrix();
        cobbleMatrices.push(dummy.matrix.clone());
        cobbleColors.push(new THREE.Color(stonePalette[Math.floor(r3 * stonePalette.length)]));
      }
    }
  }
  if (cobbleMatrices.length > 0) {
    const cobbleGeo = new THREE.CylinderGeometry(0.85, 1.0, 1.0, 7);
    const cobbleMat = new THREE.MeshStandardMaterial({ roughness: 0.72, metalness: 0.08 });
    const cobbleInst = new THREE.InstancedMesh(cobbleGeo, cobbleMat, cobbleMatrices.length);
    cobbleInst.receiveShadow = true;
    cobbleInst.castShadow = true;
    for (let i = 0; i < cobbleMatrices.length; i++) {
      cobbleInst.setMatrixAt(i, cobbleMatrices[i]);
      cobbleInst.setColorAt(i, cobbleColors[i]);
    }
    cobbleInst.instanceMatrix.needsUpdate = true;
    if (cobbleInst.instanceColor) cobbleInst.instanceColor.needsUpdate = true;
    group.add(cobbleInst);
  }

  // 5b. 3D Rocky Cliff Ledges & Craggy Boulders on West Cliff/Crack Ridge (`^`) + Mud Pebbles (`M`)
  const rockMatrices: THREE.Matrix4[] = [];
  const rockColors: THREE.Color[] = [];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const b = classifyCh1Tile(chapter.cells[y][x][0]);
      if (b === 'cliff') {
        for (let k = 0; k < 3; k++) {
          const r1 = hash2(x * 13 + k, y * 31);
          const r2 = hash2(y * 17, x * 23 + k);
          const sc = 0.24 + r1 * 0.28;
          dummy.position.set(x + 0.2 + r1 * 0.6, 0.14 + sc * 0.35, y + 0.2 + r2 * 0.6);
          dummy.rotation.set(r1 * 0.6, r2 * Math.PI * 2, r1 * 0.4);
          dummy.scale.set(sc * 1.35, sc * 0.85, sc * 1.1);
          dummy.updateMatrix();
          rockMatrices.push(dummy.matrix.clone());
          rockColors.push(new THREE.Color(k === 0 ? 0x57534e : 0x6b635b));
        }
      } else if (b === 'mud') {
        // Small scattered 3D earth clods & stones along mudland tiles
        for (let k = 0; k < 2; k++) {
          const r1 = hash2(x * 11 + k, y * 29);
          const r2 = hash2(y * 37, x * 17 + k);
          if (r1 < 0.35) continue;
          const sc = 0.065 + r2 * 0.06;
          dummy.position.set(x + 0.15 + r1 * 0.7, sc * 0.35, y + 0.15 + r2 * 0.7);
          dummy.rotation.set(r1, r2 * 3, 0);
          dummy.scale.set(sc * 1.3, sc * 0.55, sc);
          dummy.updateMatrix();
          rockMatrices.push(dummy.matrix.clone());
          rockColors.push(new THREE.Color(r2 > 0.5 ? 0x7c5b3e : 0x6d523a));
        }
      }
    }
  }
  if (rockMatrices.length > 0) {
    const rockGeo = new THREE.DodecahedronGeometry(1.0, 0);
    const rockMat = new THREE.MeshStandardMaterial({ roughness: 0.92, metalness: 0.04 });
    const rockInst = new THREE.InstancedMesh(rockGeo, rockMat, rockMatrices.length);
    rockInst.castShadow = true;
    rockInst.receiveShadow = true;
    for (let i = 0; i < rockMatrices.length; i++) {
      rockInst.setMatrixAt(i, rockMatrices[i]);
      rockInst.setColorAt(i, rockColors[i]);
    }
    rockInst.instanceMatrix.needsUpdate = true;
    if (rockInst.instanceColor) rockInst.instanceColor.needsUpdate = true;
    group.add(rockInst);
  }

  // 5c. 3D Stylized Grass Tufts across Lush Meadow Tiles (`G`)
  const grassMatrices: THREE.Matrix4[] = [];
  const grassColors: THREE.Color[] = [];
  const grassPalette = [0x4d8a37, 0x5c9c41, 0x3f7a2e, 0x6ba847];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const [tid, , moveCode] = chapter.cells[y][x];
      if (classifyCh1Tile(tid) !== 'grass') continue;
      // Skip under village house / huts so grass doesn't poke through wooden floors
      if (x >= 9 && x <= 14 && y >= 8 && y <= 11) continue;
      if (x >= 10 && x <= 12 && y >= 4 && y <= 7) continue;
      if (x >= 15 && x <= 17 && y >= 7 && y <= 10) continue;
      const tufts = moveCode === 2 ? 2 : 4;
      for (let k = 0; k < tufts; k++) {
        const r1 = hash2(x * 23 + k * 5, y * 19);
        const r2 = hash2(y * 31, x * 13 + k * 7);
        const sc = 0.08 + r1 * 0.07;
        dummy.position.set(x + 0.12 + r1 * 0.76, sc * 0.65, y + 0.12 + r2 * 0.76);
        dummy.rotation.set(0, r2 * Math.PI * 2, (r1 - 0.5) * 0.25);
        dummy.scale.set(sc * 1.1, sc * 1.6, sc * 1.1);
        dummy.updateMatrix();
        grassMatrices.push(dummy.matrix.clone());
        grassColors.push(new THREE.Color(grassPalette[Math.floor(r2 * grassPalette.length)]));
      }
    }
  }
  let grassMesh: THREE.InstancedMesh | null = null;
  if (grassMatrices.length > 0) {
    // Natural 3-blade crossed grass cluster (slender tapered blades instead of a single cone!)
    const bladeVerts: number[] = [];
    const bladeNormals: number[] = [];
    for (let b = 0; b < 3; b++) {
      const ang = (b / 3) * Math.PI + 0.3;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const w = 0.24;
      const h = 0.95 + (b === 1 ? 0.25 : 0);
      const leanX = ca * 0.28;
      const leanZ = sa * 0.28;
      const ox = -sa * 0.14;
      const oz = ca * 0.14;
      // Front & back face of each slender grass blade
      bladeVerts.push(
        ox - ca * w, 0, oz - sa * w,
        ox + ca * w, 0, oz + sa * w,
        ox + leanX,  h, oz + leanZ
      );
      bladeNormals.push(0, 1, 0, 0, 1, 0, 0, 1, 0);
    }
    const tuftGeo = new THREE.BufferGeometry();
    tuftGeo.setAttribute('position', new THREE.Float32BufferAttribute(bladeVerts, 3));
    tuftGeo.setAttribute('normal', new THREE.Float32BufferAttribute(bladeNormals, 3));
    const tuftMat = new THREE.MeshStandardMaterial({
      roughness: 0.88,
      metalness: 0.0,
      side: THREE.DoubleSide,
    });
    grassMesh = new THREE.InstancedMesh(tuftGeo, tuftMat, grassMatrices.length);
    grassMesh.receiveShadow = true;
    for (let i = 0; i < grassMatrices.length; i++) {
      grassMesh.setMatrixAt(i, grassMatrices[i]);
      grassMesh.setColorAt(i, grassColors[i]);
    }
    grassMesh.instanceMatrix.needsUpdate = true;
    if (grassMesh.instanceColor) grassMesh.instanceColor.needsUpdate = true;
    group.add(grassMesh);
  }

  // 6. Subtle Glowing Tactical Perimeter Line marking the exact playable [0..24, 0..24] "glass wall" boundary
  const borderPts = [
    0, 0.04, 0, W, 0.04, 0,
    W, 0.04, 0, W, 0.04, H,
    W, 0.04, H, 0, 0.04, H,
    0, 0.04, H, 0, 0.04, 0,
  ];
  const borderGeo = new THREE.BufferGeometry();
  borderGeo.setAttribute('position', new THREE.Float32BufferAttribute(borderPts, 3));
  const borderMat = new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.36 });
  group.add(new THREE.LineSegments(borderGeo, borderMat));

  const isLandOutsidePlayable = (ex: number, ey: number): boolean => {
    if (ex >= 0 && ex < W && ey >= 0 && ey < H) return false;
    const fg = sampleField(bGrass, ex + 0.5, ey + 0.5);
    const fo = sampleField(bOcean, ex + 0.5, ey + 0.5);
    const fs = sampleField(bSand, ex + 0.5, ey + 0.5);
    return fg > 0.55 && fo < 0.12 && fs < 0.25;
  };

  return { group, oceanMesh, oceanMat, oceanBaseY, grassMesh, isLandOutsidePlayable };
}
