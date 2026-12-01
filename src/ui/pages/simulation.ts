import type { GunHourRecord, SimulationResult } from '../../engine/types';
import { nightWindow } from '../../engine/resort';
import {
  createInitialState,
  simulateHour,
  type SimulationState,
} from '../../engine/simulator';
import { applyGroomingPass } from '../../engine/grooming';
import { snowDepths, totalSnowWE } from '../../engine/grid';
import { waterToTons, wetBulbStull } from '../../engine/physics';
import { getState, update } from '../../state/store';
import { storage, type NightPlan } from '../../db/indexeddb';
import { el, fmt, fmtTime, pct, toast } from '../dom';
import { registerDisposer } from '../lifecycle';
import { SceneManager } from '../three/SceneManager';

interface ReplayData {
  state: SimulationState;
  result: SimulationResult;
  depths: Float64Array;
  /** 每小时末的雪栅格快照，供时间轴回放 */
  hourlySnow: Float64Array[];
  /** 每小时末的累计存雪 WE */
  hourlySnowTotal: number[];
}

let replay: ReplayData | null = null;
let scene: SceneManager | null = null;

export function renderSimulationPage(mount: HTMLElement): void {
  const appState = getState();
  mount.className = 'page';
  const panel = el('div', { class: 'panel' });
  const viewport = el('div', { class: 'viewport' });
  mount.append(panel, viewport);

  panel.append(el('h2', {}, ['夜间造雪推演']), el('p', { class: 'muted' }, [
    '选一夜（18:00 起 12 小时），按湿球温度自动决定每台枪开关；拖动时间轴逐小时回放落雪堆积。',
  ]));

  // 选夜
  const nightSelect = el('select', {}, Array.from({ length: 7 }, (_, i) =>
    el('option', { value: String(i), selected: i === appState.selectedNight }, [`第 ${i + 1} 夜`]),
  )) as HTMLSelectElement;
  panel.append(el('label', { class: 'field' }, [el('span', {}, ['推演夜次']), nightSelect]));

  const runBtn = el('button', { class: 'btn', style: 'width:100%;margin-bottom:10px' }, ['▶ 开始整夜推演']) as HTMLButtonElement;
  panel.append(runBtn);

  // 时间轴
  const slider = el('input', {
    type: 'range', min: '0', max: '11', value: '0', step: '1', disabled: true,
  }) as HTMLInputElement;
  const hourLabel = el('div', { class: 'muted', style: 'margin-bottom:8px' }, ['未推演']);
  panel.append(el('div', { class: 'timeline' }, [slider]), hourLabel);

  // 指标
  const statsBox = el('div', { class: 'stat-grid' });
  panel.append(statsBox);
  renderStats(statsBox, null);

  // 守恒审计
  const auditBox = el('div', { style: 'margin-top:10px' });
  panel.append(el('h3', {}, ['雪量守恒审计（红线 < 2%）']), auditBox);

  // 水耗柱状
  panel.append(el('h3', {}, ['逐小时耗水 m³（红柱 = 全暖停枪）']));
  const chartBox = el('div');
  panel.append(chartBox);

  // 雪枪状态表
  panel.append(el('h3', {}, ['雪枪逐时状态']));
  const gunTableBox = el('div', { class: 'scroll-list', style: 'max-height:220px' });
  panel.append(gunTableBox);

  // 存档
  panel.append(el('h3', {}, ['方案存档（IndexedDB）']));
  const planName = el('input', { placeholder: '方案名，如 11-25 夜常规方案' }) as HTMLInputElement;
  panel.append(el('label', { class: 'field' }, [el('span', {}, ['方案名称']), planName]));
  panel.append(el('div', { class: 'btn-row' }, [
    el('button', {
      class: 'btn secondary',
      onclick: async () => {
        if (!replay) { toast('请先运行推演', true); return; }
        const plan: NightPlan = {
          id: `plan-${Date.now()}`,
          name: planName.value.trim() || `${fmtTime(nightWindow(appState.weather, appState.selectedNight)[0].time)} 夜方案`,
          nightIndex: appState.selectedNight,
          createdAt: new Date().toISOString(),
          guns: appState.guns,
          runs: appState.runs,
          groomingPasses: appState.groomingPasses,
          weather: appState.weather,
          selectedHours: Array.from({ length: replay.result.hours }, (_, i) => i),
          result: replay.result,
        };
        await storage.savePlan(plan);
        update((d) => { d.currentPlan = plan; });
        toast(`方案已存入 IndexedDB（${plan.name}）`);
      },
    }, ['保存今夜方案']),
    el('button', {
      class: 'btn secondary',
      onclick: async () => {
        const plans = await storage.listPlans();
        toast(`本地已存 ${plans.length} 个方案，可到「雪厚检查」页查看整季对比`);
      },
    }, ['查看已存数量']),
  ]));

  // 场景
  scene = new SceneManager(viewport);
  registerDisposer(() => {
    scene?.dispose();
    scene = null;
  });
  scene.buildTerrain(appState.terrain, appState.runs);
  scene.buildGuns(appState.terrain, appState.guns);
  scene.buildGroomingPaths(appState.groomingPasses, appState.terrain);
  viewport.appendChild(el('div', { class: 'overlay' }, [
    el('h4', {}, ['造雪推演视图']),
    el('div', { class: 'muted' }, ['热力色 = 雪厚相对目标的比例；光束：绿=造雪中，红=暖停，灰=停用']),
  ]));

  runBtn.onclick = () => {
    const nightIndex = parseInt(nightSelect.value, 10);
    update((d) => { d.selectedNight = nightIndex; });
    const hours = nightWindow(appState.weather, nightIndex);
    const state = createInitialState(appState.terrain);
    const hourlySnow: Float64Array[] = [];
    const hourlySnowTotal: number[] = [];
    hours.forEach((w, h) => {
      simulateHour(state, appState.terrain, w, appState.guns, h);
      hourlySnow.push(Float64Array.from(state.snowWE));
      hourlySnowTotal.push(totalSnowWE(state.snowWE));
    });
    // 收工压雪
    const runPolygons = appState.runs.map((r) => ({ id: r.id, polygon: r.polygon }));
    for (const pass of appState.groomingPasses) {
      applyGroomingPass(state.snowWE, state.densityRatio, appState.terrain, pass, runPolygons);
    }

    // 组装与 runSimulation 同构的结果（复用审计结构）
    const totalWater = state.hourSummaries.reduce((s, x) => s + x.waterUsed, 0);
    const totalEnergy = state.hourSummaries.reduce((s, x) => s + x.energyKWh, 0);
    const edgeLoss = state.hourSummaries.reduce((s, x) => s + x.edgeLoss, 0);
    const snowOnGrid = totalSnowWE(state.snowWE);
    const bookGap = totalWater - (snowOnGrid + edgeLoss);
    const relativeError = totalWater > 0 ? Math.abs(bookGap) / totalWater : 0;
    const result: SimulationResult = {
      id: `sim-${Date.now()}`,
      planName: `第${nightIndex + 1}夜`,
      startTime: hours[0].time,
      hours: hours.length,
      terrain: { cols: appState.terrain.cols, rows: appState.terrain.rows, cellSize: appState.terrain.cellSize },
      finalSnowWE: Array.from(state.snowWE),
      finalDensityRatio: Array.from(state.densityRatio),
      gunRecords: state.gunRecords,
      hourSummaries: state.hourSummaries,
      groomingLedgers: state.groomingLedgers,
      audit: {
        totalWater, snowOnGrid, edgeLoss,
        groomingError: state.groomingLedgers.reduce((s, l) => s + Math.abs(l.error), 0),
        relativeError, passed: relativeError < 0.02,
      },
      totalEnergyKWh: totalEnergy,
      gunIds: appState.guns.map((g) => g.id),
      runIds: appState.runs.map((r) => r.id),
      createdAt: new Date().toISOString(),
    };
    const depths = snowDepths(appState.terrain, state.snowWE, state.densityRatio);
    replay = { state, result, depths, hourlySnow, hourlySnowTotal };

    slider.disabled = false;
    slider.value = '0';
    renderWaterChart(chartBox, replay);
    updatePlayback(0);
    toast(`推演完成：耗水 ${fmt(totalWater)} m³，守恒误差 ${pct(relativeError, 3)}`);
  };

  slider.oninput = () => updatePlayback(parseInt(slider.value, 10));

  function updatePlayback(hourIndex: number): void {
    if (!replay || !scene) return;
    const data = replay;
    const hours = nightWindow(appState.weather, appState.selectedNight);
    const w = hours[hourIndex];
    hourLabel.textContent = `${fmtTime(w.time)}  气温 ${w.tempC.toFixed(1)}°C  湿球 ${wetBulbStull(w.tempC, w.humidity).toFixed(1)}°C`;

    // 回放：直接读取该小时末的雪栅格快照
    const partialDepths = snowDepths(appState.terrain, data.hourlySnow[hourIndex], data.state.densityRatio);
    scene.updateSnowLayer(appState.terrain, partialDepths, appState.runs);

    // 枪状态
    const hourRecords = data.result.gunRecords.filter((r) => r.hourIndex === hourIndex);
    scene.resetGunStatuses();
    for (const r of hourRecords) scene.setGunStatus(r.gunId, r.status);

    // 累计指标（截至当前小时）
    const cum = data.result.hourSummaries.slice(0, hourIndex + 1);
    const cumWater = cum.reduce((s, x) => s + x.waterUsed, 0);
    const cumEnergy = cum.reduce((s, x) => s + x.energyKWh, 0);
    const cumLoss = cum.reduce((s, x) => s + x.edgeLoss, 0);
    const active = cum[cum.length - 1]?.activeGuns ?? 0;
    renderStats(statsBox, {
      cumWater, cumEnergy, cumLoss, active,
      totalSnow: data.hourlySnowTotal[hourIndex],
    });
    renderAudit(auditBox, data.result, hourIndex, data.hourlySnowTotal[hourIndex]);
    renderGunTable(gunTableBox, hourRecords, appState.guns);
  }

  renderWaterChart(chartBox, replay);
}

