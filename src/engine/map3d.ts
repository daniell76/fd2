import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import type { ChapterData, BattleUnit } from '../types';
import type { AssetManager } from './assets';
import { getTerrainInfo } from './tactical';

/**
 * Available 3D Mixamo-rigged character `.glb` assets in `public/assets/models3d/`.
 * Any unit whose `uid` is not listed here automatically renders as a crisp upright
 * 3D billboard standee using its existing FD2 sprite (Octopath / Triangle Strategy style).
 */
export const AVAILABLE_3D_MODELS: Record<number, string> = {
  0: './assets/models3d/unit_0.glb',   // 索爾 (Prince Thor)
  1: './assets/models3d/unit_1.glb',   // 哈諾 (Hano)
  3: './assets/models3d/unit_3.glb',   // 哈瓦特 (Hawart)
  4: './assets/models3d/unit_4.glb',   // 亞雷斯 (Ares)
  9: './assets/models3d/unit_9.glb',   // 悠妮 (Uni / Yuni)
  30: './assets/models3d/unit_30.glb', // 蓋亞 (Gaia)
  96: './assets/models3d/unit_96.glb', // 盜賊 (Bandit)
  97: './assets/models3d/unit_97.glb', // 盜賊頭目 (Bandit Leader)
};

/**
 * Per-unit real-world height scale multipliers (aligning character heights on the 3D map
 * to match their lore & battle animation proportions).
 * Base height `1.00` ≈ 1.48 tile units (~1.80m heroic knight).
 */
export const UNIT_HEIGHT_SCALE: Record<number, number> = {
  0: 1.0,   // 索爾 Thor (1.78m)
  1: 1.02,  // 哈諾 Hano
  3: 1.12,  // 哈瓦特 Hawart (broad powerhouse warrior)
  4: 1.04,  // 亞雷斯 Ares (tall halberd knight)
  9: 0.88,  // 悠妮 Uni / Yuni (petite heroine)
  30: 1.48, // 蓋亞 Gaia (towering ancient guardian mech!)
  96: 0.98, // 盜賊 Bandit
  97: 1.10, // 盜賊頭目 Bandit Leader
};

interface CachedModel {
  scene: THREE.Object3D;
  animations: THREE.AnimationClip[];
  baseHeight: number;
}

interface Unit3DNode {
  runtimeId: string;
  uid: number;
  is3D: boolean;
  root: THREE.Group;
  modelRoot: THREE.Object3D;
  mixer?: THREE.AnimationMixer;
  actions?: {
    idle?: THREE.AnimationAction;
    walk?: THREE.AnimationAction;
    run?: THREE.AnimationAction;
  };
  activeClip?: 'idle' | 'walk' | 'run';
  ringMesh: THREE.Mesh;
  billboardSprite?: THREE.Sprite;
  billboardCanvas?: HTMLCanvasElement;
  billboardTex?: THREE.CanvasTexture;
  lastBillboardKey?: string;
  currentYaw: number;
  lastX: number;
  lastY: number;
  actedApplied: boolean;
  fallenApplied?: boolean;
  fallProgress?: number;
  fadeTimer?: number;
  isEnemy?: boolean;
  spiritOrb?: THREE.Group;
}

export interface Map3DSyncState {
  chapter: ChapterData;
  tilesetImg: HTMLImageElement;
  assets: AssetManager;
  units: BattleUnit[];
  openedChests?: Set<string>;
  selectedUnit: BattleUnit | null;
  hoverTile: [number, number];
  reachableTiles: Array<{ x: number; y: number }>;
  targetTiles: Set<string>;
  isFriendlyTarget: boolean;
  zoom: number;
  nowMs: number;
}

type PropKey =
  | 'pine_tree'
  | 'chest_closed'
  | 'chest_open'
  | 'blue_house'
  | 'thatched_hut'
  | 'hay_stack'
  | 'cliff_ledge'
  | 'tile_cliff_rock'
  | 'tile_cobble_cluster'
  | 'tile_grass_tuft'
  | 'tile_tree_stump'
  | 'tile_mud_stones';

const PROP_URLS: Record<PropKey, string> = {
  pine_tree: './assets/props3d/pine_tree.glb',
  chest_closed: './assets/props3d/chest_closed.glb',
  chest_open: './assets/props3d/chest_open.glb',
  blue_house: './assets/props3d/blue_house.glb',
  thatched_hut: './assets/props3d/thatched_hut.glb',
  hay_stack: './assets/props3d/hay_stack.glb',
  cliff_ledge: './assets/props3d/cliff_ledge.glb',
  tile_cliff_rock: './assets/props3d/tile_cliff_rock.glb',
  tile_cobble_cluster: './assets/props3d/tile_cobble_cluster.glb',
  tile_grass_tuft: './assets/props3d/tile_grass_tuft.glb',
  tile_tree_stump: './assets/props3d/tile_tree_stump.glb',
  tile_mud_stones: './assets/props3d/tile_mud_stones.glb',
};

interface Chest3DEntry {
  key: string;
  x: number;
  y: number;
  closedMesh?: THREE.Object3D;
  openMesh?: THREE.Object3D;
  isOpened: boolean;
}

interface SwayTreeEntry {
  obj: THREE.Object3D;
  phase: number;
}

interface ExplosionParticle {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  rotSpeed: THREE.Vector3;
  baseScale: number;
  isSmoke: boolean;
}

interface Explosion3D {
  group: THREE.Group;
  coreMesh: THREE.Mesh;
  ringMesh: THREE.Mesh;
  particles: ExplosionParticle[];
  age: number;
  duration: number;
}

export class TacticalMap3D {
  private canvas: HTMLCanvasElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private raycaster = new THREE.Raycaster();
  private groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

  private gltfLoader: GLTFLoader;
  private modelCache = new Map<number, CachedModel>();
  private loadingUids = new Set<number>();
  private loadingPromises = new Map<number, Promise<void>>();
  private failedUids = new Set<number>();

  private mapGroup = new THREE.Group();
  private propsGroup = new THREE.Group();
  private overlayGroup = new THREE.Group();
  private unitsGroup = new THREE.Group();
  private vfxGroup = new THREE.Group();
  private explosions: Explosion3D[] = [];
  private propCache = new Map<PropKey, THREE.Group>();
  private propPromises = new Map<PropKey, Promise<void>>();
  private swayTrees: SwayTreeEntry[] = [];
  private chest3DNodes: Chest3DEntry[] = [];
  private oceanMesh: THREE.Mesh | null = null;
  private oceanMat: THREE.MeshStandardMaterial | null = null;
  private propsBuiltForChapter = -1;

  private unitNodes = new Map<string, Unit3DNode>();
  private loadedChapterId: number | null = null;
  private mapW = 24;
  private mapH = 24;

  // Camera orbit / pan state (45° isometric angle + 48° downward tilt!)
  private targetPos = new THREE.Vector3(12, 0, 12);
  private yawDeg = 45;
  private targetYawDeg = 45;
  private pitchDeg = 48;
  private distance = 15;
  private lastFrameMs = performance.now();

