import type { SoundEngine } from '../audio/soundEngine';
import type { AssetManager } from '../engine/assets';
import { canUnitEquipItem, getEquippedStats, getMandatoryHeroIds, getUnitClassLabel, isUnitActiveOnMap, rollLevelUpGrowth } from '../engine/tactical';
import {
  getLocalizedChapterLose,
  getLocalizedChapterTitle,
  getLocalizedChapterWin,
  getLocalizedSpellName,
  getLocalizedUnitName,
  tr,
} from '../i18n';
import type { BattleUnit, ChapterData, HeroPromotionTier, PartyMemberSave, SaveSlotData } from '../types';

export const SAVE_PREFIX = 'fd2_web_save_slot_';
export const MANUAL_SLOT_COUNT = 12;
export const AUTOSAVE_CAMP_KEY = 'fd2_web_autosave_camp';
export const AUTOSAVE_TURN_KEY = 'fd2_web_autosave_turn';
export const CLEARED_CHAPTERS_KEY = 'fd2_web_cleared_chapters';

export interface FullBackupPayload {
  fd2FullBackupVersion: 1;
  exportedAt: string;
  clearedChapters: number[];
  autoSaveCamp: SaveSlotData | null;
  autoSaveTurn: SaveSlotData | null;
  manualSlots: Record<number, SaveSlotData>;
}

export function saveAutoSaveSlot(kind: 'camp' | 'turn', data: SaveSlotData): void {
  try {
    const key = kind === 'camp' ? AUTOSAVE_CAMP_KEY : AUTOSAVE_TURN_KEY;
    const payload: SaveSlotData = { ...data, autoSaveKind: kind };
    localStorage.setItem(key, JSON.stringify(payload));
  } catch {
    // ignore storage quota errors
  }
}

export function loadAutoSaveSlot(kind: 'camp' | 'turn'): SaveSlotData | null {
  try {
    const key = kind === 'camp' ? AUTOSAVE_CAMP_KEY : AUTOSAVE_TURN_KEY;
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SaveSlotData;
    return parsed && Array.isArray(parsed.party) ? parsed : null;
  } catch {
    return null;
  }
}