function renderStats(box: HTMLElement, v: { cumWater: number; cumEnergy: number; cumLoss: number; active: number; totalSnow: number } | null): void {
  box.replaceChildren(
    stat(v ? fmt(v.cumWater) : '—', '累计耗水 m³'),
    stat(v ? fmt(waterToTons(v.cumWater)) : '—', '折合吨'),
    stat(v ? fmt(v.cumEnergy) : '—', '累计电耗 kWh'),
    stat(v ? String(v.active) : '—', '当前开枪数'),
    stat(v ? fmt(v.cumLoss) : '—', '飘出/界外损失 m³'),
    stat(v ? fmt(v.totalSnow) : '—', '网格内存雪 WE m³'),
  );
}

function renderAudit(box: HTMLElement, result: SimulationResult, hourIndex: number, partialSnowOnGrid: number): void {
  const a = result.audit;
  // 回放阶段用真实雪栅格快照对账：耗水 = 网格存雪 + 界外损失
  const partial = result.hourSummaries.slice(0, hourIndex + 1);
  const water = partial.reduce((s, x) => s + x.waterUsed, 0);
  const loss = partial.reduce((s, x) => s + x.edgeLoss, 0);
  const err = water > 0 ? Math.abs(water - (partialSnowOnGrid + loss)) / water : 0;
  box.replaceChildren(
    el('div', { class: `stat ${err < 0.02 ? 'good' : 'bad'}` }, [
      el('div', { class: 'v' }, [pct(err, 3)]),
      el('div', { class: 'k' }, ['当前小时段守恒误差（实测对账）']),
    ]),
    el('p', { class: 'muted', style: 'margin-top:8px' }, [
      `当前口径：耗水 ${fmt(water)} m³ = 存雪 ${fmt(partialSnowOnGrid)} + 界外 ${fmt(loss)}；`,
      el('br'),
      `整夜口径：耗水 ${fmt(a.totalWater)} m³ = 存雪 ${fmt(a.snowOnGrid)} + 界外 ${fmt(a.edgeLoss)}，整夜相对误差 `,
      el('span', { class: a.passed ? 'audit-pass' : 'audit-fail' }, [pct(a.relativeError, 3)]),
      `（压雪账本误差 ${fmt(a.groomingError, 9)} m³）`,
    ]),
  );
}

