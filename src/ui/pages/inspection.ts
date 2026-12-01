import type { NightPlan, SeasonSummary } from '../../db/indexeddb';
import { storage } from '../../db/indexeddb';
import { inspectDepth, suggestGuns, type InspectionResult } from '../../engine/inspection';
import { snowDepths } from '../../engine/grid';
import { nightWindow } from '../../engine/resort';
import { runSimulation } from '../../engine/simulator';
import { getState } from '../../state/store';
import { el, fmt, fmtTime, pct, toast } from '../dom';
import { registerDisposer } from '../lifecycle';
import { SceneManager } from '../three/SceneManager';

let scene: SceneManager | null = null;

export function renderInspectionPage(mount: HTMLElement): void {
  const state = getState();
  mount.className = 'page';
  const panel = el('div', { class: 'panel' });
  const viewport = el('div', { class: 'viewport' });
  mount.append(panel, viewport);

  panel.append(el('h2', {}, ['雪厚检查与补枪建议']), el('p', { class: 'muted' }, [
    '基于最新保存方案的终态雪层，逐格比对目标雪厚；红色立柱为缺口位置，并按射程覆盖推荐补枪。',
  ]));

  const resultBox = el('div', { class: 'stack' });
  const planBox = el('div');
  panel.append(resultBox, el('h3', {}, ['已存方案（IndexedDB）']), planBox);

  // 整季对比
  panel.append(el('h3', {}, ['开板前整季对比']));
  const seasonBox = el('div');
  panel.append(seasonBox, el('div', { class: 'btn-row', style: 'margin:8px 0' }, [
    el('button', {
      class: 'btn secondary',
      onclick: () => buildSevenNightSeason(seasonBox),
    }, ['按当前配置推演整周七夜并汇总']),
  ]));

  void refreshPlanList();
  void inspectLatest();

  scene = new SceneManager(viewport);
  registerDisposer(() => {
    scene?.dispose();
    scene = null;
  });
  scene.buildTerrain(state.terrain, state.runs);
  viewport.appendChild(el('div', { class: 'overlay' }, [
    el('h4', {}, ['雪厚检查视图']),
    el('div', { class: 'muted' }, ['蓝→绿→黄→红 表示雪厚由薄到厚；红柱 = 不达标缺口']),
  ]));

  async function inspectLatest(): Promise<void> {
    const plans = await storage.listPlans();
    resultBox.replaceChildren(el('p', { class: 'muted' }, ['加载中…']));
    if (plans.length === 0) {
      resultBox.replaceChildren(el('p', { class: 'muted' }, [
        '还没有保存的方案。请先到「造雪推演」页运行并保存今夜方案。',
      ]));
      return;
    }
    const plan = plans.sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    renderInspection(resultBox, plan);
  }

  function renderInspection(box: HTMLElement, plan: NightPlan): void {
    const snow = Float64Array.from(plan.result.finalSnowWE);
    const density = Float32Array.from(plan.result.finalDensityRatio as number[]);
    const inspection = inspectDepth(state.terrain, plan.runs, snow, density);
    const suggestions = suggestGuns(inspection.issues, plan.guns);
    const depths = snowDepths(state.terrain, snow, density);

    scene?.buildTerrain(state.terrain, plan.runs);
    scene?.updateSnowLayer(state.terrain, depths, plan.runs);
    scene?.showIssues(state.terrain, inspection.issues);

    box.replaceChildren(
      el('p', { class: 'muted' }, [`检查基准：${plan.name}（${fmtTime(plan.result.startTime)} 起夜）`]),
      el('div', { class: 'stat-grid' }, inspection.runStats.map((s) =>
        el('div', { class: `stat ${s.compliance >= 0.95 ? 'good' : s.compliance >= 0.7 ? 'warn' : 'bad'}` }, [
          el('div', { class: 'v' }, [pct(s.compliance, 0)]),
          el('div', { class: 'k' }, [
            `${s.runName} 达标率（均深 ${fmt(s.avgDepth * 100, 0)}cm / 最薄 ${fmt(s.minDepth * 100, 0)}cm）`,
          ]),
        ]),
      )),
    );

    const table = el('table');
    table.append(el('thead', {}, [el('tr', {}, [
      el('th', {}, ['雪道']), el('th', { class: 'num' }, ['总格子']),
      el('th', { class: 'num' }, ['缺口格']), el('th', { class: 'num' }, ['达标率']),
    ])]));
    const tbody = el('tbody');
    for (const s of inspection.runStats) {
      tbody.append(el('tr', {}, [
        el('td', {}, [s.runName]),
        el('td', { class: 'num' }, [String(s.totalCells)]),
        el('td', { class: 'num' }, [String(s.deficientCells)]),
        el('td', { class: 'num' }, [pct(s.compliance)]),
      ]));
    }
    table.appendChild(tbody);
    box.appendChild(el('div', { class: 'scroll-list', style: 'max-height:180px;margin-top:8px' }, [table]));

    // 补枪建议
    box.appendChild(el('h3', {}, [`补枪建议（${suggestions.length} 个缺口簇）`]));
    if (suggestions.length === 0) {
      box.appendChild(el('p', { class: 'muted' }, ['全部达标，无需补枪。']));
    } else {
      const gunName = new Map(plan.guns.map((g) => [g.id, g.name]));
      const list = el('div', { class: 'scroll-list', style: 'max-height:220px' });
      for (const s of suggestions.slice(0, 30)) {
        list.appendChild(el('div', { class: 'stat', style: 'margin-bottom:6px' }, [
          el('div', {}, [
            el('strong', {}, [`缺口 @ (${s.x.toFixed(0)}, ${s.z.toFixed(0)})`]),
            el('div', { class: 'muted', style: 'margin-top:3px' }, [s.reason]),
            el('div', { class: 'muted' }, [
              '候选枪：', s.candidateGunIds.map((id) => gunName.get(id) ?? id).join('、'),
            ]),
          ]),
        ]));
      }
      box.appendChild(list);
    }
  }

  async function refreshPlanList(): Promise<void> {
    const plans = (await storage.listPlans()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    if (plans.length === 0) {
      planBox.replaceChildren(el('p', { class: 'muted' }, ['暂无存档']));
      return;
    }
    const table = el('table');
    table.append(el('thead', {}, [el('tr', {}, [
      el('th', {}, ['方案']), el('th', {}, ['夜次']),
      el('th', { class: 'num' }, ['耗水 m³']), el('th', { class: 'num' }, ['电耗 kWh']),
      el('th', { class: 'num' }, ['守恒误差']), el('th', {}, ['操作']),
    ])]));
    const tbody = el('tbody');
    for (const plan of plans) {
      tbody.append(el('tr', {}, [
        el('td', {}, [plan.name]),
        el('td', {}, [`第 ${plan.nightIndex + 1} 夜`]),
        el('td', { class: 'num' }, [fmt(plan.result.audit.totalWater)]),
        el('td', { class: 'num' }, [fmt(plan.result.totalEnergyKWh)]),
        el('td', { class: 'num' }, [
          el('span', { class: plan.result.audit.passed ? 'audit-pass' : 'audit-fail' }, [
            pct(plan.result.audit.relativeError, 3),
          ]),
        ]),
        el('td', {}, [
          el('button', {
            class: 'btn secondary',
            onclick: () => renderInspection(resultBox, plan),
          }, ['检查']),
          ' ',
          el('button', {
            class: 'btn danger',
            onclick: async () => {
              await storage.deletePlan(plan.id);
              toast('方案已删除');
              void refreshPlanList();
            },
          }, ['删除']),
        ]),
      ]));
    }
    table.appendChild(tbody);
    planBox.replaceChildren(el('div', { class: 'scroll-list', style: 'max-height:200px' }, [table]));
  }
}

/** 按当前雪场配置连续推演七夜，生成整季对比汇总并入库 */
async function buildSevenNightSeason(box: HTMLElement): Promise<void> {
  const state = getState();
  box.replaceChildren(el('p', { class: 'muted' }, ['推演中…']));
  const nights: SeasonSummary['nights'] = [];
  const planIds: string[] = [];
  let totalWater = 0;
  let totalEnergy = 0;
  let totalEdgeLoss = 0;
  let errSum = 0;

  let carrySnow: Float64Array | undefined;
  let carryDensity: Float32Array | undefined;

  for (let night = 0; night < 7; night++) {
    const hours = nightWindow(state.weather, night);
    const result = runSimulation({
      planName: `整季第${night + 1}夜`,
      startTime: hours[0].time,
      weather: hours,
      guns: state.guns,
      runs: state.runs,
      terrain: state.terrain,
      groomingPasses: state.groomingPasses,
      initialSnowWE: carrySnow,
      initialDensityRatio: carryDensity,
    });
    carrySnow = Float64Array.from(result.finalSnowWE);
    carryDensity = Float32Array.from(result.finalDensityRatio as number[]);

    const inspection: InspectionResult = inspectDepth(
      state.terrain, state.runs, carrySnow, carryDensity,
    );
    const compliance = inspection.runStats.reduce((s, r) => s + r.compliance, 0) / inspection.runStats.length;

    const plan: NightPlan = {
      id: `season-plan-${night}-${Date.now()}`,
      name: `整季·第${night + 1}夜`,
      nightIndex: night,
      createdAt: new Date().toISOString(),
      guns: state.guns,
      runs: state.runs,
      groomingPasses: state.groomingPasses,
      weather: state.weather,
      selectedHours: hours.map((_, i) => i),
      result,
    };
    await storage.savePlan(plan);
    planIds.push(plan.id);

    totalWater += result.audit.totalWater;
    totalEnergy += result.totalEnergyKWh;
    totalEdgeLoss += result.audit.edgeLoss;
    errSum += result.audit.relativeError;
    nights.push({
      planId: plan.id,
      name: plan.name,
      date: fmtTime(result.startTime),
      water: result.audit.totalWater,
      energyKWh: result.totalEnergyKWh,
      compliance,
      relativeError: result.audit.relativeError,
    });
  }

  const summary: SeasonSummary = {
    id: `season-${Date.now()}`,
    name: `整季七夜汇总 ${fmtTime(nights[0].date)}`,
    createdAt: new Date().toISOString(),
    planIds,
    totalWater,
    totalEnergyKWh: totalEnergy,
    totalEdgeLoss,
    avgRelativeError: errSum / 7,
    nights,
  };
  await storage.saveSeason(summary);

  box.replaceChildren(
    el('div', { class: 'stat-grid' }, [
      stat(fmt(totalWater), '整周耗水 m³'),
      stat(fmt(totalEnergy), '整周电耗 kWh'),
      stat(fmt(totalEdgeLoss), '界外损失 m³'),
      stat(pct(errSum / 7, 3), '平均守恒误差'),
    ]),
    buildSeasonTable(summary),
  );
  toast(`整季汇总已生成并保存（${planIds.length} 夜方案入库）`);
}

function buildSeasonTable(summary: SeasonSummary): HTMLElement {
  const table = el('table');
  table.append(el('thead', {}, [el('tr', {}, [
    el('th', {}, ['夜次']), el('th', { class: 'num' }, ['耗水 m³']),
    el('th', { class: 'num' }, ['电耗 kWh']), el('th', { class: 'num' }, ['达标率']),
    el('th', { class: 'num' }, ['守恒误差']),
  ])]));
  const tbody = el('tbody');
  for (const n of summary.nights) {
    tbody.append(el('tr', {}, [
      el('td', {}, [n.date]),
      el('td', { class: 'num' }, [fmt(n.water)]),
      el('td', { class: 'num' }, [fmt(n.energyKWh)]),
      el('td', { class: 'num' }, [pct(n.compliance)]),
      el('td', { class: 'num' }, [pct(n.relativeError, 3)]),
    ]));
  }
  table.appendChild(tbody);
  return el('div', { class: 'scroll-list', style: 'max-height:240px;margin-top:8px' }, [table]);
}

function stat(value: number | string, key: string): HTMLElement {
  return el('div', { class: 'stat' }, [el('div', { class: 'v' }, [String(value)]), el('div', { class: 'k' }, [key])]);
}
