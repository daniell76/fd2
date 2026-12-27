/**
 * HD On-Map Multi-Target Spell VFX Renderer (60fps Canvas2D)
 *
 * Renders realistic, painterly HD on-map spell animations across an arbitrary number of targets
 * simultaneously (`Fire`, `Thunder / Seraph`, `Earth`, and standalone `Dark Curse #9 咒殺術`).
 *
 * Used automatically in HD Remastered Edition for:
 *  - Mass Earth spells (`#10 碎岩術`, `#11 地震術`, `#12 裂地術`) on-map
 *  - Any attack spell hitting `> 5` targets when the `Fast Map AoE (>5)` option is enabled
 *  - Any on-map fallback for `#0..#7`, `#9`, `#32`
 */

export type HdMapSpellElement = 'fire' | 'thunder' | 'earth' | 'dark' | 'holy' | 'poison_tick';

export interface HdMapSpellOverlayState {
  spellId: number;
  element: HdMapSpellElement;
  targets: Array<{ x: number; y: number }>;
  /** Normalized animation progress `0..1` */
  progress: number;
  /** Deterministic seed for procedural bolts/debris */
  seed: number;
}

const ASSET_CACHE = new Map<string, HTMLImageElement | null>();

const HD_MAP_FX_FILES = [
  'fx_fire_pillar_red.webp',
  'fx_fire_pillar_blue.webp',
  'fx_fire_ring.webp',
  'fx_solar_beam_gold.webp',
  'fx_solar_beam_blue.webp',
  'fx_bolt_heavy.webp',
  'fx_bolt_thin.webp',
  'fx_thunder_nova.webp',
  'fx_earth_eruption.webp',
  'fx_dark_curse_vortex.webp',
  'fx_curse_fog.webp',
  'fx_divine_pillar.webp',
  'fx_holy_nova.webp',
] as const;

function getHdMapFxImage(file: string): HTMLImageElement | null {
  if (ASSET_CACHE.has(file)) {
    const img = ASSET_CACHE.get(file) ?? null;
    return img && img.complete && img.naturalWidth > 0 ? img : null;
  }
  ASSET_CACHE.set(file, null);
  const img = new Image();
  img.decoding = 'async';
  img.onload = () => ASSET_CACHE.set(file, img);
  img.onerror = () => ASSET_CACHE.set(file, null);
  img.src = `assets/hd_spells/${file}?v=139`;
  return null;
}

/** Preloads the HD on-map spell VFX sprites lazily in the background. */
export function preloadHdMapSpellAssets(): void {
  for (const file of HD_MAP_FX_FILES) {
    getHdMapFxImage(file);
  }
}

/** Maps a spell ID to its HD on-map elemental renderer (returns `null` for non-attack/heal/buff spells). */
export function getHdMapSpellElement(spellId: number): HdMapSpellElement | null {
  if (spellId >= 0 && spellId <= 3) return 'fire';
  if ((spellId >= 4 && spellId <= 7) || spellId === 32) return 'thunder';
  if (spellId >= 10 && spellId <= 12) return 'earth';
  if (spellId === 9) return 'dark';
  if (spellId === 8) return 'holy';
  return null;
}