  // Reusable highlight geometries/materials
  private tileGeo = new THREE.PlaneGeometry(0.92, 0.92);
  private moveMat = new THREE.MeshBasicMaterial({
    color: 0x389cf4,
    transparent: true,
    opacity: 0.36,
    depthWrite: false,
  });
  private attackMat = new THREE.MeshBasicMaterial({
    color: 0xef4444,
    transparent: true,
    opacity: 0.34,
    depthWrite: false,
  });
  private friendlyMat = new THREE.MeshBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.34,
    depthWrite: false,
  });
  private hoverCursor: THREE.LineSegments;
  private selectCursor: THREE.LineSegments;

  // Reusable overlay mesh pool
  private highlightPool: THREE.Mesh[] = [];
  private activeHighlights = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0b1222);
    this.scene.fog = new THREE.FogExp2(0x0b1222, 0.014);

    this.camera = new THREE.PerspectiveCamera(36, 16 / 9, 0.5, 160);

    // Rich JRPG 3-Point Daylight + Hemisphere Lighting
    const hemi = new THREE.HemisphereLight(0xdbeafe, 0x1e293b, 1.15);
    this.scene.add(hemi);

    const sun = new THREE.DirectionalLight(0xfff4e0, 1.85);
    sun.position.set(18, 28, 16);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.near = 2;
    sun.shadow.camera.far = 80;
    const d = 22;
    sun.shadow.camera.left = -d;
    sun.shadow.camera.right = d;
    sun.shadow.camera.top = d;
    sun.shadow.camera.bottom = -d;
    sun.shadow.bias = -0.0005;
    this.scene.add(sun);

    const rim = new THREE.DirectionalLight(0x93c5fd, 0.65);
    rim.position.set(-16, 14, -18);
    this.scene.add(rim);

    this.scene.add(this.mapGroup);
    this.scene.add(this.propsGroup);
    this.scene.add(this.overlayGroup);
    this.scene.add(this.unitsGroup);
    this.scene.add(this.vfxGroup);

    // Hover & Selected Tile Cursors
    const boxEdges = new THREE.EdgesGeometry(new THREE.BoxGeometry(0.96, 0.08, 0.96));
    this.hoverCursor = new THREE.LineSegments(
      boxEdges,
      new THREE.LineBasicMaterial({ color: 0xfacc15, transparent: true, opacity: 0.9 })
    );
    this.hoverCursor.position.y = 0.05;
    this.scene.add(this.hoverCursor);

    this.selectCursor = new THREE.LineSegments(
      boxEdges,
      new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.95 })
    );
    this.selectCursor.position.y = 0.06;
    this.selectCursor.visible = false;
    this.scene.add(this.selectCursor);

    // GLTF + Local Offline Draco Loader
    const draco = new DRACOLoader();
    draco.setDecoderPath('./assets/draco/');
    this.gltfLoader = new GLTFLoader();
    this.gltfLoader.setDRACOLoader(draco);
  }

  public resize(width: number, height: number): void {
    if (width <= 0 || height <= 0) return;
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  public rotateBy(deltaDeg: number): void {
    this.targetYawDeg += deltaDeg;
  }

  public resetCameraAngle(): void {
    this.targetYawDeg = 45;
    this.pitchDeg = 48;
  }

  public centerOnTile(tx: number, ty: number): void {
    this.targetPos.set(tx + 0.5, 0, ty + 0.5);
    this.clampTarget();
  }

  /** Pan the 3D ground target in screen-space pixel deltas (matches mouse/touch drag!) */
  public panByScreenDelta(dxPx: number, dyPx: number): void {
    const yawRad = THREE.MathUtils.degToRad(this.yawDeg);
    const scale = (this.distance * 0.0018);
    // Screen right vector on ground plane
    const rightX = Math.cos(yawRad);
    const rightZ = -Math.sin(yawRad);
    // Screen down vector on ground plane
    const fwdX = -Math.sin(yawRad);
    const fwdZ = -Math.cos(yawRad);

    this.targetPos.x -= (dxPx * rightX - dyPx * fwdX) * scale;
    this.targetPos.z -= (dxPx * rightZ - dyPx * fwdZ) * scale;
    this.clampTarget();
  }

  private clampTarget(): void {
    this.targetPos.x = Math.max(0.5, Math.min(this.mapW - 0.5, this.targetPos.x));
    this.targetPos.z = Math.max(0.5, Math.min(this.mapH - 0.5, this.targetPos.z));
  }

  /** Raycast a browser pointer `(clientX, clientY)` onto the 3D ground plane -> `(tx, ty)`. */
  public screenToTile(clientX: number, clientY: number): [number, number] | null {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.camera);
    const hit = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(this.groundPlane, hit)) return null;
    const tx = Math.max(0, Math.min(this.mapW - 1, Math.floor(hit.x)));
    const ty = Math.max(0, Math.min(this.mapH - 1, Math.floor(hit.z)));
    return [tx, ty];
  }

  /** Project a 3D map tile `(tx, ty)` back to 2D canvas pixels `(px, py)` for HUD / Cross Menu anchoring. */
  public tileToScreen(tx: number, ty: number, yLift = 0.6): [number, number] {
    const v = new THREE.Vector3(tx + 0.5, yLift, ty + 0.5);
    v.project(this.camera);
    const px = ((v.x + 1) * 0.5) * this.canvas.clientWidth;
    const py = ((-v.y + 1) * 0.5) * this.canvas.clientHeight;
    return [px, py];
  }

  private loadProp(key: PropKey): Promise<void> {
    if (this.propCache.has(key)) return Promise.resolve();
    const existing = this.propPromises.get(key);
    if (existing) return existing;
    const p = new Promise<void>((resolve) => {
      this.gltfLoader.load(
        PROP_URLS[key],
        (gltf) => {
          const root = gltf.scene;
          root.traverse((obj) => {
            if ((obj as THREE.Mesh).isMesh) {
              obj.castShadow = true;
              obj.receiveShadow = true;
            }
          });
          this.propCache.set(key, root);
          this.propPromises.delete(key);
          resolve();
        },
        undefined,
        () => {
          this.propPromises.delete(key);
          resolve();
        }
      );
    });
    this.propPromises.set(key, p);
    return p;
  }

  /** Preload Chapter 1 3D environmental props (trees, chests, houses, huts, log stacks, terrain details). */
  public async preloadProps(chapterId: number): Promise<void> {
    const keys: PropKey[] =
      chapterId === 0
        ? [
            'pine_tree',
            'chest_closed',
            'chest_open',
            'blue_house',
            'thatched_hut',
            'hay_stack',
            'cliff_ledge',
            'tile_cliff_rock',
            'tile_cobble_cluster',
            'tile_grass_tuft',
            'tile_tree_stump',
            'tile_mud_stones',
          ]
        : ['pine_tree', 'chest_closed', 'chest_open'];
    await Promise.all(keys.map((k) => this.loadProp(k)));
  }

  private clonePropFitted(key: PropKey, targetW: number, targetH: number, targetD: number): THREE.Object3D | null {
    const base = this.propCache.get(key);
    if (!base) return null;
    const c = base.clone(true);
    const box = new THREE.Box3().setFromObject(c);
    const sz = new THREE.Vector3();
    box.getSize(sz);
    const sx = targetW / Math.max(0.05, sz.x);
    const sy = targetH / Math.max(0.05, sz.y);
    const szScale = targetD / Math.max(0.05, sz.z);
    c.scale.set(sx, sy, szScale);
    const b2 = new THREE.Box3().setFromObject(c);
    const center = new THREE.Vector3();
    b2.getCenter(center);
    c.position.set(-center.x, -b2.min.y, -center.z);
    const wrapper = new THREE.Group();
    wrapper.add(c);
    return wrapper;
  }

  private buildChapterProps(chapter: ChapterData): void {
    if (this.propsBuiltForChapter === chapter.id) return;
    if (chapter.id === 0 && !this.propCache.has('pine_tree')) {
      void this.preloadProps(0);
      return;
    }
    this.propsBuiltForChapter = chapter.id;
    while (this.propsGroup.children.length > 0) {
      this.propsGroup.remove(this.propsGroup.children[0]);
    }
    this.swayTrees = [];
    this.chest3DNodes = [];

    const hash2 = (x: number, y: number) => {
      const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
      return n - Math.floor(n);
    };

    // 1. 3D Pine Trees on forest tiles (Ch 1: moveCode===2, tids 40..48)
    if (chapter.id === 0 && this.propCache.has('pine_tree')) {
      for (let y = 0; y < chapter.height; y++) {
        for (let x = 0; x < chapter.width; x++) {
          const [tid, , moveCode] = chapter.cells[y][x];
          if (moveCode === 2 && tid >= 40 && tid <= 48) {
            const r = hash2(x, y);
            const w = 0.88 + r * 0.24;
            const h = 1.45 + r * 0.50;
            const tree = this.clonePropFitted('pine_tree', w, h, w);
            if (tree) {
              tree.position.set(x + 0.5 + (r - 0.5) * 0.14, 0.0, y + 0.5 + (hash2(y, x) - 0.5) * 0.14);
              tree.rotation.y = r * Math.PI * 2;
              this.propsGroup.add(tree);
              this.swayTrees.push({ obj: tree, phase: x * 0.7 + y * 0.55 });
            }
          }
        }
      }
    }

    // 2. 3D Treasure Chests (Closed -> Open when looted!)
    for (let y = 0; y < chapter.height; y++) {
      for (let x = 0; x < chapter.width; x++) {
        const tinfo = getTerrainInfo(chapter, x, y);
        const flags = chapter.cells[y][x][4] ?? 0;
        if (tinfo.isChestTile && (flags & 0x40) === 0) {
          const closedM = this.clonePropFitted('chest_closed', 0.74, 0.56, 0.58);
          const openM = this.clonePropFitted('chest_open', 0.74, 0.68, 0.62);
          if (closedM) {
            closedM.position.set(x + 0.5, 0.01, y + 0.5);
            closedM.rotation.y = -Math.PI * 0.15;
            this.propsGroup.add(closedM);
          }
          if (openM) {
            openM.position.set(x + 0.5, 0.01, y + 0.5);
            openM.rotation.y = -Math.PI * 0.15;
            openM.visible = false;
            this.propsGroup.add(openM);
          }
          this.chest3DNodes.push({
            key: `${x},${y}`,
            x,
            y,
            closedMesh: closedM ?? undefined,
            openMesh: openM ?? undefined,
            isOpened: false,
          });
        }
      }
    }

    // 3. Chapter 1 Village Architecture (Blue-Roof House, 2 Thatched Huts, 2 Log/Barrel Stacks)
    if (chapter.id === 0) {
      const house = this.clonePropFitted('blue_house', 5.2, 3.6, 3.4);
      if (house) {
        house.position.set(12.0, 0.0, 10.0);
        house.rotation.y = Math.PI * 0.5;
        this.propsGroup.add(house);
      }
      const hut1 = this.clonePropFitted('thatched_hut', 2.7, 2.5, 2.7);
      if (hut1) {
        hut1.position.set(11.5, 0.0, 6.1);
        hut1.rotation.y = Math.PI * 0.5;
        this.propsGroup.add(hut1);
      }
      const hut2 = this.clonePropFitted('thatched_hut', 2.7, 2.5, 2.7);
      if (hut2) {
        hut2.position.set(16.5, 0.0, 9.1);
        hut2.rotation.y = Math.PI * 0.5;
        this.propsGroup.add(hut2);
      }
      const hay1 = this.clonePropFitted('hay_stack', 1.65, 1.35, 2.5);
      if (hay1) {
        hay1.position.set(8.5, 0.0, 7.0);
        hay1.rotation.y = Math.PI * 0.5;
        this.propsGroup.add(hay1);
      }
      const hay2 = this.clonePropFitted('hay_stack', 1.65, 1.35, 2.5);
      if (hay2) {
        hay2.position.set(13.5, 0.0, 13.0);
        hay2.rotation.y = Math.PI * 0.5;
        this.propsGroup.add(hay2);
      }
      // West-edge `(0, 14..15)` half-shown pile removed; continue the grass-topped 3D cliff ledge cleanly!
      if (this.propCache.has('cliff_ledge')) {
        const ledgeW = this.clonePropFitted('cliff_ledge', 2.05, 0.86, 1.15);
        if (ledgeW) {
          ledgeW.position.set(0.35, 0.0, 15.0);
          ledgeW.rotation.y = -Math.PI * 0.5;
          this.propsGroup.add(ledgeW);
        }
      }

      // 4. TRELLIS.2 3D Terrain Surface Props (Cliff Boulders, Tree Stumps, Cobblestones, Grass Tufts, Mud Stones)
      for (let y = 0; y < chapter.height; y++) {
        for (let x = 0; x < chapter.width; x++) {
          const [tid, , moveCode] = chapter.cells[y][x];
          const r = hash2(x * 7 + 3, y * 11 + 5);
          const r2 = hash2(y * 13 + 2, x * 5 + 9);

          // 4a. Grass-topped 3D earthen cliff embankments along the west ridge (tids 82..95)
          if (tid >= 82 && tid <= 95 && this.propCache.has('cliff_ledge')) {
            // Orient embankment face outward along the ridge contour (East/South facing for the west plateau)
            const isVertical = tid === 84 || tid === 87 || tid === 88 || tid === 91;
            const isCorner = tid === 83 || tid === 85 || tid === 89 || tid === 95;
            const w = 1.25 + r * 0.20;
            const h = 0.68 + r2 * 0.20;
            const d = 0.92 + r * 0.14;
            const ledge = this.clonePropFitted('cliff_ledge', w, h, d);
            if (ledge) {
              ledge.position.set(x + 0.5, 0.0, y + 0.5);
              ledge.rotation.y = isVertical
                ? Math.PI * 0.5
                : isCorner
                  ? Math.PI * 0.25
                  : 0;
              this.propsGroup.add(ledge);
            }
          }
          // 4b. Weathered 3D cut tree stumps (tids 215..217)
          else if ((tid === 215 || tid === 216 || tid === 217) && this.propCache.has('tile_tree_stump')) {
            const st = this.clonePropFitted('tile_tree_stump', 0.62, 0.44, 0.62);
            if (st) {
              st.position.set(x + 0.5, 0.0, y + 0.5);
              st.rotation.y = r * Math.PI * 2;
              this.propsGroup.add(st);
            }
          }
          // 4c. Low-profile 3D cobblestone flagstone clusters along the stone road (tids 120..143)
          else if (tid >= 120 && tid <= 143 && r > 0.42 && this.propCache.has('tile_cobble_cluster')) {
            const w = 0.72 + r2 * 0.24;
            const cob = this.clonePropFitted('tile_cobble_cluster', w, 0.075, w);
            if (cob) {
              cob.position.set(x + 0.5 + (r - 0.5) * 0.15, 0.0, y + 0.5 + (r2 - 0.5) * 0.15);
              cob.rotation.y = r2 * Math.PI * 2;
              this.propsGroup.add(cob);
            }
          }
          // 4d. Subtle sparse 3D earthen pebble accents along mud/dirt road (tid 53, 144..165)
          else if ((tid === 53 || (tid >= 144 && tid <= 165)) && r > 0.86 && this.propCache.has('tile_mud_stones')) {
            const w = 0.38 + r2 * 0.16;
            const mud = this.clonePropFitted('tile_mud_stones', w, 0.045, w);
            if (mud) {
              mud.position.set(x + 0.5 + (r - 0.5) * 0.28, 0.0, y + 0.5 + (r2 - 0.5) * 0.28);
              mud.rotation.y = r * Math.PI * 2;
              this.propsGroup.add(mud);
            }
          }
          // 4e. Lush 3D wildflower & fern grass tufts on open meadows (tid 52, not under buildings/chests)
          else if (tid === 52 && moveCode === 0 && r > 0.64 && this.propCache.has('tile_grass_tuft')) {
            const inBuilding =
              (x >= 9 && x <= 14 && y >= 8 && y <= 11) ||
              (x >= 10 && x <= 12 && y >= 4 && y <= 7) ||
              (x >= 15 && x <= 17 && y >= 7 && y <= 10) ||
              (x >= 7 && x <= 9 && y >= 6 && y <= 7) ||
              (x >= 12 && x <= 14 && y >= 12 && y <= 13);
            if (!inBuilding) {
              const w = 0.44 + r2 * 0.20;
              const h = 0.26 + r * 0.14;
              const tuft = this.clonePropFitted('tile_grass_tuft', w, h, w);
              if (tuft) {
                tuft.position.set(x + 0.5 + (r - 0.5) * 0.36, 0.0, y + 0.5 + (r2 - 0.5) * 0.36);
                tuft.rotation.y = r2 * Math.PI * 2;
                this.propsGroup.add(tuft);
                this.swayTrees.push({ obj: tuft, phase: x * 1.1 + y * 0.9 });
              }
            }
          }
        }
      }

      // 5. Decorative TRELLIS.2 pine trees, grass-topped cliff embankments & tufts along the outer island grass rim
      // (pure eye candy outside the playable [0..23, 0..23] boundary so the island ends naturally!)
      const outerProps: Array<{ x: number; y: number; kind: 'pine' | 'rock' | 'ledge' | 'tuft'; rot?: number }> = [
        // West outer grass-topped cliff ridge closing the playable (0, 9..18) plateau seamlessly along x=-0.45!
        { x: -0.45, y: 10.0, kind: 'ledge', rot: -Math.PI * 0.5 },
        { x: -0.45, y: 12.0, kind: 'ledge', rot: -Math.PI * 0.5 },
        { x: -0.45, y: 14.0, kind: 'ledge', rot: -Math.PI * 0.5 },
        { x: -0.45, y: 16.0, kind: 'ledge', rot: -Math.PI * 0.5 },
        { x: -0.45, y: 17.8, kind: 'ledge', rot: -Math.PI * 0.25 },
        // North outer wooded tip (x=9..15, y=-0.6)
        { x: 10.0, y: -0.6, kind: 'pine' }, { x: 11.8, y: -0.7, kind: 'pine' },
        { x: 13.6, y: -0.6, kind: 'pine' }, { x: 14.9, y: -0.5, kind: 'tuft' },
        // East outer coastal rim (x=24.4..24.7, y=6..17 — clear of right mudland taper y=9..15!)
        { x: 24.5, y: 6.8,  kind: 'pine' }, { x: 24.6, y: 8.2,  kind: 'tuft' },
        { x: 24.5, y: 16.4, kind: 'pine' }, { x: 24.5, y: 17.3, kind: 'tuft' },
        // South outer grassy tip (x=7..15, y=24.4..24.8)
        { x: 8.4,  y: 24.5, kind: 'pine' }, { x: 10.6, y: 24.6, kind: 'tuft' },
        { x: 12.8, y: 24.5, kind: 'rock' }, { x: 14.4, y: 24.5, kind: 'pine' },
      ];
      for (const op of outerProps) {
        const r = hash2(op.x * 9, op.y * 13);
        if (op.kind === 'pine' && this.propCache.has('pine_tree')) {
          const w = 0.92 + r * 0.25;
          const h = 1.45 + r * 0.50;
          const t = this.clonePropFitted('pine_tree', w, h, w);
          if (t) {
            t.position.set(op.x, 0.0, op.y);
            t.rotation.y = r * Math.PI * 2;
            this.propsGroup.add(t);
            this.swayTrees.push({ obj: t, phase: op.x + op.y });
          }
        } else if (op.kind === 'ledge' && this.propCache.has('cliff_ledge')) {
          const lg = this.clonePropFitted('cliff_ledge', 2.15, 0.84, 1.12);
          if (lg) {
            lg.position.set(op.x, 0.0, op.y);
            lg.rotation.y = op.rot ?? -Math.PI * 0.5;
            this.propsGroup.add(lg);
          }
        } else if (op.kind === 'rock' && this.propCache.has('tile_cliff_rock')) {
          const w = 0.95 + r * 0.35;
          const h = 0.58 + r * 0.28;
          const rk = this.clonePropFitted('tile_cliff_rock', w, h, w * 0.9);
          if (rk) {
            rk.position.set(op.x, 0.0, op.y);
            rk.rotation.y = r * Math.PI * 2;
            this.propsGroup.add(rk);
          }
        } else if (op.kind === 'tuft' && this.propCache.has('tile_grass_tuft')) {
          const tf = this.clonePropFitted('tile_grass_tuft', 0.55, 0.32, 0.55);
          if (tf) {
            tf.position.set(op.x, 0.0, op.y);
            tf.rotation.y = r * Math.PI * 2;
            this.propsGroup.add(tf);
            this.swayTrees.push({ obj: tf, phase: op.x * 1.3 });
          }
        }
      }
    }
  }

  private ensureChapterBuilt(chapter: ChapterData, tilesetImg: HTMLImageElement, assets: AssetManager): void {
    if (this.loadedChapterId === chapter.id) return;
    this.loadedChapterId = chapter.id;
    this.propsBuiltForChapter = -1;
    this.mapW = chapter.width;
    this.mapH = chapter.height;

    // Clear previous chapter terrain & unit meshes
    while (this.mapGroup.children.length > 0) {
      this.mapGroup.remove(this.mapGroup.children[0]);
    }
    this.clearUnits();

    // On Chapter 1, paint clean grass (`tid=52`) under 3D trees, houses, huts, log stacks, and chests
    // so no flattened 2D sprite pokes out beneath the real 3D props!
    const isCoveredBy3DProp = (x: number, y: number, tid: number, moveCode: number): boolean => {
      if (chapter.id !== 0) return false;
      if (moveCode === 2 && tid >= 40 && tid <= 48) return true;
      if (x >= 9 && x <= 14 && y >= 8 && y <= 11) return true;
      if (x >= 10 && x <= 12 && y >= 4 && y <= 7) return true;
      if (x >= 15 && x <= 17 && y >= 7 && y <= 10) return true;
      if (x >= 7 && x <= 9 && y >= 6 && y <= 7) return true;
      if (x >= 12 && x <= 14 && y >= 12 && y <= 13) return true;
      if (x === 0 && (y === 14 || y === 15)) return true; // West-edge barrel/log pile!
      if (tid >= 82 && tid <= 95) return true; // West cliff boulders!
      if (tid === 215 || tid === 216 || tid === 217) return true; // Tree stumps!
      const tinfo = getTerrainInfo(chapter, x, y);
      const flags = chapter.cells[y][x][4] ?? 0;
      if (tinfo.isChestTile && (flags & 0x40) === 0) return true;
      return false;
    };

    // Bake vibrant HD hand-painted terrain tileset using a HoMM3-style 8-neighbor auto-tiler
    // with FD2's OWN authentic HD shoreline tiles (`49`=Ocean, `50`=Sand, `52`=Grass, `64..79`=Grass<->Sand, `96..114`=Sand<->Ocean)!
    const PAD = chapter.id === 0 ? 14 : 0;
    const extW = chapter.width + PAD * 2;
    const extH = chapter.height + PAD * 2;
    const tilePx = 48;
    const texCanvas = document.createElement('canvas');
    texCanvas.width = extW * tilePx;
    texCanvas.height = extH * tilePx;
    const tctx = texCanvas.getContext('2d')!;
    tctx.imageSmoothingEnabled = true;
    tctx.imageSmoothingQuality = 'high';

    const tsCols = chapter.tileset.cols;

    if (chapter.id === 0) {
      // 1. Build 3-tier island terrain grid (0 = Ocean, 1 = Sand, 2 = Grass) over [0..extW-1, 0..extH-1]
      const tier: number[][] = Array.from({ length: extH }, () => new Array(extW).fill(0));
      const inPlay = (ex: number, ey: number) => ex >= 0 && ex < chapter.width && ey >= 0 && ey < chapter.height;

      // Seed playable [0..23, 0..23] tiers from exact Chapter 1 cells
      for (let y = 0; y < chapter.height; y++) {
        for (let x = 0; x < chapter.width; x++) {
          const t = chapter.cells[y][x][0];
          if (t === 49) tier[y + PAD][x + PAD] = 0;
          else if (t === 50 || (t >= 96 && t <= 114) || (t >= 64 && t <= 79)) tier[y + PAD][x + PAD] = 1;
          else tier[y + PAD][x + PAD] = 2;
        }
      }

      // 2. Extend a natural 1-tile outer Grass rim outside cut-off land edges
      const isPlayableGrass = (ex: number, ey: number) => inPlay(ex, ey) && tier[ey + PAD][ex + PAD] === 2;
      for (let gy = 0; gy < extH; gy++) {
        for (let gx = 0; gx < extW; gx++) {
          const ex = gx - PAD;
          const ey = gy - PAD;
          if (inPlay(ex, ey)) continue;
          if (ex === -1 && ey >= 9 && ey <= 18 && isPlayableGrass(0, ey)) tier[gy][gx] = 2;
          else if (ex === chapter.width && ey >= 6 && ey <= 17 && isPlayableGrass(chapter.width - 1, ey)) tier[gy][gx] = 2;
          else if (ey === -1 && ex >= 9 && ex <= 15 && isPlayableGrass(ex, 0)) tier[gy][gx] = 2;
          else if (ey === chapter.height && ex >= 7 && ex <= 15 && isPlayableGrass(ex, chapter.height - 1)) tier[gy][gx] = 2;
        }
      }

      // 3. HoMM3 Terrain Priority Rule: Ring 1 = 8-neighbor Sand around Grass; Ring 2 = 4-cardinal Sand around Sand
      const promoteRing = (fromTier: number, targetTier: number, newTier: number, diag: boolean) => {
        const toPromote: Array<[number, number]> = [];
        const dirs = diag
          ? [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, -1], [-1, 1], [1, 1]]
          : [[-1, 0], [1, 0], [0, -1], [0, 1]];
        for (let gy = 1; gy < extH - 1; gy++) {
          for (let gx = 1; gx < extW - 1; gx++) {
            if (inPlay(gx - PAD, gy - PAD)) continue;
            if (tier[gy][gx] !== fromTier) continue;
            if (dirs.some(([dx, dy]) => tier[gy + dy][gx + dx] === targetTier)) {
              toPromote.push([gx, gy]);
            }
          }
        }
        for (const [gx, gy] of toPromote) tier[gy][gx] = newTier;
      };
      promoteRing(0, 2, 1, true);
      promoteRing(0, 1, 1, false);

      // Fill any 1-tile concave outer water notches (2+ cardinal land/sand neighbors) to eliminate beach spikes,
      // then prune isolated 1-tile protruding outer sand peninsulas (3+ cardinal water neighbors) back to Ocean
      for (let pass = 0; pass < 2; pass++) {
        const fill: Array<[number, number]> = [];
        for (let gy = 1; gy < extH - 1; gy++) {
          for (let gx = 1; gx < extW - 1; gx++) {
            if (inPlay(gx - PAD, gy - PAD) || tier[gy][gx] !== 0) continue;
            const sc =
              (tier[gy - 1][gx] >= 1 ? 1 : 0) +
              (tier[gy + 1][gx] >= 1 ? 1 : 0) +
              (tier[gy][gx - 1] >= 1 ? 1 : 0) +
              (tier[gy][gx + 1] >= 1 ? 1 : 0);
            if (sc >= 2) fill.push([gx, gy]);
          }
        }
        for (const [gx, gy] of fill) tier[gy][gx] = 1;
      }

      for (let pass = 0; pass < 2; pass++) {
        const prune: Array<[number, number]> = [];
        for (let gy = 1; gy < extH - 1; gy++) {
          for (let gx = 1; gx < extW - 1; gx++) {
            if (inPlay(gx - PAD, gy - PAD) || tier[gy][gx] !== 1) continue;
            const wc =
              (tier[gy - 1][gx] === 0 ? 1 : 0) +
              (tier[gy + 1][gx] === 0 ? 1 : 0) +
              (tier[gy][gx - 1] === 0 ? 1 : 0) +
              (tier[gy][gx + 1] === 0 ? 1 : 0);
            if (wc >= 3) prune.push([gx, gy]);
          }
        }
        for (const [gx, gy] of prune) tier[gy][gx] = 0;
      }

      const getTier = (gx: number, gy: number) =>
        gx >= 0 && gx < extW && gy >= 0 && gy < extH ? tier[gy][gx] : 0;

      // 4. HoMM3 8-Neighbor Auto-Tiler using FD2's exact verified Chapter 1 HD shoreline tile IDs!
      const pickAutoTile = (gx: number, gy: number): number => {
        const cur = tier[gy][gx];
        if (cur === 0) return 49; // Deep Ocean

        const n = getTier(gx, gy - 1);
        const s = getTier(gx, gy + 1);
        const w = getTier(gx - 1, gy);
        const e = getTier(gx + 1, gy);
        const nw = getTier(gx - 1, gy - 1);
        const ne = getTier(gx + 1, gy - 1);
        const sw = getTier(gx - 1, gy + 1);
        const se = getTier(gx + 1, gy + 1);

        if (cur === 1) {
          // Sand <-> Water shoreline (tiles 96..114)
          const wN = n === 0, wS = s === 0, wW = w === 0, wE = e === 0;
          if (wN && wW) return 101;
          if (wN && wE) return 102;
          if (wS && wW) return 105;
          if (wS && wE) return 106;
          if (wN) return (gx & 1) ? 109 : 110;
          if (wS) return (gx & 1) ? 97 : 98;
          if (wW) return 113;
          if (wE) return 100;
          if (nw === 0) return 111;
          if (ne === 0) return 108;
          if (sw === 0) return 99;
          if (se === 0) return 96;

          // Sand <-> Grass shoreline (exact verified tiles 64..79):
          // Concave (2 orthogonal Grass neighbors): 64(N+W), 67(N+E), 76(S+W), 79(S+E)
          // Convex  (1 diagonal Grass neighbor):    69(SE),  70(SW),  73(NE),  74(NW)
          const gN = n === 2, gS = s === 2, gW = w === 2, gE = e === 2;
          if (gS && gE) return 79;
          if (gS && gW) return 76;
          if (gN && gE) return 67;
          if (gN && gW) return 64;
          if (gS) return (gx & 1) ? 77 : 78;
          if (gN) return (gx & 1) ? 65 : 66;
          if (gE) return (gy & 1) ? 71 : 75;
          if (gW) return (gy & 1) ? 68 : 72;
          if (se === 2) return 69;
          if (sw === 2) return 70;
          if (ne === 2) return 73;
          if (nw === 2) return 74;

          return 50; // Pure golden beach sand
        }

        // cur === 2 (Outer Grass)
        return 52;
      };

      // Seamless right-side mudland tapering into grass at x=24 (using FD2's exact mud<->grass tiles 147..161)
      const outerMudTiles = new Map<string, number>([
        [`${chapter.width},9`, 147],
        [`${chapter.width},10`, 153],
        [`${chapter.width},11`, 155],
        [`${chapter.width},12`, 161],
        [`${chapter.width},13`, 151],
        [`${chapter.width},14`, 155],
        [`${chapter.width},15`, 159],
      ]);

      for (let gy = 0; gy < extH; gy++) {
        for (let gx = 0; gx < extW; gx++) {
          const ex = gx - PAD;
          const ey = gy - PAD;
          let tid: number;
          if (inPlay(ex, ey)) {
            const [rawTid, , moveCode] = chapter.cells[ey][ex];
            const isBorder = ex === 0 || ex === chapter.width - 1 || ey === 0 || ey === chapter.height - 1;
            if (isBorder && ((rawTid >= 96 && rawTid <= 114) || (rawTid >= 64 && rawTid <= 79))) {
              // Seamlessly blend playable-edge shoreline tiles with the extended outer island beach/grass!
              tid = pickAutoTile(gx, gy);
            } else {
              tid = isCoveredBy3DProp(ex, ey, rawTid, moveCode) ? 52 : rawTid;
            }
          } else {
            tid = outerMudTiles.get(`${ex},${ey}`) ?? pickAutoTile(gx, gy);
          }
          const sx = (tid % tsCols) * 24;
          const sy = Math.floor(tid / tsCols) * 24;
          assets.drawTerrainTile(tctx, chapter.id, tilesetImg, sx, sy, gx * tilePx, gy * tilePx, tilePx);
        }
      }
    } else {
      for (let y = 0; y < chapter.height; y++) {
        for (let x = 0; x < chapter.width; x++) {
          const [tid] = chapter.cells[y][x];
          const sx = (tid % tsCols) * 24;
          const sy = Math.floor(tid / tsCols) * 24;
          assets.drawTerrainTile(tctx, chapter.id, tilesetImg, sx, sy, x * tilePx, y * tilePx, tilePx);
        }
      }
    }

    const groundTex = new THREE.CanvasTexture(texCanvas);
    groundTex.colorSpace = THREE.SRGBColorSpace;
    groundTex.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    groundTex.minFilter = THREE.LinearMipmapLinearFilter;
    groundTex.magFilter = THREE.LinearFilter;

    // 3D Map Board with subtle thickness (tabletop diorama feel like Triangle Strategy!)
    const boardGeo = new THREE.BoxGeometry(extW, 0.35, extH);
    const sideMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.85, metalness: 0.1 });
    const topMat = new THREE.MeshStandardMaterial({
      map: groundTex,
      roughness: 0.88,
      metalness: 0.04,
    });
    const board = new THREE.Mesh(boardGeo, [sideMat, sideMat, topMat, sideMat, sideMat, sideMat]);
    board.position.set(chapter.width * 0.5, -0.175, chapter.height * 0.5);
    board.receiveShadow = true;
    this.mapGroup.add(board);

    if (chapter.id === 0) {
      this.scene.fog = new THREE.FogExp2(0x0b1a36, 0.010);
      this.oceanMesh = null;
      this.oceanMat = null;

      // Subtle glowing cyan perimeter frame marking the exact playable [0..24, 0..24] boundary
      const borderPts = [
        0, 0.025, 0, chapter.width, 0.025, 0,
        chapter.width, 0.025, 0, chapter.width, 0.025, chapter.height,
        chapter.width, 0.025, chapter.height, 0, 0.025, chapter.height,
        0, 0.025, chapter.height, 0, 0.025, 0,
      ];
      const borderGeo = new THREE.BufferGeometry();
      borderGeo.setAttribute('position', new THREE.Float32BufferAttribute(borderPts, 3));
      const borderMat = new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.32 });
      this.mapGroup.add(new THREE.LineSegments(borderGeo, borderMat));
    } else {
      this.scene.fog = null;
      this.oceanMesh = null;
      this.oceanMat = null;
    }

    // Subtle tactical grid lines floating 1cm above the ground
    const gridPts: number[] = [];
    for (let x = 0; x <= chapter.width; x++) {
      gridPts.push(x, 0.012, 0, x, 0.012, chapter.height);
    }
    for (let y = 0; y <= chapter.height; y++) {
      gridPts.push(0, 0.012, y, chapter.width, 0.012, y);
    }
    const gridGeo = new THREE.BufferGeometry();
    gridGeo.setAttribute('position', new THREE.Float32BufferAttribute(gridPts, 3));
    const gridMat = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.11 });
    this.mapGroup.add(new THREE.LineSegments(gridGeo, gridMat));

    if (this.targetPos.lengthSq() < 0.01) {
      this.centerOnTile(Math.floor(chapter.width / 2), Math.floor(chapter.height / 2));
    } else {
      this.clampTarget();
    }
  }

  /** Spawns a 3D fiery volumetric explosion (core flash + shockwave ring + 28 fireball/smoke particles) on tile `(tx, ty)`. */
  public spawnExplosion(tx: number, ty: number): void {
    const group = new THREE.Group();
    group.position.set(tx + 0.5, 0.05, ty + 0.5);

    // 1. Blinding white-gold core flash sphere
    const coreGeo = new THREE.SphereGeometry(0.42, 16, 12);
    const coreMat = new THREE.MeshBasicMaterial({
      color: 0xfffbeb,
      transparent: true,
      opacity: 0.96,
      depthWrite: false,
    });
    const coreMesh = new THREE.Mesh(coreGeo, coreMat);
    coreMesh.position.y = 0.55;
    group.add(coreMesh);

    // 2. Expanding fiery ground shockwave ring
    const ringGeo = new THREE.RingGeometry(0.22, 0.42, 32);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xf97316,
      transparent: true,
      opacity: 0.92,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const ringMesh = new THREE.Mesh(ringGeo, ringMat);
    ringMesh.position.y = 0.06;
    group.add(ringMesh);

    // 3. 28 volumetric fireball & rising dark-smoke 3D chunks
    const particles: ExplosionParticle[] = [];
    const fireColors = [0xfff7ed, 0xfef08a, 0xfbbf24, 0xf97316, 0xef4444];
    const smokeColors = [0x475569, 0x334155, 0x1e293b];
    const icoGeo = new THREE.IcosahedronGeometry(0.18, 1);

    for (let i = 0; i < 28; i++) {
      const isSmoke = i >= 18;
      const palette = isSmoke ? smokeColors : fireColors;
      const color = palette[i % palette.length];
      const mat = new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: isSmoke ? 0.78 : 0.95,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(icoGeo, mat);
      const angle = (i / 28) * Math.PI * 2 + (Math.random() - 0.5) * 0.4;
      const speed = isSmoke ? 0.6 + Math.random() * 0.9 : 1.2 + Math.random() * 1.9;
      const upVel = isSmoke ? 1.6 + Math.random() * 1.4 : 1.1 + Math.random() * 2.2;
      mesh.position.set(
        (Math.random() - 0.5) * 0.28,
        0.35 + Math.random() * 0.45,
        (Math.random() - 0.5) * 0.28
      );
      const baseScale = isSmoke ? 0.9 + Math.random() * 0.8 : 0.65 + Math.random() * 0.75;
      mesh.scale.setScalar(baseScale);
      group.add(mesh);
      particles.push({
        mesh,
        vel: new THREE.Vector3(Math.cos(angle) * speed, upVel, Math.sin(angle) * speed),
        rotSpeed: new THREE.Vector3(
          (Math.random() - 0.5) * 7,
          (Math.random() - 0.5) * 7,
          (Math.random() - 0.5) * 7
        ),
        baseScale,
        isSmoke,
      });
    }

    this.vfxGroup.add(group);
    this.explosions.push({
      group,
      coreMesh,
      ringMesh,
      particles,
      age: 0,
      duration: 0.85,
    });
  }

  private updateExplosions(dt: number): void {
    for (let i = this.explosions.length - 1; i >= 0; i--) {
      const ex = this.explosions[i];
      ex.age += dt;
      const t = Math.min(1, ex.age / ex.duration);

      // Core flash expands fast & fades out by t = 0.42
      const coreT = Math.min(1, t / 0.42);
      const coreScale = 0.6 + coreT * 2.1;
      ex.coreMesh.scale.setScalar(coreScale);
      (ex.coreMesh.material as THREE.MeshBasicMaterial).opacity = Math.max(0, (1 - coreT) * 0.95);

      // Ground shockwave ring sweeps outward
      const ringScale = 0.6 + t * 3.4;
      ex.ringMesh.scale.setScalar(ringScale);
      (ex.ringMesh.material as THREE.MeshBasicMaterial).opacity = Math.max(0, (1 - t) * 0.88);

      // Volumetric fireballs & rising smoke clouds
      for (const p of ex.particles) {
        p.mesh.position.addScaledVector(p.vel, dt);
        p.vel.multiplyScalar(Math.max(0.2, 1 - dt * (p.isSmoke ? 1.8 : 2.6)));
        p.vel.y += (p.isSmoke ? 0.8 : -3.8) * dt;
        if (p.mesh.position.y < 0.08) {
          p.mesh.position.y = 0.08;
          p.vel.y *= -0.25;
        }
        p.mesh.rotation.x += p.rotSpeed.x * dt;
        p.mesh.rotation.y += p.rotSpeed.y * dt;
        p.mesh.rotation.z += p.rotSpeed.z * dt;
        const lifeFade = p.isSmoke ? Math.max(0, 1 - t) : Math.max(0, 1 - t * 1.25);
        const s = p.baseScale * (p.isSmoke ? 0.8 + t * 1.35 : 0.5 + (1 - t) * 0.9);
        p.mesh.scale.setScalar(Math.max(0.01, s));
        (p.mesh.material as THREE.MeshBasicMaterial).opacity = lifeFade * (p.isSmoke ? 0.72 : 0.95);
      }

      if (ex.age >= ex.duration) {
        this.vfxGroup.remove(ex.group);
        ex.coreMesh.geometry.dispose();
        (ex.coreMesh.material as THREE.Material).dispose();
        ex.ringMesh.geometry.dispose();
        (ex.ringMesh.material as THREE.Material).dispose();
        if (ex.particles.length > 0) {
          ex.particles[0].mesh.geometry.dispose();
          for (const p of ex.particles) {
            (p.mesh.material as THREE.Material).dispose();
          }
        }
        this.explosions.splice(i, 1);
      }
    }
  }

  private clearUnits(): void {
    for (const node of this.unitNodes.values()) {
      this.unitsGroup.remove(node.root);
      node.billboardTex?.dispose();
    }
    this.unitNodes.clear();
  }

  private requestModelLoad(uid: number): Promise<void> {
    const url = AVAILABLE_3D_MODELS[uid];
    if (!url || this.modelCache.has(uid) || this.failedUids.has(uid)) {
      return Promise.resolve();
    }
    const existing = this.loadingPromises.get(uid);
    if (existing) return existing;
    this.loadingUids.add(uid);
    const p = new Promise<void>((resolve) => {
      this.gltfLoader.load(
        url,
        (gltf) => {
          this.loadingUids.delete(uid);
          this.loadingPromises.delete(uid);
          const root = gltf.scene;
          root.traverse((obj) => {
            if ((obj as THREE.Mesh).isMesh) {
              obj.castShadow = true;
              obj.receiveShadow = true;
            }
          });
          // Measure body height excluding any attached weapon so tall polearms/halberds don't shrink the hero!
          const box = new THREE.Box3();
          root.traverse((obj) => {
            if ((obj as THREE.Mesh).isMesh) {
              const cname = obj.name.replace(/:/g, '');
              if (!cname.includes('Broadsword') && !cname.includes('Blade') && !cname.includes('Weapon')) {
                box.expandByObject(obj);
              }
            }
          });
          if (box.isEmpty()) box.setFromObject(root);
          const baseHeight = Math.max(0.1, box.max.y - box.min.y);
          this.modelCache.set(uid, {
            scene: root,
            animations: gltf.animations || [],
            baseHeight,
          });
          // Upgrade any existing billboard nodes for this `uid` on the next sync!
          for (const [rid, node] of Array.from(this.unitNodes.entries())) {
            if (node.uid === uid && !node.is3D) {
              this.unitsGroup.remove(node.root);
              node.billboardTex?.dispose();
              this.unitNodes.delete(rid);
            }
          }
          resolve();
        },
        undefined,
        () => {
          this.loadingUids.delete(uid);
          this.loadingPromises.delete(uid);
          this.failedUids.add(uid);
          resolve();
        }
      );
    });
    this.loadingPromises.set(uid, p);
    return p;
  }

  /** Preload & decode all available 3D models for a set of unit IDs before the chapter opens (prevents 2D icon pop-in!). */
  public async preloadModels(uids: Iterable<number>): Promise<void> {
    const unique = Array.from(new Set(uids)).filter((uid) => Boolean(AVAILABLE_3D_MODELS[uid]));
    await Promise.all(unique.map((uid) => this.requestModelLoad(uid)));
  }

  private createUnitNode(u: BattleUnit): Unit3DNode {
    const root = new THREE.Group();
    const cached = this.modelCache.get(u.uid);
    const heightMul = UNIT_HEIGHT_SCALE[u.uid] ?? 1.0;
    const targetWorldHeight = 1.48 * heightMul;

    // Faction ground ring beneath unit feet
    const ringGeo = new THREE.RingGeometry(0.28, 0.40, 28);
    ringGeo.rotateX(-Math.PI / 2);
    const ringColor =
      u.faction === 'player' ? 0x38bdf8 : u.faction === 'ally' ? 0x4ade80 : 0xef4444;
    const ringMat = new THREE.MeshBasicMaterial({
      color: ringColor,
      transparent: true,
      opacity: 0.72,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const ringMesh = new THREE.Mesh(ringGeo, ringMat);
    ringMesh.position.y = 0.02;
    root.add(ringMesh);

    if (cached) {
      const cloned = SkeletonUtils.clone(cached.scene);
      // Weld any bone-parented weapon's leather grip (local y = -0.32) squarely into the exact RightHand palm center
      // Note: Three.js GLTFLoader sanitizes colons (`mixamorig:RightHand` -> `mixamorigRightHand`)!
      let rightHandBone: THREE.Object3D | null = null;
      let weaponObj: THREE.Object3D | null = null;
      cloned.traverse((obj) => {
        const cleanName = obj.name.replace(/:/g, '');
        if (cleanName === 'mixamorigRightHand' || cleanName === 'RightHand') rightHandBone = obj;
        if (cleanName.includes('Broadsword') || cleanName.includes('Blade')) weaponObj = obj;
      });
      if (rightHandBone && weaponObj) {
        const wObj = weaponObj as THREE.Object3D;
        const rh = rightHandBone as THREE.Object3D;
        const wScale = wObj.scale.x || 100;
        const gripPivot = new THREE.Group();
        gripPivot.name = 'WeaponGripPivot';
        // Calibrated via 12-point live Three.js visual sweep (thor_grip_calibration_r2.png Panel 1):
        // Seats the exact middle of the leather handle dead-center inside mixamorigRightHand's palm/fingers!
        gripPivot.position.set(-7.0, 14.0, 6.0);
        // Point weapon's +Y blade cleanly forward (+Z) and slightly outward.
        // Polearms (Ares's Halberd, uid 4) are gripped closer to mid-shaft; swords/axes near the handle.
        const gripOffsetFactor = u.uid === 4 ? 0.08 : 0.35;
        gripPivot.rotation.set(Math.PI * 0.42, 0, -0.15);
        wObj.position.set(0, gripOffsetFactor * wScale, 0);
        wObj.rotation.set(0, 0, 0);
        wObj.quaternion.identity();
        gripPivot.add(wObj);
        rh.add(gripPivot);
      }

      const s = targetWorldHeight / cached.baseHeight;
      cloned.scale.setScalar(s);
      // Blender +Y front exports as -Z in Three.js glTF; rotate inner mesh 180° so `modelRoot` faces +Z cleanly!
      const modelRoot = new THREE.Group();
      cloned.rotation.y = Math.PI;
      const box = new THREE.Box3().setFromObject(cloned);
      cloned.position.y -= box.min.y;
      modelRoot.add(cloned);
      root.add(modelRoot);

      const mixer = new THREE.AnimationMixer(cloned);
      const actions: Unit3DNode['actions'] = {};
      for (const clip of cached.animations) {
        const lower = clip.name.toLowerCase();
        if (lower.includes('idle') && !actions.idle) {
          actions.idle = mixer.clipAction(clip);
          actions.idle.setLoop(THREE.LoopRepeat, Infinity);
        } else if (lower.includes('walk') && !actions.walk) {
          actions.walk = mixer.clipAction(clip);
          actions.walk.setLoop(THREE.LoopRepeat, Infinity);
        } else if (lower.includes('run') && !actions.run) {
          actions.run = mixer.clipAction(clip);
          actions.run.setLoop(THREE.LoopRepeat, Infinity);
        }
      }
      if (actions.idle) {
        actions.idle.enabled = true;
        actions.idle.setEffectiveWeight(1);
        actions.idle.play();
      }

      this.unitsGroup.add(root);
      return {
        runtimeId: u.runtimeId,
        uid: u.uid,
        is3D: true,
        root,
        modelRoot,
        mixer,
        actions,
        activeClip: actions.idle ? 'idle' : undefined,
        ringMesh,
        currentYaw: this.dirToYaw(u.dir),
        lastX: u.x,
        lastY: u.y,
        actedApplied: false,
        fallenApplied: false,
        fallProgress: 0,
        isEnemy: u.faction === 'enemy',
      };
    }

    // Upright HD 2D Billboard Standee fallback (until a .glb is added for this uid)
    this.requestModelLoad(u.uid);
    const bCanvas = document.createElement('canvas');
    bCanvas.width = 48;
    bCanvas.height = 48;
    const bTex = new THREE.CanvasTexture(bCanvas);
    bTex.magFilter = THREE.NearestFilter;
    bTex.minFilter = THREE.NearestFilter;
    bTex.colorSpace = THREE.SRGBColorSpace;
    const spMat = new THREE.SpriteMaterial({ map: bTex, transparent: true, alphaTest: 0.05 });
    const sprite = new THREE.Sprite(spMat);
    const spScale = 1.15 * heightMul;
    sprite.scale.set(spScale, spScale, 1);
    sprite.position.y = spScale * 0.48;
    root.add(sprite);

    this.unitsGroup.add(root);
    return {
      runtimeId: u.runtimeId,
      uid: u.uid,
      is3D: false,
      root,
      modelRoot: sprite,
      ringMesh,
      billboardSprite: sprite,
      billboardCanvas: bCanvas,
      billboardTex: bTex,
      currentYaw: 0,
      lastX: u.x,
      lastY: u.y,
      actedApplied: false,
      fallenApplied: false,
      fallProgress: 0,
      isEnemy: u.faction === 'enemy',
    };
  }

  private dirToYaw(dir: number): number {
    // Exact FD2 `updateFacing` convention (`src/main.ts`):
    // 0 = Down (+Z), 1 = Left (-X), 2 = Up (-Z), 3 = Right (+X)
    if (dir === 0) return 0;
    if (dir === 1) return -Math.PI * 0.5;
    if (dir === 2) return Math.PI;
    return Math.PI * 0.5;
  }

  public syncAndRender(state: Map3DSyncState): void {
    const dt = Math.min(0.05, Math.max(0.001, (state.nowMs - this.lastFrameMs) / 1000));
    this.lastFrameMs = state.nowMs;

    this.ensureChapterBuilt(state.chapter, state.tilesetImg, state.assets);
    this.buildChapterProps(state.chapter);

    // Gentle breeze sway on 3D pine trees + ocean shimmer + dynamic closed/open 3D treasure chests
    const tSec = state.nowMs * 0.001;
    for (const tr of this.swayTrees) {
      tr.obj.rotation.z = Math.sin(tSec * 1.45 + tr.phase) * 0.026;
      tr.obj.rotation.x = Math.cos(tSec * 1.1 + tr.phase) * 0.018;
    }
    if (this.oceanMesh && this.oceanMat) {
      this.oceanMesh.position.y = -0.09 + Math.sin(tSec * 1.5) * 0.025;
      this.oceanMat.emissiveIntensity = 0.34 + Math.sin(tSec * 1.8) * 0.08;
    }
    if (state.openedChests && this.chest3DNodes.length > 0) {
      for (const chNode of this.chest3DNodes) {
        const opened = state.openedChests.has(chNode.key);
        if (opened !== chNode.isOpened) {
          chNode.isOpened = opened;
          if (chNode.closedMesh) chNode.closedMesh.visible = !opened;
          if (chNode.openMesh) chNode.openMesh.visible = opened;
        }
      }
    }

    // 1. Update camera orbit smoothly from zoom & yaw
    this.distance = THREE.MathUtils.clamp(28 / Math.max(0.85, state.zoom), 7.5, 32);
    this.yawDeg += (this.targetYawDeg - this.yawDeg) * Math.min(1, dt * 10);
    const yawRad = THREE.MathUtils.degToRad(this.yawDeg);
    const pitchRad = THREE.MathUtils.degToRad(this.pitchDeg);
    const horiz = Math.cos(pitchRad) * this.distance;
    const vert = Math.sin(pitchRad) * this.distance;

    this.camera.position.set(
      this.targetPos.x + Math.sin(yawRad) * horiz,
      vert,
      this.targetPos.z + Math.cos(yawRad) * horiz
    );
    this.camera.lookAt(this.targetPos);

    // 2. Sync tile highlights (move blue / target red or sky)
    this.activeHighlights = 0;
    const pushHighlight = (tx: number, ty: number, mat: THREE.Material) => {
      let mesh = this.highlightPool[this.activeHighlights];
      if (!mesh) {
        mesh = new THREE.Mesh(this.tileGeo, mat);
        mesh.rotation.x = -Math.PI / 2;
        mesh.position.y = 0.018;
        this.overlayGroup.add(mesh);
        this.highlightPool.push(mesh);
      }
      mesh.material = mat;
      mesh.position.set(tx + 0.5, 0.018, ty + 0.5);
      mesh.visible = true;
      this.activeHighlights++;
    };

    if (state.targetTiles.size > 0) {
      const mat = state.isFriendlyTarget ? this.friendlyMat : this.attackMat;
      for (const key of state.targetTiles) {
        const [tx, ty] = key.split(',').map(Number);
        pushHighlight(tx, ty, mat);
      }
    } else if (state.reachableTiles.length > 0) {
      for (const n of state.reachableTiles) {
        pushHighlight(n.x, n.y, this.moveMat);
      }
    }
    for (let i = this.activeHighlights; i < this.highlightPool.length; i++) {
      this.highlightPool[i].visible = false;
    }

    // Hover & Selected cursors
    this.hoverCursor.position.set(state.hoverTile[0] + 0.5, 0.05, state.hoverTile[1] + 0.5);
    if (state.selectedUnit && state.selectedUnit.hp > 0) {
      const sx = state.selectedUnit.renderX ?? state.selectedUnit.x;
      const sy = state.selectedUnit.renderY ?? state.selectedUnit.y;
      this.selectCursor.position.set(sx + 0.5, 0.06, sy + 0.5);
      this.selectCursor.visible = true;
    } else {
      this.selectCursor.visible = false;
    }

    // 3. Sync Units (Real 3D GLBs + Billboard Fallbacks)
    const aliveIds = new Set<string>();
    const idleStep = Math.floor(state.nowMs / 240) % 4;
    const idleFrame = idleStep === 3 ? 1 : idleStep;
    const walkFrame = Math.floor(state.nowMs / 120) % 3;

    for (const u of state.units) {
      // Keep living units, collapsing dying enemies (`!u.hidden`), and ALL fallen heroes/allies (`u.faction !== 'enemy'`) visible!
      if (u.uid === 104 || u.uid === 105 || u.uid === 127) continue;
      if (u.hidden && (u.hp > 0 || u.faction === 'enemy')) continue;
      aliveIds.add(u.runtimeId);

      let node = this.unitNodes.get(u.runtimeId);
      if (!node) {
        node = this.createUnitNode(u);
        this.unitNodes.set(u.runtimeId, node);
      }

      const rx = u.renderX ?? u.x;
      const ry = u.renderY ?? u.y;
      const isMoving = u.renderX !== undefined || u.renderY !== undefined;
      node.root.position.set(rx + 0.5, 0, ry + 0.5);

      if (node.is3D) {
        if (u.hp <= 0) {
          const isVoidOrWater = getTerrainInfo(state.chapter, u.x, u.y).moveCostFoot >= 99;
          const prevProg = node.fallProgress ?? 0;
          const nextProg = Math.min(1, prevProg + dt / 0.48);
          node.fallProgress = nextProg;
          const ease = 1 - Math.pow(1 - nextProg, 3);

          if (isVoidOrWater) {
            // Over water/sky/chasm: plummet cleanly down out of sight (zero floating corpse!)
            node.modelRoot.rotation.order = 'YXZ';
            node.modelRoot.rotation.y = node.currentYaw + ease * 1.4;
            node.modelRoot.rotation.x = -ease * (Math.PI * 0.35);
            node.modelRoot.position.y = -ease * 1.85;
            node.modelRoot.visible = nextProg < 0.92;

            // For fallen Heroes/Allies: spawn a gently bobbing Spirit Orb hovering over the tile for Resurrection!
            if (u.faction !== 'enemy' && nextProg >= 0.42) {
              if (!node.spiritOrb) {
                const orbGroup = new THREE.Group();
                const core = new THREE.Mesh(
                  new THREE.SphereGeometry(0.16, 16, 14),
                  new THREE.MeshBasicMaterial({ color: 0xe0f2fe, transparent: true, opacity: 0.92, depthWrite: false })
                );
                const halo = new THREE.Mesh(
                  new THREE.SphereGeometry(0.28, 16, 14),
                  new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.32, depthWrite: false })
                );
                orbGroup.add(core, halo);
                node.root.add(orbGroup);
                node.spiritOrb = orbGroup;
              }
              const bob = 0.72 + Math.sin(state.nowMs * 0.0045) * 0.12;
              node.spiritOrb.position.set(0, bob, 0);
              const pulse = 0.92 + Math.sin(state.nowMs * 0.006) * 0.12;
              node.spiritOrb.scale.setScalar(pulse);
            }
          } else {
            // Solid ground: smoothly tip backward onto turf, freeze animation, and turn stone-grey!
            node.modelRoot.rotation.order = 'YXZ';
            node.modelRoot.rotation.y = node.currentYaw;
            node.modelRoot.rotation.x = -ease * (Math.PI * 0.48);
            node.modelRoot.position.y = ease * 0.14;
          }

          if (!node.fallenApplied) {
            node.fallenApplied = true;
            node.modelRoot.traverse((obj) => {
              const mesh = obj as THREE.Mesh;
              if (!mesh.isMesh) return;
              const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
              for (const m of mats) {
                const std = m as THREE.MeshStandardMaterial;
                if (std.color) std.color.setHex(0x6b7280);
                if (typeof std.metalness === 'number') std.metalness = 0.05;
                if (typeof std.roughness === 'number') std.roughness = 0.92;
              }
            });
          }
          // Subtle pulsing revival marker under fallen heroes/allies (hidden for enemies)
          const ringMat = node.ringMesh.material as THREE.MeshBasicMaterial;
          if (u.faction !== 'enemy') {
            ringMat.color.setHex(isVoidOrWater ? 0x38bdf8 : 0x94a3b8);
            ringMat.opacity = 0.32 + 0.25 * Math.sin(state.nowMs * 0.004);
          } else {
            ringMat.opacity = Math.max(0, 0.72 * (1 - ease));
          }
        } else {
          // If a fallen hero is resurrected later, clear Spirit Orb and stand right back up in full color!
          if (node.fallenApplied) {
            node.fallenApplied = false;
            node.fallProgress = 0;
            node.modelRoot.visible = true;
            node.modelRoot.rotation.x = 0;
            node.modelRoot.position.y = 0;
            if (node.spiritOrb) {
              node.root.remove(node.spiritOrb);
              node.spiritOrb.traverse((o) => {
                const m = o as THREE.Mesh;
                m.geometry?.dispose();
                if (m.material) (m.material as THREE.Material).dispose();
              });
              node.spiritOrb = undefined;
            }
            node.actedApplied = !u.acted; // Force color refresh below
            const ringMat = node.ringMesh.material as THREE.MeshBasicMaterial;
            ringMat.color.setHex(u.faction === 'player' ? 0x38bdf8 : u.faction === 'ally' ? 0x4ade80 : 0xef4444);
            ringMat.opacity = 0.72;
          }
          // Always face exact movement direction while moving (using both sub-frame delta and authoritative `u.dir`)
          const dx = rx - node.lastX;
          const dy = ry - node.lastY;
          const desiredYaw =
            isMoving && Math.hypot(dx, dy) > 0.001
              ? Math.atan2(dx, dy)
              : this.dirToYaw(u.dir);
          // Fast shortest-angle turn so unit immediately faces its walking/target direction!
          let diff = desiredYaw - node.currentYaw;
          while (diff > Math.PI) diff -= Math.PI * 2;
          while (diff < -Math.PI) diff += Math.PI * 2;
          node.currentYaw += diff * Math.min(1, dt * (isMoving ? 24 : 16));
          node.modelRoot.rotation.y = node.currentYaw;
        }

        // Snappy Mixamo Walk/Run playback (frozen when fallen!)
        if (u.hp > 0) {
          const wantClip: 'idle' | 'walk' = isMoving ? 'walk' : 'idle';
          if (node.actions && node.activeClip !== wantClip) {
            const nextAct = wantClip === 'walk' ? (node.actions.run ?? node.actions.walk) : node.actions.idle;
            const prevAct = node.activeClip ? (node.activeClip === 'walk' ? (node.actions.run ?? node.actions.walk) : node.actions.idle) : undefined;
            if (nextAct) {
              nextAct.enabled = true;
              nextAct.setEffectiveTimeScale(wantClip === 'walk' ? 1.35 : 1.0);
              nextAct.setEffectiveWeight(1.0);
              nextAct.reset().play();
              if (prevAct && prevAct !== nextAct) {
                prevAct.crossFadeTo(nextAct, 0.08, false);
              }
              node.activeClip = wantClip;
            }
          }
          if (node.mixer) {
            node.mixer.update(u.acted && !isMoving ? dt * 0.25 : dt);
          }

          // Dim acted units slightly so ready vs. done units remain crystal clear!
          if (node.actedApplied !== u.acted) {
            node.actedApplied = u.acted;
            node.modelRoot.traverse((obj) => {
              const mesh = obj as THREE.Mesh;
              if (!mesh.isMesh) return;
              const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
              for (const m of mats) {
                const std = m as THREE.MeshStandardMaterial;
                if (std.color) {
                  std.color.setHex(u.acted ? 0x808898 : 0xffffff);
                }
              }
            });
          }
        }
      } else if (node.billboardCanvas && node.billboardTex) {
        // Update crisp 2D sprite texture on the upright 3D standee
        const frame = u.acted ? 0 : isMoving ? walkFrame : idleFrame;
        const bKey = `${u.spriteGroup}:${u.dir}:${frame}:${u.acted ? 1 : 0}`;
        if (node.lastBillboardKey !== bKey) {
          node.lastBillboardKey = bKey;
          const bctx = node.billboardCanvas.getContext('2d')!;
          bctx.clearRect(0, 0, 48, 48);
          state.assets.drawUnitSprite(bctx, u.spriteGroup, u.dir, frame, 0, 0, 48, u.acted);
          node.billboardTex.needsUpdate = true;
        }
      }

      node.lastX = rx;
      node.lastY = ry;
    }

    // Smoothly sink/fade out defeated enemies after they lie fallen; remove other despawned units
    for (const [rid, node] of Array.from(this.unitNodes.entries())) {
      if (!aliveIds.has(rid)) {
        if (node.is3D && node.isEnemy && node.fallenApplied) {
          node.fadeTimer = (node.fadeTimer ?? 0) + dt;
          const fadeDur = 0.55;
          const t = Math.min(1, node.fadeTimer / fadeDur);
          node.root.position.y = -t * 0.35;
          node.modelRoot.scale.setScalar(Math.max(0.01, 1 - t * 0.25));
          if (t < 1) continue;
        }
        this.unitsGroup.remove(node.root);
        node.billboardTex?.dispose();
        this.unitNodes.delete(rid);
      }
    }

    // Advance 3D volumetric explosion particles
    this.updateExplosions(dt);

    this.renderer.render(this.scene, this.camera);
  }
}
