/**
 * 可选的纯渲染器验收。内存打包，拦截浏览器请求，用临时上下文和内存槽替代 Electron。
 * 本地已有 Playwright 时运行 npm run test:onboarding。外部安装可用 NODE_PATH 指定。
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve('tsx'))('esbuild');
const { chromium } = require('playwright');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const renderer = resolve(root, 'src/renderer');
const assets = resolve(root, 'public');
const origin = 'http://127.0.0.1:52719';
const html = (await readFile(resolve(renderer, 'index.html'), 'utf8')).replace('./main.ts', './main.js');
const entry = await readFile(resolve(renderer, 'main.ts'), 'utf8');
const output = await build({
  stdin: { contents: entry + `
    import { deserialize as restoreSample } from './state/saveLoad';
    import { summarizeSave as sampleProgress } from '../shared/saveMeta';
    window.qa = { game, store, summary: raw => {
      const report = { usedTownCopy: false };
      const progress = sampleProgress(restoreSample(JSON.parse(raw), report));
      if (report.usedTownCopy) progress.usedTownCopy = true;
      return progress;
    }};
  `, loader: 'ts', resolveDir: renderer },
  platform: 'browser', bundle: true, target: 'es2022', write: false, alias: { '@': renderer },
});
const script = output.outputFiles[0].text;

async function verify(page) {
  const errors = [];
  let assetCount = 0;
  page.setDefaultTimeout(20000);
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: html });
    if (url.pathname === '/main.js') return route.fulfill({ contentType: 'application/javascript; charset=utf-8', body: script });
    if (url.pathname === '/favicon.ico') return route.fulfill({ status: 204 });
    const file = resolve(assets, '.' + decodeURIComponent(url.pathname));
    if (['art', 'audio'].some(folder => file.startsWith(resolve(assets, folder) + sep))) {
      assetCount++;
      return route.fulfill({ path: file });
    }
    errors.push('Unexpected asset ' + url.pathname);
    return route.abort();
  });
  await page.addInitScript(() => {
    const slots = window.slots = Object.create(null);
    const backups = window.backups = Object.create(null);
    // 内存桥使用每份不同内容的独立编号。实际磁盘 SHA-256 与队列在 saveMetaIpc.test.ts 覆盖。
    const versions = new Map();
    const versionOf = raw => {
      if (raw === undefined) return '-';
      if (!versions.has(raw)) versions.set(raw, String(versions.size + 1));
      return versions.get(raw);
    };
    const revision = slot => versionOf(slots[slot]) + ':' + versionOf(backups[slot]);
    const describe = raw => {
      if (raw === undefined) return null;
      try {
        return { status: 'ready', hash: versionOf(raw), progress: qa.summary(raw), savedAt: JSON.parse(raw).savedAt };
      } catch {
        return { status: 'damaged', savedAt: Date.now() };
      }
    };
    window.colonyApi = {
      getVersion: () => 'test',
      listSaves: async () => Object.keys(slots),
      getSaveMeta: async slot => {
        if (!slots[slot]) return null;
        try {
          const { savedAt, state } = JSON.parse(slots[slot]);
          return { slot, savedAt, currentDay: state.currentDay, countryName: state.founding?.countryName, mode: state.mode };
        } catch {
          return { slot, savedAt: Date.now(), currentDay: null };
        }
      },
      previewSaveSlot: async slot => ({
        primary: describe(slots[slot]), backup: describe(backups[slot]), revision: revision(slot),
      }),
      readSaveGeneration: async (slot, source, hash) => {
        const raw = source === 'primary' ? slots[slot] : backups[slot];
        return versionOf(raw) === hash ? raw : null;
      },
      saveGame: async (slot, raw, expected) => {
        if (revision(slot) !== expected) return 'changed';
        qa.summary(raw);
        if (describe(slots[slot])?.status === 'ready') backups[slot] = slots[slot];
        slots[slot] = raw;
        return true;
      },
      loadGame: async slot => slots[slot] ?? null,
      loadGameBak: async slot => backups[slot] ?? null,
      onWindowResized: () => () => {},
    };
  });

  const frame = () => page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  async function press(key) {
    await page.keyboard.press(key);
    await frame();
  }
  async function waitScene(scene) {
    await page.waitForFunction(name => window.qa?.game.scene.isActive(name), scene);
    await frame();
  }
  async function start() {
    await page.goto(origin);
    await waitScene('ModeSelectScene');
  }
  async function click(control) {
    const [x, y] = await page.evaluate(name => {
      const ui = qa.game.scene.getScene('UIScene');
      const object = {
        history: () => ui.hud.toolbarBtns.find(button => button.label.text === '史官').zone,
        relations: () => ui.hud.toolbarBtns.find(button => button.label.text === '邦交').zone,
        court: () => ui.hud.toolbarBtns.find(button => button.label.text === '朝堂').zone,
        routes: () => ui.hud.toolbarBtns.find(button => button.label.text === '漕运').zone,
        grain: () => ui.hud.resourceTokenZones.get('grain'),
        people: () => ui.hud.populationZone,
        grade: () => ui.hud.gradeBadgeZone,
        gradePeople: () => ui.gradePanel.peopleAction,
        gradeRates: () => ui.gradePanel.ratesAction,
        populationPlan: () => ui.populationPanel.planZone,
        closeProduction: () => ui.productionPanel.closeZone,
        plan: () => ui.productionPanel.tabs[3],
        fewer: () => ui.productionPanel.farmPlan.decrease,
        more: () => ui.productionPanel.farmPlan.increase,
        site: () => ui.productionPanel.farmPlan.build,
        fold: () => ui.buildPanel.collapseZone,
        demolish: () => ui.buildPanel.demolishZone,
        resetView: () => ui.zoomControl.btnReset.zone,
        settings: () => ui.hud.settingsZone,
        help: () => ui.hud.helpZone,
        helpPlan: () => ui.codexPanel.planAction,
        helpSave: () => ui.codexPanel.saveAction,
        helpEconomy: () => ui.codexPanel.tabs.find(t => t.txt.text === '经济与供养').zone,
        helpControls: () => ui.codexPanel.tabs.find(t => t.txt.text === '操作与界面').zone,
        mute: () => ui.settingsPanel.muteBtn,
        slots: () => ui.hud.saveZone,
        save: () => ui.saveLoadPanel.rows.get('slot1').saveBtn,
        load: () => ui.saveLoadPanel.rows.get('slot1').loadBtn,
        version2: () => ui.saveLoadPanel.rows.get('slot2').versionBtn,
        load2: () => ui.saveLoadPanel.rows.get('slot2').loadBtn,
        save3: () => ui.saveLoadPanel.rows.get('slot3').saveBtn,
        resume: () => qa.game.scene.getScene('ModeSelectScene').resumeButton,
      }[name]();
      const bounds = object.getBounds();
      return [bounds.centerX, bounds.centerY];
    }, control);
    await page.mouse.click(x, y);
    await frame();
  }

  await start();
  await press('Enter');
  await waitScene('IntroScene');
  await page.getByRole('textbox', { name: /邦名/ }).fill('青禾');
  await press('ArrowDown');
  await press('Enter');
  await waitScene('UIScene');
  const gap = await page.evaluate(() => {
    const modal = qa.game.scene.getScene('UIScene').tutorialModal;
    return modal.footerText.getBounds().top - modal.stepsText.getBounds().bottom;
  });
  assert(gap >= 8, '入门步骤遮挡底部提示');
  assert(await page.evaluate(() => qa.game.scene.getScene('UIScene').tutorialModal.stepsText.text.includes('不会自动保存')));
  assert.equal(await page.evaluate(() => qa.store.getTutorialStepId()), 'tut_welcome');
  await press('Space');
  await press('Enter');
  assert.equal(await page.evaluate(() => qa.store.getTutorialStepId()), null);
  assert.equal(await page.evaluate(() => qa.store.isPaused()), true);
  const founding = { countryName: '青禾', identity: 'lord_minor' };
  assert.deepEqual(await page.evaluate(() => qa.store.getState().founding), founding);

  const view = () => page.evaluate(() => {
    const map = qa.game.scene.getScene('GameScene').mapRenderer;
    return { zoom: map.getMapZoom(), center: map.viewportCenterTile() };
  });
  const firstView = await view();
  await page.mouse.move(657, 375);
  for (let i = 0; i < 6; i++) {
    await page.mouse.wheel(0, -110);
    await frame();
  }
  const zoomed = await view();
  assert(zoomed.zoom > firstView.zoom);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(833, 426);
  await page.mouse.up({ button: 'middle' });
  await frame();
  const focused = await view();
  assert.notDeepEqual(focused.center, zoomed.center);
  await page.mouse.wheel(110, 0);
  await frame();
  assert.deepEqual(await view(), focused);
  for (const collapsed of [true, false]) {
    await click('fold');
    assert.equal(await page.evaluate(() => qa.store.getPanelCollapsed('left')), collapsed);
    assert.deepEqual(await view(), focused);
  }
  for (const [width, height] of [[1512, 810], [1366, 768]]) {
    await page.setViewportSize({ width, height });
    await page.waitForFunction(w => {
      const scene = qa.game.scene.getScene('GameScene');
      const ui = qa.game.scene.getScene('UIScene');
      return scene.cameras.main.width === w && scene.resizeDebounce === null && ui.resizeTimer === null;
    }, width);
    await frame();
    assert.deepEqual(await view(), focused);
    assert.deepEqual(await page.evaluate(() => {
      const ui = qa.game.scene.getScene('UIScene');
      return [ui.pauseText.visible, ui.pauseOverlay.visible, ui.pauseText.x, ui.pauseText.y];
    }), [true, true, width / 2, height - 24]);
  }
  await click('resetView');
  assert.deepEqual(await view(), firstView);

  // Phaser's setColor redraws a text texture even for the same value.
  // Exercise the actual labels, including scroll out/in and 100 no-op updates.
  const buildPanelState = () => page.evaluate(() => {
    const panel = qa.game.scene.getScene('UIScene').buildPanel;
    const rows = panel.rows.filter(row => row.zone.visible);
    const bounds = panel.rowsAreaRect;
    return {
      visible: rows.map(row => row.def.id),
      consistent: panel.rows.every(row => [row.bg, row.nameLabel, row.costLabel]
        .every(obj => obj.visible === row.zone.visible)),
      position: [bounds.x + 22, bounds.y + 26],
    };
  });
  const topRows = await buildPanelState();
  assert(topRows.consistent && topRows.visible.length > 1);
  await page.mouse.move(...topRows.position);
  await page.mouse.wheel(0, 480);
  await frame();
  const lowerRows = await buildPanelState();
  assert(lowerRows.consistent && lowerRows.visible.length > 1);
  assert.notEqual(lowerRows.visible[0], topRows.visible[0]);
  await page.mouse.wheel(0, -480);
  await frame();
  assert.deepEqual(await buildPanelState(), topRows);
  await page.mouse.move(657, 375);
  await frame();
  const redundantRedraws = await page.evaluate(() => {
    const panel = qa.game.scene.getScene('UIScene').buildPanel;
    const labels = new Set(panel.rows.flatMap(row => [row.nameLabel, row.costLabel]));
    const prototype = Object.getPrototypeOf(panel.rows[0].nameLabel);
    const update = prototype.updateText;
    let redraws = 0;
    prototype.updateText = function (...args) {
      if (labels.has(this)) redraws++;
      return update.apply(this, args);
    };
    try {
      for (let i = 0; i < 100; i++) panel.onResources();
      return redraws;
    } finally {
      prototype.updateText = update;
    }
  });
  assert.equal(redundantRedraws, 0);
  const initial = await page.evaluate(() => qa.store.getResources());
  await click('help');
  const topics = await page.evaluate(() => qa.game.scene.getScene('UIScene').codexPanel.tabs.map(t => {
    const { centerX, centerY } = t.zone.getBounds();
    return [centerX, centerY];
  }));
  for (const [index, [x, y]] of topics.entries()) {
    await page.mouse.click(x, y);
    await frame();
    assert(await page.evaluate(i => {
      const panel = qa.game.scene.getScene('UIScene').codexPanel;
      const bounds = panel.insideZone.getBounds();
      const text = panel.content.getBounds();
      const actions = [panel.planAction, panel.saveAction].filter(b => b.visible).map(b => b.getBounds());
      return panel.isVisible() && panel.selected === i && qa.store.hasPauseHolder('codex')
        && text.right < bounds.right && text.bottom < bounds.bottom
        && actions.every(b => b.top >= text.bottom + 8 && b.right < bounds.right && b.bottom < bounds.bottom);
    }, index), `典册第 ${index + 1} 页的正文或按钮未完整显示`);
  }
  await page.mouse.click(835, 548);
  await frame();
  assert(await page.evaluate(() => qa.game.scene.getScene('UIScene').codexPanel.isVisible()), '点击典册内空白不应关闭');
  await press('Escape');
  assert(await page.evaluate(() => !qa.store.hasPauseHolders() && qa.store.isPaused()));
  await click('help');
  await click('helpControls');
  assert.match(await page.evaluate(() => qa.game.scene.getScene('UIScene').codexPanel.content.text),
    /不会自动保存.*「档」.*3 秒.*「保存？」/);
  await click('helpSave');
  assert(await page.evaluate(() => {
    const ui = qa.game.scene.getScene('UIScene');
    return !ui.codexPanel.isVisible() && ui.saveLoadPanel.isVisible() && !Object.keys(slots).length;
  }));
  await press('Escape');
  await click('help');
  await click('helpEconomy');
  assert(await page.evaluate(() => qa.game.scene.getScene('UIScene').codexPanel.content.text
    .includes(`每日口粮 ${qa.store.getPopulationStatus().grainCharge}`)));
  await click('helpPlan');
  assert(await page.evaluate(() => {
    const ui = qa.game.scene.getScene('UIScene');
    return !ui.codexPanel.isVisible() && ui.productionPanel.farmPlan.group.visible && !qa.store.hasPauseHolders();
  }));
  await click('closeProduction');
  assert.deepEqual(await page.evaluate(() => qa.store.getResources()), initial);
  await click('grade');
  assert(await page.evaluate(() => {
    const panel = qa.game.scene.getScene('UIScene').gradePanel;
    const { input, next } = qa.store.getGradeProgress();
    const [people, gold, goal] = panel.itemTexts;
    return panel.isVisible() && people.gap.text === `还差 ${next.threshold.population - input.population}`
      && gold.gap.text === `还差 ${next.threshold.gold - input.resources.gold}`
      && goal.gap.text.includes('建成') && panel.footerText.getBounds().bottom < panel.peopleAction.getBounds().top
      && panel.peopleAction.getBounds().right < panel.ratesAction.getBounds().left
      && [people, gold, goal].every(row => row.label.getBounds().right < row.value.getBounds().left
        && row.value.getBounds().right < row.gap.getBounds().left && row.gap.getBounds().right < row.mark.getBounds().left);
  }), '开局升格缺口或按钮错误');
  await page.mouse.click(686, 391);
  await frame();
  assert(await page.evaluate(() => qa.game.scene.getScene('UIScene').gradePanel.isVisible()), '点击升格条件不应关闭');
  await click('gradePeople');
  assert(await page.evaluate(() => {
    const ui = qa.game.scene.getScene('UIScene');
    return !ui.gradePanel.isVisible() && ui.populationPanel.isVisible();
  }));
  await press('Escape');
  await click('grade');
  await click('gradeRates');
  assert(await page.evaluate(() => {
    const ui = qa.game.scene.getScene('UIScene');
    return !ui.gradePanel.isVisible() && ui.productionPanel.isVisible() && ui.productionPanel.view === 'overview';
  }));
  await press('Escape');
  assert.deepEqual(await page.evaluate(() => qa.store.getResources()), initial);
  assert.equal(await page.evaluate(() => qa.store.getPopulationClasses().farmer), initial.people);
  assert(await page.evaluate(() => qa.store.getDailyRates().grain.net < 0));
  await click('grain');
  await click('plan');
  const readPlan = () => page.evaluate(() => {
    const panel = qa.game.scene.getScene('UIScene').productionPanel.farmPlan;
    const rects = panel.group.list.map(t => t.getBounds());
    return { count: panel.count, fits: rects.every(r => r.right < qa.game.scale.width / 2 + 310
      && r.left > qa.game.scale.width / 2 - 310 && r.bottom < qa.game.scale.height / 2 + 320) };
  });
  const proposed = await readPlan();
  assert(proposed.fits && proposed.count > 0);
  await click('fewer');
  assert.equal((await readPlan()).count, proposed.count - 1);
  await click('more');
  assert.deepEqual(await readPlan(), proposed);
  await click('site');
  assert.deepEqual(await page.evaluate(() => qa.store.getResources()), initial);
  // 在可见地图上找第一块连续可用的 2×2 空地，随后用真实鼠标建造。
  const site = await page.evaluate(() => {
    const s = qa.game.scene.getScene('GameScene');
    const map = qa.store.getWorldMap();
    for (let y = 285; y < 530; y += 15) {
      for (let x = 550; x < 850; x += 30) {
        const point = s.cameras.main.getWorldPoint(x, y);
        const grid = s.mapRenderer.screenToGrid(point.x, point.y);
        if (grid && [[0, 0], [1, 0], [0, 1], [1, 1]].every(([a, b]) =>
          map.getTile(grid.x + a, grid.y + b)?.buildable)) return { x, y };
      }
    }
  });
  assert(site, '没有找到可用农田位置');
  await page.mouse.move(site.x, site.y);
  await frame();
  const projected = await page.evaluate(() => {
    const map = qa.game.scene.getScene('GameScene').mapRenderer;
    return map.feedbackTexts.some(t => t.text.includes('此田建成后')) && map.buildPreview?.farmYield?.output;
  });
  assert(projected > 0);
  const hasPreview = () => page.evaluate(() => qa.game.scene.getScene('GameScene').previewVisible);
  for (const overlay of ['people', 'grain', 'settings', 'slots', 'history', 'routes', 'court', 'help', 'grade']) {
    await click(overlay);
    await page.mouse.move(site.x, site.y);
    await frame();
    assert.equal(await hasPreview(), false, `${overlay} 面板打开时应隐藏选址`);
    await press('Escape');
    assert.equal(await hasPreview(), true, `关闭 ${overlay} 面板后应恢复选址`);
    assert.equal(await page.evaluate(() => qa.store.getBuildings().length), 0);
  }
  await page.mouse.click(site.x, site.y);
  await press('3');
  await page.waitForFunction(() => qa.store.getCurrentDay() >= 4);
  await press('Space');
  const actual = await page.evaluate(() => ({
    produced: qa.store.getDailyRates().grain.produced, people: qa.store.getResources().people,
    day: qa.store.getCurrentDay(), status: qa.store.getBuildings()[0]?.status,
  }));
  assert.equal(actual.status, 'working');
  assert(Math.abs(actual.produced - projected) < 1e-6);
  assert(actual.people >= initial.people);

  // Use a paused copy of the first farm to verify the actual demolition and
  // resulting local balance. Resume the rest of the flow from the same farm.
  const beforeRemoval = await page.evaluate(() => qa.store.getState());
  await click('demolish');
  await page.mouse.click(site.x, site.y);
  await frame();
  const afterRemoval = await page.evaluate(() => ({
    count: qa.store.getBuildings().length, wood: qa.store.getResources().wood,
    notice: qa.game.scene.getScene('UIScene').toast.text.text,
  }));
  assert.equal(afterRemoval.count, 0);
  assert.equal(afterRemoval.wood, beforeRemoval.resources.wood + 10);
  assert(afterRemoval.notice.includes('本邑入仓 木10'));
  await page.evaluate(snapshot => qa.store.replaceState(snapshot), beforeRemoval);
  await frame();
  await click('people');
  const provisions = await page.evaluate(() => {
    const panel = qa.game.scene.getScene('UIScene').populationPanel;
    const status = qa.store.getPopulationStatus();
    return {
      visible: panel.isVisible(), charge: status.grainCharge, footer: panel.footerText.text,
      supply: qa.store.getDailyRates().grain.consumed,
      buttonsFit: panel.planZone.getBounds().right < panel.upgradeZone.getBounds().left
        && panel.footerText.getBounds().right < qa.game.scale.width / 2 + 280,
    };
  });
  assert(provisions.visible && provisions.buttonsFit);
  assert.equal(provisions.supply, provisions.charge);
  assert(provisions.footer.includes(`口粮 ${provisions.charge}/日`));
  await click('populationPlan');
  assert(await page.evaluate(() => {
    const ui = qa.game.scene.getScene('UIScene');
    return !ui.populationPanel.isVisible() && ui.productionPanel.isVisible()
      && ui.productionPanel.farmPlan.group.visible && qa.store.getFarmPlan().charge === qa.store.getPopulationStatus().grainCharge;
  }));
  await click('closeProduction');

  const historyOpen = () => page.evaluate(() => qa.game.scene.getScene('UIScene').influencePanel.isVisible());
  await click('history');
  assert(await historyOpen());
  await page.mouse.click(680, 321);
  await frame();
  assert(await historyOpen(), '点击面板内空白处应保持打开');
  await page.mouse.click(846, 100);
  await frame();
  assert.equal(await historyOpen(), false);

  await click('settings');
  await click('mute');
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.waitForFunction(() => {
    const settings = qa.game.scene.getScene('UIScene').settingsPanel;
    return settings.isVisible() && settings.muteBtn.getBounds().centerX === 960;
  });
  const slider = await page.evaluate(() => {
    const bounds = qa.game.scene.getScene('UIScene').settingsPanel.bgmZone.getBounds();
    return { left: bounds.left, y: bounds.centerY, right: bounds.right };
  });
  await page.mouse.move(slider.left + 20, slider.y);
  await page.mouse.down();
  await page.mouse.move(slider.right - 1, slider.y, { steps: 5 });
  await page.mouse.up();
  await frame();
  assert.deepEqual(await page.evaluate(() => {
    const panel = qa.game.scene.getScene('UIScene').settingsPanel;
    return { volume: panel.bgmValue.text, fits: panel.bgmValue.getBounds().right < panel.closeBtn.getBounds().right };
  }), { volume: '100%', fits: true });
  await page.mouse.click(1700, 880);
  await frame();
  assert.equal(await page.evaluate(() => qa.game.scene.getScene('UIScene').settingsPanel.isVisible()), false);

  await click('slots');
  await click('save');
  assert.equal(await page.evaluate(() => slots.slot1), undefined);
  await click('save');
  await page.waitForFunction(() => slots.slot1);
  const raw = await page.evaluate(() => slots.slot1);
  assert.deepEqual(JSON.parse(raw).state.founding, founding);
  assert(await page.evaluate(() => {
    const row = qa.game.scene.getScene('UIScene').saveLoadPanel.rows.get('slot1');
    return row.meta.text.includes('青禾 · 沙盒') && row.meta.getBounds().right < row.saveBtn.getBounds().left;
  }));

  // 列表中的空槽在第二次确认前出现新进度。只刷新列表，不覆盖新文件。
  await click('save3');
  const newer = await page.evaluate(() => {
    const state = JSON.parse(slots.slot1);
    state.state.resources.people += 8;
    state.state.populationClasses.farmer += 8;
    slots.slot2 = JSON.stringify(state);
    backups.slot2 = slots.slot1;
    state.state.currentDay = 3600;
    state.state.founding = { countryName: '青禾乡', identity: 'elected_leader' };
    slots.slot3 = JSON.stringify(state);
    return [slots.slot2, slots.slot3];
  });
  await click('save3');
  assert.deepEqual(await page.evaluate(() => [slots.slot2, slots.slot3]), newer);
  assert(await page.evaluate(() => {
    const panel = qa.game.scene.getScene('UIScene').saveLoadPanel;
    const [a, b, c] = Array.from(panel.rows.values());
    return panel.help.text.includes('槽位内容已变化') && a.meta.text !== b.meta.text
      && a.meta.text.split('\n')[0] === b.meta.text.split('\n')[0]
      && b.meta.getBounds().right < b.versionBtn.getBounds().left
      && c.meta.getBounds().right < c.saveBtn.getBounds().left
      && b.meta.getBounds().bottom < c.meta.getBounds().top;
  }));
  await click('version2');
  assert(await page.evaluate(() => {
    const row = qa.game.scene.getScene('UIScene').saveLoadPanel.rows.get('slot2');
    return row.meta.text.includes('上一版') && !row.saveBtn.visible && !row.exportBtn.visible;
  }));
  await click('load2');
  await click('version2');
  assert.equal(await page.evaluate(() =>
    qa.game.scene.getScene('UIScene').saveLoadPanel.rows.get('slot2').loadBtn.text), '读档');
  await click('version2');

  // 从暂停中的本局只读载入上一版。快照恢复后默认继续运行，暂停遮罩应同步消失。
  await click('load2');
  await click('load2');
  await page.waitForFunction(() => !qa.game.scene.getScene('UIScene').saveLoadPanel.isVisible());
  assert.deepEqual(await page.evaluate(() => [slots.slot2, backups.slot2]), [newer[0], raw]);
  assert.deepEqual(await page.evaluate(() => {
    const ui = qa.game.scene.getScene('UIScene');
    return [qa.store.isPaused(), ui.pauseText.visible, ui.pauseOverlay.visible];
  }), [false, false, false]);
  await page.waitForFunction(day => qa.store.getCurrentDay() > day, JSON.parse(raw).state.currentDay);

  // 只改隔离内存中的副本，核查各国格最长的目标名、恢复提示与按钮边界。
  await click('grade');
  const gradeMargins = await page.evaluate(() => {
    const panel = qa.game.scene.getScene('UIScene').gradePanel;
    const snapshot = qa.store.getState();
    const spaces = [];
    for (let grade = 0; grade <= 5; grade++) {
      qa.store.replaceState({ ...structuredClone(snapshot), grade, paused: true, crisisActive: true, crisisRecoverDays: 12 });
      for (const row of panel.itemTexts.filter(item => item.label.text)) {
        const cells = [row.label, row.value, row.gap, row.mark].map(t => t.getBounds());
        for (let i = 1; i < cells.length; i++) spaces.push(cells[i].left - cells[i - 1].right);
      }
      spaces.push(panel.peopleAction.getBounds().top - panel.footerText.getBounds().bottom);
      if (grade < 5 && !panel.footerText.text.includes('暂缓升格')) return -1;
    }
    qa.store.replaceState({ ...snapshot, paused: true });
    return Math.min(...spaces);
  });
  assert(gradeMargins >= 8, '升格面板文字或操作区域重叠');
  await press('Escape');
  const deadlines = await page.evaluate(() => {
    const hud = qa.game.scene.getScene('UIScene').hud;
    const snapshot = qa.store.getState();
    qa.store.replaceState({ ...structuredClone(snapshot), paused: true, crisisActive: true,
      crisisRecoverDays: 0, currentDay: 12, publicWrath: 90, playerMorale: 75, wrathUltimatumEndDay: 19 });
    const values = [];
    for (let i = 0; i <= 5; i++) {
      if (i) qa.store.tickDay();
      values.push(Number(hud.wrathText.text.match(/⏳(\d+) 日/)?.[1]));
    }
    qa.store.replaceState({ ...structuredClone(snapshot), paused: true });
    return values;
  });
  assert.deepEqual(deadlines, [7, 6, 5, 4, 3, 2]);
  // 只在内存槽里合成最后一天缺工样例。此时没有下个日结来纠正读档错误。
  await page.evaluate(() => {
    const file = JSON.parse(slots.slot1);
    const state = file.state;
    const farm = state.buildings[0];
    const { width, height, tiles } = state.worldMap;
    const index = tiles.findIndex((_, i) => {
      const x = i % width, y = Math.floor(i / width);
      return x + 1 < width && y + 1 < height && Math.abs(x - farm.position.x) > 2 &&
        [i, i + 1, i + width, i + width + 1].every(n => tiles[n].buildable);
    });
    if (index < 0) throw new Error('未找到第二块田的空地');
    state.buildings.push({ ...farm, position: { x: index % width, y: Math.floor(index / width) } });
    state.currentDay = 3600;
    state.speed = 1;
    state.resources.people = state.populationClasses.farmer = 5;
    state.resources.grain = 0;
    state.grainNegativeDays = 40;
    const capital = state.settlements.find(town => town.id === 'capital');
    capital.localStockpile = state.resources;
    capital.buildings = state.buildings;
    slots.slot1 = JSON.stringify(file);
  });
  await click('slots');
  assert(await page.evaluate(() => qa.game.scene.getScene('UIScene').saveLoadPanel.rows.get('slot1')
    .meta.text.includes('5 人　王都粮 0')));
  await click('load');
  await click('load');
  await page.waitForFunction(() => qa.store.getCurrentDay() === 3600);
  await press('3');
  assert.deepEqual(await page.evaluate(() => {
    const ui = qa.game.scene.getScene('UIScene');
    return [qa.store.isPaused(), qa.store.getSpeed(), ui.pauseText.visible, ui.pauseText.text.includes('3600 日上限')];
  }), [true, 1, true, true]);
  await click('people');
  assert(await page.evaluate(() => {
    const panel = qa.game.scene.getScene('UIScene').populationPanel;
    return panel.summaryText.text.includes('全国总口 5 人　用工缺 3 人')
      && panel.rowTexts[0].text.includes('岗位 8 · 缺工 3') && qa.store.getSaveProgress().people === 5;
  }), '最后一日的存档预览、人口和用工详情必须一致');
  await press('Escape');

  await page.setViewportSize({ width: 1280, height: 720 });
  // 标题页恢复时原场景会被销毁，验证离线回执和备份说明一起传到新 UI。
  const offline = JSON.parse(raw);
  offline.state.lastSeenTimestamp = Date.now() - 12 * 3_600_000;
  offline.state.resources.grain = 9998;
  offline.state.settlements.find(town => town.id === 'capital').localStockpile.grain = 9998;
  const offlineRaw = JSON.stringify(offline);
  const fromTown = JSON.parse(offlineRaw);
  delete fromTown.state.resources;
  delete fromTown.state.buildings;
  fromTown.state.worldMap = null;
  const townRaw = JSON.stringify(fromTown);
  for (const backup of [false, true]) {
    await start();
    await press('l');
    assert.match(await page.evaluate(() => qa.game.scene.getScene('ModeSelectScene').resumePanel.help.text), /暂无存档/);
    await press('Escape');
    await page.evaluate(({ raw, backup, townRaw }) => {
      slots.slot2 = backup ? 'broken' : raw;
      backups.slot2 = townRaw;
    }, { raw: offlineRaw, backup, townRaw });
    await click('resume');
    assert.equal(await page.evaluate(() => qa.game.scene.getScene('ModeSelectScene').resumePanel.selectedSlot), 'slot2');
    assert.equal(await page.evaluate(() => qa.game.scene.getScene('ModeSelectScene')
      .resumePanel.rows.get('slot2').meta.text.includes('城邑记录补齐')), backup);
    if (!backup) {
      await press('Enter');
      await press('ArrowLeft');
      assert(await page.evaluate(() => {
        const row = qa.game.scene.getScene('ModeSelectScene').resumePanel.rows.get('slot2');
        return row.meta.text.includes('上一版') && row.meta.text.includes('城邑记录补齐')
          && row.meta.getBounds().right < row.versionBtn.getBounds().left && row.loadBtn.text === '读档';
      }));
      await press('ArrowRight');
      assert(await page.evaluate(() =>
        !qa.game.scene.getScene('ModeSelectScene').resumePanel.rows.get('slot2').meta.text.includes('上一版')));
    }
    await press('Enter');
    assert(await page.evaluate(() => qa.game.scene.isActive('ModeSelectScene')));
    await press('Enter');
    await waitScene('UIScene');
    assert.equal(await page.evaluate(() => qa.store.getTutorialStepId()), null);
    assert.equal(await page.evaluate(() => qa.store.getBuildings()[0]?.defId), 'bld_farm');
    assert(await page.evaluate(() => qa.store.getCurrentDay() >= 4));
    assert.deepEqual(await page.evaluate(() => qa.store.getState().founding), founding);
    assert.equal(await page.evaluate(() => slots.slot2), backup ? 'broken' : offlineRaw);
    assert.equal(await page.evaluate(() => backups.slot2), townRaw);
    const notice = await page.evaluate(() => qa.game.scene.getScene('UIScene').toast.text.text);
    assert.match(notice, /离线结算 8 小时.*上限.*\n王都.*入仓 粮 1.*满仓未收 粮 [1-9]/);
    if (backup) assert.match(notice, /备份恢复/);
  }
  await start();
  await press('ArrowDown');
  await press('Enter');
  await waitScene('IntroScene');
  await page.getByRole('textbox', { name: /邦名/ }).fill('青禾');
  await press('ArrowDown');
  await press('Enter');
  await waitScene('UIScene');
  assert.equal(await page.evaluate(() => qa.store.getMode()), 'story');
  assert(await page.evaluate(() => qa.store.getPopulationClasses().farmer === qa.store.getResources().people
    && qa.store.getDailyRates().grain.net < 0));
  await press('Enter');
  const storyProgress = () => page.evaluate(() => {
    const bar = qa.game.scene.getScene('UIScene').storyBar;
    return [qa.store.getCurrentDay(), qa.store.getUserPaused(),
      qa.store.getStoryFlags().storyEventsTriggered.length, bar.distText.text];
  });
  // Skip only the prologue in this temporary story copy. Open the regular
  // chapter-one decision and submit via keyboard while the user pause stays on.
  await page.evaluate(() => {
    const state = structuredClone(qa.store.getState());
    Object.assign(state, { currentDay: 8, lastEventDay: 0, paused: true,
      pendingEventId: null, pendingEventDayStart: null });
    Object.assign(state.storyFlags, { chapter: 1, unified: true, chapterStartDay: 7, storyEventsTriggered: [] });
    qa.store.replaceState(state);
    qa.store.tickDay();
  });
  await frame();
  assert.deepEqual(await storyProgress(), [9, true, 0, '本章 0/5 事 · 有待处理的抉择']);
  await press('1');
  assert.equal((await storyProgress())[2], 0);
  await press('Enter');
  assert.deepEqual(await storyProgress(), [9, true, 1, '本章 1/5 事 · 下一件朝议最早在 15 日后']);
  await page.evaluate(() => qa.store.tickDay());
  assert.deepEqual(await storyProgress(), [10, true, 1, '本章 1/5 事 · 下一件朝议最早在 14 日后']);
  await verifyFreight(page, { press, click, frame });
  await verifyTreasuryRefresh(page, { press, click, frame });
  await verifyGrainSupply(page, { press, click, frame });
  await verifyRoadUndo(page, { press, frame });
  await verifyBlueprintBatch(page, { frame });
  assert.deepEqual(errors, []);
  console.log('通过双模式开局、入门、典册、升格、地图与面板、试算、实建、音量、覆盖冲突、上一版只读载入、键盘切换、损坏回退与日历上限。',
    { gap, gradeMargins, assetCount, proposed, projected, actual });
}

async function verifyBlueprintBatch(page, { frame }) {
  await page.evaluate(() => {
    const s = qa.store;
    s.switchSettlement('capital');
    s.setPanelCollapsed('left', false);
    const state = structuredClone(s.getState());
    Object.assign(state, { grade: 3, gradeReached: 3, currentDay: 17, paused: true, tradeRoutes: [], mode: 'sandbox', storyFlags: null });
    Object.assign(state.resources, { wood: 485, people: 145 });
    state.populationClasses = { farmer: 145, worker: 0, soldier: 0, scholar: 0 };
    state.worldMap.tiles = state.worldMap.tiles.map(() => ({ terrain: 'plain', buildable: true }));
    state.worldMap.resourceNodes = [];
    delete state.worldMap.roads;
    for (const town of state.settlements) town.buildings = [];
    state.buildings = Array.from({ length: 32 }, (_, i) => ({
      defId: 'bld_farm', position: { x: 2 + i % 8 * 3, y: 2 + Math.floor(i / 8) * 3 },
      status: 'blueprint', tier: 1, constructionProgress: 0, modifiers: [],
    }));
    s.replaceState(state);
  });
  await frame();
  const snapshot = () => page.evaluate(() => {
    const panel = qa.game.scene.getScene('UIScene').buildPanel;
    const tool = panel.extraTools.find(t => t.kind === 'commit'), rect = tool.zone.getBounds();
    return {
      point: [rect.centerX, rect.centerY], label: tool.label.text, visible: panel.tooltipContainer.visible,
      heading: panel.tooltipNameText.text, desc: panel.tooltipDescText.text, width: panel.tooltipDescText.width,
      wood: qa.store.getResources().wood, idle: qa.store.getIdleLabor(),
    };
  });
  const { point } = await snapshot();
  await page.mouse.move(...point);
  await frame();
  const before = await snapshot();
  assert(before.visible && before.width <= 256, JSON.stringify(before));
  assert.match(before.heading, /可动工 24 处 · 暂缓 8 处/);
  assert.match(before.desc, /王都出料 木480/);
  assert.match(before.desc, /闲置劳力 96 人/);
  assert.match(before.desc, /农田还缺 木15/);
  await page.mouse.click(...point, { button: 'right' });
  await page.mouse.down();
  await page.mouse.move(point[0], point[1] + 35);
  await frame();
  await page.mouse.move(...point);
  await page.mouse.up();
  await frame();
  assert.equal((await snapshot()).wood, 485);
  await page.evaluate(() => {
    const panel = qa.game.scene.getScene('UIScene').buildPanel;
    const map = qa.game.scene.getScene('GameScene').mapRenderer;
    const counts = {}, restore = [];
    for (const [target, key] of [[panel, 'layout'], [map, 'rerenderBuildings'], [map, 'pulseBuildingPlacement']]) {
      const original = target[key];
      counts[key] = 0;
      target[key] = function (...args) { counts[key]++; return original.apply(this, args); };
      restore.push(() => { target[key] = original; });
    }
    qa.finishBatch = () => { for (const fn of restore) fn(); delete qa.finishBatch; return counts; };
  });
  await page.mouse.click(...point);
  await frame();
  const counts = await page.evaluate(() => qa.finishBatch());
  const after = await snapshot();
  assert.deepEqual([after.wood, after.idle], [5, 49]);
  assert.match(after.label, /本邑 8 处/);
  assert.match(after.heading, /可动工 0 处 · 暂缓 8 处/);
  assert.deepEqual(counts, { layout: 1, rerenderBuildings: 1, pulseBuildingPlacement: 24 });
  console.log('通过 32 处蓝图预览、右键与拖出取消、单次刷新和 24 处动工反馈。');
}

async function verifyRoadUndo(page, { press, frame }) {
  const cells = await page.evaluate(() => {
    const s = qa.store;
    const state = structuredClone(s.getState());
    Object.assign(state, { currentDay: 17, lastEventDay: 17, paused: true, grade: 3, gradeReached: 3, mode: 'sandbox', storyFlags: null, tradeRoutes: [] });
    state.resources.stone = 22;
    s.replaceState(state);
    s.setPanelCollapsed('left', false);
    s.switchSettlement('mining_town');
    const map = s.getWorldMap();
    const { width, height } = map.getDimensions();
    for (let y = Math.floor(height / 2) - 4; y <= Math.floor(height / 2) + 4; y++) {
      for (let x = Math.floor(width / 2) - 5; x <= Math.floor(width / 2) + 1; x++) {
        const cells = Array.from({ length: 4 }, (_, i) => ({ x: x + i, y }));
        if (!cells.every(c => map.isBuildable(c.x, c.y, 1, 1) && !map.getRoad(c.x, c.y))) continue;
        const mine = s.getSettlements().find(t => t.id === 'mining_town');
        mine.localStockpile.stone = 0;
        s.placeRoadBatch([cells[0]], 1);
        s.placeRoadBatch([cells[1]], 2);
        mine.localStockpile.stone = 3;
        return cells;
      }
    }
  });
  assert(cells, '没有找到可铺设道路的连续四格');
  await frame();
  const snapshot = () => page.evaluate(cells => {
    const s = qa.store;
    const panel = qa.game.scene.getScene('UIScene').buildPanel;
    const undo = panel.roadUndoLabel.getBounds(), hint = panel.shortcutText.getBounds();
    return {
      stone: [s.getResources().stone, s.getTreasuryResources().stone],
      road: cells.map(c => s.getWorldMap().getRoad(c.x, c.y)),
      hint: panel.shortcutText.text, undo: panel.roadUndoLabel.text,
      fits: undo.right <= 264 && hint.right <= 264 && undo.bottom <= hint.top && hint.bottom <= panel.rowsAreaRect.y,
    };
  }, cells);
  const point = async key => page.evaluate(key => {
    const ui = qa.game.scene.getScene('UIScene');
    const p = ui.buildPanel;
    const b = (key === 'undo' ? p.roadUndoZone : p.extraTools.find(t => t.kind === key).zone).getBounds();
    return [b.centerX, b.centerY];
  }, key);
  await page.mouse.click(...await point('stone'));
  await frame();
  const [from, to] = await page.evaluate(cells => {
    const map = qa.game.scene.getScene('GameScene').mapRenderer;
    return [cells[0], cells[3]].map(c => {
      const { x, y } = map.gridToScreenPixel(c.x, c.y);
      return [x, y];
    });
  }, cells);
  const draw = async () => {
    await page.mouse.move(...from);
    await page.mouse.down();
    await page.mouse.move(...to, { steps: 4 });
    await frame();
    const quote = await snapshot();
    assert(quote.fits && quote.hint.includes('驰道3格 · 耗石6') && quote.hint.includes('本邑3 · 王都3'));
    assert.deepEqual(quote.stone, [3, 20]);
    assert.deepEqual(quote.road, [1, 2, 0, 0]);
    await page.mouse.up();
    await frame();
    const placed = await snapshot();
    assert(placed.fits && placed.undo.includes('退6石'));
    assert.deepEqual(placed.stone, [0, 17]);
    assert.deepEqual(placed.road, [2, 2, 2, 2]);
  };
  await draw();
  await page.evaluate(() => qa.game.scene.getScene('UIScene').populationPanel.open());
  await frame();
  await press('Control+z');
  assert.deepEqual((await snapshot()).stone, [0, 17]);
  await press('Escape');
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(...await point('undo'));
  await page.mouse.up();
  await frame();
  assert.deepEqual((await snapshot()).stone, [0, 17]);
  await press('Control+z');
  await draw();
  await page.mouse.click(...await point('undo'));
  await frame();
  const restored = await snapshot();
  assert.deepEqual(restored.stone, [3, 20]);
  assert.deepEqual(restored.road, [1, 2, 0, 0]);
  assert(restored.fits && !restored.undo.includes('退6石'));
  await press('Escape');
  console.log('通过四格道路报价、混合升级、本邑与王都分摊、键盘和鼠标撤回。');
}

async function verifyGrainSupply(page, { press, click, frame }) {
  await page.evaluate(() => {
    const state = structuredClone(qa.store.getState());
    Object.assign(state, { currentDay: 17, lastEventDay: 17, paused: true, tradeRoutes: [] });
    Object.assign(state.resources, { wood: 300, gold: 200, grain: 0, people: 150, influence: 47 });
    state.settlements.find(t => t.id === 'mining_town').localStockpile.grain = 5703.75;
    state.settlements.find(t => t.id === 'jiangnan_town').localStockpile.grain = 9999;
    qa.store.replaceState(state);
  });
  const inventory = () => page.evaluate(() => {
    const { wood, gold, grain } = qa.store.getTreasuryResources();
    const stock = qa.store.getSettlements().find(t => t.id === 'jiangnan_town').localStockpile.grain;
    const routes = qa.store.getTradeRoutes();
    return [wood, gold, grain, stock, routes.length, routes[0]?.inTransit.grain ?? 0, qa.store.getUserPaused()];
  });
  const tap = async target => {
    const [x, y] = await page.evaluate(key => {
      const ui = qa.game.scene.getScene('UIScene'), hud = ui.hud, view = ui.productionPanel.warehouses;
      const item = key === 'warehouse' ? hud.warehouseZone : key === 'grain' ? hud.resourceTokenZones.get('grain')
        : key === 'home' ? hud.settlementButtons[0].zone : key === 'routes' ? view.routes : view.buttons[key];
      const b = item.getBounds();
      return [b.centerX, b.centerY];
    }, target);
    await page.mouse.click(x, y);
    await frame();
  };
  const grain = () => page.evaluate(() => {
    const panel = qa.game.scene.getScene('UIScene').productionPanel;
    if (!panel.isVisible() || !panel.warehouses?.root.visible) throw Error('仓储对照未打开');
    return panel.warehouses.rows[0].map(t => t.text);
  });
  await frame();
  for (const underlay of ['warehouse', 'grain', 'home']) {
    await click('people');
    await tap(underlay);
    assert.deepEqual(await page.evaluate(() => {
      const ui = qa.game.scene.getScene('UIScene');
      return [ui.populationPanel.isVisible(), ui.productionPanel.isVisible(), qa.store.getActiveSettlementId()];
    }), [false, false, 'mining_town'], '关闭时触发了遮罩下的控件 ' + underlay);
  }
  await tap('warehouse');
  assert.deepEqual(await grain(), ['0', '5703.75', '9999 满']);
  const rows = await page.evaluate(() => {
    const v = qa.game.scene.getScene('UIScene').productionPanel.warehouses;
    const b = t => t.getBounds();
    const stack = [v.buttons[0], v.columns[0], ...v.rows.map(r => r[0]), v.note, v.advice, v.routes];
    const fits = stack.every((n, i) => !i || b(stack[i - 1]).bottom <= b(n).top)
      && [v.columns, ...v.rows].every(row => row.every((n, i) => !i || b(row[i - 1]).right <= b(n).left));
    const proto = Object.getPrototypeOf(v.rows[0][0]), original = proto.updateText;
    let count = 0;
    proto.updateText = function (...args) { count++; return original.apply(this, args); };
    try {
      for (let i = 0; i < 60; i++) v.show();
      return [v.national.text, fits, count];
    } finally { proto.updateText = original; }
  });
  assert.deepEqual(rows, ['全国人口 150　名望 47', true, 0]);
  await tap(1);
  assert.deepEqual(await grain(), ['9999', '4295.25', '0']);
  await tap(2);
  assert.deepEqual(await grain(), ['—', '—', '—']);
  await press('Escape');
  await click('people');
  const [x, y, fits] = await page.evaluate(() => {
    const panel = qa.game.scene.getScene('UIScene').populationPanel;
    const b = panel.supplyButton.getBounds();
    return [b.centerX, b.centerY, panel.supplyButton.visible && b.left >= panel.titleText.getBounds().right
      && b.right < panel.closeZone.getBounds().left && b.bottom <= panel.summaryText.getBounds().top];
  });
  assert(fits, '调粮入口遮挡人口标题、关闭按钮或人数');
  await page.mouse.click(x, y);
  await frame();
  const { button, ...quote } = await page.evaluate(() => {
    const ui = qa.game.scene.getScene('UIScene'), panel = ui.tradeRoutePanel;
    const labels = panel.content.list;
    const confirm = labels.find(c => c.text === '创建商路' && c.input?.enabled)?.getBounds();
    const line = labels.find(c => c.text?.includes('满运每8日送粮40，约5/日 · 王都口粮'));
    const intro = labels.find(c => c.text?.startsWith('已有0条供粮线'));
    return {
      visible: panel.isVisible() && !ui.populationPanel.container.visible,
      from: panel.fromId, to: panel.toId, out: panel.outboundCargo, back: panel.returnCargo,
      fits: !!confirm && !!line && line.getBounds().bottom <= confirm.top &&
        !!intro && intro.getBounds().left >= labels.find(c => c.text === '预设：调粮至王都').getBounds().right,
      button: confirm && [confirm.centerX, confirm.centerY],
    };
  });
  assert.deepEqual(quote, { visible: true, from: 'jiangnan_town', to: 'capital',
    out: [{ resource: 'grain', amount: 40 }], back: [], fits: true });
  assert.deepEqual(await inventory(), [300, 200, 0, 9999, 0, 0, true]);
  await page.mouse.click(...button);
  await frame();
  assert.deepEqual(await inventory(), [280, 185, 0, 9959, 1, 40, true]);
  await press('Escape');
  await tap('warehouse');
  await tap(2);
  assert.deepEqual(await grain(), ['40 / 0', '—', '—']);
  await tap('routes');
  assert.deepEqual(await page.evaluate(() => {
    const ui = qa.game.scene.getScene('UIScene');
    return [ui.productionPanel.isVisible(), ui.tradeRoutePanel.isVisible(), qa.store.getActiveSettlementId()];
  }), [false, true, 'mining_town']);
  await press('Escape');
  console.log('通过仓储对照、遮罩关闭防误触、调粮预览、手动建路与在途核对。');
}

async function verifyTreasuryRefresh(page, { press, click, frame }) {
  await page.evaluate(() => {
    const s = qa.store;
    const state = structuredClone(s.getState());
    Object.assign(state, { currentDay: 8, lastEventDay: 8, paused: true, tradeRoutes: [], grade: 3, gradeReached: 3 });
    state.resources.influence = 5;
    s.replaceState(state);
    s.startNewGameNpcs(20261212);
    s.switchSettlement('mining_town');
    window.fullReads = window.treasuryReads = 0;
    const get = s.getState, funds = s.getTreasuryResources;
    s.getState = function () { fullReads++; return get.call(this); };
    s.getTreasuryResources = function () { treasuryReads++; return funds.call(this); };
    window.restorePanelProbe = () => { s.getState = get; s.getTreasuryResources = funds; };
  });
  try {
    await frame();
    await click('history');
    const standing = () => page.evaluate(() => {
      const panel = qa.game.scene.getScene('UIScene').influencePanel;
      const box = panel.infoText.getBounds();
      const above = panel.container.list.find(c => c.text === '史官 · 名望').getBounds();
      const below = panel.container.list.find(c => c.text?.startsWith('宣扬德政')).getBounds();
      return [panel.isVisible(), panel.infoText.text, box.top >= above.bottom && box.bottom <= below.top, qa.store.getInfluence()];
    });
    assert.deepEqual(await standing(), [true, '名望：5 / 130　明日预计 +4\n国格 +4', true, 5]);
    await page.evaluate(() => qa.store.tickDay());
    await frame();
    assert.deepEqual(await standing(), [true, '名望：9 / 130　明日预计 +4\n国格 +4', true, 9]);
    await press('Escape');
    await page.evaluate(() => { window.treasuryReads = 0; });
    await click('relations');
    const counts = await page.evaluate(async () => {
      const panel = qa.game.scene.getScene('UIScene').diplomacyPanel;
      const initial = treasuryReads;
      for (let i = 0; i < 6; i++) qa.store.addResource('gold', 1);
      await Promise.resolve();
      return [panel.isVisible(), panel.cards.size, initial, treasuryReads - initial, fullReads];
    });
    assert.deepEqual(counts, [true, 4, 1, 1, 0]);
    await press('Escape');
    console.log('通过三城名望日结、通商费用刷新与全量快照读取次数检查。');
  } finally {
    await page.evaluate(() => window.restorePanelProbe());
  }
}

async function verifyFreight(page, { press, click, frame }) {
  await page.evaluate(() => {
    const store = qa.store;
    const state = structuredClone(store.getState());
    Object.assign(state, { grade: 3, gradeReached: 3, mode: 'sandbox', storyFlags: null, paused: true, tradeRoutes: [] });
    Object.assign(state.resources, { wood: 4000, gold: 3000, people: 150, grain: 1000, tin: 0 });
    store.replaceState(state);
    const mine = store.getSettlements().find(t => t.id === 'mining_town');
    mine.localStockpile.tin = 20;
    for (let i = 1; i <= 25; i++) {
      const ok = store.createTradeRoute({ name: '货运' + i, mode: 'caravan',
        fromId: i === 1 ? 'mining_town' : 'capital', toId: i % 2 ? 'jiangnan_town' : 'mining_town',
        outboundCargo: [i === 1 ? { resource: 'tin', amount: 20 } : { resource: 'grain', amount: 10 }], returnCargo: [] });
      if (!ok) throw Error('临时建路失败 ' + i);
    }
    mine.localStockpile.tin = 9997.5;
  });
  await frame();
  await click('routes');
  const labels = () => page.evaluate(() => qa.game.scene.getScene('UIScene').tradeRoutePanel.content.list
    .filter(c => c.text).map(c => c.text));
  const tap = async label => {
    const [x, y] = await page.evaluate(label => {
      const panel = qa.game.scene.getScene('UIScene').tradeRoutePanel;
      const button = panel.content.list.find(c => c.text === label && c.input?.enabled);
      if (!panel.isVisible() || !button) throw Error('无法点击商路控件 ' + label);
      const rect = button.getBounds();
      return [rect.centerX, rect.centerY];
    }, label);
    await page.mouse.click(x, y);
    await frame();
  };
  const redraw = await page.evaluate(() => {
    const ui = qa.game.scene.getScene('UIScene');
    const original = ui.add.text;
    let count = 0;
    ui.add.text = function (...args) { count++; return original.apply(this, args); };
    try {
      const start = performance.now();
      for (let i = 0; i < 60; i++) ui.tradeRoutePanel.layout();
      return { count, ms: Math.round(performance.now() - start) };
    } finally { ui.add.text = original; }
  });
  assert.equal(redraw.count, 0, '重复布局重建了商路文本');
  await tap('下一页');
  assert((await labels()).some(c => c.startsWith('2 / ')));
  await tap('上一页');
  await tap('暂停');
  await tap('暂停 1');
  assert((await labels()).includes('1 / 1 页 · 1 条'));
  await tap('删除');
  assert((await labels()).some(c => c.includes('改退王都  锡19')));
  await press('Escape');
  assert.equal(await page.evaluate(() => qa.store.getTradeRoutes().length), 25);
  await tap('删除');
  await page.evaluate(() => {
    qa.store.getSettlements().find(t => t.id === 'mining_town').localStockpile.tin = 9999;
    qa.game.scene.getScene('UIScene').tradeRoutePanel.layout();
  });
  await tap('更新明细');
  assert((await labels()).some(c => c.includes('改退王都  锡20')));
  await tap('确认删除');
  assert.deepEqual(await page.evaluate(() => {
    const { wood, gold, tin } = qa.store.getTreasuryResources();
    return [qa.store.getTradeRoutes().length, wood, gold, tin, qa.store.getUserPaused()];
  }), [24, 3510, 2632, 20, true]);
  await tap('全部 24');
  await press('Escape');
  assert.equal(await page.evaluate(() => qa.game.scene.getScene('UIScene').tradeRoutePanel.isVisible()), false);
  console.log('通过三城 25 路分页、暂停筛选、取消、失效预览和退款核对。重复布局 60 次', redraw);
}

const channel = process.env.BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : undefined);
const browser = await chromium.launch({ channel, headless: true, args: ['--mute-audio'] });
try {
  await verify(await browser.newPage({ viewport: { width: 1366, height: 768 }, serviceWorkers: 'block' }));
} finally {
  await browser.close();
}
