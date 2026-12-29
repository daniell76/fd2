import type { SoundEngine } from '../audio/soundEngine';
import type { AssetManager } from '../engine/assets';
import { getTerrainInfo } from '../engine/tactical';
import { decodeGlyphsToText, getLocale, getLocalizedSpeakerName, onLocaleChange, tr } from '../i18n';
import type { BattleUnit, ChapterData, CombatOutcome, DialogueSegment, LevelUpGain, SpellDef } from '../types';
import {
  buildCasterChantOnlyTimeline,
  buildMagicSequenceTimeline,
  buildPhysicalStrikeTimeline,
  getUnitMoveCapabilities,
  isCutawayAttackMagic,
  isSummonCutawaySpell,
  renderTimelineStep,
  type CombatantSpec,
  type MagicTargetEntry,
  type TimelineStep,
} from './battleStage';
import { ensureHdSpellAssets, HD_SPELL_ASSET_VERSION } from './hdSpellVfx';
import {
  ensureVfxManifestLoaded,
  loadTerrainBgIntoVfxAssets,
  loadUnitSlotIntoVfxAssets,
  Modern25DCombatRenderer,
} from './vfxLab';

export class CutscenePlayer {
  private speedMode: 1 | 2 | 0 = 1; // 1 = 1x, 2 = 2x, 0 = Instant

  constructor(
    private assets: AssetManager,
    private sound: SoundEngine
  ) {}

  getSpeedLabel(): string {
    return this.speedMode === 1 ? 'Anim: 1x' : this.speedMode === 2 ? 'Anim: 2x' : 'Anim: Instant';
  }

  isInstantMode(): boolean {
    return this.speedMode === 0;
  }

  getTickScale(): number {
    return this.speedMode === 2 ? 0.5 : this.speedMode === 0 ? 0.45 : 1;
  }

  cycleSpeed(): string {
    this.speedMode = this.speedMode === 1 ? 2 : this.speedMode === 2 ? 0 : 1;
    return this.getSpeedLabel();
  }

  private async runTimelineOnCanvas(
    steps: TimelineStep[],
    bgId: number,
    backdropEl: HTMLElement,
    canvas: HTMLCanvasElement,
    skipBtn: HTMLButtonElement
  ): Promise<void> {
    if (steps.length === 0) return;

    backdropEl.classList.remove('hidden');
    const syncStageResolution = () => {
      const targetW = this.assets.isHdMode() ? 1920 : 320;
      const targetH = this.assets.isHdMode() ? 1200 : 200;
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
    };
    syncStageResolution();
    const ctx = canvas.getContext('2d')!;
    ctx.imageSmoothingEnabled = this.assets.isHdMode();

    let skipped = false;
    const onSkip = () => {
      skipped = true;
    };
    skipBtn.addEventListener('click', onSkip, { once: true });

    const speedMult = this.speedMode === 2 ? 0.5 : 1;
    const tickMs = 55 * speedMult;

    // Precompute cumulative tick end-boundaries so playback is 100% locked to wall-clock `tickMs`
    // (identical to `gallery.ts` `animLoop`, eliminating per-step rAF / VSync overshoot accumulation!)
    const cumTicks: number[] = new Array(steps.length);
    let totalTicks = 0;
    for (let i = 0; i < steps.length; i++) {
      totalTicks += Math.max(1, steps[i].delay);
      cumTicks[i] = totalTicks;
    }

    await new Promise<void>((resolve) => {
      let animStartMs: number | null = null;
      let highestTriggeredStep = -1;
      let lastRenderedStep = -1;
      let lastIdleBucket = -1;

      const triggerSfxUpTo = (targetStepIdx: number) => {
        for (let s = highestTriggeredStep + 1; s <= targetStepIdx; s++) {
          const trig = steps[s]?.sfxTrigger;
          if (trig) {
            this.sound.playSfx(trig);
          }
        }
        if (targetStepIdx > highestTriggeredStep) {
          highestTriggeredStep = targetStepIdx;
        }
      };

      // Render Step 0 immediately so there isn't even a 1-frame blank canvas on open
      triggerSfxUpTo(0);
      renderTimelineStep(ctx, this.assets, bgId, steps[0], Math.floor(performance.now() / 180), steps[1], 0);
      lastRenderedStep = 0;

      const frame = (now: number) => {
        if (skipped) {
          resolve();
          return;
        }
        syncStageResolution();
        if (animStartMs === null) {
          animStartMs = now;
        }
        const elapsedTicks = (now - animStartMs) / tickMs;
        if (elapsedTicks >= totalTicks) {
          triggerSfxUpTo(steps.length - 1);
          renderTimelineStep(ctx, this.assets, bgId, steps[steps.length - 1], Math.floor(now / 180));
          resolve();
          return;
        }

        let stepIdx = 0;
        while (stepIdx < steps.length - 1 && elapsedTicks >= cumTicks[stepIdx]) {
          stepIdx++;
        }

        triggerSfxUpTo(stepIdx);
        const idleBucket = Math.floor(now / 180);
        const isHd = this.assets.isHdMode();
        if (isHd || stepIdx !== lastRenderedStep || idleBucket !== lastIdleBucket) {
          const prevCum = stepIdx > 0 ? cumTicks[stepIdx - 1] : 0;
          const stepDur = Math.max(1, cumTicks[stepIdx] - prevCum);
          const subProgress = isHd ? Math.max(0, Math.min(1, (elapsedTicks - prevCum) / stepDur)) : 0;
          renderTimelineStep(
            ctx,
            this.assets,
            bgId,
            steps[stepIdx],
            idleBucket,
            steps[stepIdx + 1],
            subProgress
          );
          lastRenderedStep = stepIdx;
          lastIdleBucket = idleBucket;
        }
        requestAnimationFrame(frame);
      };

      requestAnimationFrame(frame);
    });

    skipBtn.removeEventListener('click', onSkip);
    backdropEl.classList.add('hidden');
  }

  /**
   * Plays live campaign physical combat using the 121/121 Vanillaware-style 2.5D HD Combat Renderer
   * (`Modern25DCombatRenderer`) when HD Remastered Edition is active.
   * Returns `false` (triggering seamless fallback to `runTimelineOnCanvas`) if either unit is not
   * in the 121-unit HD manifest (e.g., defenseless villagers `#133–#135`) or if loading fails.
   */
  /** Returns pre-level-up display stats when `resolveCombat`/`resolveSpellCast` already applied a level-up before the cutscene plays. */
  private getPreLevelUpStats(
    u: BattleUnit,
    levelUp?: LevelUpGain | null
  ): { level: number; maxHp: number; maxMp: number; hp: number; mp: number } {
    if (levelUp && u.faction === 'player') {
      const maxHp = Math.max(1, u.maxHp - levelUp.hp);
      const maxMp = Math.max(0, u.maxMp - levelUp.mp);
      return {
        level: Math.max(1, u.level - 1),
        maxHp,
        maxMp,
        hp: Math.max(0, Math.min(maxHp, u.hp - levelUp.hp)),
        mp: Math.max(0, Math.min(maxMp, u.mp - levelUp.mp)),
      };
    }
    return { level: u.level, maxHp: u.maxHp, maxMp: u.maxMp, hp: u.hp, mp: u.mp };
  }