function renderGunTable(box: HTMLElement, records: GunHourRecord[], guns: { id: string; name: string; waterFlow: number }[]): void {
  const table = el('table');
  table.append(el('thead', {}, [el('tr', {}, [
    el('th', {}, ['雪枪']), el('th', {}, ['状态']),
    el('th', { class: 'num' }, ['效率']), el('th', { class: 'num' }, ['湿球°C']),
    el('th', { class: 'num' }, ['耗水 m³']), el('th', { class: 'num' }, ['电耗 kWh']),
  ])]));
  const tbody = el('tbody');
  for (const r of records) {
    const gun = guns.find((g) => g.id === r.gunId);
    tbody.append(el('tr', {}, [
      el('td', {}, [gun?.name ?? r.gunId]),
      el('td', {}, [el('span', { class: `badge ${r.status}` }, [
        r.status === 'on' ? '造雪中' : r.status === 'off-warm' ? '暖停' : '停用',
      ])]),
      el('td', { class: 'num' }, [pct(r.efficiency, 0)]),
      el('td', { class: 'num' }, [r.wetBulbC.toFixed(1)]),
      el('td', { class: 'num' }, [fmt(r.waterUsed, 2)]),
      el('td', { class: 'num' }, [fmt(r.energyKWh, 2)]),
    ]));
  }
  table.appendChild(tbody);
  box.replaceChildren(table);
}

function renderWaterChart(box: HTMLElement, data: ReplayData | null): void {
  if (!data) {
    box.replaceChildren(el('p', { class: 'muted' }, ['运行推演后展示逐小时耗水']));
    return;
  }
  const chart = el('div', { class: 'hour-chart' });
  for (const h of data.result.hourSummaries) {
    const warm = h.activeGuns === 0;
    const max = Math.max(...data.result.hourSummaries.map((x) => x.waterUsed), 1);
    const bar = el('div', {
      class: `bar${warm ? ' warm' : ''}`,
      style: `height:${Math.max(4, (h.waterUsed / max) * 100)}%`,
      title: `${fmtTime(h.time)}：${fmt(h.waterUsed)} m³，${h.activeGuns} 枪`,
    });
    chart.appendChild(bar);
  }
  box.replaceChildren(chart);
}

function stat(value: number | string, key: string): HTMLElement {
  return el('div', { class: 'stat' }, [el('div', { class: 'v' }, [String(value)]), el('div', { class: 'k' }, [key])]);
}
