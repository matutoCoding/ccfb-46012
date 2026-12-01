import type { ContourLine, RunLevel, SkiRun } from '../../engine/types';
import { analyticMountain, terrainFromContours } from '../../engine/terrain';
import { rasterizeRuns } from '../../engine/grid';
import { getState, update } from '../../state/store';
import { el, toast, downloadJSON } from '../dom';
import { registerDisposer, runDisposers } from '../lifecycle';
import { SceneManager } from '../three/SceneManager';

const LEVEL_LABEL: Record<RunLevel, string> = {
  beginner: '初级',
  intermediate: '中级',
  advanced: '高级',
};

export function renderRunsPage(mount: HTMLElement): void {
  const state = getState();
  mount.className = 'page';

  const panel = el('div', { class: 'panel' });
  const viewport = el('div', { class: 'viewport' });
  mount.append(panel, viewport);

  // —— 左侧面板 ——
  panel.append(
    el('h2', {}, ['雪道与地形']),
    el('p', { class: 'muted' }, [
      '地形由等高线经 IDW 插值重建（5m 栅格，100×80）。支持导入标准等高线 JSON 替换地形。',
    ]),
  );

  const contourInfo = el('div', { class: 'stat-grid' });
  const levels = new Set(state.contours.map((c) => c.elevation));
  contourInfo.append(
    stat(state.contours.length, '等高线根数'),
    stat(levels.size, '高程层级'),
    stat(state.terrain.cols * state.terrain.rows, '地形栅格数'),
    stat(state.runs.length, '雪道数量'),
  );
  panel.append(contourInfo);

  panel.append(el('h3', {}, ['雪道列表']));
  const tableWrap = el('div', { class: 'scroll-list' });
  const table = el('table');
  table.append(
    el('thead', {}, [
      el('tr', {}, [
        el('th', {}, ['名称']), el('th', {}, ['等级']),
        el('th', { class: 'num' }, ['目标雪厚 m']), el('th', { class: 'num' }, ['多边形顶点']),
      ]),
    ]),
  );
  const tbody = el('tbody');
  for (const run of state.runs) {
    tbody.append(
      el('tr', {}, [
        el('td', {}, [run.name]),
        el('td', {}, [el('span', { class: `badge ${run.level}` }, [LEVEL_LABEL[run.level]])]),
        el('td', { class: 'num' }, [run.targetDepth.toFixed(2)]),
        el('td', { class: 'num' }, [String(run.polygon.length)]),
      ]),
    );
  }
  table.append(tbody);
  tableWrap.appendChild(table);
  panel.appendChild(tableWrap);

  // 目标雪厚编辑
  panel.append(el('h3', {}, ['目标雪厚调整']));
  for (const run of state.runs) {
    const row = el('label', { class: 'field' }, [
      el('span', {}, [`${run.name}（${LEVEL_LABEL[run.level]}）`]),
    ]);
    const input = el('input', {
      type: 'number', step: '0.05', min: '0.2', max: '1.2',
      value: String(run.targetDepth),
      onchange: () => {
        const v = parseFloat(input.value);
        if (Number.isFinite(v) && v > 0) {
          update((d) => {
            const target = d.runs.find((r) => r.id === run.id);
            if (target) target.targetDepth = v;
          });
          toast(`${run.name} 目标雪厚改为 ${v.toFixed(2)}m`);
        }
      },
    }) as HTMLInputElement;
    row.appendChild(input);
    panel.appendChild(row);
  }

  // 导入 / 导出
  panel.append(el('h3', {}, ['等高线数据']));
  const fileInput = el('input', {
    type: 'file', accept: '.json,application/json',
    onchange: async () => {
      const file = (fileInput as HTMLInputElement).files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const data = JSON.parse(text) as { contours?: ContourLine[] };
        if (!Array.isArray(data.contours) || data.contours.length === 0) {
          throw new Error('JSON 需包含 contours 数组');
        }
        const bounds = { width: 500, depth: 400 };
        const terrain = terrainFromContours(
          bounds, state.terrain.cols, state.terrain.rows, data.contours,
          (x, z) => analyticMountain(x, z, bounds),
        );
        terrain.runMask = rasterizeRuns(terrain, state.runs);
        update((d) => {
          d.terrain = terrain;
          d.contours = data.contours!;
        });
        toast(`已导入 ${data.contours.length} 根等高线并重建地形`);
        runDisposers();
        renderRunsPage(mount);
      } catch (err) {
        toast(`导入失败：${(err as Error).message}`, true);
      }
    },
  }) as HTMLInputElement;

  panel.append(
    el('div', { class: 'btn-row' }, [
      el('button', {
        class: 'btn secondary',
        onclick: () => downloadJSON('contours.json', { contours: state.contours }),
      }, ['导出当前等高线']),
      fileInput,
    ]),
    el('p', { class: 'muted' }, [
      '导入格式：{ "contours": [{ "elevation": 1700, "points": [{"x":0,"z":0}, …] }, …] }',
    ]),
  );

  // —— 三维场景 ——
  const scene = new SceneManager(viewport);
  registerDisposer(() => scene.dispose());
  scene.buildTerrain(state.terrain, state.runs);
  scene.buildGroomingPaths([], state.terrain);

  const overlay = el('div', { class: 'overlay' }, [
    el('h4', {}, ['地形视图']),
    el('div', { class: 'muted' }, [
      `高程 ${Math.min(...state.terrain.elevation).toFixed(0)} ~ ${Math.max(...state.terrain.elevation).toFixed(0)} m`,
    ]),
    el('div', { class: 'legend', style: 'margin-top:6px' }, [
      legendDot('#4caf50', '初级道'),
      legendDot('#2196f3', '中级道'),
      legendDot('#ff5252', '高级道'),
    ]),
  ]);
  viewport.appendChild(overlay);
}

function stat(value: number | string, key: string): HTMLElement {
  return el('div', { class: 'stat' }, [el('div', { class: 'v' }, [String(value)]), el('div', { class: 'k' }, [key])]);
}

function legendDot(color: string, label: string): HTMLElement {
  return el('span', {}, [el('span', { class: 'dot', style: `background:${color}` }), label]);
}

export type { SkiRun };
