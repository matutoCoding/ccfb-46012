import type { GroomingPass } from '../../engine/types';
import { applyGroomingPass, affectedCells } from '../../engine/grooming';
import { totalSnowWE } from '../../engine/grid';
import { getState, update } from '../../state/store';
import { el, fmt, toast } from '../dom';
import { registerDisposer, runDisposers } from '../lifecycle';
import { SceneManager } from '../three/SceneManager';

let scene: SceneManager | null = null;

export function renderGroomingPage(mount: HTMLElement): void {
  const state = getState();
  mount.className = 'page';
  const panel = el('div', { class: 'panel' });
  const viewport = el('div', { class: 'viewport' });
  mount.append(panel, viewport);

  panel.append(
    el('h2', {}, ['压雪车排班']),
    el('p', { class: 'muted' }, ['在地形上逐点点击绘制路径，设置作业宽度与模式；压雪只在格间搬运雪，总量保持不变。']),
    el('div', { class: 'stat-grid' }, [
      stat(state.groomingPasses.length, '排班路径数'),
      stat(
        state.groomingPasses.reduce((s, p) => s + affectedCells(state.terrain, p).length, 0),
        '覆盖栅格总数',
      ),
    ]),
  );

  // 路径列表
  panel.append(el('h3', {}, ['现有排班']));
  const list = el('div', { class: 'scroll-list' });
  for (const pass of state.groomingPasses) {
    const row = el('div', { class: 'stat', style: 'margin-bottom:6px' });
    row.append(
      el('div', { style: 'display:flex;justify-content:space-between;align-items:center' }, [
        el('strong', {}, [pass.name]),
        el('div', { class: 'btn-row' }, [
          el('button', {
            class: 'btn secondary',
            onclick: () => {
              update((d) => {
                d.groomingPasses = d.groomingPasses.filter((p) => p.id !== pass.id);
              });
              toast(`已删除 ${pass.name}`);
              runDisposers();
              renderGroomingPage(mount);
            },
          }, ['删除']),
        ]),
      ]),
      el('div', { class: 'muted', style: 'margin-top:4px' }, [
        `${pass.mode === 'redistribute' ? '带内推平' : '刮雪补雪'} · 宽度 ${pass.width}m · ${pass.path.length} 个路径点 · 影响 ${affectedCells(state.terrain, pass).length} 格`,
      ]),
    );
    list.appendChild(row);
  }
  panel.appendChild(list);

  // 新路径编辑器
  panel.append(el('h3', {}, ['绘制新路径']));
  const nameInput = el('input', { placeholder: '路径名，如 中级道补推' }) as HTMLInputElement;
  const widthInput = el('input', { type: 'number', value: '14', min: '4', max: '60' }) as HTMLInputElement;
  const modeSelect = el('select', {}, [
    el('option', { value: 'redistribute' }, ['带内推平（redistribute）']),
    el('option', { value: 'pull' }, ['刮雪补雪（pull）']),
  ]) as HTMLSelectElement;
  const runSelect = el('select', {}, [
    el('option', { value: '' }, ['全场（不限雪道）']),
    ...state.runs.map((r) => el('option', { value: r.id }, [r.name])),
  ]) as HTMLSelectElement;

  const draftPoints: { x: number; z: number }[] = [];
  const pointList = el('div', { class: 'path-editor scroll-list', style: 'max-height:110px' }, [
    el('p', { class: 'muted' }, ['尚未选点，请在右侧地形点击']),
  ]);

  panel.append(
    el('label', { class: 'field' }, [el('span', {}, ['路径名称']), nameInput]),
    el('div', { class: 'two-col' }, [
      el('label', { class: 'field' }, [el('span', {}, ['作业宽度 m']), widthInput]),
      el('label', { class: 'field' }, [el('span', {}, ['作业模式']), modeSelect]),
    ]),
    el('label', { class: 'field' }, [el('span', {}, ['限定雪道']), runSelect]),
    pointList,
    el('div', { class: 'btn-row' }, [
      el('button', {
        class: 'btn secondary',
        onclick: () => {
          draftPoints.pop();
          refreshPointList();
          previewDraft();
        },
      }, ['撤销一点']),
      el('button', {
        class: 'btn secondary',
        onclick: () => {
          draftPoints.length = 0;
          refreshPointList();
          previewDraft();
        },
      }, ['清空']),
      el('button', {
        class: 'btn',
        onclick: () => {
          if (draftPoints.length < 2) {
            toast('路径至少需要 2 个点', true);
            return;
          }
          const runIds = runSelect.value ? [runSelect.value] : [];
          const pass: GroomingPass = {
            id: `groom-${Date.now()}`,
            name: nameInput.value.trim() || `压雪路径 ${state.groomingPasses.length + 1}`,
            runIds,
            path: draftPoints.map((p) => ({ ...p })),
            width: clamp(parseFloat(widthInput.value), 4, 60),
            mode: modeSelect.value as GroomingPass['mode'],
            surplusFraction: 0.2,
            deficitRunIds: runIds,
          };
          update((d) => d.groomingPasses.push(pass));
          draftPoints.length = 0;
          toast(`已保存路径 ${pass.name}`);
          runDisposers();
          renderGroomingPage(mount);
        },
      }, ['保存路径']),
    ]),
  );

  // 试算：拿当前雪层（若有推演结果）跑一遍压雪，显示守恒账本
  panel.append(el('h3', {}, ['守恒试算']));
  const ledgerBox = el('div');
  panel.append(ledgerBox, el('button', {
    class: 'btn secondary',
    style: 'margin-top:6px',
    onclick: () => {
      const plan = state.currentPlan;
      if (!plan) {
        toast('请先在「造雪推演」页运行并保存一个方案', true);
        return;
      }
      const snow = Float64Array.from(plan.result.finalSnowWE);
      const density = Float32Array.from(plan.result.finalDensityRatio as number[]);
      const before = totalSnowWE(snow);
      const runPolygons = state.runs.map((r) => ({ id: r.id, polygon: r.polygon }));
      const rows: string[] = [];
      for (const pass of state.groomingPasses) {
        const ledger = applyGroomingPass(snow, density, state.terrain, pass, runPolygons);
        rows.push(`${pass.name}：搬运 ${fmt(ledger.movedWE)} m³，误差 ${fmt(ledger.error, 9)} m³`);
      }
      const after = totalSnowWE(snow);
      ledgerBox.replaceChildren(
        el('div', { class: `stat ${Math.abs(after - before) < 1e-9 ? 'good' : 'bad'}` }, [
          el('div', { class: 'v' }, [fmt(Math.abs(after - before), 9)]),
          el('div', { class: 'k' }, ['压雪前后总雪量差 m³（应≈0）']),
        ]),
        ...rows.map((r) => el('p', { class: 'muted', style: 'margin:4px 0' }, [r])),
      );
    },
  }, ['对最新方案试算压雪']));

  // 场景
  scene = new SceneManager(viewport);
  registerDisposer(() => {
    scene?.dispose();
    scene = null;
  });
  scene.buildTerrain(state.terrain, state.runs);
  scene.buildGroomingPaths(state.groomingPasses, state.terrain);
  scene.onClick((x, z) => {
    const snapped = scene!.snapToTerrain(state.terrain, x, z);
    draftPoints.push({ x: snapped.x, z: snapped.z });
    refreshPointList();
    previewDraft();
  });
  viewport.appendChild(el('div', { class: 'overlay' }, [
    el('h4', {}, ['路径绘制模式']),
    el('div', { class: 'muted' }, ['点击地形添加路径点；黄线为已保存排班，蓝线为当前草稿']),
  ]));

  function refreshPointList(): void {
    if (draftPoints.length === 0) {
      pointList.replaceChildren(el('p', { class: 'muted' }, ['尚未选点，请在右侧地形点击']));
      return;
    }
    pointList.replaceChildren(...draftPoints.map((p, i) =>
      el('div', { class: 'point-row muted' }, [`#${i + 1} (${p.x.toFixed(0)}, ${p.z.toFixed(0)})`]),
    ));
  }

  function previewDraft(): void {
    if (!scene) return;
    // 已保存路径黄、草稿蓝
    scene.buildGroomingPaths(state.groomingPasses, state.terrain, 0xffd54f);
    if (draftPoints.length >= 2) {
      const draft: GroomingPass = {
        id: 'draft', name: '草稿', runIds: [],
        path: draftPoints, width: clamp(parseFloat(widthInput.value) || 14, 4, 60),
        mode: 'redistribute',
      };
      scene.appendGroomingPath(draft, state.terrain, 0x4fc3f7);
    }
  }
}

function stat(value: number | string, key: string): HTMLElement {
  return el('div', { class: 'stat' }, [el('div', { class: 'v' }, [String(value)]), el('div', { class: 'k' }, [key])]);
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Number.isFinite(v) ? v : min));
}
