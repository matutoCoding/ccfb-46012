import type { WeatherHour } from '../../engine/types';
import { snowEfficiency, wetBulbStull, CUTOFF_WET_BULB } from '../../engine/physics';
import { getState, update } from '../../state/store';
import { el, fmt, fmtTime, pct } from '../dom';

export function renderWeatherPage(mount: HTMLElement): void {
  const state = getState();
  mount.className = 'page wide';
  const panel = el('div', { class: 'panel stack' });
  mount.append(panel);

  const hours = state.weather.hours;
  const coldHours = hours.filter((h) => snowEfficiency(wetBulbStull(h.tempC, h.humidity)) > 0).length;
  const avgTemp = hours.reduce((s, h) => s + h.tempC, 0) / hours.length;

  panel.append(
    el('h2', {}, ['一周天气预报（168 小时）']),
    el('div', { class: 'stat-grid' }, [
      stat(hours.length, '预报小时数'),
      stat(`${fmt(avgTemp)} °C`, '平均气温'),
      stat(coldHours, '可造雪小时（湿球 < -2°C）'),
      stat(pct(coldHours / hours.length), '可造雪时间占比'),
    ]),
  );

  // 曲线（SVG）
  panel.append(el('h3', {}, ['气温 / 湿球温度曲线（红色区域 = 自动停枪）']));
  panel.appendChild(temperatureChart(hours));

  panel.append(el('h3', {}, ['风场（风速 m/s + 风向）']));
  panel.appendChild(windChart(hours));

  // 逐时表
  panel.append(el('h3', {}, ['逐时数据（点击行可编辑温度/湿度）']));
  const wrap = el('div', { style: 'max-height:340px;overflow:auto' });
  const table = el('table');
  table.append(el('thead', {}, [
    el('tr', {}, [
      el('th', {}, ['时间']), el('th', { class: 'num' }, ['气温°C']),
      el('th', { class: 'num' }, ['湿度']), el('th', { class: 'num' }, ['湿球°C']),
      el('th', { class: 'num' }, ['风速 m/s']), el('th', { class: 'num' }, ['风向°']),
      el('th', {}, ['造雪效率']),
    ]),
  ]));
  const tbody = el('tbody');
  hours.forEach((h, i) => {
    const wb = wetBulbStull(h.tempC, h.humidity);
    const eff = snowEfficiency(wb);
    const tr = el('tr', {}, [
      el('td', {}, [fmtTime(h.time)]),
      el('td', { class: 'num' }, [h.tempC.toFixed(1)]),
      el('td', { class: 'num' }, [pct(h.humidity, 0)]),
      el('td', { class: 'num' }, [wb.toFixed(1)]),
      el('td', { class: 'num' }, [h.windSpeed.toFixed(1)]),
      el('td', { class: 'num' }, [h.windDirDeg.toFixed(0)]),
      el('td', {}, [
        eff === 0
          ? el('span', { class: 'badge off-warm' }, ['停枪'])
          : el('span', { class: 'badge on' }, [pct(eff, 0)]),
      ]),
    ]);
    tr.style.cursor = 'pointer';
    tr.onclick = () => editHour(i, () => renderWeatherPage(mount));
    tbody.appendChild(tr);
  });
  table.appendChild(tbody);
  wrap.appendChild(table);
  panel.appendChild(wrap);
}

function editHour(index: number, after: () => void): void {
  const state = getState();
  const h = state.weather.hours[index];
  const tempInput = el('input', { type: 'number', value: String(h.tempC), step: '0.5' }) as HTMLInputElement;
  const humInput = el('input', { type: 'number', value: String(h.humidity), step: '0.05', min: '0.05', max: '1' }) as HTMLInputElement;
  const windInput = el('input', { type: 'number', value: String(h.windSpeed), step: '0.5', min: '0', max: '20' }) as HTMLInputElement;
  const dirInput = el('input', { type: 'number', value: String(h.windDirDeg), step: '5', min: '0', max: '360' }) as HTMLInputElement;

  const box = el('div', {
    style: 'position:fixed;inset:0;background:rgba(0,0,0,0.55);z-index:60;display:flex;align-items:center;justify-content:center;',
    onclick: (e: Event) => { if (e.target === box) box.remove(); },
  });
  const dialog = el('div', {
    style: 'background:#16223a;border:1px solid #2a3d60;border-radius:10px;padding:18px;width:320px;',
  }, [
    el('h2', {}, [`编辑 ${fmtTime(h.time)}`]),
    labelField('气温 °C', tempInput),
    labelField('相对湿度 0~1', humInput),
    labelField('风速 m/s', windInput),
    labelField('风向（度）', dirInput),
    el('div', { class: 'btn-row', style: 'margin-top:10px' }, [
      el('button', {
        class: 'btn',
        onclick: () => {
          update((d) => {
            const hour = d.weather.hours[index] as WeatherHour;
            hour.tempC = parseFloat(tempInput.value);
            hour.humidity = Math.min(1, Math.max(0.05, parseFloat(humInput.value)));
            hour.windSpeed = Math.max(0, parseFloat(windInput.value));
            hour.windDirDeg = ((parseFloat(dirInput.value) % 360) + 360) % 360;
          });
          box.remove();
          after();
        },
      }, ['保存']),
      el('button', { class: 'btn secondary', onclick: () => box.remove() }, ['取消']),
    ]),
  ]);
  box.appendChild(dialog);
  document.body.appendChild(box);
}