export function getClearedChapters(): number[] {
  try {
    const raw = localStorage.getItem(CLEARED_CHAPTERS_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((n) => typeof n === 'number') : [];
  } catch {
    return [];
  }
}

export function markChapterCleared(chapterNumber: number): void {
  try {
    const set = new Set(getClearedChapters());
    set.add(chapterNumber);
    localStorage.setItem(CLEARED_CHAPTERS_KEY, JSON.stringify([...set].sort((a, b) => a - b)));
  } catch {
    // ignore
  }
}

function downloadJsonBlob(filename: string, obj: unknown): void {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
}

export class ModalController {
  private activeRenderFn: (() => void) | null = null;
  private activeCleanupFn: (() => void) | null = null;
  private onCloseOverride: (() => void) | null = null;

  constructor(
    private assets: AssetManager,
    private sound: SoundEngine,
    private backdropEl: HTMLElement,
    private titleEl: HTMLElement,
    private tabsEl: HTMLElement,
    private bodyEl: HTMLElement,
    private closeBtn: HTMLButtonElement
  ) {
    this.closeBtn.addEventListener('click', () => {
      this.sound.playSfx('cancel');
      if (this.onCloseOverride) {
        const fn = this.onCloseOverride;
        this.onCloseOverride = null;
        fn();
        return;
      }
      this.hide();
    });
  }

  private runCleanup(): void {
    if (this.activeCleanupFn) {
      const fn = this.activeCleanupFn;
      this.activeCleanupFn = null;
      fn();
    }
    this.onCloseOverride = null;
  }

  hide(): void {
    this.runCleanup();
    this.backdropEl.classList.add('hidden');
    this.activeRenderFn = null;
  }

  refreshIfOpen(): void {
    if (!this.backdropEl.classList.contains('hidden') && this.activeRenderFn) {
      this.activeRenderFn();
    }
  }

  private renderGlyphWithSub(
    glyphs: number[],
    color: 'ivory' | 'gold' | 'crimson' | 'azure' | 'emerald',
    heightPx: number,
    text: string,
    _subStyle = 'font-size:12px; color:var(--ink-200); margin-left:6px;'
  ): string {
    return this.assets.glyphsToHtml(glyphs, color, heightPx, text);
  }

  /**
   * Opens the authentic `FD2.EXE` (`FDOTHER[5][134, 135, 136]`) `戰況一覽` Battle Situation Overview Scroll
   * from the Empty-Tile 4-Way Cross Menu (`[7 戰況 -> 12 戰況一覽]`).
   */
  openBattleSituationModal(
    chapter: ChapterData,
    turn: number,
    gold: number,
    units: BattleUnit[],
    onSelectUnit?: (u: BattleUnit) => void
  ): void {
    this.sound.playSfx('confirm');
    this.closeBtn.style.display = 'inline-flex';
    const chTitle = getLocalizedChapterTitle(chapter.id, chapter.titleZh);
    this.titleEl.textContent = tr(
      `戰況一覽 · 第 ${chapter.chapterNumber} 章《${chTitle}》`,
      `战况一览 · 第 ${chapter.chapterNumber} 章《${chTitle}》`,
      `Battle Situation · Chapter ${chapter.chapterNumber}: "${chTitle}"`
    );

    const active = units.filter(isUnitActiveOnMap);
    const players = active.filter((u) => u.faction === 'player');
    const allies = active.filter((u) => u.faction === 'ally');
    const enemies = active.filter((u) => u.faction === 'enemy');

    let tab: 'overview' | 'player' | 'enemy' = 'overview';

    const render = () => {
      const chTitleNow = getLocalizedChapterTitle(chapter.id, chapter.titleZh);
      this.titleEl.textContent = tr(
        `戰況一覽 · 第 ${chapter.chapterNumber} 章《${chTitleNow}》`,
        `战况一览 · 第 ${chapter.chapterNumber} 章《${chTitleNow}》`,
        `Battle Situation · Chapter ${chapter.chapterNumber}: "${chTitleNow}"`
      );
      this.tabsEl.innerHTML = `
        <button class="btn ${tab === 'overview' ? 'btn-gold' : ''}" id="sit-tab-overview" type="button">${tr('戰場勝負條件', '战场胜负条件', 'Objectives & Forces')}</button>
        <button class="btn ${tab === 'player' ? 'btn-gold' : ''}" id="sit-tab-player" type="button">${tr('我軍部隊', '我军部队', 'Allied Party')} (${players.length})</button>
        <button class="btn ${tab === 'enemy' ? 'btn-gold' : ''}" id="sit-tab-enemy" type="button">${tr('敵軍與友軍', '敌军与友军', 'Enemies & NPCs')} (${enemies.length + allies.length})</button>
        <div style="flex:1"></div>
        <span style="align-self:center; font-family:var(--font-mono); color:var(--gold-200);">TURN ${turn} · $${gold} G</span>
      `;

      this.tabsEl.querySelector('#sit-tab-overview')?.addEventListener('click', () => {
        tab = 'overview';
        render();
      });
      this.tabsEl.querySelector('#sit-tab-player')?.addEventListener('click', () => {
        tab = 'player';
        render();
      });
      this.tabsEl.querySelector('#sit-tab-enemy')?.addEventListener('click', () => {
        tab = 'enemy';
        render();
      });

      if (tab === 'overview') {
        const unactedCount = players.filter((p) => !p.acted).length;
        const winText = getLocalizedChapterWin(chapter.id);
        const loseText = getLocalizedChapterLose(chapter.id);
        this.bodyEl.innerHTML = `
          <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap:14px;">
            <div class="panel-section">
              <div class="panel-heading"><span>${tr('勝利條件 · VICTORY', '胜利条件 · VICTORY', 'VICTORY CONDITION')}</span></div>
              <div style="padding:8px 0;">
                ${this.assets.glyphsToHtml(chapter.winGlyphs, 'emerald', 18, winText)}
              </div>
              <div class="panel-heading" style="margin-top:14px;"><span>${tr('失敗條件 · DEFEAT', '失败条件 · DEFEAT', 'DEFEAT CONDITION')}</span></div>
              <div style="padding:8px 0;">
                ${this.assets.glyphsToHtml(chapter.loseGlyphs, 'crimson', 18, loseText)}
              </div>
            </div>
            <div class="panel-section">
              <div class="panel-heading"><span>${tr('戰場兵力統計 · FORCES', '战场兵力统计 · FORCES', 'BATTLEFIELD FORCES')}</span></div>
              <div class="item-chip-list">
                <div class="item-chip"><span>${tr('FRIEND (我軍存活 / 未行動)', 'FRIEND (我军存活 / 未行动)', 'PARTY (Alive / Ready)')}</span><strong style="color:var(--player-blue); font-family:var(--font-mono);">${players.length} (${tr(`未行動 ${unactedCount}`, `未行动 ${unactedCount}`, `${unactedCount} ready`)})</strong></div>
                <div class="item-chip"><span>${tr('NPC (友軍 / 保護對象)', 'NPC (友军 / 保护对象)', 'ALLY NPCs')}</span><strong style="color:var(--ally-green); font-family:var(--font-mono);">${allies.length}</strong></div>
                <div class="item-chip"><span>${tr('ENEMY (場上敵軍)', 'ENEMY (场上敌军)', 'ENEMY FORCES')}</span><strong style="color:var(--enemy-red); font-family:var(--font-mono);">${enemies.length}</strong></div>
                <div class="item-chip"><span>${tr('GOLD (軍資金)', 'GOLD (军资金)', 'WAR FUNDS')}</span><strong style="color:var(--gold-200); font-family:var(--font-mono);">${gold} G</strong></div>
                <div class="item-chip"><span>${tr('MAP SIZE (地圖尺寸)', 'MAP SIZE (地图尺寸)', 'MAP DIMENSIONS')}</span><strong style="font-family:var(--font-mono);">${chapter.width} × ${chapter.height}</strong></div>
              </div>
            </div>
          </div>
        `;
        return;
      }

      const list =
        tab === 'player'
          ? players
          : [...allies, ...enemies.filter((u) => !(u.uid === 121 && u.hp >= u.maxHp))];
      const rows = list
        .map((u, i) => {
          const eq = getEquippedStats(u, this.assets.gameData);
          const cls = u.classNameZh || getUnitClassLabel(u.uid, u.classId, this.assets.gameData);
          return `
            <div class="item-chip clickable" data-pick-unit="${i}">
              <div style="display:flex; align-items:center; gap:10px;">
                <img class="pixel-crisp" src="${this.assets.portraitToDataUrl(u.portraitId, 0)}" width="40" height="40" style="border-radius:4px; border:1px solid var(--border-brass);" alt="" />
                <div>
                  <div>
                    ${this.assets.glyphsToHtml(u.nameGlyphs, u.faction === 'player' ? 'gold' : u.faction === 'ally' ? 'emerald' : 'crimson', 15, u.nameZh)}
                    <span style="font-size:12px; color:var(--ink-200); margin-left:6px;">Lv.${u.level} ${cls}</span>
                    ${u.acted && u.faction === 'player' ? `<span style="font-size:10.5px; color:var(--ink-400); margin-left:6px;">[${tr('已待機', '已待机', 'Wait')}]</span>` : ''}
                  </div>
                  <div style="font-family:var(--font-mono); font-size:11px; color:var(--ink-400);">
                    (${u.x}, ${u.y}) · HP ${u.hp}/${u.maxHp} · MP ${u.mp}/${u.maxMp} ·
                    <span style="${(u.apBuffTurns ?? 0) > 0 ? 'color:#4ade80; font-weight:700;' : ''}">AP ${eq.ap}${(u.apBuffTurns ?? 0) > 0 ? '▲' : ''}</span> ·
                    <span style="${(u.dpBuffTurns ?? 0) > 0 ? 'color:#4ade80; font-weight:700;' : ''}">DP ${eq.dp}${(u.dpBuffTurns ?? 0) > 0 ? '▲' : ''}</span>${
                      (u.mvBuffTurns ?? 0) > 0
                        ? ` · <span style="color:#4ade80; font-weight:700;">HIT/EV ${eq.hit}/${eq.ev}▲</span>`
                        : ''
                    }
                  </div>
                </div>
              </div>
              <span style="font-size:11.5px; color:var(--gold-300);">${tr('定位 →', '定位 →', 'Locate →')}</span>
            </div>
          `;
        })
        .join('');

      this.bodyEl.innerHTML = `<div class="item-chip-list">${rows || `<div style="color:var(--ink-400);">${tr('無單位', '无单位', 'No units')}</div>`}</div>`;
      this.bodyEl.querySelectorAll<HTMLElement>('[data-pick-unit]').forEach((el) => {
        el.addEventListener('click', () => {
          const u = list[Number(el.dataset.pickUnit)];
          if (u && onSelectUnit) {
            this.sound.playSfx('cursor');
            this.hide();
            onSelectUnit(u);
          }
        });
      });
    };

    this.activeRenderFn = render;
    render();
    this.backdropEl.classList.remove('hidden');
  }

  /** Opens the Ending Screen (`Normal Ending` after Ch 27 without Sky Key, or `True Ending` after Ch 30 + Map 30!). */
  openEndingModal(route: 'normal' | 'true', party: PartyMemberSave[], onReturnTitle: () => void): void {
    this.sound.playSfx('fanfare');
    this.closeBtn.style.display = 'none';
    const render = () => {
      this.titleEl.textContent =
        route === 'true'
          ? tr(
              '炎龍騎士團II：黃金城之謎 · 真結局 (TRUE ENDING — 傳說的凱旋)',
              '炎龙骑士团II：黄金城之谜 · 真结局 (TRUE ENDING — 传说的凯旋)',
              'Flame Dragon II: Legend of Golden Castle · TRUE ENDING'
            )
          : tr(
              '炎龍騎士團II：黃金城之謎 · 一般結局 (NORMAL ENDING — 命運的封印)',
              '炎龙骑士团II：黄金城之谜 · 一般结局 (NORMAL ENDING — 命运的封印)',
              'Flame Dragon II: Legend of Golden Castle · NORMAL ENDING'
            );
      this.tabsEl.innerHTML = `
        <span style="color:var(--gold-200); font-size:13px;">
          ${
            route === 'true'
              ? tr(
                  '集齊六顆元素水晶鍛造「天空之鑰」，擊破暗黑龍並迎來羅特帝亞王城凱旋大團圓！',
                  '集齐六颗元素水晶锻造「天空之钥」，击破暗黑龙并迎来罗特帝亚王城凯旋大团圆！',
                  'Forged the Sky Key from all six elemental crystals, defeated the Void Demon God, and returned in triumph to Rotoria!'
                )
              : tr(
                  '未持有「天空之鑰」：蜜蒂留在黃金城中樞封印動力爐（收集全部 6 顆水晶通過第 21 章可進入第 28–30 章真結局路線）。',
                  '未持有「天空之钥」：蜜蒂留在黄金城中枢封印动力炉（收集全部 6 颗水晶通过第 21 章可进入第 28–30 章真结局路线）。',
                  'Without the Sky Key, Midi remained behind to seal the Golden Castle reactor (collect all 6 Elemental Eyes by Chapter 21 to unlock Chapters 28–30 True Ending).'
                )
          }
        </span>
        <div style="flex:1"></div>
        <button class="btn btn-gold" id="ending-return-title" type="button">${tr('返回標題畫面', '返回标题画面', 'Return to Title')}</button>
      `;

      const rosterHtml = party
        .map(
          (m) => `
          <div class="panel-section" style="display:flex; align-items:center; gap:10px; padding:8px;">
            <img class="pixel-crisp" src="${this.assets.portraitToDataUrl(m.portraitId, 0)}" width="52" height="52" style="border-radius:4px; border:1px solid var(--border-brass);" alt="${m.nameZh ?? ''}" />
            <div>
              <div>${this.renderGlyphWithSub(m.nameGlyphs, 'gold', 15, m.nameZh ?? '', 'font-weight:700; margin-left:4px;')}</div>
              <div style="font-size:11.5px; color:var(--ink-200);">Lv.${m.level} ${m.classNameZh ?? ''}</div>
            </div>
          </div>
        `
        )
        .join('');

      this.bodyEl.innerHTML = `
        <div style="display:flex; flex-direction:column; align-items:center; gap:16px;">
          <img class="pixel-crisp" src="${this.assets.getScreenUrl('ending')}" style="width:min(760px, 100%); border-radius:8px; border:1px solid var(--border-brass); box-shadow:var(--shadow-elevated);" alt="Ending" />
          <div style="width:100%;">
            <div class="panel-heading"><span>${tr(`遠征英雄名錄 (${party.length} 名夥伴)`, `远征英雄名录 (${party.length} 名伙伴)`, `Expedition Heroes (${party.length} Companions)`)}</span></div>
            <div class="chapter-grid">${rosterHtml}</div>
          </div>
        </div>
      `;

      this.tabsEl.querySelector('#ending-return-title')?.addEventListener('click', () => {
        this.closeBtn.style.display = 'inline-flex';
        this.hide();
        onReturnTitle();
      });
    };

    this.activeRenderFn = render;
    render();
    this.backdropEl.classList.remove('hidden');
  }

  /**
   * Opens the 30-Battlefield + 3-Cutscene Chapter Selector (`戰場回憶`).
   * Lets players choose between using the Sandbox Preset Party (`buildPartyForChapter`) or carrying their Current Campaign Party.
   */
  openChapterSelect(
    onSelectChapter: (chapterId: number, useCampaignParty?: boolean) => void,
    hasActiveCampaignParty = false
  ): void {
    this.sound.playSfx('confirm');
    this.closeBtn.style.display = 'inline-flex';
    this.titleEl.textContent = tr(
      '戰場回憶 · 章節選擇 (30 戰役關卡 + 3 劇情演武)',
      '战场回忆 · 章节选择 (30 战役关卡 + 3 剧情演武)',
      'Chapter Select (30 Campaign Battlefields + 3 Story Cutscenes)'
    );

    let useCampaignParty = false;
    const clearedSet = new Set(getClearedChapters());

    const render = () => {
      this.titleEl.textContent = tr(
        '戰場回憶 · 章節選擇 (30 戰役關卡 + 3 劇情演武)',
        '战场回忆 · 章节选择 (30 战役关卡 + 3 剧情演武)',
        'Chapter Select (30 Campaign Battlefields + 3 Story Cutscenes)'
      );
      this.tabsEl.innerHTML = `
        <span style="color: var(--ink-200); font-size: 12px;">
          ${tr(
            '自由測試模式：預設為該章節標準等級隊伍；從「新的傳奇」或「再續前緣」過關時則會完整保留您的實際隊伍與等級。',
            '自由测试模式：默认为该章节标准等级队伍；从「新的传奇」或「再续前缘」过关时则会完整保留您的实际队伍与等级。',
            'Sandbox Mode uses a level-scaled preset party for instant testing. Normal Campaign progression carries your actual party and levels forward.'
          )}
        </span>
        <div style="flex:1"></div>
        ${
          hasActiveCampaignParty
            ? `
              <button class="btn btn-sm ${!useCampaignParty ? 'btn-gold' : ''}" id="ch-mode-preset" type="button">
                ${tr('使用章節預設隊伍', '使用章节预设队伍', 'Use Sandbox Preset Party')}
              </button>
              <button class="btn btn-sm ${useCampaignParty ? 'btn-gold' : ''}" id="ch-mode-campaign" type="button">
                ${tr('帶著目前戰役隊伍跳關', '带着目前战役队伍跳关', 'Use Current Campaign Party')}
              </button>
            `
            : ''
        }
      `;

      this.tabsEl.querySelector('#ch-mode-preset')?.addEventListener('click', () => {
        useCampaignParty = false;
        this.sound.playSfx('cursor');
        render();
      });
      this.tabsEl.querySelector('#ch-mode-campaign')?.addEventListener('click', () => {
        useCampaignParty = true;
        this.sound.playSfx('cursor');
        render();
      });

      const cards = this.assets.gameData.chapters
        .map((ch) => {
          const isCutscene = Boolean(ch.isCutsceneMap || ch.chapterNumber > 30);
          const isCleared = clearedSet.has(ch.chapterNumber);
          const locTitle = getLocalizedChapterTitle(ch.id, ch.titleZh);
          return `
            <button class="chapter-tile" id="select-chapter-${ch.id}" data-chid="${ch.id}" type="button" style="text-align:left; ${isCleared ? 'border-color: rgba(104, 223, 160, 0.55);' : ''}">
              <div style="display:flex; justify-content:space-between; align-items:center;">
                <span style="font-family:var(--font-display); color:${isCutscene ? 'var(--ink-200)' : 'var(--gold-300)'}; font-weight:700; font-size:12.5px;">
                  ${
                    isCutscene
                      ? tr(`劇情 #${ch.chapterNumber}`, `剧情 #${ch.chapterNumber}`, `Cutscene #${ch.chapterNumber}`)
                      : tr(`第 ${ch.chapterNumber} 章`, `第 ${ch.chapterNumber} 章`, `Chapter ${ch.chapterNumber}`)
                  }
                  ${isCleared ? `<span style="color:var(--ally-green); font-size:11px; margin-left:4px;">★ ${tr('已通關', '已通关', 'Cleared')}</span>` : ''}
                </span>
                <span style="font-family:var(--font-mono); font-size:11px; color:var(--ink-400);">${ch.width}×${ch.height}</span>
              </div>
              <div>
                ${this.renderGlyphWithSub(ch.titleGlyphs, 'ivory', 17, locTitle)}
              </div>
              <div style="display:flex; justify-content:space-between; font-size:11.5px; color:var(--ink-400); margin-top:2px;">
                <span>${isCutscene ? tr('純劇情演武', '纯剧情演武', 'Scripted Story') : `${tr('出擊上限', '出击上限', 'Deploy')}: ${ch.maxDeploy}`}</span>
                <span>${isCutscene ? tr('過場角色', '过场角色', 'Cutscene Actors') : `${tr('敵軍數', '敌军数', 'Enemies')}: ${ch.enemyCount}`}</span>
              </div>
            </button>
          `;
        })
        .join('');

      this.bodyEl.innerHTML = `<div class="chapter-grid">${cards}</div>`;
      this.bodyEl.querySelectorAll<HTMLButtonElement>('.chapter-tile').forEach((btn) => {
        btn.addEventListener('click', () => {
          const cid = Number(btn.dataset.chid);
          this.sound.playSfx('confirm');
          this.hide();
          onSelectChapter(cid, useCampaignParty);
        });
      });
    };

    this.activeRenderFn = render;
    render();
    this.backdropEl.classList.remove('hidden');
  }

  /**
   * Opens the authentic `FD2.EXE` (`Obj1 + 186583..188698`, `Obj2 + 9101..9946`) Interactive Town & Encampment Map
   * between chapters, featuring Thor's (`#0 索爾`) walking sprite moving between the 6 camp facilities:
   *  - `0`: Tavern & Quarters (`酒店 / 營帳整備`, `DATO[129]` / `DATO[75]`)
   *  - `1`: Armory (`武器店`, `DATO[128]`)
   *  - `2`: Palisade Exit Gate (`離開營地 / 出擊下一章`, `DATO[0]`)
   *  - `3`: Item Shop (`道具店`, `DATO[130]`)
   *  - `4`: Church Sanctuary (`教會轉職`, `DATO[131]`)
   *  - `5`: Secret Merchant (`秘密商店`, `DATO[132]`)
   */
  openTownCamp(
    nextChapterId: number,
    party: PartyMemberSave[],
    getGold: () => number,
    setGold: (g: number) => void,
    onSaveRequest: () => void,
    onDeployNext: () => void
  ): void {
    this.runCleanup();
    this.closeBtn.style.display = 'none';
    const nextChapterNumber = nextChapterId + 1;
    const nextChTitle = getLocalizedChapterTitle(nextChapterId, '');
    this.titleEl.textContent = tr(
      `城鎮與營地整備 — 準備出擊第 ${nextChapterNumber} 章《${nextChTitle}》`,
      `城镇与营地整备 — 准备出击第 ${nextChapterNumber} 章《${nextChTitle}》`,
      `Town & Encampment — Preparing for Chapter ${nextChapterNumber}: "${nextChTitle}"`
    );

    // Exact `FD2.EXE` `Obj2 + 9781` (X) and `Obj2 + 9799` (Y) 3x6 facility doorstep tables
    const CAMP_X_TABLE: readonly [number, number, number, number, number, number][] = [
      [29, 41, 59, 154, 182, 10],   // Variant 0: FDOTHER[12] Forest Encampment (camp.png)
      [90, 33, 53, 148, 222, 196],  // Variant 1: FDOTHER[62] Festive Striped-Tent Camp (ending.png)
      [59, 10, 59, 130, 242, 136],  // Variant 2: FDOTHER[63] Stone-Walled Town Bazaar (town.png)
    ];
    const CAMP_Y_TABLE: readonly [number, number, number, number, number, number][] = [
      [46, 109, 163, 139, 65, 10],
      [30, 105, 163, 139, 85, 8],
      [26, 144, 163, 150, 31, 20],
    ];

    // Authentic `FD2.EXE` shop indexing: `shops[0]` is the Town after Ch 1 (before Ch 2, `nextChapterId === 1`),
    // `shops[1]` is after Ch 2 (before Ch 3, `nextChapterId === 2`), ..., `shops[k]` is before Ch `k + 2`!
    const shopIdx = Math.min(this.assets.gameData.shops.length - 1, Math.max(0, nextChapterId - 1));
    const shopDef = this.assets.gameData.shops[shopIdx] ?? this.assets.gameData.shops[0];
    // FD2.EXE `GLOBAL_2_9913` (`shopDef.isCampOnly`): Camp-Only intermissions (no town shops/church)
    const isCampOnlyChapter = Boolean(shopDef?.isCampOnly);
    const hasShopStock = !isCampOnlyChapter && (shopDef?.weaponShop.length > 0 || shopDef?.itemShop.length > 0);
    const hasSecretStock = !isCampOnlyChapter && (shopDef?.secretShop?.length ?? 0) > 0;

    // Authentic `FD2.EXE` `GLOBAL_2_9913` (`isCampOnly`):
    // Camp-Only chapters (after Ch 22, 23, 24, 27, 28, 29) have NO Weapon Shop, NO Item Shop, NO Church, NO Secret Shop —
    // only `[0: 主營帳 (Party Gear & Save), 2: 營門出擊 (March to Next Chapter)]`!
    const visibleFacilities: number[] = isCampOnlyChapter
      ? [0, 2]
      : hasSecretStock
        ? [0, 1, 2, 3, 4, 5]
        : [0, 1, 2, 3, 4];

    // `Obj2 + 9943`: 0 -> FDOTHER[12] ('camp'), 1 -> FDOTHER[62] ('ending'), 2 -> FDOTHER[63] ('town')
    const rawVariant = isCampOnlyChapter ? 0 : (shopDef?.secretTrigger?.[0] ?? 0);
    const campVariant: 0 | 1 | 2 = rawVariant === 2 ? 2 : rawVariant === 1 ? 1 : 0;
    const campScreenKey: 'camp' | 'ending' | 'town' =
      campVariant === 2 ? 'town' : campVariant === 1 ? 'ending' : 'camp';

    // Story-aligned HD Town & Camp-Only Hub selection + traced building silhouette outlines (320×200 logical space)
    type HdHubKey = 'town_kingdom' | 'town_harbor' | 'town_snow' | 'town_volcano' | 'camp_field';
    type BuildingZone = { outline: [number, number][]; doorstep: [number, number]; labelAnchor: [number, number] };
    const hdHubKey: HdHubKey = isCampOnlyChapter
      ? 'camp_field'
      : shopIdx === 4 || shopIdx === 5
        ? 'town_harbor'
        : shopIdx >= 14 && shopIdx <= 16
          ? 'town_snow'
          : shopIdx === 24 || shopIdx === 25
            ? 'town_volcano'
            : 'town_kingdom';

    const HD_HUB_ZONES: Record<HdHubKey, Partial<Record<number, BuildingZone>>> = {
      town_kingdom: {
        0: { outline: [[12, 48], [26, 18], [40, 14], [40, 10], [47, 10], [48, 14], [84, 8], [115, 44], [111, 48], [108, 82], [62, 96], [14, 72]], doorstep: [92, 74], labelAnchor: [62, 92] },
        1: { outline: [[14, 132], [28, 118], [32, 114], [32, 107], [44, 104], [47, 109], [90, 100], [114, 126], [108, 132], [108, 162], [48, 185], [14, 162]], doorstep: [104, 146], labelAnchor: [62, 186] },
        2: { outline: [[136, 4], [160, 4], [160, 12], [194, 12], [194, 4], [218, 4], [218, 74], [190, 74], [190, 42], [184, 34], [170, 34], [162, 42], [162, 74], [136, 74]], doorstep: [164, 68], labelAnchor: [176, 80] },
        3: { outline: [[156, 146], [172, 128], [184, 116], [222, 108], [250, 142], [246, 148], [244, 174], [206, 195], [160, 175], [160, 150]], doorstep: [172, 172], labelAnchor: [204, 190] },
        4: { outline: [[226, 64], [238, 50], [242, 32], [244, 18], [252, 0], [260, 18], [262, 32], [264, 46], [286, 32], [308, 58], [308, 96], [274, 112], [226, 94]], doorstep: [240, 96], labelAnchor: [268, 112] },
        5: { outline: [[280, 146], [316, 146], [316, 192], [280, 192]], doorstep: [274, 158], labelAnchor: [294, 144] },
      },
      town_harbor: {
        0: { outline: [[20, 38], [42, 18], [44, 12], [50, 12], [51, 16], [88, 10], [116, 42], [112, 48], [112, 78], [52, 88], [20, 76]], doorstep: [92, 72], labelAnchor: [66, 88] },
        1: { outline: [[18, 144], [26, 128], [30, 104], [44, 102], [46, 112], [88, 96], [112, 126], [106, 132], [114, 166], [44, 186], [18, 166]], doorstep: [104, 148], labelAnchor: [64, 186] },
        2: { outline: [[140, 22], [184, 32], [190, 82], [174, 80], [174, 52], [168, 46], [158, 44], [154, 50], [154, 76], [140, 74]], doorstep: [152, 72], labelAnchor: [164, 84] },
        3: { outline: [[164, 126], [184, 104], [186, 98], [194, 98], [196, 104], [248, 130], [246, 138], [246, 168], [214, 184], [166, 162]], doorstep: [174, 162], labelAnchor: [206, 186] },
        4: { outline: [[230, 66], [242, 50], [244, 32], [248, 14], [256, 30], [260, 46], [262, 52], [290, 46], [308, 68], [306, 98], [274, 114], [230, 94]], doorstep: [242, 96], labelAnchor: [270, 114] },
        5: { outline: [[280, 146], [316, 146], [316, 192], [280, 192]], doorstep: [274, 158], labelAnchor: [294, 144] },
      },
      town_snow: {
        0: { outline: [[20, 66], [38, 38], [44, 24], [56, 22], [74, 22], [112, 48], [108, 54], [108, 82], [70, 100], [22, 82]], doorstep: [92, 82], labelAnchor: [66, 98] },
        1: { outline: [[10, 148], [20, 134], [24, 118], [36, 116], [38, 108], [74, 120], [104, 132], [104, 168], [56, 184], [12, 166]], doorstep: [98, 152], labelAnchor: [58, 186] },
        2: { outline: [[136, 24], [158, 24], [158, 36], [194, 36], [194, 24], [214, 24], [214, 76], [188, 78], [188, 46], [162, 46], [160, 72], [136, 72]], doorstep: [164, 68], labelAnchor: [176, 80] },
        3: { outline: [[168, 146], [188, 128], [202, 118], [214, 116], [248, 144], [244, 150], [244, 176], [218, 192], [170, 174], [170, 150]], doorstep: [174, 172], labelAnchor: [208, 190] },
        4: { outline: [[230, 72], [242, 54], [244, 36], [252, 4], [260, 34], [264, 50], [286, 44], [308, 66], [306, 96], [274, 108], [230, 92]], doorstep: [240, 96], labelAnchor: [270, 110] },
        5: { outline: [[280, 146], [316, 146], [316, 192], [280, 192]], doorstep: [274, 158], labelAnchor: [294, 144] },
      },
      town_volcano: {
        0: { outline: [[14, 38], [38, 24], [38, 14], [60, 8], [82, 14], [82, 24], [116, 38], [116, 80], [60, 108], [14, 88]], doorstep: [92, 86], labelAnchor: [64, 104] },
        1: { outline: [[16, 144], [28, 126], [28, 104], [40, 102], [42, 116], [78, 120], [96, 142], [94, 174], [52, 192], [16, 174]], doorstep: [92, 154], labelAnchor: [56, 190] },
        2: { outline: [[146, 12], [182, 8], [214, 16], [214, 74], [198, 74], [198, 40], [190, 28], [174, 28], [166, 40], [166, 74], [146, 74]], doorstep: [170, 68], labelAnchor: [180, 80] },
        3: { outline: [[162, 144], [182, 112], [214, 132], [240, 148], [240, 180], [208, 194], [164, 172]], doorstep: [168, 172], labelAnchor: [202, 190] },
        4: { outline: [[236, 78], [246, 56], [250, 36], [260, 8], [268, 36], [272, 54], [298, 46], [314, 68], [312, 104], [278, 122], [236, 104]], doorstep: [244, 106], labelAnchor: [274, 122] },
        5: { outline: [[280, 146], [316, 146], [316, 192], [280, 192]], doorstep: [274, 158], labelAnchor: [294, 144] },
      },
      camp_field: {
        0: { outline: [[2, 104], [6, 76], [16, 60], [38, 44], [54, 28], [74, 44], [110, 60], [122, 108], [54, 138], [4, 126]], doorstep: [112, 114], labelAnchor: [62, 144] },
        2: { outline: [[214, 88], [226, 80], [226, 18], [246, 6], [316, 38], [316, 124], [266, 148], [204, 116]], doorstep: [216, 126], labelAnchor: [262, 154] },
      },
    };

    const getFacilityDoorstep = (fIdx: number): [number, number] => {
      if (this.assets.isHdMode()) {
        const z = HD_HUB_ZONES[hdHubKey][fIdx];
        if (z) return z.doorstep;
      }
      return [CAMP_X_TABLE[campVariant][fIdx], CAMP_Y_TABLE[campVariant][fIdx]];
    };

    const pointInPolygon = (px: number, py: number, poly: [number, number][]): boolean => {
      let inside = false;
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const [xi, yi] = poly[i];
        const [xj, yj] = poly[j];
        const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-6) + xi;
        if (intersect) inside = !inside;
      }
      return inside;
    };

    type CampViewMode = 'map' | 'party' | 'weapon' | 'item' | 'church' | 'secret';
    type ShopSubMode = 'buy' | 'sell' | 'equip';
    type TavernSubMode = 'gear' | 'status';
    type ChurchSubMode = 'revive' | 'promote' | 'party';
    let activeTab: CampViewMode = 'map';
    let shopSubMode: ShopSubMode = 'buy';
    let tavernSubMode: TavernSubMode = 'gear';
    let churchSubMode: ChurchSubMode = 'promote';
    let transferSlotIdx: number | null = null;
    let roomFeedbackMsg: string | null = null;
    let selectedMemberIdx = 0;
    let facilityIdx = 0; // 0..5 matching `Obj2 + 16683`
    let hoveredFacilityIdx: number | null = null;
    const [initThorX, initThorY] = getFacilityDoorstep(0);
    let thorX = initThorX;
    let thorY = initThorY;
    let thorDir = 0; // 0=Down/Front, 1=Left, 2=Up, 3=Right
    let walkAnim: {
      fromX: number;
      fromY: number;
      toX: number;
      toY: number;
      startMs: number;
      durMs: number;
      dir: number;
      onArrive?: () => void;
    } | null = null;
    let rafId: number | null = null;

    const getFacilityMeta = (fIdx: number) => {
      const gd = this.assets.gameData;
      const sysGlyphs = gd.sysStrings?.[495 + fIdx] ?? [];
      switch (fIdx) {
        case 0:
          return {
            idx: 0,
            sysGlyphs,
            shortLabel: isCampOnlyChapter
              ? tr('主營帳', '主营帐', 'Command Tent')
              : tr('酒店 · 整備', '酒店 · 整备', 'Tavern & Gear'),
            titleLabel: isCampOnlyChapter
              ? tr('野戰主營帳 (隊伍裝備與記錄)', '野战主营帐 (队伍装备与记录)', 'Field Command Tent (Party Gear & Save)')
              : tr('城鎮酒店 (隊伍整備與記錄進度)', '城镇酒店 (队伍整备与记录进度)', 'Town Tavern (Party Gear & Save Progress)'),
            npcId: isCampOnlyChapter ? 75 : 129,
            enabled: true,
            greeting: isCampOnlyChapter
              ? tr('在此整理各隊員的武器防具、使用能力藥水或記錄進度。', '在此整理各队员的武器防具、使用能力药水或记录进度。', 'Organize your heroes’ equipment, consume stat potions, or save your progress here.')
              : tr('「歡迎來到酒店！您可以在此整理隊伍裝備或記錄冒險進度。」', '“欢迎来到酒店！您可以在此整理队伍装备或记录冒险进度。”', '"Welcome to the Tavern! Manage your party’s gear or save your adventure progress here."'),
          };
        case 1:
          return {
            idx: 1,
            sysGlyphs,
            shortLabel: tr('武器店', '武器店', 'Armory'),
            titleLabel: tr('武器與防具店', '武器与防具店', 'Weapons & Armor Shop'),
            npcId: 128,
            enabled: hasShopStock,
            greeting: hasShopStock
              ? tr('「挑把稱手的兵器吧！本店販售本章最新鍛造的武器與防具。」', '“挑把称手的兵器吧！本店贩售本章最新锻造的武器与防具。”', '"Pick a fine blade! We carry freshly forged weapons and armor for this chapter."')
              : tr('（野戰行軍營地無武器店鋪，請於主營帳整備現有裝備）', '（野战行军营地无武器店铺，请于主营帐整备现有装备）', '(No Armory available in this field camp; manage existing gear in the Command Tent.)'),
          };
        case 2:
          return {
            idx: 2,
            sysGlyphs,
            shortLabel: tr('營門出擊', '营门出击', 'Exit Gate'),
            titleLabel: tr(`離開營地 → 出擊第 ${nextChapterNumber} 章`, `离开营地 → 出击第 ${nextChapterNumber} 章`, `Leave Camp → March to Chapter ${nextChapterNumber}`),
            npcId: (party.find((m) => (m.baseHeroId ?? m.uid) === 0) ?? party[0])?.portraitId ?? 0,
            enabled: true,
            greeting: tr(
              `整備完畢後，可由此離開營地並出擊第 ${nextChapterNumber} 章《${getLocalizedChapterTitle(nextChapterId, '')}》！`,
              `整备完毕后，可由此离开营地并出击第 ${nextChapterNumber} 章《${getLocalizedChapterTitle(nextChapterId, '')}》！`,
              `When your party is ready, pass through the gate to march into Chapter ${nextChapterNumber}: "${getLocalizedChapterTitle(nextChapterId, '')}"!`
            ),
          };
        case 3:
          return {
            idx: 3,
            sysGlyphs,
            shortLabel: tr('道具店', '道具店', 'Item Shop'),
            titleLabel: tr('道具與藥水店', '道具与药水店', 'Potions & Items Shop'),
            npcId: 130,
            enabled: hasShopStock,
            greeting: hasShopStock
              ? tr('「出征前別忘了添購療傷藥草與解毒劑！」', '“出征前别忘了添购疗伤药草与解毒剂！”', '"Don’t forget to stock up on healing herbs and antidotes before marching out!"')
              : tr('（野戰行軍營地無道具店鋪）', '（野战行军营地无道具店铺）', '(No Item Shop available in this field camp.)'),
          };
        case 4: {
          const fallenCnt = party.filter((m) => m.fallen).length;
          return {
            idx: 4,
            sysGlyphs,
            shortLabel: tr('教會', '教会', 'Sanctuary'),
            titleLabel: tr('聖堂教會 (復活 · 轉職 · 記錄)', '圣堂教会 (复活 · 转职 · 记录)', 'Church Sanctuary (Resurrection · Promotion · Save)'),
            npcId: 131,
            enabled: !isCampOnlyChapter,
            greeting: !isCampOnlyChapter
              ? fallenCnt > 0
                ? tr(
                    `「願聖光庇佑諸位。偵測到有 ${fallenCnt} 位夥伴在戰場倒下，請讓我為他們舉行復活祈禱。」`,
                    `“愿圣光庇佑诸位。检测到有 ${fallenCnt} 位伙伴在战场倒下，请让我为他们举行复活祈祷。”`,
                    `"May the Light bless you. ${fallenCnt} fallen hero(es) await resurrection here at the Sanctuary."`
                  )
                : tr('「願聖光庇佑諸位。您可在此復活陣亡夥伴、為 Lv 20 英雄舉行轉職儀式，或記錄旅程。」', '“愿圣光庇佑诸位。您可在此复活阵亡伙伴、为 Lv 20 英雄举行转职仪式，或记录旅程。”', '"May the Light bless your company. Resurrect fallen allies, promote Lv 20 heroes, or save your journey here."')
              : tr('（野戰行軍營地無聖堂教會）', '（野战行军营地无圣堂教会）', '(No Church Sanctuary available in this field camp.)'),
          };
        }
        default:
          return {
            idx: 5,
            sysGlyphs,
            shortLabel: tr('秘密商店', '秘密商店', 'Secret Shop'),
            titleLabel: tr('神秘行商 (隱藏寶物與秘藥)', '神秘行商 (隐藏宝物与秘药)', 'Secret Merchant (Rare Relics & Elixirs)'),
            npcId: 132,
            enabled: hasSecretStock,
            greeting: hasSecretStock
              ? tr('「嘿嘿……居然被你找到這裡了！看看這些市面上買不到的稀世珍寶吧！」', '“嘿嘿……居然被你找到这里了！看看这些市面上买不到的稀世珍宝吧！”', '"Heh heh... so you found my hidden tent! Take a look at these rare treasures you won’t find anywhere else!"')
              : tr('（本章無秘密商人存貨）', '（本章无秘密商人存货）', '(The Secret Merchant has no wares in this chapter.)'),
          };
      }
    };

    const formatDosSecretHint = (): string => {
      if (!hasSecretStock || !shopDef?.secretTrigger) return '';
      const [, fromFac, scanCode] = shopDef.secretTrigger;
      const fromMeta = getFacilityMeta(fromFac);
      let keyDesc = `Key ${scanCode}`;
      if (scanCode >= 84 && scanCode <= 93) keyDesc = `Shift+F${scanCode - 83}`;
      else if (scanCode >= 94 && scanCode <= 103) keyDesc = `Ctrl+F${scanCode - 93}`;
      else if (scanCode >= 104 && scanCode <= 113) keyDesc = `Alt+F${scanCode - 103}`;
      return tr(
        `💡 原版秘技：站在【${fromMeta.shortLabel}】按 ${keyDesc}（或直接點擊地圖上 5 號「秘密商店」帳篷）可拜訪秘密商人！`,
        `💡 原版秘技：站在【${fromMeta.shortLabel}】按 ${keyDesc}（或直接点击地图上 5 号“秘密商店”帐篷）可拜访秘密商人！`,
        `💡 Classic Secret: Stand at [${fromMeta.shortLabel}] and press ${keyDesc} (or click Tent #5 "Secret Shop" on the map) to visit the Secret Merchant!`
      );
    };

    const syncTownTabBgm = () => {
      // Exact `FD2.EXE` Town / Camp BGM (`Obj1 + 187188, 188565..188670`):
      //  - `map` (Interactive Camp Map): `FDMUS[10]`
      //  - `party` (Tavern / Quarters): `FDMUS[13]` (or `10` in field camp)
      //  - `weapon` / `secret` (Armory / Secret Merchant): `FDMUS[14]`
      //  - `item` (Item Shop): `FDMUS[15]`
      //  - `church` (Sanctuary): `FDMUS[11]`
      if (activeTab === 'map') {
        this.sound.playBgmBySourceIndex(10);
      } else if (activeTab === 'party') {
        this.sound.playBgmBySourceIndex(isCampOnlyChapter ? 10 : 13);
      } else if (activeTab === 'weapon' || activeTab === 'secret') {
        this.sound.playBgmBySourceIndex(14);
      } else if (activeTab === 'item') {
        this.sound.playBgmBySourceIndex(15);
      } else if (activeTab === 'church') {
        this.sound.playBgmBySourceIndex(11);
      }
    };

    const enterFacility = (fIdx: number) => {
      const meta = getFacilityMeta(fIdx);
      if (fIdx === 2) {
        this.sound.playSfx('fanfare');
        this.closeBtn.style.display = 'inline-flex';
        this.hide();
        onDeployNext();
        return;
      }
      if (!meta.enabled) {
        this.sound.playSfx('cancel');
        return;
      }
      this.sound.playSfx('confirm');
      roomFeedbackMsg = null;
      transferSlotIdx = null;
      if (fIdx === 0) {
        activeTab = 'party';
        tavernSubMode = 'gear';
      } else if (fIdx === 1) {
        activeTab = 'weapon';
        shopSubMode = 'buy';
      } else if (fIdx === 3) {
        activeTab = 'item';
        shopSubMode = 'buy';
      } else if (fIdx === 4) {
        activeTab = 'church';
        churchSubMode = party.some((m) => m.fallen) ? 'revive' : 'promote';
      } else if (fIdx === 5) {
        activeTab = 'secret';
        shopSubMode = 'buy';
      }
      syncTownTabBgm();
      renderAll();
    };

    const walkThorToFacility = (targetIdx: number, enterOnArrive = false) => {
      const clamped = Math.max(0, Math.min(5, targetIdx));
      const [destX, destY] = getFacilityDoorstep(clamped);
      if (clamped === facilityIdx && !walkAnim) {
        if (enterOnArrive) {
          enterFacility(clamped);
        } else {
          this.sound.playSfx('cursor');
          renderAll();
        }
        return;
      }
      facilityIdx = clamped;
      this.sound.playSfx('cursor');
      const dx = destX - thorX;
      const dy = destY - thorY;
      const dist = Math.hypot(dx, dy);
      const dir = Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? 3 : 1) : dy < 0 ? 2 : 0;
      const durMs = Math.max(140, Math.min(360, Math.round(dist * 2.1)));
      walkAnim = {
        fromX: thorX,
        fromY: thorY,
        toX: destX,
        toY: destY,
        startMs: performance.now(),
        durMs,
        dir,
        onArrive: enterOnArrive ? () => enterFacility(clamped) : undefined,
      };
      updateMapStatusBanner();
      renderTabs();
    };

    const updateMapStatusBanner = () => {
      const bannerEl = this.bodyEl.querySelector<HTMLElement>('#camp-active-facility-banner');
      if (!bannerEl) return;
      const meta = getFacilityMeta(facilityIdx);
      const gd = this.assets.gameData;
      const npcDex = gd.unitDex[meta.npcId];
      const npcName = getLocalizedUnitName(meta.npcId, npcDex?.nameZh ?? '');
      const actionLabel =
        facilityIdx === 2
          ? tr(`出擊第 ${nextChapterNumber} 章 →`, `出击第 ${nextChapterNumber} 章 →`, `March to Ch.${nextChapterNumber} →`)
          : meta.enabled
            ? tr(`進入${meta.shortLabel} (Enter)`, `进入${meta.shortLabel} (Enter)`, `Enter ${meta.shortLabel} (Enter)`)
            : tr('此設施未開放', '此设施未开放', 'Unavailable in Field Camp');
      bannerEl.innerHTML = `
        <div style="display:flex; align-items:center; gap:12px; flex:1; min-width:0;">
          <img class="pixel-crisp" src="${this.assets.portraitToDataUrl(meta.npcId, 0)}" width="56" height="56" style="border-radius:6px; border:1px solid var(--border-brass); flex-shrink:0;" alt="${npcName}" />
          <div style="min-width:0; flex:1;">
            <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
              <span style="font-family:var(--font-display); font-size:15px; font-weight:700; color:var(--gold-200);">[${meta.idx + 1}] ${meta.titleLabel}</span>
              <span style="font-size:11.5px; color:var(--ink-400);">— ${npcName}</span>
            </div>
            <div style="font-size:12.5px; color:var(--ink-200); margin-top:3px;">${meta.greeting}</div>
          </div>
        </div>
        <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
          ${
            facilityIdx === 0 || facilityIdx === 4
              ? `<button class="btn" id="camp-banner-save-btn" type="button">${tr('記錄進度 (Save)', '记录进度 (Save)', 'Save Progress')}</button>`
              : ''
          }
          <button class="btn ${meta.enabled ? 'btn-gold' : ''}" id="camp-banner-enter-btn" ${meta.enabled ? '' : 'disabled'} type="button">
            ${actionLabel}
          </button>
        </div>
      `;
      bannerEl.querySelector('#camp-banner-enter-btn')?.addEventListener('click', () => {
        enterFacility(facilityIdx);
      });
      bannerEl.querySelector('#camp-banner-save-btn')?.addEventListener('click', () => {
        this.sound.playBgmBySourceIndex(11);
        onSaveRequest();
      });
    };

    const drawCampMapFrame = (nowMs: number) => {
      const canvas = this.bodyEl.querySelector<HTMLCanvasElement>('#camp-interactive-canvas');
      if (!canvas) return;
      const isHd = this.assets.getEditionMode() === 'hd';
      const scale = isHd ? 4 : 1;
      const targetW = 320 * scale;
      const targetH = 200 * scale;
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      const ctx = canvas.getContext('2d')!;
      ctx.imageSmoothingEnabled = isHd;
      if (isHd) ctx.imageSmoothingQuality = 'high';

      // 1. Step Thor's walking interpolation if active
      if (walkAnim) {
        const t = Math.min(1, (nowMs - walkAnim.startMs) / Math.max(1, walkAnim.durMs));
        thorX = walkAnim.fromX + (walkAnim.toX - walkAnim.fromX) * t;
        thorY = walkAnim.fromY + (walkAnim.toY - walkAnim.fromY) * t;
        thorDir = walkAnim.dir;
        if (t >= 1) {
          thorX = walkAnim.toX;
          thorY = walkAnim.toY;
          thorDir = 0;
          const cb = walkAnim.onArrive;
          walkAnim = null;
          if (cb) {
            cb();
            return;
          }
        }
      } else {
        const [dx, dy] = getFacilityDoorstep(facilityIdx);
        thorX = dx;
        thorY = dy;
        thorDir = 0;
      }

      // 2. Draw 320x200 (or 1280x800 HD) story-aligned Town / War Camp background
      const bgImg = this.assets.getScreenImage(isHd ? hdHubKey : campScreenKey);
      if (bgImg) {
        ctx.drawImage(bgImg, 0, 0, bgImg.width, bgImg.height, 0, 0, targetW, targetH);
      } else {
        ctx.fillStyle = '#0b101b';
        ctx.fillRect(0, 0, targetW, targetH);
      }

      // 3. Draw building silhouette outline highlight (HD) or classic doorstep markers (1995 DOS) ONLY for available facilities
      const pulse = 0.5 + 0.5 * Math.sin(nowMs / 210);
      for (const fIdx of visibleFacilities) {
        const [doorX, doorY] = getFacilityDoorstep(fIdx);
        const fx = doorX * scale;
        const fy = doorY * scale;
        const boxPx = 24 * scale;
        const isSelected = fIdx === facilityIdx;
        const isHovered = fIdx === hoveredFacilityIdx;
        const meta = getFacilityMeta(fIdx);
        const hdZone = isHd ? HD_HUB_ZONES[hdHubKey][fIdx] : undefined;

        ctx.save();
        if (hdZone) {
          // Highlight the actual building silhouette outline with a luminous glow (NO plain square box!)
          if (isSelected || isHovered) {
            ctx.beginPath();
            hdZone.outline.forEach(([px, py], i) => {
              if (i === 0) ctx.moveTo(px * scale, py * scale);
              else ctx.lineTo(px * scale, py * scale);
            });
            ctx.closePath();
            ctx.fillStyle = isSelected
              ? `rgba(250, 212, 100, ${0.12 + 0.08 * pulse})`
              : 'rgba(120, 205, 255, 0.14)';
            ctx.fill();
            ctx.shadowColor = isSelected ? 'rgba(255, 216, 96, 0.95)' : 'rgba(110, 205, 255, 0.92)';
            ctx.shadowBlur = 14;
            ctx.strokeStyle = isSelected
              ? `rgba(255, 224, 118, ${0.84 + 0.16 * pulse})`
              : 'rgba(145, 220, 255, 0.92)';
            ctx.lineWidth = Math.max(2.5, 1.8 * scale);
            ctx.lineJoin = 'round';
            ctx.stroke();
            ctx.shadowBlur = 0;
          }
        } else {
          // Classic 1995 DOS doorstep square
          if (isSelected || isHovered) {
            ctx.strokeStyle = isSelected
              ? `rgba(248, 214, 110, ${0.75 + 0.25 * pulse})`
              : 'rgba(130, 210, 255, 0.85)';
            ctx.lineWidth = Math.max(1.5, 1.8 * scale);
            ctx.fillStyle = isSelected ? 'rgba(248, 204, 90, 0.20)' : 'rgba(120, 195, 255, 0.16)';
            ctx.beginPath();
            ctx.roundRect(fx - 2 * scale, fy - 2 * scale, boxPx + 4 * scale, boxPx + 4 * scale, 4 * scale);
            ctx.fill();
            ctx.stroke();
          } else {
            ctx.strokeStyle = meta.enabled ? 'rgba(218, 182, 98, 0.42)' : 'rgba(140, 145, 160, 0.25)';
            ctx.lineWidth = Math.max(1, 1 * scale);
            ctx.strokeRect(fx, fy, boxPx, boxPx);
          }
        }

        // Floating building nameplate badge — only shown when hovered or when Thor is standing there
        if (isSelected || isHovered) {
          const badgeText = meta.shortLabel;
          const fontPx = Math.round(9.5 * scale);
          ctx.font = `700 ${fontPx}px "Noto Sans TC", "PingFang TC", system-ui, sans-serif`;
          const textW = ctx.measureText(badgeText).width;
          const padX = 5 * scale;
          const badgeW = textW + padX * 2;
          const badgeH = 13 * scale;
          const anchorX = hdZone ? hdZone.labelAnchor[0] * scale : fx + boxPx / 2;
          const anchorY = hdZone ? hdZone.labelAnchor[1] * scale - badgeH / 2 : fy >= 152 * scale ? fy - badgeH - 3 * scale : fy + boxPx + 2 * scale;
          const bx = Math.max(2 * scale, Math.min(targetW - badgeW - 2 * scale, anchorX - badgeW / 2));
          const by = Math.max(2 * scale, Math.min(targetH - badgeH - 2 * scale, anchorY));

          ctx.fillStyle = isSelected ? 'rgba(24, 18, 8, 0.92)' : 'rgba(14, 24, 38, 0.90)';
          ctx.strokeStyle = isSelected ? '#f5d06c' : '#7cc8ff';
          ctx.lineWidth = Math.max(1, 1.1 * scale);
          ctx.beginPath();
          ctx.roundRect(bx, by, badgeW, badgeH, 3 * scale);
          ctx.fill();
          ctx.stroke();

          ctx.fillStyle = isSelected ? '#ffe28a' : !meta.enabled ? '#7c8292' : '#b8e2ff';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(badgeText, bx + badgeW / 2, by + badgeH / 2 + 0.5 * scale);
        }
        ctx.restore();
      }

      // 4. Draw Thor's (`#0 索爾`) animated 24x24 (96x96 HD) sprite (`L187905..187994`: 4-step cycle 0->1->2->1)
      const thorMember = party.find((m) => (m.baseHeroId ?? m.uid) === 0) ?? party[0];
      const thorSpriteGroup = thorMember?.spriteGroup ?? 0;
      const cycleStep = Math.floor(nowMs / (walkAnim ? 90 : 175)) % 4;
      const animFrame = cycleStep === 3 ? 1 : cycleStep;
      this.assets.drawUnitSprite(
        ctx,
        thorSpriteGroup,
        thorDir,
        animFrame,
        Math.round(thorX * scale),
        Math.round(thorY * scale),
        24 * scale,
        false
      );

      // 5. Classic 1995 DOS top signboard (hidden in HD mode where hovered/active buildings show their own nameplate)
      if (!isHd) {
        const activeMeta = getFacilityMeta(facilityIdx);
        ctx.save();
        const signW = 148 * scale;
        const signH = 22 * scale;
        const signX = Math.round((targetW - signW) / 2);
        const signY = 6 * scale;
        ctx.fillStyle = 'rgba(11, 15, 26, 0.88)';
        ctx.strokeStyle = 'rgba(232, 190, 96, 0.85)';
        ctx.lineWidth = Math.max(1, 1.4 * scale);
        ctx.beginPath();
        ctx.roundRect(signX, signY, signW, signH, 4 * scale);
        ctx.fill();
        ctx.stroke();

        if (activeMeta.sysGlyphs.length > 0) {
          const glyphW = this.assets.measureGlyphs(activeMeta.sysGlyphs, activeMeta.shortLabel, scale);
          const gx = Math.round(signX + (signW - glyphW) / 2);
          const gy = Math.round(signY + (signH - 16 * scale) / 2);
          this.assets.drawGlyphs(ctx, activeMeta.sysGlyphs, gx, gy, 'gold', scale, true, activeMeta.shortLabel);
        }
        ctx.restore();
      }
    };

    const startCampLoop = () => {
      if (rafId !== null) return;
      const tick = (now: number) => {
        if (activeTab === 'map') {
          drawCampMapFrame(now);
        }
        rafId = requestAnimationFrame(tick);
      };
      rafId = requestAnimationFrame(tick);
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      if (this.backdropEl.classList.contains('hidden')) return;
      if (activeTab !== 'map') {
        if (ev.key === 'Escape') {
          ev.preventDefault();
          this.sound.playSfx('cancel');
          activeTab = 'map';
          syncTownTabBgm();
          renderAll();
        }
        return;
      }

      // Authentic FD2.EXE `L187614..187646`: Secret Shop hotkey trigger (`Shift/Ctrl/Alt + F1..F10`)!
      if (hasSecretStock && shopDef?.secretTrigger && ev.key.startsWith('F')) {
        const fNum = Number(ev.key.slice(1));
        if (fNum >= 1 && fNum <= 10) {
          let dosScan = 0;
          if (ev.shiftKey) dosScan = 83 + fNum;
          else if (ev.ctrlKey) dosScan = 93 + fNum;
          else if (ev.altKey) dosScan = 103 + fNum;
          if (dosScan === shopDef.secretTrigger[2] && facilityIdx === shopDef.secretTrigger[1]) {
            ev.preventDefault();
            walkThorToFacility(5, false);
            return;
          }
        }
      }

      // Number shortcuts 1..visibleFacilities.length
      if (ev.key >= '1' && ev.key <= '6') {
        const chipIdx = Number(ev.key) - 1;
        if (chipIdx >= 0 && chipIdx < visibleFacilities.length) {
          ev.preventDefault();
          walkThorToFacility(visibleFacilities[chipIdx], false);
          return;
        }
      }

      // Arrow keys / WASD cycling strictly through `visibleFacilities` (e.g. `[0, 2]` in Camp-Only chapters)
      const navList = visibleFacilities.filter((f) => f !== 5);
      if (ev.key === 'ArrowLeft' || ev.key === 'a' || ev.key === 'A' || ev.key === 'ArrowDown' || ev.key === 's' || ev.key === 'S') {
        ev.preventDefault();
        const curPos = navList.indexOf(facilityIdx);
        const nextFac = navList[(curPos + 1) % navList.length] ?? 0;
        walkThorToFacility(nextFac, false);
      } else if (ev.key === 'ArrowRight' || ev.key === 'd' || ev.key === 'D' || ev.key === 'ArrowUp' || ev.key === 'w' || ev.key === 'W') {
        ev.preventDefault();
        const curPos = navList.indexOf(facilityIdx);
        const prevFac = navList[(curPos <= 0 ? navList.length - 1 : curPos - 1)] ?? 0;
        walkThorToFacility(prevFac, false);
      } else if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        enterFacility(facilityIdx);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    this.activeCleanupFn = () => {
      window.removeEventListener('keydown', onKeyDown);
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    const renderTabs = () => {
      const fallenCount = party.filter((m) => m.fallen).length;
      const aliveCount = party.length - fallenCount;
      const activeLocLabel =
        activeTab === 'map'
          ? isCampOnlyChapter
            ? tr('🏕️ 野戰行軍營地', '🏕️ 野战行军营地', '🏕️ Field Encampment')
            : tr('🏘️ 城鎮廣場 (點擊建築進入房間)', '🏘️ 城镇广场 (点击建筑进入房间)', '🏘️ Town Square (Click any building to enter)')
          : activeTab === 'party'
            ? tr('🍺 酒店 · 隊伍整備', '🍺 酒店 · 队伍整备', '🍺 Tavern & Party Gear')
            : activeTab === 'weapon'
              ? tr('⚔️ 武器與防具店', '⚔️ 武器与防具店', '⚔️ Weapons & Armor')
              : activeTab === 'item'
                ? tr('🧪 道具與藥水店', '🧪 道具与药水店', '🧪 Item & Potion Shop')
                : activeTab === 'church'
                  ? tr('⛪ 聖堂教會', '⛪ 圣堂教会', '⛪ Church Sanctuary')
                  : tr('🔮 秘密商人帳篷', '🔮 秘密商人帐篷', '🔮 Secret Merchant');

      this.tabsEl.innerHTML = `
        <div class="town-status-bar">
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            ${
              activeTab !== 'map'
                ? `<button class="btn btn-sm" id="camp-tab-map" type="button">← ${tr('返回小鎮', '返回小镇', 'Town Map')}</button>`
                : ''
            }
            <span class="town-loc-pill">${activeLocLabel}</span>
            <span class="town-roster-pill">⚔️ ${tr(`出戰 ${aliveCount} 位`, `出战 ${aliveCount} 位`, `Active: ${aliveCount}`)}</span>
            ${
              fallenCount > 0 && !isCampOnlyChapter
                ? `<button class="town-fallen-alert-btn" id="camp-tab-church" type="button">💀 ${tr(`陣亡 ${fallenCount} 位 · 前往教會復活`, `阵亡 ${fallenCount} 位 · 前往教会复活`, `${fallenCount} Fallen · Visit Church`)}</button>`
                : ''
            }
          </div>
          <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            <span class="town-gold-pill">💰 ${getGold().toLocaleString()} G</span>
            <button class="btn btn-sm" id="camp-save-btn" type="button">💾 ${tr('記錄進度', '记录进度', 'Save')}</button>
            <button class="btn btn-sm btn-gold" id="camp-deploy-btn" type="button">🚩 ${tr(`出擊第 ${nextChapterNumber} 章 →`, `出击第 ${nextChapterNumber} 章 →`, `March Ch.${nextChapterNumber} →`)}</button>
          </div>
        </div>
      `;

      this.tabsEl.querySelector('#camp-tab-map')?.addEventListener('click', () => {
        activeTab = 'map';
        transferSlotIdx = null;
        this.sound.playSfx('cancel');
        syncTownTabBgm();
        renderAll();
      });
      this.tabsEl.querySelector('#camp-tab-church')?.addEventListener('click', () => {
        facilityIdx = 4;
        activeTab = 'church';
        churchSubMode = 'revive';
        transferSlotIdx = null;
        this.sound.playSfx('confirm');
        syncTownTabBgm();
        renderAll();
      });
      this.tabsEl.querySelector('#camp-save-btn')?.addEventListener('click', () => {
        this.sound.playBgmBySourceIndex(11);
        onSaveRequest();
      });
      this.tabsEl.querySelector('#camp-deploy-btn')?.addEventListener('click', () => {
        if (activeTab === 'map' && facilityIdx !== 2) {
          walkThorToFacility(2, true);
          return;
        }
        this.sound.playSfx('fanfare');
        this.closeBtn.style.display = 'inline-flex';
        this.hide();
        onDeployNext();
      });
    };

    let savedDockScrollTop = 0;
    let draggedSlotIdx: number | null = null;

    const transferItemToAlly = (fromSlot: number, targetIdx: number): boolean => {
      const gd = this.assets.gameData;
      const srcMember = party[selectedMemberIdx];
      const target = party[targetIdx];
      if (!srcMember || !target || targetIdx === selectedMemberIdx) return false;
      if (srcMember.items[fromSlot] === undefined) return false;
      const srcName = getLocalizedUnitName(srcMember.uid, srcMember.nameZh ?? '');
      const dstName = getLocalizedUnitName(target.uid, target.nameZh ?? '');
      if (target.items.length >= 8) {
        roomFeedbackMsg = tr(
          `⚠️ ${dstName} 道具袋已滿（8/8），無法接收道具！`,
          `⚠️ ${dstName} 道具袋已满（8/8），无法接收道具！`,
          `⚠️ ${dstName}'s bag is full (8/8)!`
        );
        this.sound.playSfx('cancel');
        renderBody();
        return false;
      }
      // Check whether the moved item was currently equipped on the original hero
      let eqWSlot = -1;
      let eqASlot = -1;
      for (let i = 0; i < srcMember.items.length; i++) {
        const itCheck = gd.items[srcMember.items[i]];
        if (!itCheck) continue;
        if (eqWSlot < 0 && itCheck.category === 'weapon' && canUnitEquipItem(srcMember, itCheck, gd)) eqWSlot = i;
        if (eqASlot < 0 && itCheck.category === 'armor' && canUnitEquipItem(srcMember, itCheck, gd)) eqASlot = i;
      }
      const wasEquipped = fromSlot === eqWSlot || fromSlot === eqASlot;
      // Removing from `srcMember.items` immediately unequips it from the original hero
      const [iid] = srcMember.items.splice(fromSlot, 1);
      const it = gd.items[iid];
      target.items.push(iid);
      transferSlotIdx = null;
      draggedSlotIdx = null;
      roomFeedbackMsg = wasEquipped
        ? tr(
            `📦 ${srcName} 已卸下並將「${it?.nameZh ?? ''}」交給 ${dstName}！`,
            `📦 ${srcName} 已卸下并将「${it?.nameZh ?? ''}」交给 ${dstName}！`,
            `📦 ${srcName} unequipped and passed ${it?.nameZh ?? ''} to ${dstName}!`
          )
        : tr(
            `📦 ${srcName} 已將「${it?.nameZh ?? ''}」交給 ${dstName}！`,
            `📦 ${srcName} 已将「${it?.nameZh ?? ''}」交给 ${dstName}！`,
            `📦 ${srcName} passed ${it?.nameZh ?? ''} to ${dstName}!`
          );
      this.sound.playSfx('confirm');
      renderAll();
      return true;
    };

    const bindMemberSelector = () => {
      const dock = this.bodyEl.querySelector<HTMLElement>('.room-hero-dock');
      if (dock && savedDockScrollTop > 0) {
        dock.scrollTop = savedDockScrollTop;
      }
      this.bodyEl.querySelectorAll<HTMLButtonElement>('[data-midx]').forEach((b) => {
        const targetIdx = Number(b.dataset.midx);
        b.addEventListener('click', () => {
          selectedMemberIdx = targetIdx;
          transferSlotIdx = null;
          this.sound.playSfx('cursor');
          renderBody();
        });
        b.addEventListener('dragover', (e) => {
          if (draggedSlotIdx === null || targetIdx === selectedMemberIdx) return;
          e.preventDefault();
          const target = party[targetIdx];
          const canReceive = Boolean(target && target.items.length < 8);
          if (e.dataTransfer) e.dataTransfer.dropEffect = canReceive ? 'move' : 'none';
          b.classList.toggle('drag-over-valid', canReceive);
          b.classList.toggle('drag-over-full', !canReceive);
        });
        b.addEventListener('dragleave', () => {
          b.classList.remove('drag-over-valid', 'drag-over-full');
        });
        b.addEventListener('drop', (e) => {
          e.preventDefault();
          b.classList.remove('drag-over-valid', 'drag-over-full');
          const rawSlot = draggedSlotIdx ?? Number(e.dataTransfer?.getData('text/plain'));
          if (!Number.isFinite(rawSlot) || rawSlot < 0) return;
          transferItemToAlly(rawSlot, targetIdx);
        });
      });
    };

    const bindBackToMapBtn = () => {
      this.bodyEl.querySelector('#camp-back-to-map-btn')?.addEventListener('click', () => {
        this.sound.playSfx('cancel');
        activeTab = 'map';
        syncTownTabBgm();
        renderAll();
      });
    };

    const renderBody = () => {
      const prevDock = this.bodyEl.querySelector<HTMLElement>('.room-hero-dock');
      if (prevDock) savedDockScrollTop = prevDock.scrollTop;
      if (activeTab === 'map') {
        const quickChipsHtml = visibleFacilities
          .map((fIdx, chipIdx) => {
            const m = getFacilityMeta(fIdx);
            const active = fIdx === facilityIdx;
            return `
              <button class="btn btn-sm ${active ? 'btn-gold' : ''}" data-camp-fac="${fIdx}" type="button">
                ${chipIdx + 1}. ${m.shortLabel}
              </button>
            `;
          })
          .join('');
        const secretHintText = formatDosSecretHint();

        this.bodyEl.innerHTML = `
          <div style="display:flex; flex-direction:column; gap:10px;">
            <div class="camp-map-stage">
              <canvas id="camp-interactive-canvas" class="camp-map-canvas" width="320" height="200"></canvas>
            </div>
            <div id="camp-active-facility-banner" class="panel-section" style="display:flex; align-items:center; justify-content:space-between; gap:12px; flex-wrap:wrap; padding:10px 14px;"></div>
            <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; font-size:12px; color:var(--ink-400);">
              <div style="display:flex; gap:6px; flex-wrap:wrap; align-items:center;">
                <span>${
                  isCampOnlyChapter
                    ? tr('移動索爾：方向鍵 ←/→ 或點擊營帳/出擊門 · Enter 進入', '移动索尔：方向键 ←/→ 或点击营帐/出击门 · Enter 进入', 'Move Thor: Arrow Keys ←/→ or Click Camp/Gate · Enter to Operate')
                    : tr('移動索爾：方向鍵 ←/→ 或點擊建築 · Enter 進入設施', '移动索尔：方向键 ←/→ 或点击建筑 · Enter 进入设施', 'Move Thor: Arrow Keys ←/→ or Click Building · Enter to Operate')
                }:</span>
                ${quickChipsHtml}
              </div>
              ${secretHintText ? `<div style="color:var(--gold-300); font-size:11.5px;">${secretHintText}</div>` : ''}
            </div>
          </div>
        `;

        updateMapStatusBanner();
        this.bodyEl.querySelectorAll<HTMLButtonElement>('[data-camp-fac]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const targetIdx = Number(btn.dataset.campFac);
            if (targetIdx === facilityIdx) {
              enterFacility(targetIdx);
            } else {
              walkThorToFacility(targetIdx, targetIdx !== 2);
            }
          });
        });

        const canvas = this.bodyEl.querySelector<HTMLCanvasElement>('#camp-interactive-canvas');
        if (canvas) {
          const hitTestFacility = (ev: MouseEvent): number | null => {
            const rect = canvas.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) return null;
            const nx = ((ev.clientX - rect.left) / rect.width) * 320;
            const ny = ((ev.clientY - rect.top) / rect.height) * 200;
            if (this.assets.isHdMode()) {
              // First check exact building silhouette polygons so clicking anywhere on a building selects it!
              for (const fIdx of visibleFacilities) {
                const zone = HD_HUB_ZONES[hdHubKey][fIdx];
                if (zone && pointInPolygon(nx, ny, zone.outline)) {
                  return fIdx;
                }
              }
            }
            let bestIdx: number | null = null;
            let bestDist = 42; // generous click radius around doorstep & nameplate badge
            for (const fIdx of visibleFacilities) {
              const [dx, dy] = getFacilityDoorstep(fIdx);
              const cx = dx + 12;
              const cy = dy + 14;
              const d = Math.hypot(nx - cx, ny - cy);
              if (d < bestDist) {
                bestDist = d;
                bestIdx = fIdx;
              }
            }
            return bestIdx;
          };

          canvas.addEventListener('mousemove', (ev) => {
            hoveredFacilityIdx = hitTestFacility(ev);
          });
          canvas.addEventListener('mouseleave', () => {
            hoveredFacilityIdx = null;
          });
          canvas.addEventListener('click', (ev) => {
            const hit = hitTestFacility(ev);
            if (hit === null) return;
            if (hit === facilityIdx && !walkAnim) {
              enterFacility(hit);
            } else {
              // Walk Thor to the clicked tent; auto-enter shops/tavern/church on arrival, or stop at Exit Gate first for safety
              walkThorToFacility(hit, hit !== 2);
            }
          });
        }

        drawCampMapFrame(performance.now());
        startCampLoop();
        return;
      }

      const member = party[selectedMemberIdx] ?? party[0];
      if (!member) return;
      const gd = this.assets.gameData;
      const clsLabel = member.classNameZh ?? getUnitClassLabel(member.uid, member.classId, gd);
      const isHd = this.assets.isHdMode();
      const roomScreenKey: 'tavern' | 'camp_command_room' | 'church' | 'shop' | 'weapon_shop' | 'secret_shop' =
        activeTab === 'church'
          ? 'church'
          : activeTab === 'party'
            ? isCampOnlyChapter && isHd
              ? 'camp_command_room'
              : 'tavern'
            : activeTab === 'weapon'
              ? 'weapon_shop'
              : activeTab === 'secret'
                ? 'secret_shop'
                : 'shop';
      const artSrc = this.assets.getScreenUrl(roomScreenKey);
      const activeFacMeta = getFacilityMeta(
        activeTab === 'party' ? 0 : activeTab === 'weapon' ? 1 : activeTab === 'item' ? 3 : activeTab === 'church' ? 4 : 5
      );
      const npcDex = gd.unitDex[activeFacMeta.npcId];
      const npcName = getLocalizedUnitName(activeFacMeta.npcId, npcDex?.nameZh ?? '');
      const speechLine = roomFeedbackMsg ?? activeFacMeta.greeting;

      const getItemEmblem = (it: { category: string; useEffect?: number }): string => {
        if (it.category === 'weapon') return '⚔️';
        if (it.category === 'armor') return '🛡️';
        if (it.category === 'special') return '👑';
        if (it.useEffect && [8, 9, 10, 17, 18, 19].includes(it.useEffect)) return '✨';
        return '🧪';
      };

      const getMemberEquipped = (m: PartyMemberSave) => {
        let eqWSlot = -1;
        let eqASlot = -1;
        for (let i = 0; i < m.items.length; i++) {
          const it = gd.items[m.items[i]];
          if (!it) continue;
          if (eqWSlot < 0 && it.category === 'weapon' && canUnitEquipItem(m, it, gd)) eqWSlot = i;
          if (eqASlot < 0 && it.category === 'armor' && canUnitEquipItem(m, it, gd)) eqASlot = i;
        }
        const eqW = eqWSlot >= 0 ? gd.items[m.items[eqWSlot]] ?? null : null;
        const eqA = eqASlot >= 0 ? gd.items[m.items[eqASlot]] ?? null : null;
        return {
          eqWSlot,
          eqASlot,
          eqW,
          eqA,
          effAp: m.baseAp + (eqW ? Math.max(0, eqW.ap) : 0),
          effDp: m.baseDp + (eqA ? Math.max(0, eqA.dp) : 0) + (eqW ? Math.max(0, eqW.dp) : 0),
          effDx: m.baseDx + (eqW ? Math.max(0, eqW.hit) : 0),
        };
      };

      const renderHeroStatBars = (m: PartyMemberSave) => {
        const eq = getMemberEquipped(m);
        const bar = (label: string, val: number, maxRef: number, cls: string, extra = '') => {
          const pct = Math.max(6, Math.min(100, Math.round((val / maxRef) * 100)));
          return `
            <div class="room-stat-row">
              <span class="room-stat-lbl">${label}</span>
              <div class="room-stat-track"><div class="room-stat-fill ${cls}" style="width:${pct}%;"></div></div>
              <span class="room-stat-num">${val}${extra}</span>
            </div>
          `;
        };
        return `
          <div class="room-stat-bars">
            ${bar('HP', m.maxHp, 360, 'hp')}
            ${bar('MP', m.maxMp, 180, 'mp')}
            ${bar('AP', eq.effAp, 180, 'ap', eq.eqW ? ` (+${eq.eqW.ap})` : '')}
            ${bar('DP', eq.effDp, 140, 'dp', eq.eqA ? ` (+${eq.eqA.dp})` : '')}
            ${bar('DX', m.baseDx, 120, 'dx')}
            ${bar('MV', m.mv, 12, 'mv')}
          </div>
        `;
      };

      const renderHeroDock = () => `
        <div class="room-hero-dock">
          ${party
            .map((m, idx) => {
              const active = idx === selectedMemberIdx;
              const heroName = getLocalizedUnitName(m.uid, m.nameZh ?? '');
              return `
                <button class="room-hero-chip ${active ? 'active' : ''} ${m.fallen ? 'fallen' : ''}" data-midx="${idx}" type="button">
                  <div class="room-hero-avatar-wrap">
                    <img class="${isHd ? '' : 'pixel-crisp'}" src="${this.assets.portraitToDataUrl(m.portraitId, 0)}" alt="${heroName}" />
                    ${m.fallen ? `<span class="room-hero-fallen-tag">💀</span>` : `<span class="room-hero-lv-tag">Lv${m.level}</span>`}
                  </div>
                  <div class="room-hero-name" style="color:${m.fallen ? '#fca5a5' : active ? '#fde047' : '#f8fafc'};">${heroName}</div>
                  <div class="room-hero-sub" style="color:${m.fallen ? '#fca5a5' : '#93c5fd'};">${m.fallen ? tr('陣亡', '阵亡', 'Fallen') : `🎒 ${m.items.length}/8`}</div>
                </button>
              `;
            })
            .join('')}
        </div>
      `;

      const renderRoomHeroShell = (
        roomTitle: string,
        iconBtnsHtml: string,
        panelInnerHtml: string
      ) => `
        <div class="room-stage-shell ${isHd ? 'hd-room-mode' : 'classic-room-mode'}">
          <div class="room-scene-hero">
            <img class="room-scene-bg ${isHd ? '' : 'pixel-crisp'}" src="${artSrc}" alt="${roomTitle}" />
            <div class="room-scene-vignette"></div>
            <div class="room-top-bar">
              <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                <button class="btn btn-sm" id="camp-back-to-map-btn" type="button" style="background:rgba(12,20,48,0.92); border-color:#d4af57; color:#fde68a;">
                  ← ${tr('返回城鎮 (Esc)', '返回城镇 (Esc)', 'Town Map (Esc)')}
                </button>
                <div class="room-sign-plate">${roomTitle}</div>
              </div>
              <div class="room-gold-plate">💰 ${getGold().toLocaleString()} G</div>
            </div>
            <div class="room-bottom-overlay">
              <div class="room-speech-box">
                <div class="room-speech-name">${npcName}</div>
                <div>${speechLine}</div>
              </div>
              <div class="room-icon-bar">${iconBtnsHtml}</div>
            </div>
          </div>
          <div class="room-blue-panel">
            ${renderHeroDock()}
            ${panelInnerHtml}
          </div>
        </div>
      `;

      const buildInventoryCardsHtml = (mode: 'equip' | 'sell', allowTransfer = true) => {
        const permLabel = tr('永久', '永久', 'Permanent');
        const eq = getMemberEquipped(member);
        if (member.items.length === 0) {
          return `<div style="color:#cbd5e1; font-size:13px; padding:10px 4px;">${tr('道具袋為空，可前往武器店或道具店添購裝備。', '道具袋为空，可前往武器店或道具店添购装备。', 'Inventory is empty. Visit the Armory or Item Shop to purchase gear.')}</div>`;
        }
        const transferBarHtml =
          allowTransfer && transferSlotIdx !== null && member.items[transferSlotIdx] !== undefined
            ? (() => {
                const tIt = gd.items[member.items[transferSlotIdx!]];
                const receivers = party
                  .map((m, idx) => ({ m, idx }))
                  .filter(({ m, idx }) => idx !== selectedMemberIdx && m.items.length < 8);
                return `
                  <div class="room-transfer-bar">
                    <div style="font-size:12px; color:#fde047; font-weight:700;">
                      📦 ${tr(`將「${tIt?.nameZh ?? ''}」傳遞給哪位隊友？`, `将「${tIt?.nameZh ?? ''}」传递给哪位队友？`, `Transfer "${tIt?.nameZh ?? ''}" to which ally?`)}
                    </div>
                    <div style="display:flex; gap:6px; flex-wrap:wrap; align-items:center;">
                      ${
                        receivers.length > 0
                          ? receivers
                              .map(
                                ({ m, idx }) => `
                                <button class="btn btn-sm btn-gold" data-transfer-to="${idx}" type="button" style="display:inline-flex; align-items:center; gap:5px;">
                                  <img class="${isHd ? '' : 'pixel-crisp'}" src="${this.assets.portraitToDataUrl(m.portraitId, 0)}" width="20" height="20" style="border-radius:3px;" alt="" />
                                  ${m.nameZh ?? ''} (${m.items.length}/8)
                                </button>
                              `
                              )
                              .join('')
                          : `<span style="font-size:12px; color:#fca5a5;">${tr('其他隊友道具袋已滿', '其他队友道具袋已满', 'All other allies have full bags')}</span>`
                      }
                      <button class="btn btn-sm" id="room-cancel-transfer" type="button">${tr('取消', '取消', 'Cancel')}</button>
                    </div>
                  </div>
                `;
              })()
            : '';
        return `
          ${transferBarHtml}
          ${
            allowTransfer && party.length > 1
              ? `<div class="room-drag-hint">💡 ${tr('拖曳任一道具到上方隊友頭像即可直接傳遞（已裝備會自動卸下）', '拖拽任一道具到上方队友头像即可直接传递（已装备会自动卸下）', 'Drag any item onto a teammate portrait above to transfer (equipped gear auto-unequips)')}</div>`
              : ''
          }
          <div class="room-cards-grid">
            ${member.items
              .map((iid, slotIdx) => {
                const it = gd.items[iid];
                if (!it) return '';
                const sellVal = Math.max(1, Math.floor(it.price * 0.75));
                const isCampStatPotion = [8, 9, 10, 17, 18, 19].includes(it.useEffect);
                const isEquippedPrimary = slotIdx === eq.eqWSlot || slotIdx === eq.eqASlot;
                const canEquipNow =
                  (it.category === 'weapon' || it.category === 'armor') &&
                  canUnitEquipItem(member, it, gd) &&
                  !isEquippedPrimary;
                const statDesc =
                  it.category === 'weapon'
                    ? `AP +${it.ap} · HIT ${it.hit} · Rng ${it.minRange}-${it.maxRange}`
                    : it.category === 'armor'
                      ? `DP +${it.dp} · EV +${it.ev}`
                      : it.category === 'special'
                        ? tr('特殊轉職 / 寶物', '特殊转职 / 宝物', 'Promotion / Relic')
                        : it.useEffect === 5
                          ? `HP +${it.useVal}`
                          : it.useEffect === 8
                            ? `AP +${it.useVal} (${permLabel})`
                            : it.useEffect === 9
                              ? `DP +${it.useVal} (${permLabel})`
                              : it.useEffect === 10
                                ? `DX +${it.useVal} (${permLabel})`
                                : it.useEffect === 17
                                  ? `MaxHP +${it.useVal} (${permLabel})`
                                  : it.useEffect === 18
                                    ? `MaxMP +${it.useVal} (${permLabel})`
                                    : it.useEffect === 19
                                      ? `MV +${it.useVal} (${permLabel})`
                                      : tr('消耗品', '消耗品', 'Consumable');
                return `
                  <div class="room-item-card ${isEquippedPrimary ? 'equipped' : ''} ${transferSlotIdx === slotIdx ? 'transfer-selected' : ''}" ${allowTransfer && party.length > 1 ? `draggable="true" data-drag-slot="${slotIdx}"` : ''}>
                    <div style="display:flex; align-items:center; gap:9px; min-width:0;">
                      ${allowTransfer && party.length > 1 ? `<span class="room-drag-grip" title="${tr('拖曳傳遞給隊友', '拖拽传递给队友', 'Drag to transfer')}">⋮⋮</span>` : ''}
                      <div class="room-item-emblem">${getItemEmblem(it)}</div>
                      <div style="min-width:0;">
                        <div style="display:flex; align-items:center; gap:5px; flex-wrap:wrap;">
                          ${this.renderGlyphWithSub(it.nameGlyphs, isEquippedPrimary ? 'gold' : 'ivory', 15, it.nameZh, 'font-size:12px; color:#f8fafc;')}
                          ${isEquippedPrimary ? `<span class="room-eq-badge">E</span>` : ''}
                        </div>
                        <div style="font-size:11px; color:#93c5fd; margin-top:2px;">${statDesc}</div>
                      </div>
                    </div>
                    <div style="display:flex; gap:5px; flex-shrink:0;">
                      ${
                        mode === 'equip' && isCampStatPotion
                          ? `<button class="btn btn-gold btn-sm" data-camp-use="${slotIdx}" type="button">${tr('使用', '使用', 'Use')}</button>`
                          : ''
                      }
                      ${
                        mode === 'equip' && canEquipNow
                          ? `<button class="btn btn-gold btn-sm" data-equip="${slotIdx}" type="button">${tr('裝備', '装备', 'Equip')}</button>`
                          : ''
                      }
                      ${
                        allowTransfer && party.length > 1
                          ? `<button class="btn btn-sm" data-transfer-pick="${slotIdx}" type="button">${tr('傳遞', '传递', 'Give')}</button>`
                          : ''
                      }
                      ${
                        mode === 'sell'
                          ? `<button class="btn btn-gold btn-sm" data-sell="${slotIdx}" type="button">${tr('出售', '出售', 'Sell')} +${sellVal}G</button>`
                          : ''
                      }
                    </div>
                  </div>
                `;
              })
              .join('')}
          </div>
        `;
      };

      const bindInventoryActions = () => {
        this.bodyEl.querySelectorAll<HTMLButtonElement>('[data-camp-use]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const s = Number(btn.dataset.campUse);
            const iid = member.items[s];
            const it = gd.items[iid];
            if (!it) return;
            member.items.splice(s, 1);
            if (it.useEffect === 8) member.baseAp += it.useVal || 9;
            else if (it.useEffect === 9) member.baseDp += it.useVal || 9;
            else if (it.useEffect === 10) member.baseDx += it.useVal || 7;
            else if (it.useEffect === 17) member.maxHp += it.useVal || 20;
            else if (it.useEffect === 18) member.maxMp += it.useVal || 20;
            else if (it.useEffect === 19) member.mv = Math.min(12, member.mv + (it.useVal || 1));
            roomFeedbackMsg = tr(
              `✨ ${member.nameZh ?? ''} 使用了「${it.nameZh}」，能力永久提升！`,
              `✨ ${member.nameZh ?? ''} 使用了「${it.nameZh}」，能力永久提升！`,
              `✨ ${member.nameZh ?? ''} used ${it.nameZh} — stats permanently increased!`
            );
            this.sound.playSfx('heal');
            renderAll();
          });
        });
        this.bodyEl.querySelectorAll<HTMLButtonElement>('[data-equip]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const s = Number(btn.dataset.equip);
            const [picked] = member.items.splice(s, 1);
            const it = gd.items[picked];
            member.items.unshift(picked);
            roomFeedbackMsg = tr(
              `⚔️ ${member.nameZh ?? ''} 已將「${it?.nameZh ?? ''}」設為主裝備！`,
              `⚔️ ${member.nameZh ?? ''} 已将「${it?.nameZh ?? ''}」设为主装备！`,
              `⚔️ ${member.nameZh ?? ''} equipped ${it?.nameZh ?? ''}!`
            );
            this.sound.playSfx('confirm');
            renderBody();
          });
        });
        this.bodyEl.querySelectorAll<HTMLButtonElement>('[data-transfer-pick]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const s = Number(btn.dataset.transferPick);
            transferSlotIdx = transferSlotIdx === s ? null : s;
            this.sound.playSfx('cursor');
            renderBody();
          });
        });
        this.bodyEl.querySelector('#room-cancel-transfer')?.addEventListener('click', () => {
          transferSlotIdx = null;
          this.sound.playSfx('cancel');
          renderBody();
        });
        this.bodyEl.querySelectorAll<HTMLButtonElement>('[data-transfer-to]').forEach((btn) => {
          btn.addEventListener('click', () => {
            if (transferSlotIdx === null) return;
            transferItemToAlly(transferSlotIdx, Number(btn.dataset.transferTo));
          });
        });
        this.bodyEl.querySelectorAll<HTMLElement>('[data-drag-slot]').forEach((card) => {
          const slotIdx = Number(card.dataset.dragSlot);
          card.addEventListener('dragstart', (e) => {
            draggedSlotIdx = slotIdx;
            card.classList.add('dragging');
            this.bodyEl.querySelector('.room-hero-dock')?.classList.add('drop-active');
            if (e.dataTransfer) {
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('text/plain', String(slotIdx));
            }
          });
          card.addEventListener('dragend', () => {
            draggedSlotIdx = null;
            card.classList.remove('dragging');
            this.bodyEl.querySelector('.room-hero-dock')?.classList.remove('drop-active');
            this.bodyEl.querySelectorAll('.room-hero-chip').forEach((chip) => {
              chip.classList.remove('drag-over-valid', 'drag-over-full');
            });
          });
        });
        this.bodyEl.querySelectorAll<HTMLButtonElement>('[data-sell]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const s = Number(btn.dataset.sell);
            const iid = member.items[s];
            const it = gd.items[iid];
            const gain = Math.max(1, Math.floor((it?.price ?? 20) * 0.75));
            member.items.splice(s, 1);
            setGold(getGold() + gain);
            roomFeedbackMsg = tr(
              `💰 已出售「${it?.nameZh ?? ''}」，獲得 ${gain} G！`,
              `💰 已出售「${it?.nameZh ?? ''}」，获得 ${gain} G！`,
              `💰 Sold ${it?.nameZh ?? ''} for +${gain} G!`
            );
            this.sound.playSfx('chest');
            renderAll();
          });
        });
      };

      // =========================================================================
      // ROOM 1: TAVERN / COMMAND TENT (`FDOTHER[13]`)
      // =========================================================================
      if (activeTab === 'party') {
        const memberBaseHid = member.baseHeroId ?? gd.unitDex[member.uid]?.baseHeroId ?? member.uid;
        const memberBaseLv = gd.heroes[memberBaseHid]?.level ?? 1;
        const activeGrowth = gd.unitDex[member.uid]?.growth;
        const activeLearnable = (activeGrowth?.learnableSpells ?? []).filter(
          (ls) => member.uid >= 32 || ls.level > memberBaseLv
        );
        const knownSpellsHtml =
          member.spells.length > 0
            ? member.spells
                .map((sid) => {
                  const sp = gd.spells[sid];
                  if (!sp) return '';
                  const sName = getLocalizedSpellName(sid, sp.nameZh);
                  return `<span style="display:inline-flex; align-items:center; gap:4px; padding:3px 9px; border-radius:5px; background:rgba(250,204,21,0.14); border:1px solid var(--border-brass); font-size:12px; color:#fef08a;">✨ ${sName} <span style="color:#93c5fd; font-size:10.5px;">(${sp.mpCost}MP)</span></span>`;
                })
                .join(' ')
            : `<span style="color:#94a3b8; font-size:12px;">${tr('尚未習得法術或必殺技', '尚未习得法术或必杀技', 'No spells or techniques learned yet')}</span>`;
        const skillTreeHtml =
          activeLearnable.length > 0
            ? `<div style="margin-top:8px; font-size:11.5px; color:#cbd5e1;">${tr('本職業技能樹：', '本职业技能树：', 'Class Skill Tree: ')}${activeLearnable
                .map((ls) => {
                  const sp = gd.spells[ls.spellId];
                  const sName = getLocalizedSpellName(ls.spellId, sp?.nameZh ?? ls.spellNameZh);
                  const learned = member.spells.includes(ls.spellId) || ls.level <= member.level;
                  return `<span style="color:${learned ? '#fde047' : '#94a3b8'};">Lv${ls.level}:${sName}${learned ? '✓' : ''}</span>`;
                })
                .join(' · ')}</div>`
            : '';

        const iconBtnsHtml = `
          <button class="room-icon-btn ${tavernSubMode === 'gear' ? 'active' : ''}" data-tavern-sub="gear" type="button">
            <img class="pixel-crisp" src="${this.assets.roomIconToDataUrl('tavern', 0, tavernSubMode === 'gear' ? 1 : 0)}" alt="" />
            <span>${tr('裝備整備', '装备整备', 'Gear')}</span>
          </button>
          <button class="room-icon-btn ${tavernSubMode === 'status' ? 'active' : ''}" data-tavern-sub="status" type="button">
            <img class="pixel-crisp" src="${this.assets.roomIconToDataUrl('church', 0, tavernSubMode === 'status' ? 1 : 0)}" alt="" />
            <span>${tr('能力法術', '能力法术', 'Status')}</span>
          </button>
          <button class="room-icon-btn" id="room-action-save" type="button">
            <img class="pixel-crisp" src="${this.assets.roomIconToDataUrl('tavern', 1, 0)}" alt="" />
            <span>${tr('記錄進度', '记录进度', 'Save')}</span>
          </button>
          <button class="room-icon-btn" id="room-action-exit" type="button">
            <img class="pixel-crisp" src="${this.assets.roomIconToDataUrl('tavern', 3, 0)}" alt="" />
            <span>${tr('離開酒店', '离开酒店', 'Leave')}</span>
          </button>
        `;

        const eq = getMemberEquipped(member);
        const panelInnerHtml =
          tavernSubMode === 'gear'
            ? `
              <div class="room-loadout-header">
                <div style="display:flex; align-items:center; gap:12px;">
                  <div class="room-loadout-avatar">
                    <img class="${isHd ? '' : 'pixel-crisp'}" src="${this.assets.portraitToDataUrl(member.portraitId, 0)}" width="62" height="62" alt="" />
                    <img class="pixel-crisp room-loadout-sprite" src="${this.assets.spriteToDataUrl(member.spriteGroup, 0, 0, 28)}" width="28" height="28" alt="" />
                  </div>
                  <div>
                    <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                      <span style="font-weight:700; font-size:15px; color:#fde047;">${member.nameZh ?? ''}</span>
                      <span style="font-family:var(--font-mono); font-size:12px; color:#cbd5e1;">Lv ${member.level} · ${clsLabel}</span>
                      <span style="font-family:var(--font-mono); font-size:11px; color:#93c5fd;">🎒 ${member.items.length}/8</span>
                    </div>
                    <div style="display:flex; gap:6px; flex-wrap:wrap; margin-top:6px;">
                      <span class="room-eq-pill">⚔️ ${eq.eqW ? eq.eqW.nameZh : tr('無武器', '无武器', 'No Weapon')}</span>
                      <span class="room-eq-pill">🛡️ ${eq.eqA ? eq.eqA.nameZh : tr('無防具', '无防具', 'No Armor')}</span>
                    </div>
                  </div>
                </div>
                ${renderHeroStatBars(member)}
              </div>
              ${buildInventoryCardsHtml('equip', true)}
            `
            : `
              <div class="room-loadout-header" style="align-items:flex-start;">
                <div style="display:flex; align-items:flex-start; gap:14px; flex:1; min-width:240px;">
                  <img class="${isHd ? '' : 'pixel-crisp'}" src="${this.assets.portraitToDataUrl(member.portraitId, 0)}" width="76" height="76" style="border-radius:8px; border:2px solid var(--border-brass); flex-shrink:0;" alt="" />
                  <div style="flex:1; min-width:180px;">
                    <div style="display:flex; align-items:center; gap:8px; margin-bottom:6px; flex-wrap:wrap;">
                      ${this.renderGlyphWithSub(member.nameGlyphs, 'gold', 18, member.nameZh ?? '', 'font-size:15px; color:#fef08a;')}
                      <span style="color:#cbd5e1; font-size:12.5px;">Lv ${member.level} · ${clsLabel}</span>
                    </div>
                    <div style="display:flex; flex-wrap:wrap; gap:6px;">${knownSpellsHtml}</div>
                    ${skillTreeHtml}
                  </div>
                </div>
                ${renderHeroStatBars(member)}
              </div>
            `;

        this.bodyEl.innerHTML = renderRoomHeroShell(activeFacMeta.titleLabel, iconBtnsHtml, panelInnerHtml);
        bindBackToMapBtn();
        bindMemberSelector();
        bindInventoryActions();
        this.bodyEl.querySelectorAll<HTMLButtonElement>('[data-tavern-sub]').forEach((b) => {
          b.addEventListener('click', () => {
            tavernSubMode = b.dataset.tavernSub as TavernSubMode;
            this.sound.playSfx('cursor');
            renderBody();
          });
        });
        this.bodyEl.querySelector('#room-action-save')?.addEventListener('click', () => {
          this.sound.playBgmBySourceIndex(11);
          onSaveRequest();
        });
        this.bodyEl.querySelector('#room-action-exit')?.addEventListener('click', () => {
          this.sound.playSfx('cancel');
          activeTab = 'map';
          syncTownTabBgm();
          renderAll();
        });
        return;
      }

      // =========================================================================
      // ROOM 2: WEAPON SHOP / ITEM SHOP / SECRET SHOP (`FDOTHER[29]`)
      // =========================================================================
      if (activeTab === 'weapon' || activeTab === 'item' || activeTab === 'secret') {
        const rawStock =
          activeTab === 'secret'
            ? [...(shopDef.secretShop ?? [])]
            : activeTab === 'weapon'
              ? [...shopDef.weaponShop]
              : [...shopDef.itemShop];
        const uniqueStock = Array.from(new Set(rawStock)).slice(0, 14);
        const incompatNote = tr(' (不可裝備)', ' (不可装备)', ' (Cannot equip)');
        const eqNow = getMemberEquipped(member);

        const formatDeltaBadge = (label: string, delta: number): string => {
          if (delta === 0) return `<span class="room-delta-pill neutral">${label} ±0</span>`;
          if (delta > 0) return `<span class="room-delta-pill up">${label} +${delta} ▲</span>`;
          return `<span class="room-delta-pill down">${label} ${delta} ▼</span>`;
        };

        const stockCardsHtml = `
          <div class="room-cards-grid">
            ${uniqueStock
              .map((iid) => {
                const it = gd.items[iid];
                if (!it) return '';
                const isGear = it.category === 'weapon' || it.category === 'armor';
                const compat = isGear ? canUnitEquipItem(member, it, gd) : true;
                const canAfford = getGold() >= it.price && member.items.length < 8 && compat;
                const desc =
                  it.category === 'weapon'
                    ? `AP +${it.ap} · HIT ${it.hit} · Rng ${it.minRange}-${it.maxRange}${compat ? '' : incompatNote}`
                    : it.category === 'armor'
                      ? `DP +${it.dp} · EV +${it.ev}${compat ? '' : incompatNote}`
                      : it.useEffect === 5
                        ? `HP +${it.useVal}`
                        : tr('消耗品 / 寶物', '消耗品 / 宝物', 'Consumable / Relic');
                const deltaHtml =
                  compat && it.category === 'weapon'
                    ? formatDeltaBadge('AP', Math.max(0, it.ap) - (eqNow.eqW ? Math.max(0, eqNow.eqW.ap) : 0))
                    : compat && it.category === 'armor'
                      ? formatDeltaBadge('DP', Math.max(0, it.dp) - (eqNow.eqA ? Math.max(0, eqNow.eqA.dp) : 0))
                      : '';
                return `
                  <div class="room-item-card ${compat ? '' : 'incompatible'}">
                    <div style="display:flex; align-items:center; gap:9px; min-width:0;">
                      <div class="room-item-emblem">${getItemEmblem(it)}</div>
                      <div style="min-width:0;">
                        <div style="display:flex; align-items:center; gap:5px; flex-wrap:wrap;">
                          ${this.renderGlyphWithSub(it.nameGlyphs, compat ? 'ivory' : 'crimson', 15, it.nameZh, 'font-size:12px; color:#f8fafc;')}
                          ${deltaHtml}
                        </div>
                        <div style="font-size:11px; color:${compat ? '#93c5fd' : '#fca5a5'}; margin-top:2px;">${desc}</div>
                      </div>
                    </div>
                    <div style="display:flex; flex-direction:column; gap:4px; align-items:flex-end; flex-shrink:0;">
                      <button class="btn btn-sm ${canAfford ? 'btn-gold' : ''}" data-buy="${iid}" ${canAfford ? '' : 'disabled'} type="button">
                        ${it.price} G
                      </button>
                      ${
                        isGear && canAfford
                          ? `<button class="btn btn-sm room-buy-eq-btn" data-buy-equip="${iid}" type="button">${tr('買並裝備', '买并装备', 'Buy+Eq')}</button>`
                          : ''
                      }
                    </div>
                  </div>
                `;
              })
              .join('')}
          </div>
        `;

        const iconBtnsHtml = `
          <button class="room-icon-btn ${shopSubMode === 'buy' ? 'active' : ''}" data-shop-sub="buy" type="button">
            <img class="pixel-crisp" src="${this.assets.roomIconToDataUrl('shop', 0, shopSubMode === 'buy' ? 1 : 0)}" alt="" />
            <span>${tr('購買', '购买', 'Buy')}</span>
          </button>
          <button class="room-icon-btn ${shopSubMode === 'sell' ? 'active' : ''}" data-shop-sub="sell" type="button">
            <img class="pixel-crisp" src="${this.assets.roomIconToDataUrl('shop', 1, shopSubMode === 'sell' ? 1 : 0)}" alt="" />
            <span>${tr('出售', '出售', 'Sell')}</span>
          </button>
          <button class="room-icon-btn ${shopSubMode === 'equip' ? 'active' : ''}" data-shop-sub="equip" type="button">
            <img class="pixel-crisp" src="${this.assets.roomIconToDataUrl('shop', 2, shopSubMode === 'equip' ? 1 : 0)}" alt="" />
            <span>${tr('裝備', '装备', 'Equip')}</span>
          </button>
          <button class="room-icon-btn" id="room-action-exit" type="button">
            <img class="pixel-crisp" src="${this.assets.roomIconToDataUrl('tavern', 3, 0)}" alt="" />
            <span>${tr('離開商店', '离开商店', 'Leave')}</span>
          </button>
        `;

        const subHeading =
          shopSubMode === 'buy'
            ? tr(`購買商品給 ${member.nameZh ?? ''} (${member.items.length}/8)`, `购买商品给 ${member.nameZh ?? ''} (${member.items.length}/8)`, `Buy for ${member.nameZh ?? ''} (${member.items.length}/8)`)
            : shopSubMode === 'sell'
              ? tr(`出售 ${member.nameZh ?? ''} 的持有物品`, `出售 ${member.nameZh ?? ''} 的持有物品`, `Sell from ${member.nameZh ?? ''}’s Bag`)
              : tr(`整理 ${member.nameZh ?? ''} 的裝備`, `整理 ${member.nameZh ?? ''} 的装备`, `Equip ${member.nameZh ?? ''}’s Gear`);

        const panelInnerHtml = `
          <div style="font-size:12px; font-weight:700; color:#fde047; padding:2px 2px; border-bottom:1px solid rgba(148,174,230,0.25);">
            ${subHeading}
          </div>
          ${shopSubMode === 'buy' ? stockCardsHtml : buildInventoryCardsHtml(shopSubMode)}
        `;

        this.bodyEl.innerHTML = renderRoomHeroShell(activeFacMeta.titleLabel, iconBtnsHtml, panelInnerHtml);
        bindBackToMapBtn();
        bindMemberSelector();
        bindInventoryActions();
        this.bodyEl.querySelectorAll<HTMLButtonElement>('[data-shop-sub]').forEach((b) => {
          b.addEventListener('click', () => {
            shopSubMode = b.dataset.shopSub as ShopSubMode;
            this.sound.playSfx('cursor');
            renderBody();
          });
        });
        this.bodyEl.querySelector('#room-action-exit')?.addEventListener('click', () => {
          this.sound.playSfx('cancel');
          activeTab = 'map';
          syncTownTabBgm();
          renderAll();
        });
        this.bodyEl.querySelectorAll<HTMLButtonElement>('[data-buy]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const iid = Number(btn.dataset.buy);
            const it = gd.items[iid];
            if (!it || getGold() < it.price || member.items.length >= 8) return;
            setGold(getGold() - it.price);
            member.items.push(iid);
            roomFeedbackMsg = tr(
              `「謝謝惠顧！${member.nameZh ?? ''} 獲得了『${it.nameZh}』！」`,
              `“谢谢惠顾！${member.nameZh ?? ''} 获得了『${it.nameZh}』！”`,
              `"Thank you! ${member.nameZh ?? ''} received ${it.nameZh}!"`
            );
            this.sound.playSfx('chest');
            renderAll();
          });
        });
        this.bodyEl.querySelectorAll<HTMLButtonElement>('[data-buy-equip]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const iid = Number(btn.dataset.buyEquip);
            const it = gd.items[iid];
            if (!it || getGold() < it.price || member.items.length >= 8) return;
            setGold(getGold() - it.price);
            member.items.unshift(iid);
            roomFeedbackMsg = tr(
              `「好眼光！${member.nameZh ?? ''} 已買下並裝備『${it.nameZh}』！」`,
              `“好眼光！${member.nameZh ?? ''} 已买下并装备『${it.nameZh}』！”`,
              `"Fine choice! ${member.nameZh ?? ''} purchased and equipped ${it.nameZh}!"`
            );
            this.sound.playSfx('chest');
            renderAll();
          });
        });
        return;
      }

      // =========================================================================
      // ROOM 3: CHURCH SANCTUARY (`FDOTHER[14]` — Resurrection, Promotion & Save)
      // =========================================================================
      const fallenMembers = party
        .map((m, idx) => ({ m, idx }))
        .filter(({ m }) => Boolean(m.fallen));
      const getReviveCost = (m: PartyMemberSave): number =>
        (m.uid >= 32 ? m.level + 20 : m.level) * 50;

      const revivePanelHtml =
        fallenMembers.length === 0
          ? `
            <div class="room-sanctuary-peace">
              <div style="font-size:24px;">🕊️</div>
              <div>
                <div style="font-weight:700; color:#fef08a; font-size:14px;">${tr('聖光庇佑 · 全員安好', '圣光庇佑 · 全员安好', 'Blessed by the Light · All Heroes Standing')}</div>
                <div style="font-size:12.5px; color:#cbd5e1; margin-top:3px;">${tr('目前隊伍中沒有在戰場上陣亡的夥伴。若未來有人不幸倒下，可隨時回到教會祈禱復活。', '目前队伍中没有在战场上阵亡的伙伴。若未来有人不幸倒下，可随时回到教会祈祷复活。', 'No heroes are currently fallen. Return to the Sanctuary whenever an ally falls in battle to restore them.')}</div>
              </div>
            </div>
          `
          : `
            <div class="room-cards-grid">
              ${fallenMembers
                .map(({ m, idx }) => {
                  const mCls = m.classNameZh ?? getUnitClassLabel(m.uid, m.classId, gd);
                  const cost = getReviveCost(m);
                  const canAfford = getGold() >= cost;
                  return `
                    <div class="room-item-card room-fallen-card">
                      <div style="display:flex; align-items:center; gap:10px; min-width:0;">
                        <img class="fallen-portrait ${isHd ? '' : 'pixel-crisp'}" src="${this.assets.portraitToDataUrl(m.portraitId, 0)}" width="50" height="50" alt="${m.nameZh ?? ''}" />
                        <div style="min-width:0;">
                          <div style="font-weight:700; color:#fca5a5;">💀 ${m.nameZh ?? ''} · Lv ${m.level}</div>
                          <div style="font-size:11.5px; color:#cbd5e1; margin-top:2px;">${mCls} · HP ${m.maxHp} · MP ${m.maxMp}</div>
                          <div style="font-size:11px; color:#fde047; margin-top:2px;">${tr(`復活奉獻：${cost} G`, `复活奉献：${cost} G`, `Resurrection Offering: ${cost} G`)}</div>
                        </div>
                      </div>
                      <button class="btn btn-sm ${canAfford ? 'btn-gold' : ''}" data-revive-idx="${idx}" ${canAfford ? '' : 'disabled'} type="button" style="flex-shrink:0;">
                        ✨ ${tr('祈禱復活', '祈祷复活', 'Revive')}
                      </button>
                    </div>
                  `;
                })
                .join('')}
            </div>
          `;

      const baseHid = member.baseHeroId ?? gd.unitDex[member.uid]?.baseHeroId ?? member.uid;
      const heroDef = gd.heroes[baseHid];
      const availablePromos: HeroPromotionTier[] = (heroDef?.promotions ?? []).filter(
        (p) => p.tier >= 2 && p.unitId !== member.uid && member.uid < 32
      );

      const promoOptionsHtml =
        availablePromos.length === 0
          ? `<div style="color:#cbd5e1; font-size:13px; padding:8px 2px;">${tr(`✨ ${member.nameZh ?? ''} 已完成高階轉職 (${clsLabel})。`, `✨ ${member.nameZh ?? ''} 已完成高阶转职 (${clsLabel})。`, `✨ ${member.nameZh ?? ''} has already promoted to an advanced class (${clsLabel}).`)}</div>`
          : availablePromos
              .map((p, pidx) => {
                const hasItem = p.reqItemId === null || member.items.includes(p.reqItemId);
                const ready = member.level >= 20 && hasItem;
                const reqText =
                  p.reqItemId !== null
                    ? tr(
                        `需達 Lv 20 + 持有「${p.reqItemNameZh}」${hasItem ? ' ✓' : ' (未持有)'}`,
                        `需达 Lv 20 + 持有「${p.reqItemNameZh}」${hasItem ? ' ✓' : ' (未持有)'}`,
                        `Requires Lv 20 + ${p.reqItemNameZh} ${hasItem ? '✓' : '(Missing)'}`
                      )
                    : tr('需達 Lv 20 (一般教會轉職)', '需达 Lv 20 (一般教会转职)', 'Requires Lv 20 (Standard Promotion)');
                const promoSpells = p.growth?.learnableSpells ?? [];
                const promoTreeText =
                  promoSpells.length > 0
                    ? `${tr('技能樹：', '技能树：', 'Skills: ')}${promoSpells
                        .map((ls) => {
                          const sp = gd.spells[ls.spellId];
                          return `Lv${ls.level}:${getLocalizedSpellName(ls.spellId, sp?.nameZh ?? ls.spellNameZh)}`;
                        })
                        .join(' · ')}`
                    : tr('物理專精職業', '物理专精职业', 'Physical specialist class');
                const mvDeltaPreview = p.mvBonus ?? 0;
                const mvText = mvDeltaPreview > 0 ? ` · MV +${mvDeltaPreview}` : '';
                return `
                  <div class="room-promo-card">
                    <div class="room-promo-visual">
                      <div class="room-promo-unit">
                        <img class="portrait ${isHd ? '' : 'pixel-crisp'}" src="${this.assets.portraitToDataUrl(member.portraitId, 0)}" alt="" />
                        <img class="sprite pixel-crisp" src="${this.assets.spriteToDataUrl(member.spriteGroup, 0, 0, 28)}" alt="" />
                      </div>
                      <span style="font-size:22px; color:#facc15; font-weight:900;">➔</span>
                      <div class="room-promo-unit">
                        <img class="portrait ${isHd ? '' : 'pixel-crisp'}" src="${this.assets.portraitToDataUrl(p.portraitId, 0)}" alt="" />
                        <img class="sprite pixel-crisp" src="${this.assets.spriteToDataUrl(p.spriteGroup, 0, 0, 28)}" alt="" />
                      </div>
                      <div style="margin-left:6px;">
                        <div>
                          ${this.renderGlyphWithSub(p.classGlyphs, 'gold', 16, p.classNameZh, 'font-weight:700; color:#fef08a; margin-left:6px;')}
                          <span style="font-size:11.5px; color:#fde047; margin-left:4px;">(Tier ${p.tier}${mvText})</span>
                        </div>
                        <div style="font-size:11.5px; color:${ready ? '#86efac' : '#cbd5e1'}; margin-top:3px;">${reqText}</div>
                        <div style="font-size:11px; color:#93c5fd; margin-top:2px;">${promoTreeText}</div>
                      </div>
                    </div>
                    <button class="btn ${ready ? 'btn-gold' : ''}" data-promo-idx="${pidx}" ${ready ? '' : 'disabled'} type="button">
                      ✨ ${tr('舉行轉職儀式 →', '举行转职仪式 →', 'Promote →')}
                    </button>
                  </div>
                `;
              })
              .join('');

      const churchIconsHtml = `
        <button class="room-icon-btn ${churchSubMode === 'revive' ? 'active' : ''}" data-church-sub="revive" type="button" style="position:relative;">
          <img class="pixel-crisp" src="${this.assets.roomIconToDataUrl('church', 2, churchSubMode === 'revive' ? 0 : 1)}" alt="" />
          <span>${tr('復活祈禱', '复活祈祷', 'Revive')}</span>
          ${fallenMembers.length > 0 ? `<span class="room-icon-badge">${fallenMembers.length}</span>` : ''}
        </button>
        <button class="room-icon-btn ${churchSubMode === 'promote' ? 'active' : ''}" data-church-sub="promote" type="button">
          <img class="pixel-crisp" src="${this.assets.roomIconToDataUrl('church', 3, churchSubMode === 'promote' ? 1 : 0)}" alt="" />
          <span>${tr('英雄轉職', '英雄转职', 'Promote')}</span>
        </button>
        <button class="room-icon-btn" id="room-action-save" type="button">
          <img class="pixel-crisp" src="${this.assets.roomIconToDataUrl('church', 1, 0)}" alt="" />
          <span>${tr('記錄進度', '记录进度', 'Save')}</span>
        </button>
        <button class="room-icon-btn" id="room-action-exit" type="button">
          <img class="pixel-crisp" src="${this.assets.roomIconToDataUrl('tavern', 3, 0)}" alt="" />
          <span>${tr('離開教會', '离开教会', 'Leave')}</span>
        </button>
      `;

      const churchPanelHtml =
        churchSubMode === 'revive'
          ? revivePanelHtml
          : churchSubMode === 'promote'
            ? `<div style="display:flex; flex-direction:column; gap:10px;">${promoOptionsHtml}</div>`
            : `
            <div class="room-cards-grid">
              ${party
                .map((m) => {
                  const mCls = m.classNameZh ?? getUnitClassLabel(m.uid, m.classId, gd);
                  const canPromo = m.uid < 32 && m.level >= 20;
                  return `
                    <div class="room-item-card">
                      <div style="display:flex; align-items:center; gap:9px;">
                        <img class="${isHd ? '' : 'pixel-crisp'}" src="${this.assets.portraitToDataUrl(m.portraitId, 0)}" width="42" height="42" style="border-radius:5px; border:1px solid var(--border-brass);" alt="" />
                        <div>
                          <div style="font-weight:700; color:#fef08a;">${m.nameZh ?? ''} · Lv ${m.level}</div>
                          <div style="font-size:11px; color:#cbd5e1;">${mCls} · HP ${m.maxHp} · MP ${m.maxMp}</div>
                        </div>
                      </div>
                      <span style="font-size:11px; font-weight:700; color:${canPromo ? '#86efac' : '#94a3b8'};">
                        ${m.uid >= 32 ? tr('已轉職', '已转职', 'Promoted') : canPromo ? tr('可轉職 ✓', '可转职 ✓', 'Ready ✓') : `Lv ${m.level}/20`}
                      </span>
                    </div>
                  `;
                })
                .join('')}
            </div>
          `;

      this.bodyEl.innerHTML = renderRoomHeroShell(activeFacMeta.titleLabel, churchIconsHtml, churchPanelHtml);
      bindBackToMapBtn();
      bindMemberSelector();
      this.bodyEl.querySelectorAll<HTMLButtonElement>('[data-church-sub]').forEach((b) => {
        b.addEventListener('click', () => {
          churchSubMode = b.dataset.churchSub as ChurchSubMode;
          this.sound.playSfx('cursor');
          renderBody();
        });
      });
      this.bodyEl.querySelector('#room-action-save')?.addEventListener('click', () => {
        this.sound.playBgmBySourceIndex(11);
        onSaveRequest();
      });
      this.bodyEl.querySelector('#room-action-exit')?.addEventListener('click', () => {
        this.sound.playSfx('cancel');
        activeTab = 'map';
        syncTownTabBgm();
        renderAll();
      });
      this.bodyEl.querySelectorAll<HTMLButtonElement>('[data-revive-idx]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.dataset.reviveIdx);
          const target = party[idx];
          if (!target || !target.fallen) return;
          const cost = getReviveCost(target);
          if (getGold() < cost) return;
          setGold(getGold() - cost);
          target.fallen = false;
          roomFeedbackMsg = tr(
            `🕊️ 聖光降臨！${target.nameZh ?? ''} 已恢復生機，重返炎龍騎士團的行列！`,
            `🕊️ 圣光降临！${target.nameZh ?? ''} 已恢复生机，重返炎龙骑士团的行列！`,
            `🕊️ Blessed light restores ${target.nameZh ?? ''} to the party!`
          );
          this.sound.playSfx('heal');
          renderAll();
        });
      });
      this.bodyEl.querySelectorAll<HTMLButtonElement>('[data-promo-idx]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const picked = availablePromos[Number(btn.dataset.promoIdx)];
          if (!picked) return;
          const oldUid = member.uid;
          const oldClassName = member.classNameZh ?? getUnitClassLabel(member.uid, member.classId, gd);
          const oldPortraitId = member.portraitId;
          const oldSpriteGroup = member.spriteGroup;
          const oldHp = member.maxHp;
          const oldMp = member.maxMp;
          const oldAp = member.baseAp;
          const oldDp = member.baseDp;
          const oldDx = member.baseDx;
          const oldMv = member.mv;
          const heroDisplayName = getLocalizedUnitName(member.uid, member.nameZh ?? '');

          if (picked.reqItemId !== null) {
            const bagIdx = member.items.indexOf(picked.reqItemId);
            if (bagIdx >= 0) member.items.splice(bagIdx, 1);
          }
          const hc = gd.heroClasses.find((c) => c.id === picked.heroClassId);
          member.uid = picked.unitId;
          member.portraitId = picked.portraitId;
          member.spriteGroup = picked.spriteGroup;
          member.classId = picked.heroClassId;
          member.classNameZh = picked.classNameZh;
          member.moveMode = hc?.moveMode ?? member.moveMode;
          const mvGain = picked.mvBonus ?? 0;
          member.mv = member.mv + mvGain;

          let hpGain = 0;
          let mpGain = 0;
          let apGain = 0;
          let dpGain = 0;
          let dxGain = 0;
          const learnedNames: string[] = [];
          const pg = picked.growth ?? gd.unitDex[picked.unitId]?.growth;
          if (pg) {
            const roll = (pair: [number, number]) => rollLevelUpGrowth(pair[0], pair[1]);
            apGain = roll(pg.ap);
            dpGain = roll(pg.dp);
            dxGain = roll(pg.dx);
            hpGain = roll(pg.hp);
            mpGain = roll(pg.mp);
            member.baseAp += apGain;
            member.baseDp += dpGain;
            member.baseDx += dxGain;
            member.maxHp += hpGain;
            member.maxMp += mpGain;
            for (const ls of pg.learnableSpells ?? []) {
              if (ls.level <= 1 && !member.spells.includes(ls.spellId)) {
                member.spells.push(ls.spellId);
                const sp = gd.spells[ls.spellId];
                learnedNames.push(getLocalizedSpellName(ls.spellId, sp?.nameZh ?? ls.spellNameZh));
              }
            }
          }
          member.level = 1;
          member.exp = 0;

          const statSummaryBits = [
            `HP +${hpGain}`,
            ...(mpGain > 0 ? [`MP +${mpGain}`] : []),
            `AP +${apGain}`,
            `DP +${dpGain}`,
            `DX +${dxGain}`,
            ...(mvGain > 0 ? [`MV +${mvGain}`] : []),
          ].join(' · ');
          roomFeedbackMsg = tr(
            `🌟 聖光降臨！${heroDisplayName} 已轉職為【${picked.classNameZh}】（Lv 1 · ${statSummaryBits}）！`,
            `🌟 圣光降临！${heroDisplayName} 已转职为【${picked.classNameZh}】（Lv 1 · ${statSummaryBits}）！`,
            `🌟 ${heroDisplayName} promoted to ${picked.classNameZh} (Lv 1 · ${statSummaryBits})!`
          );
          this.sound.playBgmBySourceIndex(15);
          this.sound.playSfx('magic');

          // Play authentic Church Promotion Ceremony animation (sacred altar -> single transform flash -> full-screen battle figure showcase + stat gains)
          const ceremony = document.createElement('div');
          ceremony.className = 'promo-ceremony-overlay';
          const altarBg = 'assets/hd_screens/promotion_altar.png';
          const oldPortraitUrl = this.assets.portraitToDataUrl(oldPortraitId, 0);
          const newPortraitUrl = this.assets.portraitToDataUrl(picked.portraitId, 0);
          const oldSpriteUrl = this.assets.spriteToDataUrl(oldSpriteGroup, 0, 0, 56);
          const newSpriteUrl = this.assets.spriteToDataUrl(picked.spriteGroup, 0, 0, 56);
          const pad3 = (n: number) => String(n).padStart(3, '0');
          const oldFigureUrl = `assets/vfx_lab/units/u_${pad3(oldUid)}/nb6_0.webp`;
          const newFigureFrames = [0, 1, 2, 3, 4, 5, 0].map(
            (fi) => `assets/vfx_lab/units/u_${pad3(picked.unitId)}/nb6_${fi}.webp`
          );
          ceremony.innerHTML = `
            <div class="promo-ceremony-stage" id="promo-stage">
              <div class="promo-ceremony-viewport">
                <img class="promo-ceremony-bg" src="${altarBg}" alt="" />
                <div class="promo-ceremony-vignette"></div>
                <div class="promo-ceremony-flash"></div>
                <div class="promo-ceremony-hud-badge">
                  <img class="promo-ceremony-portrait ${isHd ? '' : 'pixel-crisp'}" id="promo-portrait" src="${oldPortraitUrl}" alt="" />
                  <img class="promo-ceremony-sprite pixel-crisp" id="promo-sprite" src="${oldSpriteUrl}" alt="" />
                </div>
                <div class="promo-ceremony-figure-wrap">
                  <img class="promo-ceremony-figure" id="promo-figure" src="${oldFigureUrl}" alt="" />
                </div>
              </div>
              <div class="promo-ceremony-panel">
                <div class="promo-ceremony-banner" id="promo-banner">
                  ✨ ${tr('神聖轉職儀式中……', '神圣转职仪式中……', 'Channeling Sacred Light...')}
                </div>
                <div class="promo-ceremony-class-row">
                  <span style="color:#cbd5e1;">${heroDisplayName} · ${oldClassName}</span>
                  <span style="color:#facc15; font-size:18px;">➔</span>
                  <span id="promo-new-cls" style="color:#fef08a;">???</span>
                </div>
                <div class="promo-ceremony-stats" id="promo-stats">
                  <div class="promo-stat-pill">HP ${oldHp} → ${member.maxHp} <strong>(+${hpGain})</strong></div>
                  ${mpGain > 0 || member.maxMp > 0 ? `<div class="promo-stat-pill">MP ${oldMp} → ${member.maxMp} <strong>(+${mpGain})</strong></div>` : ''}
                  <div class="promo-stat-pill">AP ${oldAp} → ${member.baseAp} <strong>(+${apGain})</strong></div>
                  <div class="promo-stat-pill">DP ${oldDp} → ${member.baseDp} <strong>(+${dpGain})</strong></div>
                  <div class="promo-stat-pill">DX ${oldDx} → ${member.baseDx} <strong>(+${dxGain})</strong></div>
                  ${mvGain > 0 ? `<div class="promo-stat-pill mv-up">MV ${oldMv} → ${member.mv} <strong>(+${mvGain})</strong></div>` : ''}
                  ${learnedNames.length > 0 ? `<div class="promo-stat-pill mv-up">✨ ${tr('學會：', '学会：', 'Learned: ')}<strong>${learnedNames.join('、')}</strong></div>` : ''}
                </div>
                <button class="btn btn-gold" id="promo-done-btn" type="button" style="opacity:0; pointer-events:none; transition:opacity 220ms ease;">
                  ${tr('完成轉職 (繼續)', '完成转职 (继续)', 'Continue')}
                </button>
              </div>
            </div>
          `;
          document.body.appendChild(ceremony);

          const stageEl = ceremony.querySelector<HTMLElement>('#promo-stage')!;
          const bannerEl = ceremony.querySelector<HTMLElement>('#promo-banner')!;
          const figureEl = ceremony.querySelector<HTMLImageElement>('#promo-figure')!;
          const portraitEl = ceremony.querySelector<HTMLImageElement>('#promo-portrait')!;
          const spriteEl = ceremony.querySelector<HTMLImageElement>('#promo-sprite')!;
          const newClsEl = ceremony.querySelector<HTMLElement>('#promo-new-cls')!;
          const doneBtn = ceremony.querySelector<HTMLButtonElement>('#promo-done-btn')!;

          // Preload the promoted class's 6-frame battle figure showcase so the animation plays smoothly
          for (const url of newFigureFrames) {
            const pre = new Image();
            pre.src = url;
          }

          let showcaseTimer: number | null = null;
          const closeCeremony = () => {
            if (showcaseTimer !== null) window.clearInterval(showcaseTimer);
            ceremony.remove();
            renderAll();
          };
          doneBtn.addEventListener('click', closeCeremony);

          window.setTimeout(() => {
            stageEl.classList.add('flashing');
            this.sound.playSfx('levelup');
            window.setTimeout(() => {
              figureEl.src = newFigureFrames[0];
              portraitEl.src = newPortraitUrl;
              spriteEl.src = newSpriteUrl;
              newClsEl.textContent = `${picked.classNameZh} Lv 1`;
              bannerEl.textContent = `🌟 ${tr('轉職成功！', '转职成功！', 'PROMOTION COMPLETE!')} ${picked.classNameZh}`;
              // Remove flashing immediately after the single transform flash so the screen & figure stay crisp and readable!
              stageEl.classList.remove('flashing');
              stageEl.classList.add('transformed');
              doneBtn.style.opacity = '1';
              doneBtn.style.pointerEvents = 'auto';
              doneBtn.focus();

              // Play 1 celebratory battle-pose animation of the newly promoted class figure!
              let frameStep = 1;
              showcaseTimer = window.setInterval(() => {
                if (frameStep >= newFigureFrames.length) {
                  if (showcaseTimer !== null) window.clearInterval(showcaseTimer);
                  showcaseTimer = null;
                  return;
                }
                figureEl.src = newFigureFrames[frameStep++];
              }, 145);
            }, 220);
          }, 680);
        });
      });
    };

    const renderAll = () => {
      const nextChTitleNow = getLocalizedChapterTitle(nextChapterId, '');
      this.titleEl.textContent = tr(
        `城鎮與營地整備 — 準備出擊第 ${nextChapterNumber} 章《${nextChTitleNow}》`,
        `城镇与营地整备 — 准备出击第 ${nextChapterNumber} 章《${nextChTitleNow}》`,
        `Town & Encampment — Preparing for Chapter ${nextChapterNumber}: "${nextChTitleNow}"`
      );
      renderTabs();
      renderBody();
    };

    syncTownTabBgm();
    this.activeRenderFn = renderAll;
    renderAll();
    this.backdropEl.classList.remove('hidden');
  }

  /**
   * Opens the Upgraded 2 Auto-Save + 12 Manual-Slot LocalStorage Save / Load & JSON Export/Import Manager.
   */
  openSaveLoadModal(
    mode: 'save' | 'load',
    buildCurrentSave: (() => SaveSlotData) | null,
    onLoadSave: (save: SaveSlotData) => void,
    onBackToCamp?: () => void
  ): void {
    this.runCleanup();
    this.sound.playSfx('confirm');
    this.closeBtn.style.display = 'inline-flex';
    if (onBackToCamp) {
      this.onCloseOverride = onBackToCamp;
    }
    let noteInputText = '';
    let statusBanner = '';

    const updateTitle = () => {
      this.titleEl.textContent =
        mode === 'save'
          ? tr('記錄進度 · 存檔管理 (瀏覽器本地儲存 & JSON 備份)', '记录进度 · 存档管理 (浏览器本地存储 & JSON 备份)', 'Save Progress (Browser LocalStorage & JSON Backup)')
          : tr('讀取進度 · 存檔管理 (瀏覽器本地儲存 & JSON 備份)', '读取进度 · 存档管理 (浏览器本地存储 & JSON 备份)', 'Load Progress (Browser LocalStorage & JSON Backup)');
    };

    const renderPortraitStrip = (party: PartyMemberSave[]): string => {
      const top = (party ?? []).slice(0, 6);
      if (top.length === 0) return '';
      return `
        <div style="display:flex; gap:3px; margin-top:5px; align-items:center;">
          ${top
            .map(
              (m) =>
                `<img class="pixel-crisp" src="${this.assets.portraitToDataUrl(m.portraitId ?? m.uid ?? 0, 0)}" width="28" height="28" title="Lv.${m.level}" style="border-radius:3px; border:1px solid var(--border-brass);" alt="" />`
            )
            .join('')}
          ${party.length > 6 ? `<span style="font-size:10.5px; color:var(--ink-400); margin-left:3px;">+${party.length - 6}</span>` : ''}
        </div>
      `;
    };

    const formatSlotCard = (
      slotTitle: string,
      parsed: SaveSlotData | null,
      actionsHtml: string,
      highlightBorder = ''
    ): string => {
      if (!parsed) {
        return `
          <div class="item-chip" style="padding:10px 12px; ${highlightBorder}">
            <div>
              <div style="font-family:var(--font-display); color:var(--ink-200); font-weight:600;">${slotTitle}</div>
              <div style="font-size:12px; color:var(--ink-400); margin-top:2px;">${tr('— 空白存檔槽位 —', '— 空白存档槽位 —', '— Empty Save Slot —')}</div>
            </div>
            <div style="display:flex; gap:6px; align-items:center;">${actionsHtml}</div>
          </div>
        `;
      }

      const chNum = (parsed.chapterId ?? 0) + 1;
      const chTitle = getLocalizedChapterTitle(parsed.chapterId ?? 0, '');
      const isBattle = Boolean(parsed.inBattle);
      const badgeHtml = isBattle
        ? `<span style="display:inline-block; padding:1px 6px; border-radius:4px; font-size:10.5px; font-weight:700; background:rgba(78,174,245,0.18); color:var(--player-blue); border:1px solid rgba(78,174,245,0.45); margin-left:6px;">${tr(`戰場 · 第 ${parsed.turn ?? 1} 回合`, `战场 · 第 ${parsed.turn ?? 1} 回合`, `Battle · Turn ${parsed.turn ?? 1}`)}</span>`
        : `<span style="display:inline-block; padding:1px 6px; border-radius:4px; font-size:10.5px; font-weight:700; background:rgba(240,200,105,0.18); color:var(--gold-200); border:1px solid rgba(240,200,105,0.45); margin-left:6px;">${tr('城鎮 / 營地整備', '城镇 / 营地整备', 'Town / Camp')}</span>`;
      const leader = parsed.party?.[0];
      const leaderLabel = leader
        ? `${getLocalizedUnitName(leader.uid, leader.nameZh ?? '')} Lv.${leader.level}`
        : '';

      return `
        <div class="item-chip" style="padding:10px 12px; align-items:center; ${highlightBorder}">
          <div style="flex:1; min-width:0;">
            <div style="display:flex; align-items:center; flex-wrap:wrap; gap:4px;">
              <span style="font-family:var(--font-display); color:var(--gold-300); font-weight:700;">${slotTitle}</span>
              ${badgeHtml}
              ${parsed.note ? `<span style="font-size:11px; color:var(--ally-green); margin-left:6px;">★ ${parsed.note}</span>` : ''}
            </div>
            <div style="font-size:12.5px; color:var(--ink-100); margin-top:3px;">
              <strong>${tr(`第 ${chNum} 章《${chTitle}》`, `第 ${chNum} 章《${chTitle}》`, `Ch.${chNum}: ${chTitle}`)}</strong>
              · ${leaderLabel}
              · ${parsed.party.length} ${tr('名夥伴', '名伙伴', 'Heroes')}
              · <span style="color:var(--gold-200); font-family:var(--font-mono);">${parsed.gold} G</span>
            </div>
            ${renderPortraitStrip(parsed.party)}
            <div style="font-size:10.5px; color:var(--ink-400); margin-top:3px; font-family:var(--font-mono);">${parsed.timestamp}</div>
          </div>
          <div style="display:flex; gap:6px; align-items:center; flex-wrap:wrap; justify-content:flex-end;">
            ${actionsHtml}
          </div>
        </div>
      `;
    };

    const render = () => {
      updateTitle();
      this.tabsEl.innerHTML = `
        ${
          onBackToCamp
            ? `<button class="btn btn-gold" id="sl-back-camp-btn" type="button">← ${tr('返回城鎮營地', '返回城镇营地', 'Back to Town & Camp')}</button>`
            : ''
        }
        <button class="btn ${mode === 'save' ? 'btn-gold' : ''}" id="sl-mode-save" ${buildCurrentSave ? '' : 'disabled'} type="button">${tr('存檔模式', '存档模式', 'Save Mode')}</button>
        <button class="btn ${mode === 'load' ? 'btn-gold' : ''}" id="sl-mode-load" type="button">${tr('讀檔模式', '读档模式', 'Load Mode')}</button>
        ${
          mode === 'save' && buildCurrentSave
            ? `<input id="sl-note-input" type="text" maxlength="32" value="${noteInputText.replace(/"/g, '&quot;')}" placeholder="${tr('選填備註 (如：羅德曼路線)…', '选填备注 (如：罗德曼路线)…', 'Optional note (e.g. Rodman route)…')}" style="padding:4px 8px; border-radius:4px; border:1px solid var(--border-brass); background:var(--surface-1); color:var(--ink-100); font-size:12px; width:190px;" />`
            : ''
        }
        <div style="flex:1"></div>
        ${buildCurrentSave ? `<button class="btn btn-sm" id="sl-export-json" type="button">${tr('匯出當前進度 (.json)', '导出当前进度 (.json)', 'Export Current (.json)')}</button>` : ''}
        <button class="btn btn-sm" id="sl-export-all-json" type="button">${tr('匯出全部存檔備份', '导出全部存档备份', 'Export All Saves')}</button>
        <label class="btn btn-sm btn-gold" style="cursor:pointer;">
          ${tr('匯入存檔 / 備份 (.json)', '导入存档 / 备份 (.json)', 'Import Save / Backup (.json)')}
          <input type="file" id="sl-import-json" accept="application/json,.json" style="display:none;" />
        </label>
      `;

      this.tabsEl.querySelector('#sl-back-camp-btn')?.addEventListener('click', () => {
        this.sound.playSfx('cancel');
        this.onCloseOverride = null;
        onBackToCamp?.();
      });

      this.tabsEl.querySelector<HTMLInputElement>('#sl-note-input')?.addEventListener('input', (ev) => {
        noteInputText = (ev.target as HTMLInputElement).value;
      });
      this.tabsEl.querySelector('#sl-mode-save')?.addEventListener('click', () => {
        if (!buildCurrentSave) return;
        mode = 'save';
        render();
      });
      this.tabsEl.querySelector('#sl-mode-load')?.addEventListener('click', () => {
        mode = 'load';
        render();
      });
      this.tabsEl.querySelector('#sl-export-json')?.addEventListener('click', () => {
        if (!buildCurrentSave) return;
        const cur = buildCurrentSave();
        if (noteInputText.trim()) cur.note = noteInputText.trim();
        const tag = cur.inBattle ? `turn${cur.turn ?? 1}` : 'camp';
        downloadJsonBlob(`fd2-save-ch${cur.chapterId + 1}-${tag}.json`, cur);
      });
      this.tabsEl.querySelector('#sl-export-all-json')?.addEventListener('click', () => {
        const manualSlots: Record<number, SaveSlotData> = {};
        for (let i = 0; i < MANUAL_SLOT_COUNT; i++) {
          const raw = localStorage.getItem(`${SAVE_PREFIX}${i}`);
          if (raw) {
            try {
              manualSlots[i] = JSON.parse(raw) as SaveSlotData;
            } catch {
              // ignore
            }
          }
        }
        const backup: FullBackupPayload = {
          fd2FullBackupVersion: 1,
          exportedAt: new Date().toLocaleString(),
          clearedChapters: getClearedChapters(),
          autoSaveCamp: loadAutoSaveSlot('camp'),
          autoSaveTurn: loadAutoSaveSlot('turn'),
          manualSlots,
        };
        downloadJsonBlob(`fd2-all-saves-backup.json`, backup);
      });

      this.tabsEl.querySelector<HTMLInputElement>('#sl-import-json')?.addEventListener('change', (ev) => {
        const file = (ev.target as HTMLInputElement).files?.[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
          try {
            const rawObj = JSON.parse(String(reader.result));
            // Case 1: Full All-Slots Backup JSON
            if (rawObj && rawObj.fd2FullBackupVersion === 1) {
              const fb = rawObj as FullBackupPayload;
              if (Array.isArray(fb.clearedChapters)) {
                fb.clearedChapters.forEach((c) => markChapterCleared(c));
              }
              if (fb.autoSaveCamp) saveAutoSaveSlot('camp', fb.autoSaveCamp);
              if (fb.autoSaveTurn) saveAutoSaveSlot('turn', fb.autoSaveTurn);
              let importedCount = 0;
              if (fb.manualSlots && typeof fb.manualSlots === 'object') {
                for (const [k, v] of Object.entries(fb.manualSlots)) {
                  const idx = Number(k);
                  if (idx >= 0 && idx < MANUAL_SLOT_COUNT && v && Array.isArray(v.party)) {
                    localStorage.setItem(`${SAVE_PREFIX}${idx}`, JSON.stringify(v));
                    importedCount++;
                  }
                }
              }
              this.sound.playSfx('chest');
              statusBanner = tr(
                `✓ 已成功匯入完整備份（共 ${importedCount} 個手動槽位與自動存檔）！`,
                `✓ 已成功导入完整备份（共 ${importedCount} 个手动槽位与自动存档）！`,
                `✓ Imported full backup (${importedCount} manual slots + auto-saves)!`
              );
              mode = 'load';
              render();
              return;
            }

            // Case 2: Single-Slot Save JSON — store in first empty slot (or Slot 12) AND load immediately!
            const parsed = rawObj as SaveSlotData;
            if (parsed && Array.isArray(parsed.party)) {
              let targetSlot = 0;
              for (let i = 0; i < MANUAL_SLOT_COUNT; i++) {
                if (!localStorage.getItem(`${SAVE_PREFIX}${i}`)) {
                  targetSlot = i;
                  break;
                }
                if (i === MANUAL_SLOT_COUNT - 1) targetSlot = MANUAL_SLOT_COUNT - 1;
              }
              if (!parsed.note) parsed.note = file.name.replace(/\.json$/i, '');
              localStorage.setItem(`${SAVE_PREFIX}${targetSlot}`, JSON.stringify(parsed));
              this.sound.playSfx('confirm');
              this.hide();
              onLoadSave(parsed);
            }
          } catch {
            // Ignore invalid JSON
          }
        };
        reader.readAsText(file);
      });

      // 1. Auto-Save Slots (Camp/Chapter Start & Turn Start)
      const autoCamp = loadAutoSaveSlot('camp');
      const autoTurn = loadAutoSaveSlot('turn');
      const autoCampHtml = formatSlotCard(
        tr('自動存檔 A · 營地 / 章節起點', '自动存档 A · 营地 / 章节起点', 'Auto-Save A · Camp / Chapter Start'),
        autoCamp,
        `
          ${autoCamp ? `<button class="btn btn-sm" data-export-auto="camp" type="button">${tr('匯出 .json', '导出 .json', 'Export')}</button>` : ''}
          <button class="btn btn-gold" data-load-auto="camp" ${autoCamp ? '' : 'disabled'} type="button">${tr('讀取', '读取', 'Load')}</button>
        `,
        'border-color: rgba(240, 200, 105, 0.45); background: rgba(240, 200, 105, 0.05);'
      );
      const autoTurnHtml = formatSlotCard(
        tr('自動存檔 B · 戰場回合開始', '自动存档 B · 战场回合开始', 'Auto-Save B · Battlefield Turn Start'),
        autoTurn,
        `
          ${autoTurn ? `<button class="btn btn-sm" data-export-auto="turn" type="button">${tr('匯出 .json', '导出 .json', 'Export')}</button>` : ''}
          <button class="btn btn-gold" data-load-auto="turn" ${autoTurn ? '' : 'disabled'} type="button">${tr('讀取', '读取', 'Load')}</button>
        `,
        'border-color: rgba(78, 174, 245, 0.45); background: rgba(78, 174, 245, 0.05);'
      );

      // 2. 12 Unified Manual Slots (Camp OR Mid-Battlefield in any slot)
      const slotsHtml = Array.from({ length: MANUAL_SLOT_COUNT }, (_, idx) => {
        const raw = localStorage.getItem(`${SAVE_PREFIX}${idx}`);
        let parsed: SaveSlotData | null = null;
        if (raw) {
          try {
            parsed = JSON.parse(raw) as SaveSlotData;
          } catch {
            parsed = null;
          }
        }
        const actions = `
          ${
            parsed
              ? `
                <button class="btn btn-sm" data-export-slot="${idx}" type="button" title="Export JSON">${tr('匯出 .json', '导出 .json', 'Export')}</button>
                <button class="btn btn-sm" data-delete-slot="${idx}" type="button" title="Delete Slot" style="color:var(--enemy-red);">${tr('刪除', '删除', 'Del')}</button>
              `
              : ''
          }
          <button class="btn ${mode === 'save' ? 'btn-gold' : parsed ? 'btn-gold' : ''}" data-slot="${idx}" ${mode === 'load' && !parsed ? 'disabled' : ''} type="button">
            ${mode === 'save' ? tr('存入此槽', '存入此槽', 'Save Here') : tr('讀取', '读取', 'Load')}
          </button>
        `;
        return formatSlotCard(
          tr(`存檔槽位 #${idx + 1}`, `存档槽位 #${idx + 1}`, `Slot #${idx + 1}`),
          parsed,
          actions
        );
      }).join('');

      this.bodyEl.innerHTML = `
        ${statusBanner ? `<div style="padding:8px 12px; margin-bottom:10px; border-radius:6px; background:rgba(104,223,160,0.14); border:1px solid var(--ally-green); color:var(--ally-green); font-size:12.5px;">${statusBanner}</div>` : ''}
        <div class="panel-heading" style="margin-bottom:6px;"><span>${tr('系統自動存檔 (每章開戰 / 營地整備 / 每回合開始自動記錄)', '系统自动存档 (每章开战 / 营地整备 / 每回合开始自动记录)', 'AUTOMATIC CHECKPOINTS (Saved automatically at Camp & Turn Start)')}</span></div>
        <div class="item-chip-list" style="margin-bottom:14px;">
          ${autoCampHtml}
          ${autoTurnHtml}
        </div>
        <div class="panel-heading" style="margin-bottom:6px;"><span>${tr('手動存檔槽位 (1–12 槽皆可記錄「營地整備」或「戰場中途」進度)', '手动存档槽位 (1–12 槽皆可记录「营地整备」或「战场中途」进度)', 'MANUAL SAVE SLOTS (Slots 1–12 support both Camp & Mid-Battle saves)')}</span></div>
        <div class="item-chip-list">${slotsHtml}</div>
      `;

      this.bodyEl.querySelectorAll<HTMLButtonElement>('[data-load-auto]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const kind = btn.dataset.loadAuto as 'camp' | 'turn';
          const data = loadAutoSaveSlot(kind);
          if (data) {
            this.sound.playSfx('confirm');
            this.hide();
            onLoadSave(data);
          }
        });
      });

      this.bodyEl.querySelectorAll<HTMLButtonElement>('[data-export-auto]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const kind = btn.dataset.exportAuto as 'camp' | 'turn';
          const data = loadAutoSaveSlot(kind);
          if (data) {
            downloadJsonBlob(`fd2-autosave-${kind}-ch${data.chapterId + 1}.json`, data);
          }
        });
      });

      this.bodyEl.querySelectorAll<HTMLButtonElement>('[data-export-slot]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const s = Number(btn.dataset.exportSlot);
          const raw = localStorage.getItem(`${SAVE_PREFIX}${s}`);
          if (!raw) return;
          try {
            const data = JSON.parse(raw) as SaveSlotData;
            const tag = data.inBattle ? `turn${data.turn ?? 1}` : 'camp';
            downloadJsonBlob(`fd2-slot${s + 1}-ch${data.chapterId + 1}-${tag}.json`, data);
          } catch {
            // ignore
          }
        });
      });

      this.bodyEl.querySelectorAll<HTMLButtonElement>('[data-delete-slot]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const s = Number(btn.dataset.deleteSlot);
          localStorage.removeItem(`${SAVE_PREFIX}${s}`);
          this.sound.playSfx('cancel');
          render();
        });
      });

      this.bodyEl.querySelectorAll<HTMLButtonElement>('[data-slot]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const s = Number(btn.dataset.slot);
          if (mode === 'save' && buildCurrentSave) {
            const data = buildCurrentSave();
            if (noteInputText.trim()) {
              data.note = noteInputText.trim();
            }
            localStorage.setItem(`${SAVE_PREFIX}${s}`, JSON.stringify(data));
            this.sound.playSfx('chest');
            statusBanner = tr(
              `✓ 已儲存至 存檔槽位 #${s + 1}！`,
              `✓ 已保存至 存档槽位 #${s + 1}！`,
              `✓ Saved to Slot #${s + 1}!`
            );
            render();
          } else if (mode === 'load') {
            const raw = localStorage.getItem(`${SAVE_PREFIX}${s}`);
            if (raw) {
              const data = JSON.parse(raw) as SaveSlotData;
              this.sound.playSfx('confirm');
              this.hide();
              onLoadSave(data);
            }
          }
        });
      });
    };

    this.activeRenderFn = render;
    render();
    this.backdropEl.classList.remove('hidden');
  }

  /** Opens the Flame Dragon II Asset Codex (0-Indexed Verified Portraits, Weapons/Items, Spells, Jukebox). */
  openCodex(): void {
    this.sound.playSfx('confirm');
    this.closeBtn.style.display = 'inline-flex';
    let tab: 'portraits' | 'items' | 'spells' | 'music' = 'portraits';

    const render = () => {
      this.titleEl.textContent = tr(
        '炎龍寶庫 · 角色、神兵、法術與原聲圖鑑',
        '炎龙宝库 · 角色、神兵、法术与原声图鉴',
        'Flame Dragon II Archives Codex (Portraits, Items, Spells & Jukebox)'
      );
      this.tabsEl.innerHTML = `
        <button class="btn ${tab === 'portraits' ? 'btn-gold' : ''}" id="codex-tab-portraits" type="button">${tr('登場人物', '登场人物', 'Units')} (${this.assets.gameData.unitDex.length})</button>
        <button class="btn ${tab === 'items' ? 'btn-gold' : ''}" id="codex-tab-items" type="button">${tr('武器與道具', '武器与道具', 'Items')} (${this.assets.gameData.items.length})</button>
        <button class="btn ${tab === 'spells' ? 'btn-gold' : ''}" id="codex-tab-spells" type="button">${tr('法術與特技', '法术与特技', 'Spells')} (${this.assets.gameData.spells.length})</button>
        <button class="btn ${tab === 'music' ? 'btn-gold' : ''}" id="codex-tab-music" type="button">${tr('原聲音樂', '原声音乐', 'Soundtrack')} (${this.assets.musicTracks.length})</button>
        <div style="flex:1"></div>
        <a class="btn btn-sm btn-gold" href="./gallery.html" style="text-decoration:none;">${tr('角色與圖像驗證專頁 · Full Gallery →', '角色与图像验证专页 · Full Gallery →', 'Full Verification Gallery →')}</a>
      `;

      this.tabsEl.querySelector('#codex-tab-portraits')?.addEventListener('click', () => {
        tab = 'portraits';
        render();
      });
      this.tabsEl.querySelector('#codex-tab-items')?.addEventListener('click', () => {
        tab = 'items';
        render();
      });
      this.tabsEl.querySelector('#codex-tab-spells')?.addEventListener('click', () => {
        tab = 'spells';
        render();
      });
      this.tabsEl.querySelector('#codex-tab-music')?.addEventListener('click', () => {
        tab = 'music';
        render();
      });

      if (tab === 'portraits') {
        const cards = this.assets.gameData.unitDex
          .map(
            (u) => `
              <div class="panel-section" style="display:flex; align-items:center; gap:10px; padding:8px;">
                <img class="pixel-crisp" src="${this.assets.portraitToDataUrl(u.portraitId, 0)}" width="60" height="60" style="border-radius:4px; border:1px solid var(--border-brass);" alt="${u.nameZh}" />
                <img class="pixel-crisp" src="${this.assets.spriteToDataUrl(u.effectiveSpriteGroup, 0, 0, 32)}" width="32" height="32" alt="" />
                <div>
                  <div style="font-family:var(--font-mono); font-size:10.5px; color:var(--ink-400);">SLOT #${u.id} (${u.hexId})</div>
                  <div>
                    ${this.renderGlyphWithSub(u.nameGlyphs, 'gold', 15, u.nameZh, 'font-weight:700; font-size:12.5px; margin-left:4px;')}
                  </div>
                  <div style="font-size:11px; color:var(--ink-400);">${u.classNameZh}</div>
                </div>
              </div>
            `
          )
          .join('');
        this.bodyEl.innerHTML = `<div class="chapter-grid">${cards}</div>`;
      } else if (tab === 'items') {
        const rows = this.assets.gameData.items
          .filter((it) => it.nameGlyphs.length > 0)
          .map(
            (it) => `
              <div class="item-chip">
                <div>
                  <span style="font-family:var(--font-mono); color:var(--ink-400); font-size:11px; margin-right:6px;">#${it.id}</span>
                  ${this.renderGlyphWithSub(it.nameGlyphs, 'ivory', 16, it.nameZh, 'font-weight:700; margin-left:6px; font-size:12.5px;')}
                </div>
                <span style="font-family:var(--font-mono); font-size:11.5px; color:var(--ink-200);">
                  ${it.category.toUpperCase()} · AP ${it.ap} · DP ${it.dp} · HIT ${it.hit} · ${it.price}G
                </span>
              </div>
            `
          )
          .join('');
        this.bodyEl.innerHTML = `<div class="item-chip-list">${rows}</div>`;
      } else if (tab === 'spells') {
        const rows = this.assets.gameData.spells
          .filter((sp) => sp.nameGlyphs.length > 0)
          .map(
            (sp) => `
              <div class="item-chip">
                <div>
                  <span style="font-family:var(--font-mono); color:var(--ink-400); font-size:11px; margin-right:6px;">#${sp.id}</span>
                  ${this.renderGlyphWithSub(sp.nameGlyphs, 'azure', 16, sp.nameZh, 'font-weight:700; margin-left:6px; font-size:12.5px;')}
                </div>
                <span style="font-family:var(--font-mono); font-size:11.5px; color:var(--ink-200);">
                  Pwr ${sp.power} · MP ${sp.mpCost} · Rng ${sp.castRange} · AoE ${sp.aoe} · ${sp.targetType}
                </span>
              </div>
            `
          )
          .join('');
        this.bodyEl.innerHTML = `<div class="item-chip-list">${rows}</div>`;
      } else {
        const rows = this.assets.musicTracks
          .map(
            (track, idx) => `
              <div class="item-chip">
                <div>
                  <div style="color:var(--gold-200); font-weight:600;">${track.name}</div>
                  <div style="font-size:11px; color:var(--ink-400);">${track.noteCount} XMI MIDI Events · ${track.duration}s loop</div>
                </div>
                <button class="btn btn-sm btn-gold" data-playtrack="${idx}" type="button">${tr('播放 BGM', '播放 BGM', 'Play BGM')}</button>
              </div>
            `
          )
          .join('');
        this.bodyEl.innerHTML = `<div class="item-chip-list">${rows}</div>`;
        this.bodyEl.querySelectorAll<HTMLButtonElement>('[data-playtrack]').forEach((b) => {
          b.addEventListener('click', () => {
            this.sound.playTrack(Number(b.dataset.playtrack));
          });
        });
      }
    };

    this.activeRenderFn = render;
    render();
    this.backdropEl.classList.remove('hidden');
  }

  /**
   * Pre-battle Deployment Selection Screen (`選擇出擊成員`) shown whenever living party members exceed `maxDeploy` (16).
   * Mandatory heroes (`#0 索爾` + chapter-required heroes) are locked in; players toggle optional heroes up to `maxDeploy`.
   */
  openDeploySelectionModal(
    chapterId: number,
    maxDeploy: number,
    party: PartyMemberSave[],
    onConfirm: (orderedParty: PartyMemberSave[]) => void
  ): void {
    const gd = this.assets.gameData;
    const chMeta = gd.chapters[chapterId];
    const chNum = chMeta?.chapterNumber ?? chapterId + 1;
    const chTitle = chMeta ? getLocalizedChapterTitle(chapterId, chMeta.titleZh) : `Ch.${chNum}`;
    const getBaseHid = (p: PartyMemberSave) => p.baseHeroId ?? gd.unitDex[p.uid]?.baseHeroId ?? p.uid;
    const mandatoryIds = new Set(getMandatoryHeroIds(chapterId));
    const isMandatory = (p: PartyMemberSave) => mandatoryIds.has(getBaseHid(p));
    const isFallenHero = (p: PartyMemberSave) => Boolean(p.fallen && getBaseHid(p) !== 0);
    const isAliveHero = (p: PartyMemberSave) => !isFallenHero(p);

    // Preserve current party order as initial selection (mandatory living first, then remaining living heroes up to maxDeploy)
    const selectedSet = new Set<number>();
    for (let i = 0; i < party.length; i++) {
      if (isAliveHero(party[i]) && isMandatory(party[i])) {
        selectedSet.add(i);
      }
    }
    for (let i = 0; i < party.length && selectedSet.size < maxDeploy; i++) {
      if (isAliveHero(party[i]) && !selectedSet.has(i)) {
        selectedSet.add(i);
      }
    }

    this.closeBtn.style.display = 'none';
    this.titleEl.textContent = tr(
      `⚔️ 第 ${chNum} 章《${chTitle}》— 選擇出擊成員`,
      `⚔️ 第 ${chNum} 章《${chTitle}》— 选择出击成员`,
      `⚔️ Ch.${chNum}: ${chTitle} — Select Deployment`
    );

    const render = () => {
      const selCount = selectedSet.size;
      const aliveTotal = party.filter(isAliveHero).length;
      const selectedFallenCount = Array.from(selectedSet).filter((i) => isFallenHero(party[i])).length;
      const actualPlayableCount = selCount - selectedFallenCount;
      const isHd = this.assets.isHdMode();

      // Build deployment slot order map for visual numbering (#1..#16)
      const orderIndices: number[] = [];
      for (const mId of getMandatoryHeroIds(chapterId)) {
        const idx = party.findIndex((p, i) => selectedSet.has(i) && getBaseHid(p) === mId);
        if (idx >= 0) orderIndices.push(idx);
      }
      for (let i = 0; i < party.length; i++) {
        if (selectedSet.has(i) && !orderIndices.includes(i)) orderIndices.push(i);
      }
      const slotNumByIdx = new Map<number, number>();
      orderIndices.forEach((pIdx, pos) => slotNumByIdx.set(pIdx, pos + 1));

      const fallenWarnHtml =
        selectedFallenCount > 0
          ? `<span class="deploy-fallen-warn">💀 ${tr(
              `含 ${selectedFallenCount} 名未復活 → 實際出戰 ${actualPlayableCount} 人`,
              `含 ${selectedFallenCount} 名未复活 → 实际出战 ${actualPlayableCount} 人`,
              `${selectedFallenCount} fallen → ${actualPlayableCount} will spawn`
            )}</span>`
          : '';

      this.tabsEl.innerHTML = `
        <div class="deploy-select-header">
          <div class="deploy-select-counter">
            <span>${tr('出擊人數', '出击人数', 'Deployed')}:</span>
            <strong class="${selCount === maxDeploy ? 'full' : ''}">${selCount} / ${maxDeploy}</strong>
            <span class="deploy-select-sub">(${tr(`共 ${aliveTotal} 名存活`, `共 ${aliveTotal} 名存活`, `${aliveTotal} alive`)})</span>
            ${fallenWarnHtml}
          </div>
          <div class="deploy-select-actions">
            <button class="btn btn-sm" id="deploy-auto-lv" type="button">⭐ ${tr('依等級選取', '依等级选取', 'Top Levels')}</button>
            <button class="btn btn-sm" id="deploy-clear-opt" type="button">🔄 ${tr('清空自選', '清空自选', 'Clear Optional')}</button>
            <button class="btn btn-sm btn-gold" id="deploy-confirm-btn" type="button" ${actualPlayableCount === 0 ? 'disabled' : ''}>
              🚩 ${tr(`確認出擊 (${actualPlayableCount}/${maxDeploy}) →`, `确认出击 (${actualPlayableCount}/${maxDeploy}) →`, `Deploy (${actualPlayableCount}/${maxDeploy}) →`)}
            </button>
          </div>
        </div>
      `;

      const cardsHtml = party
        .map((m, idx) => {
          const fallen = isFallenHero(m);
          const mandatory = !fallen && isMandatory(m);
          const selected = selectedSet.has(idx);
          const atCap = !selected && selCount >= maxDeploy;
          const portraitUrl = this.assets.portraitToDataUrl(m.portraitId, 0);
          const name = getLocalizedUnitName(m.uid, m.nameZh ?? gd.unitDex[m.uid]?.nameZh ?? `#${m.uid}`);
          const clsLabel = getUnitClassLabel(m.uid, m.classId, gd);
          const isPromoted = (m.classId >= 9 && m.classId <= 24) || getBaseHid(m) === 28;
          const lvLabel = `${isPromoted ? '★' : ''}Lv.${m.level}`;
          const slotNum = slotNumByIdx.get(idx);

          let badgeHtml = `<span class="deploy-hero-badge reserve">${tr('待命', '待命', 'Reserve')}</span>`;
          if (fallen && selected) {
            badgeHtml = `<span class="deploy-hero-badge fallen">💀 ${tr(`陣亡(不出戰) #${slotNum}`, `阵亡(不出战) #${slotNum}`, `Fallen (No Spawn) #${slotNum}`)}</span>`;
          } else if (fallen) {
            badgeHtml = `<span class="deploy-hero-badge fallen">💀 ${tr('陣亡・需教會復活', '阵亡・需教会复活', 'Fallen · Revive at Church')}</span>`;
          } else if (mandatory) {
            badgeHtml = `<span class="deploy-hero-badge mandatory">★ ${tr('必出', '必出', 'Locked')} #${slotNum}</span>`;
          } else if (selected) {
            badgeHtml = `<span class="deploy-hero-badge active">✓ ${tr('出戰', '出战', 'Deploy')} #${slotNum}</span>`;
          }

          return `
            <button
              type="button"
              class="deploy-hero-card ${selected ? 'selected' : ''} ${mandatory ? 'mandatory' : ''} ${fallen ? 'fallen' : ''} ${atCap ? 'at-cap' : ''}"
              data-deploy-idx="${idx}"
            >
              <div class="deploy-hero-portrait-wrap">
                <img class="deploy-hero-portrait ${isHd ? '' : 'pixel-crisp'}" src="${portraitUrl}" alt="" />
                ${fallen ? `<span class="deploy-fallen-skull" title="${tr('陣亡：需在教會復活才能上陣', '阵亡：需在教会复活才能上阵', 'Fallen: Revive at Church to deploy')}">💀</span>` : ''}
              </div>
              <div class="deploy-hero-info">
                <div class="deploy-hero-top">
                  <span class="deploy-hero-name">${name}</span>
                  ${badgeHtml}
                </div>
                <div class="deploy-hero-meta">${clsLabel} · <span>${lvLabel}</span></div>
                <div class="deploy-hero-stats">
                  <span>HP ${fallen ? '0/' : ''}${m.maxHp}</span>
                  ${m.maxMp > 0 ? `<span>MP ${m.maxMp}</span>` : ''}
                  <span>AP ${m.baseAp}</span>
                  <span>DP ${m.baseDp}</span>
                  <span>MV ${m.mv}</span>
                </div>
              </div>
            </button>
          `;
        })
        .join('');

      this.bodyEl.innerHTML = `
        <div class="deploy-select-hint">
          ${tr(
            `隊伍成員超過本章上限（${maxDeploy} 人），請點選要出擊的夥伴；金色「必出」角色為劇情強制出戰；💀 陣亡成員未在教會復活前即使選取也不會出現在戰場上。`,
            `队伍成员超过本章上限（${maxDeploy} 人），请点选要出击的伙伴；金色「必出」角色为剧情强制出战；💀 阵亡成员未在教会复活前即使选取也不会出现在战场上。`,
            `Your roster exceeds this chapter's limit (${maxDeploy}). Click heroes to toggle deployment; gold Locked heroes are required; 💀 Fallen heroes must be revived at the Church or they won't appear on the battlefield even if selected.`
          )}
        </div>
        <div class="deploy-select-grid">${cardsHtml}</div>
      `;

      this.tabsEl.querySelector('#deploy-auto-lv')?.addEventListener('click', () => {
        selectedSet.clear();
        for (let i = 0; i < party.length; i++) {
          if (isAliveHero(party[i]) && isMandatory(party[i])) selectedSet.add(i);
        }
        const optIndices = party
          .map((m, i) => ({
            i,
            score: ((m.classId >= 9 && m.classId <= 24) || getBaseHid(m) === 28 ? 40 : 0) + m.level,
          }))
          .filter((x) => isAliveHero(party[x.i]) && !selectedSet.has(x.i))
          .sort((a, b) => b.score - a.score);
        for (const x of optIndices) {
          if (selectedSet.size >= maxDeploy) break;
          selectedSet.add(x.i);
        }
        this.sound.playSfx('confirm');
        render();
      });

      this.tabsEl.querySelector('#deploy-clear-opt')?.addEventListener('click', () => {
        selectedSet.clear();
        for (let i = 0; i < party.length; i++) {
          if (isAliveHero(party[i]) && isMandatory(party[i])) selectedSet.add(i);
        }
        this.sound.playSfx('cancel');
        render();
      });

      this.tabsEl.querySelector('#deploy-confirm-btn')?.addEventListener('click', () => {
        const chosen: PartyMemberSave[] = [];
        const reserve: PartyMemberSave[] = [];
        const fallenBench: PartyMemberSave[] = [];
        for (const idx of orderIndices) {
          chosen.push(party[idx]);
        }
        for (let i = 0; i < party.length; i++) {
          if (selectedSet.has(i)) continue;
          if (isAliveHero(party[i])) reserve.push(party[i]);
          else fallenBench.push(party[i]);
        }
        this.sound.playSfx('fanfare');
        this.closeBtn.style.display = 'inline-flex';
        this.hide();
        onConfirm([...chosen, ...reserve, ...fallenBench]);
      });

      this.bodyEl.querySelectorAll<HTMLButtonElement>('[data-deploy-idx]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = Number(btn.dataset.deployIdx);
          const m = party[idx];
          if (!m) return;
          if (!isFallenHero(m) && isMandatory(m)) {
            this.sound.playSfx('cancel');
            return;
          }
          if (selectedSet.has(idx)) {
            selectedSet.delete(idx);
            this.sound.playSfx('cancel');
            render();
          } else if (selectedSet.size < maxDeploy) {
            selectedSet.add(idx);
            this.sound.playSfx('confirm');
            render();
          } else {
            this.sound.playSfx('cancel');
          }
        });
      });
    };

    this.activeRenderFn = render;
    render();
    this.backdropEl.classList.remove('hidden');
  }

  static hasAnySave(): boolean {
    if (localStorage.getItem(AUTOSAVE_CAMP_KEY) || localStorage.getItem(AUTOSAVE_TURN_KEY)) {
      return true;
    }
    for (let i = 0; i < MANUAL_SLOT_COUNT; i++) {
      if (localStorage.getItem(`${SAVE_PREFIX}${i}`)) return true;
    }
    return false;
  }
}
