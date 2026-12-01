import './ui/styles.css';
import { hydrate, subscribe, getState } from './state/store';
import { el, clear } from './ui/dom';
import { runDisposers } from './ui/lifecycle';
import { renderRunsPage } from './ui/pages/runs';
import { renderGunsPage } from './ui/pages/guns';
import { renderWeatherPage } from './ui/pages/weather';
import { renderSimulationPage } from './ui/pages/simulation';
import { renderGroomingPage } from './ui/pages/grooming';
import { renderInspectionPage } from './ui/pages/inspection';

export type PageId = 'runs' | 'guns' | 'weather' | 'simulation' | 'grooming' | 'inspection';

const NAV: { id: PageId; label: string }[] = [
  { id: 'runs', label: '雪道' },
  { id: 'guns', label: '雪枪' },
  { id: 'weather', label: '天气' },
  { id: 'simulation', label: '造雪推演' },
  { id: 'grooming', label: '压雪排班' },
  { id: 'inspection', label: '雪厚检查' },
];

let currentPage: PageId = 'runs';
let renderedPage: PageId | null = null;

function renderShell(force = false): void {
  const app = document.querySelector<HTMLElement>('#app')!;
  const state = getState();

  // 页面未切换时只更新顶栏元信息，三维场景不重建
  if (!force && renderedPage === currentPage) {
    const meta = app.querySelector('.meta');
    if (meta) meta.textContent = `${state.runs.length} 条雪道 · ${state.guns.length} 台枪 · 天气 ${state.weather.hours.length}h`;
    return;
  }
  renderedPage = currentPage;
  runDisposers();
  clear(app);

  const nav = el('nav', { class: 'nav' });
  for (const item of NAV) {
    nav.appendChild(
      el('button', {
        class: item.id === currentPage ? 'active' : '',
        onclick: () => {
          currentPage = item.id;
          renderShell();
        },
      }, [item.label]),
    );
  }

  const topbar = el('header', { class: 'topbar' }, [
    el('div', { class: 'brand' }, ['❄ ', el('span', { class: 'snow' }, ['雪境']), ' 造雪覆盖推演']),
    nav,
    el('div', { class: 'meta' }, [
      `${state.runs.length} 条雪道 · ${state.guns.length} 台枪 · 天气 ${state.weather.hours.length}h`,
    ]),
  ]);

  const content = el('main', { class: 'page' });
  if (currentPage === 'runs') renderRunsPage(content);
  if (currentPage === 'guns') renderGunsPage(content);
  if (currentPage === 'weather') renderWeatherPage(content);
  if (currentPage === 'simulation') renderSimulationPage(content);
  if (currentPage === 'grooming') renderGroomingPage(content);
  if (currentPage === 'inspection') renderInspectionPage(content);

  app.append(topbar, content);
}

hydrate().then(() => {
  renderShell(true);
  // 数据变更仅刷新顶栏；页面内部通过各自的 subscribe 做局部更新
  subscribe(() => renderShell(false));
});