function labelField(label: string, input: HTMLElement): HTMLElement {
  return el('label', { class: 'field' }, [el('span', {}, [label]), input]);
}

function stat(value: number | string, key: string): HTMLElement {
  return el('div', { class: 'stat' }, [el('div', { class: 'v' }, [String(value)]), el('div', { class: 'k' }, [key])]);
}

const CHART_W = 1180;
const CHART_H = 180;
const PAD_L = 44;
const PAD_R = 12;

function temperatureChart(hours: WeatherHour[]): SVGElement {
  const svg = svgEl('svg', { viewBox: `0 0 ${CHART_W} ${CHART_H}`, width: '100%', height: CHART_H });
  const temps = hours.map((h) => h.tempC);
  const wbs = hours.map((h) => wetBulbStull(h.tempC, h.humidity));
  const minV = Math.min(-2, ...temps, ...wbs);
  const maxV = Math.max(...temps, ...wbs);
  const x = (i: number) => PAD_L + (i / (hours.length - 1)) * (CHART_W - PAD_L - PAD_R);
  const y = (v: number) => CHART_H - 24 - ((v - minV) / (maxV - minV)) * (CHART_H - 44);

  // 停枪阈值带（wb >= -2）
  const cutoffY = y(CUTOFF_WET_BULB);
  svg.appendChild(svgRect(PAD_L, 8, CHART_W - PAD_L - PAD_R, cutoffY - 8));
  svg.appendChild(svgLine(PAD_L, cutoffY, CHART_W - PAD_R, cutoffY, '#ff5252', 1, '4 3'));
  svg.appendChild(svgText(PAD_L + 4, cutoffY - 4, '#ff8a80', 11, '停枪阈值 -2°C（湿球）'));

  svg.appendChild(svgPolyline(temps.map((v, i) => `${x(i)},${y(v)}`).join(' '), '#ffb300', 2));
  svg.appendChild(svgPolyline(wbs.map((v, i) => `${x(i)},${y(v)}`).join(' '), '#4fc3f7', 2));
  svg.appendChild(svgText(CHART_W - 150, 18, '#ffb300', 11, '— 干球气温'));
  svg.appendChild(svgText(CHART_W - 70, 18, '#4fc3f7', 11, '— 湿球温度'));

  // 日分隔
  for (let d = 1; d < 7; d++) {
    svg.appendChild(svgLine(x(d * 24), 8, x(d * 24), CHART_H - 24, '#2a3d60', 1));
  }
  return svg;
}

function windChart(hours: WeatherHour[]): SVGElement {
  const svg = svgEl('svg', { viewBox: `0 0 ${CHART_W} ${CHART_H}`, width: '100%', height: CHART_H });
  const maxWind = Math.max(...hours.map((h) => h.windSpeed));
  const x = (i: number) => PAD_L + (i / (hours.length - 1)) * (CHART_W - PAD_L - PAD_R);
  const barW = (CHART_W - PAD_L - PAD_R) / hours.length - 0.5;
  hours.forEach((h, i) => {
    const hh = (h.windSpeed / Math.max(1, maxWind)) * (CHART_H - 48);
    svg.appendChild(svgEl('rect', {
      x: x(i), y: CHART_H - 24 - hh, width: Math.max(1, barW), height: hh,
      fill: '#2a7fb0', opacity: '0.85',
    }));
    // 每 12 小时画一个风向箭头
    if (i % 12 === 0) {
      const ax = x(i) + barW / 2;
      const ay = 18;
      const rad = (h.windDirDeg * Math.PI) / 180;
      // 来风方向，箭头指向风去的方向
      const ex = ax + Math.sin(rad) * 10;
      const ez = ay + Math.cos(rad) * 10;
      svg.appendChild(svgLine(ax, ay, ex, ez, '#93a5c4', 1.5));
      svg.appendChild(svgText(ax - 8, CHART_H - 8, '#93a5c4', 9, `${h.windDirDeg.toFixed(0)}°`));
    }
  });
  svg.appendChild(svgText(PAD_L, 16, '#93a5c4', 11, `最大风速 ${maxWind.toFixed(1)} m/s（箭头 = 风向，每 12h）`));
  return svg;
}

function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}
function svgRect(x: number, y: number, width: number, height: number): SVGRectElement {
  return svgEl('rect', { x, y, width, height, fill: 'rgba(255,82,82,0.12)' });
}
function svgLine(x1: number, y1: number, x2: number, y2: number, color: string, width: number, dash?: string): SVGLineElement {
  const line = svgEl('line', { x1, y1, x2, y2, stroke: color, 'stroke-width': width });
  if (dash) line.setAttribute('stroke-dasharray', dash);
  return line;
}
function svgPolyline(points: string, color: string, width: number): SVGPolylineElement {
  return svgEl('polyline', { points, fill: 'none', stroke: color, 'stroke-width': width });
}
function svgText(x: number, y: number, color: string, size: number, text: string): SVGTextElement {
  const t = svgEl('text', { x, y, fill: color, 'font-size': size });
  t.textContent = text;
  return t;
}