/** Deterministic PRNG (`0..1`) so procedural bolts/sparks jitter cleanly per frame beat without flicker chaos. */
function hash01(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function easeOutCubic(t: number): number {
  const u = 1 - clamp01(t);
  return 1 - u * u * u;
}

function easeOutBack(t: number): number {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  const x = clamp01(t) - 1;
  return 1 + c3 * x * x * x + c1 * x * x;
}

function drawForkedLightningBolt(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  seed: number,
  coreWidth: number,
  alpha: number,
  isSeraph = false
): void {
  if (alpha <= 0.01) return;
  const segs = 11;
  const pts: Array<[number, number]> = [[x0, y0]];
  for (let i = 1; i < segs; i++) {
    const t = i / segs;
    const jitter = (hash01(seed + i * 19.3) - 0.5) * 34 * Math.sin(t * Math.PI);
    pts.push([x0 + (x1 - x0) * t + jitter, y0 + (y1 - y0) * t]);
  }
  pts.push([x1, y1]);

  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Outer electric corona
  ctx.globalAlpha = alpha * 0.55;
  ctx.strokeStyle = isSeraph ? '#fde68a' : '#38bdf8';
  ctx.lineWidth = coreWidth * 4.2;
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.stroke();

  // Mid plasma sheath
  ctx.globalAlpha = alpha * 0.8;
  ctx.strokeStyle = isSeraph ? '#e0f2fe' : '#818cf8';
  ctx.lineWidth = coreWidth * 2.1;
  ctx.stroke();

  // Blinding white core
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = coreWidth;
  ctx.stroke();

  // 2–3 realistic jagged secondary forks branching downward
  const branchCount = 3;
  for (let b = 0; b < branchCount; b++) {
    const bi = 2 + Math.floor(hash01(seed + b * 41.7) * (segs - 4));
    let [bx, by] = pts[bi];
    const dir = hash01(seed + b * 73.1) > 0.5 ? 1 : -1;
    ctx.beginPath();
    ctx.moveTo(bx, by);
    for (let k = 1; k <= 4; k++) {
      bx += dir * (8 + hash01(seed + b * 17 + k * 7) * 18);
      by += 10 + hash01(seed + b * 23 + k * 11) * 20;
      ctx.lineTo(bx, by);
    }
    ctx.globalAlpha = alpha * 0.5;
    ctx.strokeStyle = isSeraph ? '#fef08a' : '#60a5fa';
    ctx.lineWidth = Math.max(1.5, coreWidth * 1.3);
    ctx.stroke();
    ctx.globalAlpha = alpha * 0.85;
    ctx.strokeStyle = '#f0f9ff';
    ctx.lineWidth = Math.max(1, coreWidth * 0.55);
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Renders the active HD on-map spell VFX overlay directly on the tactical battlefield canvas.
 */
export function renderHdMapSpellOverlay(
  ctx: CanvasRenderingContext2D,
  state: HdMapSpellOverlayState,
  ox: number,
  oy: number,
  tilePx: number,
  canvasW: number,
  canvasH: number
): void {
  const { spellId, element, progress, seed } = state;
  if (state.targets.length === 0) return;

  // Sort targets back-to-front by Y so overlapping pillars/spires stack naturally in 2.5D
  const sortedTargets = [...state.targets].sort((a, b) => a.y - b.y || a.x - b.x);
  const envIn = clamp01(progress / 0.16);
  const envOut = clamp01((1 - progress) / 0.24);
  const env = Math.min(envIn, envOut);

  // =========================================================================
  // 1. FIRE MAGIC (#0 火炎術, #1 烈炎術, #2 炎龍術, #3 天火術)
  // =========================================================================
  if (element === 'fire') {
    const fRing = getHdMapFxImage('fx_fire_ring.webp');
    const fRed = getHdMapFxImage('fx_fire_pillar_red.webp');
    const fBlue = getHdMapFxImage('fx_fire_pillar_blue.webp');
    const fBeamGold = getHdMapFxImage('fx_solar_beam_gold.webp');
    const fBeamBlue = getHdMapFxImage('fx_solar_beam_blue.webp');

    // Warm atmospheric battle dim
    ctx.save();
    ctx.fillStyle = `rgba(34, 10, 4, ${(0.32 * env).toFixed(3)})`;
    ctx.fillRect(0, 0, canvasW, canvasH);
    ctx.restore();

    const isHeavenFire = spellId === 3;
    const isBlueMix = spellId === 1 || spellId === 3;

    for (let i = 0; i < sortedTargets.length; i++) {
      const t = sortedTargets[i];
      const stagger = (i % 5) * 0.035;
      const lp = clamp01((progress - stagger) / Math.max(0.25, 1 - stagger));
      if (lp <= 0) continue;
      const lIn = easeOutCubic(clamp01(lp / 0.24));
      const lOut = clamp01((1 - lp) / 0.28);
      const lAlpha = Math.min(lIn, lOut);

      const cx = ox + (t.x + 0.5) * tilePx;
      const cy = oy + (t.y + 0.55) * tilePx;

      ctx.save();
      ctx.globalCompositeOperation = 'lighter';

      // Ground scorch ring expanding outward
      if (fRing) {
        const rw = tilePx * (1.55 + 0.55 * lIn);
        const rh = rw * 0.6;
        ctx.globalAlpha = lAlpha * 0.9;
        ctx.drawImage(fRing, cx - rw / 2, cy - rh * 0.45, rw, rh);
      }

      // Blazing rising flame pillar
      const pillar = isBlueMix && i % 2 === 1 && fBlue ? fBlue : fRed;
      if (pillar) {
        const pw = tilePx * (1.35 + 0.25 * Math.sin(lp * Math.PI));
        const ph = tilePx * (2.5 + 0.65 * lIn) * (0.45 + 0.55 * lIn);
        ctx.globalAlpha = lAlpha * 0.94;
        ctx.drawImage(pillar, cx - pw / 2, cy - ph + tilePx * 0.44, pw, ph);
      }

      // #3 天火術: Diagonal orbital solar beams raining onto targets
      if (isHeavenFire) {
        const beam = i % 2 === 0 ? fBeamGold : fBeamBlue;
        if (beam && lp < 0.72) {
          const bp = clamp01(lp / 0.62);
          const bAlpha = Math.sin(bp * Math.PI) * 0.82;
          const bw = tilePx * 1.45;
          const bh = tilePx * 3.8;
          ctx.save();
          ctx.translate(cx, cy);
          ctx.rotate(-0.34);
          ctx.globalAlpha = bAlpha;
          const dropY = -bh * (1.25 - 0.55 * easeOutCubic(bp));
          ctx.drawImage(beam, -bw / 2, dropY, bw, bh);
          ctx.restore();
        }
      }

      // Rising additive embers
      for (let e = 0; e < 7; e++) {
        const es = seed + i * 31 + e * 13;
        const ex = cx + (hash01(es) - 0.5) * tilePx * 1.35;
        const ey = cy - (lp * tilePx * (1.4 + hash01(es + 3) * 1.4)) + (hash01(es + 7) - 0.5) * tilePx * 0.4;
        const er = Math.max(1.5, tilePx * (0.04 + hash01(es + 11) * 0.04));
        ctx.globalAlpha = lAlpha * (0.55 + 0.45 * hash01(es + 5));
        ctx.fillStyle = isBlueMix && i % 2 === 1 ? '#bae6fd' : '#fde047';
        ctx.beginPath();
        ctx.arc(ex, ey, er, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
    return;
  }

  // =========================================================================
  // 2. THUNDER & SERAPH MAGIC (#4..#7, #32 熾天使) — Realistic Forked Lightning Storm (NO skeleton!)
  // =========================================================================
  if (element === 'thunder') {
    const thNova = getHdMapFxImage('fx_thunder_nova.webp');
    const thHeavy = getHdMapFxImage('fx_bolt_heavy.webp');
    const thThin = getHdMapFxImage('fx_bolt_thin.webp');
    const isSeraph = spellId === 32;

    // Storm-cloud darken + sharp lightning strike flash pulses
    const strikePulse =
      Math.exp(-Math.pow((progress - 0.16) / 0.05, 2)) +
      0.85 * Math.exp(-Math.pow((progress - 0.44) / 0.055, 2)) +
      0.7 * Math.exp(-Math.pow((progress - 0.7) / 0.06, 2));

    ctx.save();
    ctx.fillStyle = `rgba(6, 14, 38, ${(0.52 * env).toFixed(3)})`;
    ctx.fillRect(0, 0, canvasW, canvasH);
    if (strikePulse > 0.05) {
      ctx.fillStyle = isSeraph
        ? `rgba(254, 249, 195, ${(0.22 * strikePulse).toFixed(3)})`
        : `rgba(186, 230, 253, ${(0.24 * strikePulse).toFixed(3)})`;
      ctx.fillRect(0, 0, canvasW, canvasH);
    }
    ctx.restore();

    // Discrete bolt-shape re-seed every ~75ms so bolts crackle realistically like high-voltage arcs
    const crackleBeat = Math.floor(progress * 14);

    for (let i = 0; i < sortedTargets.length; i++) {
      const t = sortedTargets[i];
      const stagger = (i % 4) * 0.04;
      const lp = clamp01((progress - stagger) / Math.max(0.28, 1 - stagger));
      if (lp <= 0) continue;
      const lIn = clamp01(lp / 0.14);
      const lOut = clamp01((1 - lp) / 0.25);
      const lAlpha = Math.min(lIn, lOut);

      const cx = ox + (t.x + 0.5) * tilePx;
      const cy = oy + (t.y + 0.55) * tilePx;

      // Ground high-voltage discharge ring
      if (thNova) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const nw = tilePx * (1.75 + 0.45 * easeOutCubic(lp));
        const nh = nw * 0.68;
        ctx.globalAlpha = lAlpha * (0.72 + 0.28 * Math.sin(lp * Math.PI * 4));
        ctx.drawImage(thNova, cx - nw / 2, cy - nh * 0.46, nw, nh);
        ctx.restore();
      }

      // Hand-painted heavy/thin lightning column + procedural forked high-voltage sky bolt
      const boltActive = lp < 0.82;
      if (boltActive) {
        const boltAlpha = lAlpha * (0.55 + 0.45 * Math.abs(Math.sin((lp * 6 + i * 0.7) * Math.PI)));
        const bImg = i % 2 === 0 ? thHeavy : thThin;
        if (bImg) {
          ctx.save();
          ctx.globalCompositeOperation = 'lighter';
          const bw = tilePx * (1.15 + 0.2 * hash01(seed + i + crackleBeat));
          const bh = Math.max(tilePx * 4.2, cy + tilePx * 0.5);
          ctx.globalAlpha = boltAlpha * 0.65;
          ctx.drawImage(bImg, cx - bw / 2, cy - bh + tilePx * 0.35, bw, bh);
          ctx.restore();
        }
        const skyX = cx + (hash01(seed + i * 17 + crackleBeat * 5) - 0.5) * tilePx * 1.4;
        drawForkedLightningBolt(
          ctx,
          skyX,
          Math.max(0, cy - tilePx * 6.5),
          cx,
          cy + tilePx * 0.1,
          seed + i * 97 + crackleBeat * 13,
          Math.max(2, tilePx * 0.065),
          boltAlpha,
          isSeraph
        );
      }

      // Flying electric sparks radiating from impact
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      for (let s = 0; s < 6; s++) {
        const ss = seed + i * 53 + s * 19;
        const ang = hash01(ss) * Math.PI * 2;
        const dist = tilePx * (0.25 + lp * (0.75 + hash01(ss + 2) * 0.6));
        const sx = cx + Math.cos(ang) * dist;
        const sy = cy + Math.sin(ang) * dist * 0.65 - lp * tilePx * 0.35;
        ctx.globalAlpha = lAlpha * 0.9;
        ctx.fillStyle = isSeraph ? '#fef08a' : '#e0f2fe';
        ctx.beginPath();
        ctx.arc(sx, sy, Math.max(1.4, tilePx * 0.038), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
    return;
  }

  // =========================================================================
  // 3. REDESIGNED EARTH MAGIC (#10 碎岩術, #11 地震術, #12 裂地術)
  //    Hand-painted shattering granite & magma spires erupting from the floor!
  // =========================================================================
  if (element === 'earth') {
    const eaImg = getHdMapFxImage('fx_earth_eruption.webp');

    // Subtle earthy dust haze
    ctx.save();
    ctx.fillStyle = `rgba(30, 18, 8, ${(0.26 * env).toFixed(3)})`;
    ctx.fillRect(0, 0, canvasW, canvasH);
    ctx.restore();

    const tierScale = spellId === 12 ? 1.2 : spellId === 11 ? 1.08 : 0.96;

    for (let i = 0; i < sortedTargets.length; i++) {
      const t = sortedTargets[i];
      const stagger = (i % 5) * 0.03;
      const lp = clamp01((progress - stagger) / Math.max(0.3, 1 - stagger));
      if (lp <= 0) continue;

      const cx = ox + (t.x + 0.5) * tilePx;
      const cy = oy + (t.y + 0.62) * tilePx;

      // Erupt sharply upward (`0..0.24`), hold trembling (`0.24..0.72`), crumble/subside (`0.72..1.0`)
      const erupt = lp < 0.28 ? easeOutBack(lp / 0.28) : lp > 0.74 ? 1 - clamp01((lp - 0.74) / 0.26) * 0.35 : 1;
      const fade = lp < 0.1 ? lp / 0.1 : lp > 0.76 ? clamp01((1 - lp) / 0.24) : 1;

      // Expanding ground shockwave dust ring
      ctx.save();
      const ringR = tilePx * (0.45 + 0.85 * easeOutCubic(clamp01(lp / 0.55))) * tierScale;
      ctx.globalAlpha = fade * (1 - lp * 0.75) * 0.55;
      ctx.strokeStyle = '#d6b98c';
      ctx.lineWidth = Math.max(2, tilePx * 0.06);
      ctx.beginPath();
      ctx.ellipse(cx, cy + tilePx * 0.08, ringR, ringR * 0.45, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();

      // Hand-painted shattering granite & magma spire eruption (alternating mirror flip per target!)
      if (eaImg) {
        const sizeW = tilePx * 2.1 * tierScale;
        const sizeH = sizeW * (eaImg.naturalHeight / Math.max(1, eaImg.naturalWidth));
        const curH = sizeH * Math.max(0.05, erupt);
        const curW = sizeW * (0.85 + 0.15 * Math.min(1, erupt));
        const flip = i % 2 === 1 ? -1 : 1;
        const tremorX = lp > 0.15 && lp < 0.78 ? Math.sin((progress * 42 + i) * Math.PI) * tilePx * 0.035 : 0;

        ctx.save();
        ctx.globalAlpha = fade;
        ctx.translate(cx + tremorX, cy + tilePx * 0.26);
        ctx.scale(flip, 1);
        ctx.drawImage(eaImg, -curW / 2, -curH * 0.82, curW, curH);
        ctx.restore();
      }

      // Flying rock shards arcing outward with gravity
      ctx.save();
      for (let d = 0; d < 6; d++) {
        const ds = seed + i * 43 + d * 11;
        const vx = (hash01(ds) - 0.5) * tilePx * 2.0;
        const vy0 = -(1.2 + hash01(ds + 2) * 1.4) * tilePx;
        const g = 2.9 * tilePx;
        const dx = cx + vx * lp;
        const dy = cy + vy0 * lp + 0.5 * g * lp * lp;
        const sz = Math.max(2, tilePx * (0.055 + hash01(ds + 5) * 0.055));
        ctx.globalAlpha = fade * 0.92;
        ctx.fillStyle = d % 3 === 0 ? '#f97316' : '#78716c';
        ctx.fillRect(dx - sz / 2, dy - sz / 2, sz, sz);
      }
      ctx.restore();
    }
    return;
  }

  // =========================================================================
  // 4. STANDALONE DARK MAGIC (#9 咒殺術) — Dedicated Crimson-Violet Abyssal Vortex
  // =========================================================================
  if (element === 'dark') {
    const dkVortex = getHdMapFxImage('fx_dark_curse_vortex.webp');
    const dkFog = getHdMapFxImage('fx_curse_fog.webp');

    // Deep abyssal dim
    ctx.save();
    ctx.fillStyle = `rgba(14, 4, 26, ${(0.52 * env).toFixed(3)})`;
    ctx.fillRect(0, 0, canvasW, canvasH);
    ctx.restore();

    for (let i = 0; i < sortedTargets.length; i++) {
      const t = sortedTargets[i];
      const cx = ox + (t.x + 0.5) * tilePx;
      const cy = oy + (t.y + 0.5) * tilePx;

      // Phase 1 (0..0.35): Vortex & rune circle expand; Phase 2 (0.35..0.78): Intense swirl & constrict; Phase 3: Implode/fade
      const expand = easeOutCubic(clamp01(progress / 0.32));
      const implosion = progress > 0.72 ? clamp01((progress - 0.72) / 0.28) : 0;
      const scalePulse = (0.55 + 0.52 * expand) * (1 - implosion * 0.45);
      const alpha = Math.min(clamp01(progress / 0.14), clamp01((1 - progress) / 0.22));

      ctx.save();
      ctx.globalCompositeOperation = 'lighter';

      // Curling curse mist aura
      if (dkFog) {
        const fw = tilePx * 3.1 * scalePulse;
        const fh = tilePx * 2.4 * scalePulse;
        ctx.globalAlpha = alpha * 0.72;
        ctx.drawImage(dkFog, cx - fw / 2, cy - fh * 0.52, fw, fh);
      }

      // Dedicated hand-painted crimson-violet arcane rune & abyssal vortex
      if (dkVortex) {
        const vw = tilePx * 3.2 * scalePulse;
        const vh = vw;
        ctx.save();
        ctx.translate(cx, cy - tilePx * 0.12);
        ctx.rotate(progress * 0.45 * (i % 2 === 0 ? 1 : -1));
        ctx.globalAlpha = alpha * 0.96;
        ctx.drawImage(dkVortex, -vw / 2, -vh / 2, vw, vh);
        ctx.restore();
      }

      // Spiraling violet-crimson death wisps pulled inward
      for (let w = 0; w < 10; w++) {
        const ws = seed + i * 37 + w * 17;
        const baseAng = hash01(ws) * Math.PI * 2 + progress * 4.5;
        const rad = tilePx * (1.45 * (1 - progress * 0.78) + 0.15 * Math.sin(progress * Math.PI * 3 + w));
        const wx = cx + Math.cos(baseAng) * rad;
        const wy = cy + Math.sin(baseAng) * rad * 0.65 - progress * tilePx * 0.3;
        ctx.globalAlpha = alpha * 0.88;
        ctx.fillStyle = w % 2 === 0 ? '#e879f9' : '#f43f5e';
        ctx.beginPath();
        ctx.arc(wx, wy, Math.max(1.5, tilePx * 0.045), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
    return;
  }

  // =========================================================================
  // 5. HOLY MAGIC (#8 聖光彈) — Descending Celestial Light Pillar + Radiant Halo (when battle anim is Off)
  // =========================================================================
  if (element === 'holy') {
    const hPillar = getHdMapFxImage('fx_divine_pillar.webp');
    const hNova = getHdMapFxImage('fx_holy_nova.webp');

    ctx.save();
    ctx.fillStyle = `rgba(18, 22, 42, ${(0.34 * env).toFixed(3)})`;
    ctx.fillRect(0, 0, canvasW, canvasH);
    ctx.restore();

    for (let i = 0; i < sortedTargets.length; i++) {
      const t = sortedTargets[i];
      const cx = ox + (t.x + 0.5) * tilePx;
      const cy = oy + (t.y + 0.55) * tilePx;
      const lIn = easeOutCubic(clamp01(progress / 0.22));
      const lOut = clamp01((1 - progress) / 0.25);
      const alpha = Math.min(lIn, lOut);

      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      if (hNova) {
        const nw = tilePx * (1.8 + 0.5 * lIn);
        const nh = nw * 0.72;
        ctx.globalAlpha = alpha * 0.88;
        ctx.drawImage(hNova, cx - nw / 2, cy - nh * 0.45, nw, nh);
      }
      if (hPillar) {
        const pw = tilePx * (1.45 + 0.2 * Math.sin(progress * Math.PI));
        const ph = Math.max(tilePx * 4.4, cy + tilePx * 0.6);
        ctx.globalAlpha = alpha * 0.94;
        ctx.drawImage(hPillar, cx - pw / 2, cy - ph + tilePx * 0.35, pw, ph);
      }
      ctx.restore();
    }
    return;
  }

  // =========================================================================
  // 6. POISON DAMAGE TICK — Rising Toxic Green Vapor Clouds & Acid Bubbles (~320ms)
  // =========================================================================
  if (element === 'poison_tick') {
    for (let i = 0; i < sortedTargets.length; i++) {
      const t = sortedTargets[i];
      const cx = ox + (t.x + 0.5) * tilePx;
      const cy = oy + (t.y + 0.65) * tilePx;
      const fade = Math.min(clamp01(progress / 0.18), clamp01((1 - progress) / 0.35));

      ctx.save();
      // Subtle toxic green ground glow beneath feet
      const glow = ctx.createRadialGradient(cx, cy, tilePx * 0.05, cx, cy, tilePx * 0.65);
      glow.addColorStop(0, `rgba(132, 204, 22, ${(0.48 * fade).toFixed(3)})`);
      glow.addColorStop(1, 'rgba(22, 101, 52, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.ellipse(cx, cy, tilePx * 0.65, tilePx * 0.32, 0, 0, Math.PI * 2);
      ctx.fill();

      // 7 rising translucent emerald/lime vapor wisps drifting upward with gentle sway
      for (let v = 0; v < 7; v++) {
        const vs = seed + i * 29 + v * 13;
        const localP = clamp01((progress - v * 0.04) / 0.78);
        if (localP <= 0) continue;
        const vFade = Math.sin(localP * Math.PI);
        const sway = Math.sin(localP * Math.PI * 2.2 + hash01(vs) * 6.28) * tilePx * 0.14;
        const vx = cx + (hash01(vs + 1) - 0.5) * tilePx * 0.72 + sway;
        const vy = cy - localP * tilePx * (0.85 + hash01(vs + 2) * 0.55);
        const vr = tilePx * (0.14 + localP * 0.16 + hash01(vs + 3) * 0.08);
        const puff = ctx.createRadialGradient(vx, vy, vr * 0.1, vx, vy, vr);
        puff.addColorStop(0, `rgba(190, 242, 100, ${(0.58 * vFade).toFixed(3)})`);
        puff.addColorStop(0.55, `rgba(74, 222, 128, ${(0.34 * vFade).toFixed(3)})`);
        puff.addColorStop(1, 'rgba(22, 101, 52, 0)');
        ctx.fillStyle = puff;
        ctx.beginPath();
        ctx.arc(vx, vy, vr, 0, Math.PI * 2);
        ctx.fill();
      }

      // 5 crisp bubbling acid-green droplets popping upward
      ctx.globalCompositeOperation = 'lighter';
      for (let b = 0; b < 5; b++) {
        const bs = seed + i * 53 + b * 17;
        const bp = clamp01((progress - b * 0.06) / 0.72);
        if (bp <= 0) continue;
        const bx = cx + (hash01(bs) - 0.5) * tilePx * 0.66;
        const by = cy - bp * tilePx * (0.75 + hash01(bs + 4) * 0.45);
        const br = Math.max(1.8, tilePx * (0.045 + hash01(bs + 7) * 0.035));
        ctx.globalAlpha = Math.sin(bp * Math.PI) * 0.85;
        ctx.strokeStyle = '#d9f99d';
        ctx.fillStyle = 'rgba(132, 204, 22, 0.55)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(bx, by, br, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();
    }
  }
}