  private async playHd25DCombatCutscene(
    outcome: CombatOutcome,
    backdropEl: HTMLElement,
    canvas: HTMLCanvasElement,
    skipBtn: HTMLButtonElement
  ): Promise<boolean> {
    if (outcome.strikes.length === 0) return false;

    // Support both standard Hero/Ally vs. Enemy battles AND scripted Player vs. Ally trial duels (e.g. Ch 25 Thor vs. `#104 火龍`)!
    let atkIsHeroSide = outcome.attacker.faction !== 'enemy';
    let defIsHeroSide = outcome.defender.faction !== 'enemy';
    if (atkIsHeroSide === defIsHeroSide) {
      if (outcome.attacker.faction === 'player' && outcome.defender.faction !== 'player') {
        atkIsHeroSide = true;
        defIsHeroSide = false;
      } else if (outcome.defender.faction === 'player' && outcome.attacker.faction !== 'player') {
        atkIsHeroSide = false;
        defIsHeroSide = true;
      } else {
        return false;
      }
    }

    const rightUnit = atkIsHeroSide ? outcome.attacker : outcome.defender;
    const leftUnit = atkIsHeroSide ? outcome.defender : outcome.attacker;

    let vfxAssets;
    try {
      vfxAssets = await ensureVfxManifestLoaded(this.assets);
    } catch {
      return false;
    }

    const rightEntry =
      vfxAssets.manifestUnits.find((u) => u.uid === rightUnit.uid && u.side === 'player') ??
      vfxAssets.manifestUnits.find((u) => u.uid === rightUnit.uid);
    const leftEntry =
      vfxAssets.manifestUnits.find((u) => u.uid === leftUnit.uid && u.side === 'enemy') ??
      vfxAssets.manifestUnits.find((u) => u.uid === leftUnit.uid);
    if (!rightEntry || !leftEntry) {
      return false;
    }

    const rightBgId = (atkIsHeroSide ? outcome.atkTaiId : outcome.defTaiId) || outcome.bgId || 4;
    const leftBgId = (atkIsHeroSide ? outcome.defTaiId : outcome.atkTaiId) || outcome.bgId || 4;

    try {
      await Promise.all([
        loadUnitSlotIntoVfxAssets(this.assets, vfxAssets, 'player', rightEntry),
        loadUnitSlotIntoVfxAssets(this.assets, vfxAssets, 'enemy', leftEntry),
        loadTerrainBgIntoVfxAssets(vfxAssets, 'hero', rightBgId),
        loadTerrainBgIntoVfxAssets(vfxAssets, 'enemy', leftBgId),
      ]);
    } catch {
      return false;
    }

    const isBossDuel = Boolean(outcome.attacker.isBoss || outcome.defender.isBoss);
    const prevSourceIdx = this.sound.getCurrentSourceIndex();
    const prevLoop = this.sound.isCurrentLooping();
    if (isBossDuel && prevSourceIdx !== 18) {
      this.sound.playBgmBySourceIndex(18);
    }

    const windowEl = canvas.closest('.cutscene-window');
    canvas.classList.add('hd-25d-stage');
    windowEl?.classList.add('hd-25d-stage');
    canvas.width = 1600;
    canvas.height = 900;
    const ctx = canvas.getContext('2d')!;
    ctx.imageSmoothingEnabled = true;
    backdropEl.classList.remove('hidden');

    let skipped = false;
    const onSkip = () => {
      skipped = true;
    };
    skipBtn.addEventListener('click', onSkip, { once: true });

    const renderer = new Modern25DCombatRenderer(vfxAssets, this.sound);
    const speedScale = this.speedMode === 2 ? 2.0 : 1.0;

    let rightHp = atkIsHeroSide ? outcome.attackerStartHp : outcome.defenderStartHp;
    let leftHp = atkIsHeroSide ? outcome.defenderStartHp : outcome.attackerStartHp;
    const rightPre = this.getPreLevelUpStats(rightUnit, outcome.levelUp);
    const leftPre = this.getPreLevelUpStats(leftUnit, outcome.levelUp);

    try {
      for (const strike of outcome.strikes) {
        if (skipped) break;
        const actorSide: 'right' | 'left' = strike.fromAttacker === atkIsHeroSide ? 'right' : 'left';
        const preTargetHp = actorSide === 'right' ? leftHp : rightHp;
        const effectiveDamage = strike.hit ? Math.max(0, preTargetHp - strike.targetHpAfter) : 0;

        renderer.startCampaignStrike({
          actorSide,
          hit: strike.hit,
          crit: strike.crit,
          damage: effectiveDamage,
          rightName: rightUnit.nameZh,
          rightLevel: rightPre.level,
          rightMaxHp: rightPre.maxHp,
          rightHp,
          rightMaxMp: rightPre.maxMp,
          rightMp: rightPre.mp,
          leftName: leftUnit.nameZh,
          leftLevel: leftPre.level,
          leftMaxHp: leftPre.maxHp,
          leftHp,
          leftMaxMp: leftPre.maxMp,
          leftMp: leftPre.mp,
          targetHpAfter: strike.targetHpAfter,
        });

        await new Promise<void>((resolve) => {
          let lastMs: number | null = null;
          // Draw initial frame immediately so there is never a blank frame on open
          renderer.stepAndRender(ctx, 0, false);

          const tick = (now: number) => {
            if (skipped) {
              resolve();
              return;
            }
            const rawDt = lastMs === null ? 16 : Math.max(0, now - lastMs);
            lastMs = now;
            renderer.stepAndRender(ctx, rawDt * speedScale, false);
            if (renderer.isFinished()) {
              renderer.snapCampaignTargetHp();
              renderer.stepAndRender(ctx, 0, false);
              resolve();
              return;
            }
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        });

        if (actorSide === 'right') {
          leftHp = strike.targetHpAfter;
        } else {
          rightHp = strike.targetHpAfter;
        }
      }
    } finally {
      skipBtn.removeEventListener('click', onSkip);
      backdropEl.classList.add('hidden');
      canvas.classList.remove('hd-25d-stage');
      windowEl?.classList.remove('hd-25d-stage');
      if (isBossDuel && prevSourceIdx > 0 && prevSourceIdx !== 18) {
        this.sound.playBgmBySourceIndex(prevSourceIdx, prevLoop);
      }
    }

    return true;
  }

  /**
   * Plays a multi-target `#113 光束砲座` (`#79 光束炮`) piercing laser beam cutscene:
   *  - Fires the cannon ONCE on Target 0 (Stage 1 Launch -> Stage 2 Beam Transit -> Stage 3 Target Hit),
   *  - Then loops cleanly through Targets 1..N-1 with Stage 2 Beam Transit -> Stage 3 Target Hit
   *    (matching `#30 音速刃` Midi's Sonic Blade and `#24 破龍擊` Thor's Dragon Slayer!).
   */
  async playLaserCannonBeamCutscene(
    outcomes: CombatOutcome[],
    backdropEl: HTMLElement,
    canvas: HTMLCanvasElement,
    skipBtn: HTMLButtonElement
  ): Promise<void> {
    if (outcomes.length === 0) return;
    if (this.speedMode === 0) {
      const anyHit = outcomes.some((o) => o.strikes.some((s) => s.hit));
      this.sound.playSfx(anyHit ? 'hit' : 'miss');
      return;
    }

    if (this.assets.isHdMode()) {
      const playedHd = await this.playHd25DLaserCannonBeamCutscene(outcomes, backdropEl, canvas, skipBtn);
      if (playedHd) return;
    }

    // Classic 1995 DOS fallback: play outcomes in sequence
    for (const o of outcomes) {
      await this.playCombatCutscene(o, backdropEl, canvas, skipBtn);
    }
  }

  private async playHd25DLaserCannonBeamCutscene(
    outcomes: CombatOutcome[],
    backdropEl: HTMLElement,
    canvas: HTMLCanvasElement,
    skipBtn: HTMLButtonElement
  ): Promise<boolean> {
    const first = outcomes[0];
    if (!first) return false;
    const actor = first.attacker;
    const atkIsHeroSide = actor.faction !== 'enemy';

    let vfxAssets;
    try {
      vfxAssets = await ensureVfxManifestLoaded(this.assets);
    } catch {
      return false;
    }

    const actorEntry =
      vfxAssets.manifestUnits.find((u) => u.uid === actor.uid && u.side === (atkIsHeroSide ? 'player' : 'enemy')) ??
      vfxAssets.manifestUnits.find((u) => u.uid === actor.uid);
    if (!actorEntry) return false;

    const targetEntries = outcomes.map((o) => {
      const def = o.defender;
      const defSide: 'player' | 'enemy' = def.faction !== 'enemy' ? 'player' : 'enemy';
      return (
        vfxAssets.manifestUnits.find((u) => u.uid === def.uid && u.side === defSide) ??
        vfxAssets.manifestUnits.find((u) => u.uid === def.uid) ??
        null
      );
    });
    if (targetEntries.some((e) => !e)) return false;

    const actorBgId = first.atkTaiId || first.bgId || 4;
    try {
      await Promise.all([
        loadUnitSlotIntoVfxAssets(this.assets, vfxAssets, atkIsHeroSide ? 'player' : 'enemy', actorEntry),
        loadTerrainBgIntoVfxAssets(vfxAssets, atkIsHeroSide ? 'hero' : 'enemy', actorBgId),
      ]);
    } catch {
      return false;
    }

    const windowEl = canvas.closest('.cutscene-window');
    canvas.classList.add('hd-25d-stage');
    windowEl?.classList.add('hd-25d-stage');
    canvas.width = 1600;
    canvas.height = 900;
    const ctx = canvas.getContext('2d')!;
    ctx.imageSmoothingEnabled = true;
    backdropEl.classList.remove('hidden');

    let skipped = false;
    const onSkip = () => {
      skipped = true;
    };
    skipBtn.addEventListener('click', onSkip, { once: true });

    const renderer = new Modern25DCombatRenderer(vfxAssets, this.sound);
    const speedScale = this.speedMode === 2 ? 2.0 : 1.0;

    try {
      for (let i = 0; i < outcomes.length; i++) {
        if (skipped) break;
        const outcome = outcomes[i];
        const target = outcome.defender;
        const targetEntry = targetEntries[i]!;
        const targetBgId = outcome.defTaiId || outcome.bgId || 4;

        await Promise.all([
          loadUnitSlotIntoVfxAssets(this.assets, vfxAssets, atkIsHeroSide ? 'enemy' : 'player', targetEntry),
          loadTerrainBgIntoVfxAssets(vfxAssets, atkIsHeroSide ? 'enemy' : 'hero', targetBgId),
        ]);

        const strike = outcome.strikes.find((s) => s.fromAttacker) ?? outcome.strikes[0];
        if (!strike) continue;

        const rightUnit = atkIsHeroSide ? actor : target;
        const leftUnit = atkIsHeroSide ? target : actor;
        const rightStartHp = atkIsHeroSide ? outcome.attackerStartHp : outcome.defenderStartHp;
        const leftStartHp = atkIsHeroSide ? outcome.defenderStartHp : outcome.attackerStartHp;
        const effectiveBarDrain = strike.hit ? Math.max(0, outcome.defenderStartHp - strike.targetHpAfter) : 0;

        renderer.startCampaignStrike({
          actorSide: atkIsHeroSide ? 'right' : 'left',
          hit: strike.hit,
          crit: strike.crit,
          damage: effectiveBarDrain,
          rightName: rightUnit.nameZh,
          rightLevel: rightUnit.level,
          rightMaxHp: rightUnit.maxHp,
          rightHp: rightStartHp,
          rightMaxMp: rightUnit.maxMp,
          rightMp: rightUnit.mp,
          leftName: leftUnit.nameZh,
          leftLevel: leftUnit.level,
          leftMaxHp: leftUnit.maxHp,
          leftHp: leftStartHp,
          leftMaxMp: leftUnit.maxMp,
          leftMp: leftUnit.mp,
          targetHpAfter: strike.targetHpAfter,
          rangedSkipLaunch: i > 0,
        });

        await new Promise<void>((resolve) => {
          let lastMs: number | null = null;
          renderer.stepAndRender(ctx, 0, false);
          const tick = (now: number) => {
            if (skipped) {
              resolve();
              return;
            }
            const rawDt = lastMs === null ? 16 : Math.max(0, now - lastMs);
            lastMs = now;
            renderer.stepAndRender(ctx, rawDt * speedScale, false);
            if (renderer.isFinished()) {
              renderer.snapCampaignTargetHp();
              renderer.stepAndRender(ctx, 0, false);
              resolve();
              return;
            }
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        });
      }
    } finally {
      skipBtn.removeEventListener('click', onSkip);
      canvas.classList.remove('hd-25d-stage');
      windowEl?.classList.remove('hd-25d-stage');
      backdropEl.classList.add('hidden');
    }
    return true;
  }

  async playCombatCutscene(
    outcome: CombatOutcome,
    backdropEl: HTMLElement,
    canvas: HTMLCanvasElement,
    skipBtn: HTMLButtonElement
  ): Promise<void> {
    if (this.speedMode === 0) {
      const anyHit = outcome.strikes.some((s) => s.hit);
      this.sound.playSfx(anyHit ? 'hit' : 'miss');
      return;
    }

    // In HD Remastered Edition, play the full 121/121 2.5D Vanillaware Combat Renderer (with Crit Cut-Ins,
    // 3-stage ranged cutaways, stationary beams, and authentic DOS SFX), falling back cleanly if needed.
    if (this.assets.isHdMode()) {
      const playedHd = await this.playHd25DCombatCutscene(outcome, backdropEl, canvas, skipBtn);
      if (playedHd) return;
    }

    // In FD2.EXE (`fn_100972` & `fn_100228`), ALL weapon attacks (melee, 2..3-tile reach/breath, bows, and `#113` laser cannon)
    // ALWAYS load `3*uid + 1` (`attack`), NEVER `3*uid + 2` (`ranged`, which is exclusively Special Techniques `fn_95980` or Magic Casting `fn_108289`)!
    const atkActionSlot: 'attack' = 'attack';

    const [atkIdle, atkAct, defIdle, defAct] = await Promise.all([
      this.assets.loadUnitFigAni(outcome.attacker.uid, 'idle'),
      this.assets.loadUnitFigAni(outcome.attacker.uid, atkActionSlot),
      this.assets.loadUnitFigAni(outcome.defender.uid, 'idle'),
      this.assets.loadUnitFigAni(outcome.defender.uid, 'attack'),
    ]);

    // Exact pre-combat HPs & pre-level-up stats for live bar drain animation (never inflated by post-battle level-up!)
    let dispAtkHp = outcome.attackerStartHp;
    let dispDefHp = outcome.defenderStartHp;
    const atkPre = this.getPreLevelUpStats(outcome.attacker, outcome.levelUp);
    const defPre = this.getPreLevelUpStats(outcome.defender, outcome.levelUp);

    const atkSpec: CombatantSpec = {
      uid: outcome.attacker.uid,
      nameZh: outcome.attacker.nameZh,
      nameGlyphs: outcome.attacker.nameGlyphs,
      portraitId: outcome.attacker.portraitId,
      spriteGroup: outcome.attacker.spriteGroup,
      isHeroSide: outcome.attacker.faction !== 'enemy',
      level: atkPre.level,
      maxHp: atkPre.maxHp,
      startHp: dispAtkHp,
      maxMp: atkPre.maxMp,
      startMp: atkPre.mp,
      taiId: outcome.atkTaiId,
    };

    const defSpec: CombatantSpec = {
      uid: outcome.defender.uid,
      nameZh: outcome.defender.nameZh,
      nameGlyphs: outcome.defender.nameGlyphs,
      portraitId: outcome.defender.portraitId,
      spriteGroup: outcome.defender.spriteGroup,
      isHeroSide: outcome.defender.faction !== 'enemy',
      level: defPre.level,
      maxHp: defPre.maxHp,
      startHp: dispDefHp,
      maxMp: defPre.maxMp,
      startMp: defPre.mp,
      taiId: outcome.defTaiId,
    };

    const allSteps: TimelineStep[] = [];
    for (const strike of outcome.strikes) {
      const fromAtk = strike.fromAttacker;
      const preStrikeTargetHp = fromAtk ? dispDefHp : dispAtkHp;
      const effectiveBarDrain = strike.hit ? Math.max(0, preStrikeTargetHp - strike.targetHpAfter) : 0;
      const strikeSteps = buildPhysicalStrikeTimeline({
        bgId: outcome.bgId,
        actor: fromAtk ? atkSpec : defSpec,
        target: fromAtk ? defSpec : atkSpec,
        actorIdle: fromAtk ? atkIdle : defIdle,
        actorAct: fromAtk ? atkAct : defAct,
        targetIdle: fromAtk ? defIdle : atkIdle,
        hit: strike.hit,
        crit: strike.crit,
        totalDamage: effectiveBarDrain,
        actorCurHp: fromAtk ? dispAtkHp : dispDefHp,
        targetStartHp: preStrikeTargetHp,
      });
      allSteps.push(...strikeSteps);
      if (fromAtk) dispDefHp = strike.targetHpAfter;
      else dispAtkHp = strike.targetHpAfter;
    }

    // Authentic `FD2.EXE` `fn_89499` (`Obj1 + 89525` & `89652`):
    // If either combatant is a Boss (`isBoss`), switch cutaway BGM to `FDMUS[18]` (`fn_88439(18, 0)`) and restore on exit!
    const isBossDuel = Boolean(outcome.attacker.isBoss || outcome.defender.isBoss);
    const prevSourceIdx = this.sound.getCurrentSourceIndex();
    const prevLoop = this.sound.isCurrentLooping();
    if (isBossDuel && prevSourceIdx !== 18) {
      this.sound.playBgmBySourceIndex(18);
    }
    try {
      await this.runTimelineOnCanvas(allSteps, outcome.bgId, backdropEl, canvas, skipBtn);
    } finally {
      if (isBossDuel && prevSourceIdx > 0 && prevSourceIdx !== 18) {
        this.sound.playBgmBySourceIndex(prevSourceIdx, prevLoop);
      }
    }
  }

  /**
   * Plays the authentic Flame Dragon II Magic / Multi-Target Spell Cutscene:
   *  1. Caster performs spell chant on their screen;
   *  2. Each affected target slides horizontally onto the target screen one-by-one while the spell effect plays!
   */
  async playMagicCutscene(
    caster: BattleUnit,
    spell: SpellDef,
    affected: { unit: BattleUnit; amount: number; isHeal: boolean; preHp: number }[],
    chapter: ChapterData,
    backdropEl: HTMLElement,
    canvas: HTMLCanvasElement,
    skipBtn: HTMLButtonElement,
    casterLevelUp?: LevelUpGain | null
  ): Promise<void> {
    if (affected.length === 0) return;
    // In FD2.EXE (L21470 / L54292), map-only earth spells (#10..#12 碎岩/地震/裂地) and non-attacking
    // heal/support/status spells (#13..#23, #25..#27, #33..#35) execute directly on the tactical map
    // without entering the 320x200 cutaway battle stage (`Func_108221`).
    if (this.speedMode === 0 || (!isCutawayAttackMagic(spell) && !isSummonCutawaySpell(spell))) {
      this.sound.playSfx(spell.targetType === 'ally' ? 'heal' : 'magic');
      return;
    }

    if (this.assets.isHdMode()) {
      const playedHd = await this.playHd25DMagicCutscene(
        caster,
        spell,
        affected,
        chapter,
        backdropEl,
        canvas,
        skipBtn,
        casterLevelUp
      );
      if (playedHd) return;
      await ensureHdSpellAssets(HD_SPELL_ASSET_VERSION);
    }

    const casterTerrain = getTerrainInfo(chapter, caster.x, caster.y);
    const caps = getUnitMoveCapabilities(caster.uid, this.assets.gameData, caster.faction !== 'enemy');
    const castSlot = caps.magicCastSlot ?? 'attack';

    const [casterIdle, casterCast] = await Promise.all([
      this.assets.loadUnitFigAni(caster.uid, 'idle'),
      this.assets.loadUnitFigAni(caster.uid, castSlot),
    ]);

    const casterPreMp = Math.min(caster.maxMp, caster.mp + Math.max(0, spell.mpCost ?? 0));
    const casterSpec: CombatantSpec = {
      uid: caster.uid,
      nameZh: caster.nameZh,
      nameGlyphs: caster.nameGlyphs,
      portraitId: caster.portraitId,
      spriteGroup: caster.spriteGroup,
      isHeroSide: caster.faction !== 'enemy',
      level: caster.level,
      maxHp: caster.maxHp,
      startHp: caster.hp,
      maxMp: caster.maxMp,
      startMp: casterPreMp,
      taiId: casterTerrain.bgId,
    };

    const targetEntries: MagicTargetEntry[] = await Promise.all(
      affected.map(async (aff) => {
        const tUnit = aff.unit;
        const tTerrain = getTerrainInfo(chapter, tUnit.x, tUnit.y);
        const tHeroSide = tUnit.faction !== 'enemy';
        const [tIdle, spPack] = await Promise.all([
          this.assets.loadUnitFigAni(tUnit.uid, 'idle'),
          this.assets.loadSpellAnim(spell.id, tHeroSide),
        ]);
        const stripId = tHeroSide ? (spell.animHeroStripId ?? -1) : (spell.animEnemyStripId ?? -1);
        return {
          target: {
            uid: tUnit.uid,
            nameZh: tUnit.nameZh,
            nameGlyphs: tUnit.nameGlyphs,
            portraitId: tUnit.portraitId,
            spriteGroup: tUnit.spriteGroup,
            isHeroSide: tHeroSide,
            level: tUnit.level,
            maxHp: tUnit.maxHp,
            startHp: aff.preHp,
            maxMp: tUnit.maxMp,
            startMp: tUnit.mp,
            taiId: tTerrain.bgId,
          },
          targetIdle: tIdle,
          spellPack: spPack,
          spellStripId: stripId,
          isHeal: aff.isHeal,
          hit: aff.isHeal || aff.amount > 0,
          amount: aff.amount,
        };
      })
    );

    const primaryBgId = getTerrainInfo(chapter, affected[0].unit.x, affected[0].unit.y).bgId;
    const steps = buildMagicSequenceTimeline({
      caster: casterSpec,
      casterIdle,
      casterCast,
      spell,
      targets: targetEntries,
    });

    // Authentic `FD2.EXE` `fn_108221` (`Obj1 + 108230` & `108785`):
    // If caster or any target is a Boss (`isBoss`), switch cutaway BGM to `FDMUS[18]` (`fn_88439(18, 0)`) and restore on exit!
    const isBossMagic = Boolean(caster.isBoss || affected.some((a) => a.unit.isBoss));
    const prevSourceIdx = this.sound.getCurrentSourceIndex();
    const prevLoop = this.sound.isCurrentLooping();
    if (isBossMagic && prevSourceIdx !== 18) {
      this.sound.playBgmBySourceIndex(18);
    }
    try {
      await this.runTimelineOnCanvas(steps, primaryBgId, backdropEl, canvas, skipBtn);
    } finally {
      if (isBossMagic && prevSourceIdx > 0 && prevSourceIdx !== 18) {
        this.sound.playBgmBySourceIndex(prevSourceIdx, prevLoop);
      }
    }
  }

  /**
   * Plays Stage A ONLY (caster's authentic magic casting / chanting animation on their battle stage)
   * for non-cutaway spells that had no Stage B strike sprite in the original 1995 game
   * (mass earth `#10–#12`, heals `#13–#16`, buffs/cures `#17–#21`, `#23` teleport, debuffs `#22/#25–#27`).
   * The caller then transitions straight back to the tactical map for the on-map `FDOTHER[6]` effect!
   */
  async playCasterChantOnlyCutscene(
    caster: BattleUnit,
    spell: SpellDef,
    sampleTarget: { unit: BattleUnit; preHp: number } | null,
    chapter: ChapterData,
    backdropEl: HTMLElement,
    canvas: HTMLCanvasElement,
    skipBtn: HTMLButtonElement,
    skipMpDeduct = false,
    casterLevelUp?: LevelUpGain | null
  ): Promise<void> {
    if (this.speedMode === 0) return;

    if (this.assets.isHdMode()) {
      const playedHd = await this.playHd25DCasterChantCutscene(
        caster,
        spell,
        sampleTarget,
        chapter,
        backdropEl,
        canvas,
        skipBtn,
        skipMpDeduct,
        casterLevelUp
      );
      if (playedHd) return;
    }

    const casterTerrain = getTerrainInfo(chapter, caster.x, caster.y);
    const caps = getUnitMoveCapabilities(caster.uid, this.assets.gameData, caster.faction !== 'enemy');
    const castSlot = caps.magicCastSlot ?? 'attack';

    const [casterIdle, casterCast] = await Promise.all([
      this.assets.loadUnitFigAni(caster.uid, 'idle'),
      this.assets.loadUnitFigAni(caster.uid, castSlot),
    ]);

    const casterPreMp = skipMpDeduct
      ? caster.mp
      : Math.min(caster.maxMp, caster.mp + Math.max(0, spell.mpCost ?? 0));
    const casterSpec: CombatantSpec = {
      uid: caster.uid,
      nameZh: caster.nameZh,
      nameGlyphs: caster.nameGlyphs,
      portraitId: caster.portraitId,
      spriteGroup: caster.spriteGroup,
      isHeroSide: caster.faction !== 'enemy',
      level: caster.level,
      maxHp: caster.maxHp,
      startHp: caster.hp,
      maxMp: caster.maxMp,
      startMp: casterPreMp,
      taiId: casterTerrain.bgId,
    };

    const targetSpec: CombatantSpec | null =
      sampleTarget && sampleTarget.unit.runtimeId !== caster.runtimeId
        ? {
            uid: sampleTarget.unit.uid,
            nameZh: sampleTarget.unit.nameZh,
            nameGlyphs: sampleTarget.unit.nameGlyphs,
            portraitId: sampleTarget.unit.portraitId,
            spriteGroup: sampleTarget.unit.spriteGroup,
            isHeroSide: sampleTarget.unit.faction !== 'enemy',
            level: sampleTarget.unit.level,
            maxHp: sampleTarget.unit.maxHp,
            startHp: sampleTarget.preHp,
            maxMp: sampleTarget.unit.maxMp,
            startMp: sampleTarget.unit.mp,
            taiId: getTerrainInfo(chapter, sampleTarget.unit.x, sampleTarget.unit.y).bgId,
          }
        : null;

    const steps = buildCasterChantOnlyTimeline({
      caster: casterSpec,
      casterIdle,
      casterCast,
      spell,
      sampleTarget: targetSpec,
      skipMpDeduct,
    });
    await this.runTimelineOnCanvas(steps, casterTerrain.bgId, backdropEl, canvas, skipBtn);
  }

  /**
   * Plays live campaign cutaway attack magic & summons (`#0..#9`, `#24`, `#28..#30`, `#32`)
   * using the 121/121 2.5D HD Combat Renderer (`Modern25DCombatRenderer`) + 14/14 HD Spell VFX!
   */
  private async playHd25DMagicCutscene(
    caster: BattleUnit,
    spell: SpellDef,
    affected: { unit: BattleUnit; amount: number; isHeal: boolean; preHp: number }[],
    chapter: ChapterData,
    backdropEl: HTMLElement,
    canvas: HTMLCanvasElement,
    skipBtn: HTMLButtonElement,
    casterLevelUp?: LevelUpGain | null
  ): Promise<boolean> {
    if (affected.length === 0) return false;
    const casterIsHeroSide = caster.faction !== 'enemy';
    const casterSide: 'right' | 'left' = casterIsHeroSide ? 'right' : 'left';
    const casterSlotSide: 'player' | 'enemy' = casterIsHeroSide ? 'player' : 'enemy';

    let vfxAssets;
    try {
      [vfxAssets] = await Promise.all([
        ensureVfxManifestLoaded(this.assets),
        ensureHdSpellAssets(HD_SPELL_ASSET_VERSION),
      ]);
    } catch {
      return false;
    }

    const casterEntry =
      vfxAssets.manifestUnits.find((u) => u.uid === caster.uid && u.side === casterSlotSide) ??
      vfxAssets.manifestUnits.find((u) => u.uid === caster.uid);
    if (!casterEntry) return false;

    const targetSlotSide: 'player' | 'enemy' = casterIsHeroSide ? 'enemy' : 'player';
    const targetPairs = affected
      .map((aff) => {
        const entry =
          vfxAssets.manifestUnits.find((u) => u.uid === aff.unit.uid && u.side === targetSlotSide) ??
          vfxAssets.manifestUnits.find((u) => u.uid === aff.unit.uid);
        return { aff, entry };
      })
      .filter((tp): tp is { aff: { unit: BattleUnit; amount: number; isHeal: boolean; preHp: number }; entry: NonNullable<typeof tp.entry> } =>
        Boolean(tp.entry)
      );
    if (targetPairs.length === 0) return false;

    const casterBgId = getTerrainInfo(chapter, caster.x, caster.y).bgId || 4;
    try {
      await Promise.all([
        loadUnitSlotIntoVfxAssets(this.assets, vfxAssets, casterSlotSide, casterEntry),
        loadTerrainBgIntoVfxAssets(vfxAssets, casterIsHeroSide ? 'hero' : 'enemy', casterBgId),
      ]);
    } catch {
      return false;
    }

    const isBossMagic = Boolean(caster.isBoss || affected.some((a) => a.unit.isBoss));
    const prevSourceIdx = this.sound.getCurrentSourceIndex();
    const prevLoop = this.sound.isCurrentLooping();
    if (isBossMagic && prevSourceIdx !== 18) {
      this.sound.playBgmBySourceIndex(18);
    }

    const windowEl = canvas.closest('.cutscene-window');
    canvas.classList.add('hd-25d-stage');
    windowEl?.classList.add('hd-25d-stage');
    canvas.width = 1600;
    canvas.height = 900;
    const ctx = canvas.getContext('2d')!;
    ctx.imageSmoothingEnabled = true;
    backdropEl.classList.remove('hidden');

    let skipped = false;
    const onSkip = () => {
      skipped = true;
    };
    skipBtn.addEventListener('click', onSkip, { once: true });

    const renderer = new Modern25DCombatRenderer(vfxAssets, this.sound);
    const speedScale = this.speedMode === 2 ? 2.0 : 1.0;
    const casterPre = this.getPreLevelUpStats(caster, casterLevelUp);
    const casterPreMp = Math.min(casterPre.maxMp, casterPre.mp + Math.max(0, spell.mpCost ?? 0));

    try {
      for (let i = 0; i < targetPairs.length; i++) {
        if (skipped) break;
        const { aff, entry } = targetPairs[i];
        const tUnit = aff.unit;
        const tBgId = getTerrainInfo(chapter, tUnit.x, tUnit.y).bgId || 4;
        await Promise.all([
          loadUnitSlotIntoVfxAssets(this.assets, vfxAssets, targetSlotSide, entry!),
          loadTerrainBgIntoVfxAssets(vfxAssets, casterIsHeroSide ? 'enemy' : 'hero', tBgId),
        ]);

        const rightUnit = casterIsHeroSide ? caster : tUnit;
        const leftUnit = casterIsHeroSide ? tUnit : caster;
        const rightHp = casterIsHeroSide ? casterPre.hp : aff.preHp;
        const leftHp = casterIsHeroSide ? aff.preHp : casterPre.hp;
        const rightMp = casterIsHeroSide ? (i === 0 ? casterPreMp : casterPre.mp) : tUnit.mp;
        const leftMp = casterIsHeroSide ? tUnit.mp : (i === 0 ? casterPreMp : casterPre.mp);
        const targetHpAfter = aff.isHeal
          ? Math.min(tUnit.maxHp, aff.preHp + aff.amount)
          : Math.max(0, aff.preHp - aff.amount);

        renderer.startCampaignSpell({
          casterSide,
          phase: i === 0 ? 'full' : 'target_only',
          spellId: spell.id,
          mpCost: i === 0 ? Math.max(0, spell.mpCost ?? 0) : 0,
          damage: aff.isHeal ? 0 : Math.max(0, aff.amount),
          targetHpAfter,
          rightName: rightUnit.nameZh,
          rightLevel: casterIsHeroSide ? casterPre.level : rightUnit.level,
          rightMaxHp: casterIsHeroSide ? casterPre.maxHp : rightUnit.maxHp,
          rightHp,
          rightMaxMp: casterIsHeroSide ? casterPre.maxMp : rightUnit.maxMp,
          rightMp,
          leftName: leftUnit.nameZh,
          leftLevel: casterIsHeroSide ? leftUnit.level : casterPre.level,
          leftMaxHp: casterIsHeroSide ? leftUnit.maxHp : casterPre.maxHp,
          leftHp,
          leftMaxMp: casterIsHeroSide ? leftUnit.maxMp : casterPre.maxMp,
          leftMp,
        });

        await new Promise<void>((resolve) => {
          let lastMs: number | null = null;
          renderer.stepAndRender(ctx, 0, false);
          const tick = (now: number) => {
            if (skipped) {
              resolve();
              return;
            }
            const rawDt = lastMs === null ? 16 : Math.max(0, now - lastMs);
            lastMs = now;
            renderer.stepAndRender(ctx, rawDt * speedScale, false);
            if (renderer.isFinished()) {
              renderer.snapCampaignTargetHp();
              renderer.stepAndRender(ctx, 0, false);
              resolve();
              return;
            }
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        });
      }
    } finally {
      skipBtn.removeEventListener('click', onSkip);
      canvas.classList.remove('hd-25d-stage');
      windowEl?.classList.remove('hd-25d-stage');
      backdropEl.classList.add('hidden');
      if (isBossMagic && prevSourceIdx > 0 && prevSourceIdx !== 18) {
        this.sound.playBgmBySourceIndex(prevSourceIdx, prevLoop);
      }
    }
    return true;
  }

  /**
   * Plays Stage 1 (Caster Chant Solo Screen) on the 2.5D HD Combat Stage for map-only spells
   * (heals, buffs, earth AoE, teleport, debuffs) in HD Remastered Edition.
   */
  private async playHd25DCasterChantCutscene(
    caster: BattleUnit,
    spell: SpellDef,
    sampleTarget: { unit: BattleUnit; preHp: number } | null,
    chapter: ChapterData,
    backdropEl: HTMLElement,
    canvas: HTMLCanvasElement,
    skipBtn: HTMLButtonElement,
    skipMpDeduct: boolean,
    casterLevelUp?: LevelUpGain | null
  ): Promise<boolean> {
    const casterIsHeroSide = caster.faction !== 'enemy';
    const casterSide: 'right' | 'left' = casterIsHeroSide ? 'right' : 'left';
    const casterSlotSide: 'player' | 'enemy' = casterIsHeroSide ? 'player' : 'enemy';

    let vfxAssets;
    try {
      [vfxAssets] = await Promise.all([
        ensureVfxManifestLoaded(this.assets),
        ensureHdSpellAssets(HD_SPELL_ASSET_VERSION),
      ]);
    } catch {
      return false;
    }

    const casterEntry =
      vfxAssets.manifestUnits.find((u) => u.uid === caster.uid && u.side === casterSlotSide) ??
      vfxAssets.manifestUnits.find((u) => u.uid === caster.uid);
    if (!casterEntry) return false;

    const casterBgId = getTerrainInfo(chapter, caster.x, caster.y).bgId || 4;
    try {
      await Promise.all([
        loadUnitSlotIntoVfxAssets(this.assets, vfxAssets, casterSlotSide, casterEntry),
        loadTerrainBgIntoVfxAssets(vfxAssets, casterIsHeroSide ? 'hero' : 'enemy', casterBgId),
      ]);
    } catch {
      return false;
    }

    const windowEl = canvas.closest('.cutscene-window');
    canvas.classList.add('hd-25d-stage');
    windowEl?.classList.add('hd-25d-stage');
    canvas.width = 1600;
    canvas.height = 900;
    const ctx = canvas.getContext('2d')!;
    ctx.imageSmoothingEnabled = true;
    backdropEl.classList.remove('hidden');

    let skipped = false;
    const onSkip = () => {
      skipped = true;
    };
    skipBtn.addEventListener('click', onSkip, { once: true });

    const renderer = new Modern25DCombatRenderer(vfxAssets, this.sound);
    const speedScale = this.speedMode === 2 ? 2.0 : 1.0;
    const casterPre = this.getPreLevelUpStats(caster, casterLevelUp);
    const casterPreMp = skipMpDeduct
      ? casterPre.mp
      : Math.min(casterPre.maxMp, casterPre.mp + Math.max(0, spell.mpCost ?? 0));
    const other = sampleTarget?.unit ?? caster;

    renderer.startCampaignSpell({
      casterSide,
      phase: 'chant_only',
      spellId: spell.id,
      mpCost: skipMpDeduct ? 0 : Math.max(0, spell.mpCost ?? 0),
      damage: 0,
      targetHpAfter: sampleTarget?.preHp ?? other.hp,
      rightName: casterIsHeroSide ? caster.nameZh : other.nameZh,
      rightLevel: casterIsHeroSide ? casterPre.level : other.level,
      rightMaxHp: casterIsHeroSide ? casterPre.maxHp : other.maxHp,
      rightHp: casterIsHeroSide ? casterPre.hp : (sampleTarget?.preHp ?? other.hp),
      rightMaxMp: casterIsHeroSide ? casterPre.maxMp : other.maxMp,
      rightMp: casterIsHeroSide ? casterPreMp : other.mp,
      leftName: casterIsHeroSide ? other.nameZh : caster.nameZh,
      leftLevel: casterIsHeroSide ? other.level : casterPre.level,
      leftMaxHp: casterIsHeroSide ? other.maxHp : casterPre.maxHp,
      leftHp: casterIsHeroSide ? (sampleTarget?.preHp ?? other.hp) : casterPre.hp,
      leftMaxMp: casterIsHeroSide ? other.maxMp : casterPre.maxMp,
      leftMp: casterIsHeroSide ? other.mp : casterPreMp,
    });

    try {
      await new Promise<void>((resolve) => {
        let lastMs: number | null = null;
        renderer.stepAndRender(ctx, 0, false);
        const tick = (now: number) => {
          if (skipped) {
            resolve();
            return;
          }
          const rawDt = lastMs === null ? 16 : Math.max(0, now - lastMs);
          lastMs = now;
          renderer.stepAndRender(ctx, rawDt * speedScale, false);
          if (renderer.isFinished()) {
            resolve();
            return;
          }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
    } finally {
      skipBtn.removeEventListener('click', onSkip);
      canvas.classList.remove('hd-25d-stage');
      windowEl?.classList.remove('hd-25d-stage');
      backdropEl.classList.add('hidden');
    }
    return true;
  }

  /**
   * Plays live campaign Special Combat Techniques (`#24 破龍擊`, `#28 淒煌斬`, `#29 熾炎刀`, `#30 音速刃`)
   * using the dedicated 2.5D HD `hero_skill` renderer (`Modern25DCombatRenderer.startCampaignSkill`) in HD Mode!
   * Falls back cleanly to `playCasterChantOnlyCutscene` in Classic 1995 DOS Mode or if units aren't in the HD manifest.
   */
  async playSpecialSkillCutscene(
    caster: BattleUnit,
    spell: SpellDef,
    affected: { unit: BattleUnit; amount: number; isHeal: boolean; preHp: number }[],
    chapter: ChapterData,
    backdropEl: HTMLElement,
    canvas: HTMLCanvasElement,
    skipBtn: HTMLButtonElement,
    casterLevelUp?: LevelUpGain | null
  ): Promise<boolean> {
    if (this.speedMode === 0 || affected.length === 0) return false;
    if (!this.assets.isHdMode() || caster.faction === 'enemy') {
      const first = affected[0];
      await this.playCasterChantOnlyCutscene(
        caster,
        spell,
        first ? { unit: first.unit, preHp: first.preHp } : null,
        chapter,
        backdropEl,
        canvas,
        skipBtn
      );
      return false;
    }

    let vfxAssets;
    try {
      [vfxAssets] = await Promise.all([
        ensureVfxManifestLoaded(this.assets),
        ensureHdSpellAssets(HD_SPELL_ASSET_VERSION),
      ]);
    } catch {
      return false;
    }

    const casterEntry =
      vfxAssets.manifestUnits.find((u) => u.uid === caster.uid && u.side === 'player') ??
      vfxAssets.manifestUnits.find((u) => u.uid === caster.uid);
    if (!casterEntry) return false;

    const targetPairs = affected
      .map((aff) => {
        const entry =
          vfxAssets.manifestUnits.find((u) => u.uid === aff.unit.uid && u.side === 'enemy') ??
          vfxAssets.manifestUnits.find((u) => u.uid === aff.unit.uid);
        return { aff, entry };
      })
      .filter((tp): tp is { aff: { unit: BattleUnit; amount: number; isHeal: boolean; preHp: number }; entry: NonNullable<typeof tp.entry> } =>
        Boolean(tp.entry)
      );
    if (targetPairs.length === 0) return false;

    const casterBgId = getTerrainInfo(chapter, caster.x, caster.y).bgId || 4;
    try {
      await Promise.all([
        loadUnitSlotIntoVfxAssets(this.assets, vfxAssets, 'player', casterEntry),
        loadTerrainBgIntoVfxAssets(vfxAssets, 'hero', casterBgId),
      ]);
    } catch {
      return false;
    }

    const isBossSkill = Boolean(caster.isBoss || affected.some((a) => a.unit.isBoss));
    const prevSourceIdx = this.sound.getCurrentSourceIndex();
    const prevLoop = this.sound.isCurrentLooping();
    if (isBossSkill && prevSourceIdx !== 18) {
      this.sound.playBgmBySourceIndex(18);
    }

    const windowEl = canvas.closest('.cutscene-window');
    canvas.classList.add('hd-25d-stage');
    windowEl?.classList.add('hd-25d-stage');
    canvas.width = 1600;
    canvas.height = 900;
    const ctx = canvas.getContext('2d')!;
    ctx.imageSmoothingEnabled = true;
    backdropEl.classList.remove('hidden');

    let skipped = false;
    const onSkip = () => {
      skipped = true;
    };
    skipBtn.addEventListener('click', onSkip, { once: true });

    const renderer = new Modern25DCombatRenderer(vfxAssets, this.sound);
    const speedScale = this.speedMode === 2 ? 2.0 : 1.0;
    const casterPre = this.getPreLevelUpStats(caster, casterLevelUp);
    const casterPreMp = Math.min(casterPre.maxMp, casterPre.mp + Math.max(0, spell.mpCost ?? 0));

    try {
      for (let i = 0; i < targetPairs.length; i++) {
        if (skipped) break;
        const { aff, entry } = targetPairs[i];
        const tUnit = aff.unit;
        const tBgId = getTerrainInfo(chapter, tUnit.x, tUnit.y).bgId || 4;
        await Promise.all([
          loadUnitSlotIntoVfxAssets(this.assets, vfxAssets, 'enemy', entry),
          loadTerrainBgIntoVfxAssets(vfxAssets, 'enemy', tBgId),
        ]);

        const targetHpAfter = Math.max(0, aff.preHp - aff.amount);
        renderer.startCampaignSkill({
          spellId: spell.id,
          phase: i === 0 ? 'full' : 'target_only',
          mpCost: i === 0 ? Math.max(0, spell.mpCost ?? 0) : 0,
          damage: Math.max(0, aff.amount),
          targetHpAfter,
          rightName: caster.nameZh,
          rightLevel: casterPre.level,
          rightMaxHp: casterPre.maxHp,
          rightHp: casterPre.hp,
          rightMaxMp: casterPre.maxMp,
          rightMp: i === 0 ? casterPreMp : casterPre.mp,
          leftName: tUnit.nameZh,
          leftLevel: tUnit.level,
          leftMaxHp: tUnit.maxHp,
          leftHp: aff.preHp,
          leftMaxMp: tUnit.maxMp,
          leftMp: tUnit.mp,
        });

        await new Promise<void>((resolve) => {
          let lastMs: number | null = null;
          renderer.stepAndRender(ctx, 0, false);
          const tick = (now: number) => {
            if (skipped) {
              resolve();
              return;
            }
            const rawDt = lastMs === null ? 16 : Math.max(0, now - lastMs);
            lastMs = now;
            renderer.stepAndRender(ctx, rawDt * speedScale, false);
            if (renderer.isFinished()) {
              renderer.snapCampaignTargetHp();
              renderer.stepAndRender(ctx, 0, false);
              resolve();
              return;
            }
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        });
      }
    } finally {
      skipBtn.removeEventListener('click', onSkip);
      canvas.classList.remove('hd-25d-stage');
      windowEl?.classList.remove('hd-25d-stage');
      backdropEl.classList.add('hidden');
      if (isBossSkill && prevSourceIdx > 0 && prevSourceIdx !== 18) {
        this.sound.playBgmBySourceIndex(prevSourceIdx, prevLoop);
      }
    }
    return true;
  }

  async playDialogueSequence(
    segments: DialogueSegment[],
    overlayEl: HTMLElement,
    portraitCanvas: HTMLCanvasElement,
    speakerEl: HTMLElement,
    linesEl: HTMLElement,
    progressEl: HTMLElement,
    skipBtn: HTMLButtonElement,
    onSpeakerSegment?: (seg: DialogueSegment) => Promise<void> | void
  ): Promise<void> {
    if (!segments || segments.length === 0) return;

    portraitCanvas.width = 80;
    portraitCanvas.height = 80;
    const pCtx = portraitCanvas.getContext('2d')!;

    for (let idx = 0; idx < segments.length; idx++) {
      const seg = segments[idx];
      if (onSpeakerSegment) {
        // Authentic `FD2.EXE` `fn_24452 -> fn_26028 -> fn_11498`:
        // Hide the previous dialogue box while smoothly scrolling the camera to the speaking character's tile!
        overlayEl.classList.add('hidden');
        await onSpeakerSegment(seg);
      }
      overlayEl.classList.remove('hidden');
      overlayEl.classList.toggle('pos-top', seg.boxPos === 'top');

      // 0-indexed speaker: null = narrator, 0 = Sol (索爾, DATO[0]), 4 = Ares (亞雷斯, DATO[4])!
      const spkId = seg.speaker;
      const hasPortrait = spkId !== null && spkId >= 0 && spkId < this.assets.gameData.portraitCount;
      const pid = seg.portraitId !== undefined && seg.portraitId >= 0 ? seg.portraitId : (spkId ?? 0);
      portraitCanvas.parentElement!.style.display = hasPortrait ? 'block' : 'none';

      const dexEntry = spkId !== null && spkId >= 0 ? this.assets.gameData.unitDex[spkId] : undefined;
      const speakerGlyphs =
        seg.speakerGlyphs && seg.speakerGlyphs.length > 0
          ? seg.speakerGlyphs
          : dexEntry?.nameGlyphs ?? [];

      const renderSegmentText = () => {
        const loc = getLocale();
        const speakerZh = getLocalizedSpeakerName(spkId, seg.speakerNameZh ?? dexEntry?.nameZh ?? '');

        if (!hasPortrait) {
          speakerEl.innerHTML = this.assets.glyphsToHtml(
            [],
            'gold',
            16,
            tr('旁白 · Chronicle', '旁白 · Chronicle', 'Narrator · Chronicle')
          );
        } else {
          speakerEl.innerHTML = this.assets.glyphsToHtml(speakerGlyphs, 'gold', 18, speakerZh);
        }

        if (loc === 'en') {
          const enLines =
            seg.linesEn && seg.linesEn.length > 0
              ? seg.linesEn
              : seg.lines.map((ln) => decodeGlyphsToText(ln, 'zh-TW'));
          linesEl.innerHTML = enLines
            .map((ln) => `<div style="line-height: 1.55;">${this.assets.glyphsToHtml([], 'ivory', 17, ln)}</div>`)
            .join('');
        } else if (loc === 'zh-CN') {
          const cnLines =
            seg.linesZhCn && seg.linesZhCn.length > 0
              ? seg.linesZhCn
              : seg.lines.map((ln) => decodeGlyphsToText(ln, 'zh-CN'));
          linesEl.innerHTML = cnLines
            .map((ln, lIdx) => `<div style="line-height: 1.55;">${this.assets.glyphsToHtml(seg.lines[lIdx] ?? [], 'ivory', 18, ln)}</div>`)
            .join('');
        } else {
          linesEl.innerHTML = seg.lines
            .map((ln, lIdx) => `<div style="line-height: 1.55;">${this.assets.glyphsToHtml(ln, 'ivory', 18, seg.linesZhTw?.[lIdx])}</div>`)
            .join('');
        }

        progressEl.textContent = tr(
          `點擊或按空白鍵繼續 (${idx + 1} / ${segments.length})`,
          `点击或按空格键继续 (${idx + 1} / ${segments.length})`,
          `Click or press Space (${idx + 1} / ${segments.length})`
        );
      };

      renderSegmentText();
      const unsubLocale = onLocaleChange(() => renderSegmentText());

      let animId = 0;
      const t0 = performance.now();
      const animateLipSync = (now: number) => {
        if (hasPortrait) {
          const pSize = this.assets.isHdMode() ? 320 : 80;
          if (portraitCanvas.width !== pSize || portraitCanvas.height !== pSize) {
            portraitCanvas.width = pSize;
            portraitCanvas.height = pSize;
          }
          const elapsed = now - t0;
          const talking = elapsed < 1050;
          const frame = talking
            ? [0, 1, 2, 1][Math.floor(elapsed / 120) % 4]
            : Math.floor(elapsed / 2200) % 6 === 5
              ? 3
              : 0;
          pCtx.clearRect(0, 0, pSize, pSize);
          this.assets.drawPortrait(pCtx, pid, frame, 0, 0, pSize, pSize);
        }
        animId = requestAnimationFrame(animateLipSync);
      };
      animId = requestAnimationFrame(animateLipSync);

      const skippedAll = await new Promise<boolean>((resolve) => {
        const box = overlayEl.querySelector('.dialogue-box') as HTMLElement;
        const cleanup = () => {
          box.removeEventListener('click', onNext);
          window.removeEventListener('keydown', onKey);
          skipBtn.removeEventListener('click', onSkipAll);
        };
        const onNext = () => {
          this.sound.playSfx('cursor');
          cleanup();
          resolve(false);
        };
        const onSkipAll = (ev: Event) => {
          ev.stopPropagation();
          this.sound.playSfx('cancel');
          cleanup();
          resolve(true);
        };
        const onKey = (ev: KeyboardEvent) => {
          if (ev.key === ' ' || ev.key === 'Enter') {
            ev.preventDefault();
            onNext();
          } else if (ev.key === 'Escape') {
            onSkipAll(ev);
          }
        };
        box.addEventListener('click', onNext);
        window.addEventListener('keydown', onKey);
        skipBtn.addEventListener('click', onSkipAll);
      });

      cancelAnimationFrame(animId);
      unsubLocale();
      if (skippedAll) break;
    }

    overlayEl.classList.add('hidden');
  }
}
