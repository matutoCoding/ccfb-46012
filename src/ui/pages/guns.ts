import type { GunType, SnowGun } from '../../engine/types';
import { getState, update } from '../../state/store';
import { el, toast } from '../dom';
import { registerDisposer, runDisposers } from '../lifecycle';
import { SceneManager } from '../three/SceneManager';

let scene: SceneManager | null = null;

export function renderGunsPage(mount: HTMLElement): void {
  const state = getState();
  mount.className = 'page';
  const panel = el('div', { class: 'panel' });
  const viewport = el('div', { class: 'viewport' });
  mount.append(panel, viewport);

  panel.append(
    el('h2', {}, ['雪枪管理']),
    el('p', { class: 'muted' }, ['在右侧地形上点击可把新枪放到吸附点；风扇枪水量大、射程远，杆枪适合窄雪道补点。']),
  );

  const totalFlow = state.guns.reduce((s, g) => s + g.waterFlow, 0);
  const totalPower = state.guns.reduce((s, g) => s + g.powerKW, 0);
  panel.append(
    el('div', { class: 'stat-grid' }, [
      stat(state.guns.length, '雪枪总数'),
      stat(state.guns.filter((g) => g.type === 'fan').length, '风扇枪'),
      stat(`${totalFlow} m³/h`, '总额定水量'),
      stat(`${totalPower} kW`, '总额定功率'),
    ]),
  );

  // 新增表单
  panel.append(el('h3', {}, ['录入新枪（先点地形选位）']));
  const nameInput = el('input', { placeholder: '枪名，如 F5 西坡' }) as HTMLInputElement;
  const xInput = el('input', { type: 'number', placeholder: 'x (m)' }) as HTMLInputElement;
  const zInput = el('input', { type: 'number', placeholder: 'z (m)' }) as HTMLInputElement;
  const typeSelect = el('select', {}, [
    el('option', { value: 'fan' }, ['风扇枪']),
    el('option', { value: 'pole' }, ['杆枪']),
  ]) as HTMLSelectElement;
  const flowInput = el('input', { type: 'number', value: '24', min: '1', max: '60' }) as HTMLInputElement;
  const rangeInput = el('input', { type: 'number', value: '50', min: '10', max: '100' }) as HTMLInputElement;
  const powerInput = el('input', { type: 'number', value: '18', min: '1', max: '40' }) as HTMLInputElement;

  panel.append(
    field('名称', nameInput),
    el('div', { class: 'two-col' }, [field('x 坐标 m', xInput), field('z 坐标 m', zInput)]),
    field('型号', typeSelect),
    el('div', { class: 'two-col' }, [
      field('额定水量 m³/h', flowInput),
      field('射程 m', rangeInput),
    ]),
    field('额定功率 kW', powerInput),
    el('button', {
      class: 'btn',
      onclick: () => {
        const x = parseFloat(xInput.value);
        const z = parseFloat(zInput.value);
        if (!Number.isFinite(x) || !Number.isFinite(z)) {
          toast('请先在地形上点击选位或手填坐标', true);
          return;
        }
        const gun: SnowGun = {
          id: `gun-${Date.now()}`,
          name: nameInput.value.trim() || `${typeSelect.value === 'fan' ? '风扇枪' : '杆枪'} ${state.guns.length + 1}`,
          type: typeSelect.value as GunType,
          x, z,
          waterFlow: clamp(parseFloat(flowInput.value), 1, 60),
          range: clamp(parseFloat(rangeInput.value), 10, 100),
          powerKW: clamp(parseFloat(powerInput.value), 1, 40),
          disabled: false,
        };
        update((d) => d.guns.push(gun));
        toast(`已添加 ${gun.name}`);
        refreshScene();
      },
    }, ['添加雪枪']),
  );

  // 现有枪列表
  panel.append(el('h3', {}, [`现有雪枪（${state.guns.length}）`]));
  const list = el('div', { class: 'scroll-list' });
  for (const gun of state.guns) {
    const row = el('div', {
      class: 'stat',
      style: 'margin-bottom:6px; cursor:pointer;',
      onclick: () => {
        xInput.value = String(gun.x);
        zInput.value = String(gun.z);
        nameInput.value = gun.name;
        typeSelect.value = gun.type;
        flowInput.value = String(gun.waterFlow);
        rangeInput.value = String(gun.range);
        powerInput.value = String(gun.powerKW);
      },
    });
    row.append(
      el('div', { style: 'display:flex;justify-content:space-between;align-items:center' }, [
        el('strong', {}, [gun.name, ' ', el('span', { class: `badge ${gun.type}` }, [gun.type === 'fan' ? '风扇' : '杆'])]),
        el('div', { class: 'btn-row' }, [
          el('button', {
            class: 'btn secondary',
            onclick: (e: Event) => {
              e.stopPropagation();
              update((d) => {
                const g = d.guns.find((x) => x.id === gun.id);
                if (g) g.disabled = !g.disabled;
              });
              toast(gun.disabled ? `已启用 ${gun.name}` : `已停用 ${gun.name}`);
              runDisposers();
              renderGunsPage(mount);
            },
          }, [gun.disabled ? '启用' : '停用']),
          el('button', {
            class: 'btn danger',
            onclick: (e: Event) => {
              e.stopPropagation();
              update((d) => {
                d.guns = d.guns.filter((x) => x.id !== gun.id);
              });
              toast(`已删除 ${gun.name}`);
              runDisposers();
              renderGunsPage(mount);
            },
          }, ['删除']),
        ]),
      ]),
      el('div', { class: 'muted', style: 'margin-top:4px' }, [
        `位置 (${gun.x.toFixed(0)}, ${gun.z.toFixed(0)}) · 水量 ${gun.waterFlow} m³/h · 射程 ${gun.range} m · ${gun.powerKW} kW`,
        gun.disabled ? ' · 已停用' : '',
      ]),
    );
    list.appendChild(row);
  }
  panel.appendChild(list);

  // 场景
  scene = new SceneManager(viewport);
  registerDisposer(() => {
    scene?.dispose();
    scene = null;
  });
  scene.buildTerrain(state.terrain, state.runs);
  refreshScene();
  scene.onClick((x, z) => {
    const snapped = scene!.snapToTerrain(state.terrain, x, z);
    xInput.value = snapped.x.toFixed(0);
    zInput.value = snapped.z.toFixed(0);
    toast(`已选位 (${snapped.x.toFixed(0)}, ${snapped.z.toFixed(0)})，高程 ${snapped.y.toFixed(0)}m`);
  });

  viewport.appendChild(el('div', { class: 'overlay' }, [
    el('h4', {}, ['布枪模式']),
    el('div', { class: 'muted' }, ['点击地形选取坐标；圆环表示额定射程覆盖范围']),
  ]));
}

function refreshScene(): void {
  const state = getState();
  scene?.buildGuns(state.terrain, state.guns);
}

function field(label: string, input: HTMLElement): HTMLElement {
  return el('label', { class: 'field' }, [el('span', {}, [label]), input]);
}

function stat(value: number | string, key: string): HTMLElement {
  return el('div', { class: 'stat' }, [el('div', { class: 'v' }, [String(value)]), el('div', { class: 'k' }, [key])]);
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Number.isFinite(v) ? v : min));
}
