/**
 * 地形：解析山体 → 等高线（marching squares）→ IDW 插值重建栅格。
 * UI 的"导入等高线"走同一套重建逻辑，保证演示数据与真实导入同路径。
 */
import type { ContourLine, SkiRun, TerrainGrid } from './types';
import { idx, rasterizeRuns } from './grid';

/** 确定性随机数（测试数据可复现） */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface WorldBounds {
  width: number;
  depth: number;
}

/**
 * 解析山体高程（m）。整体北高南低，
 * 高级道区域更陡，初级道区域更缓，叠加多频噪声。
 */
export function analyticMountain(x: number, z: number, bounds: WorldBounds): number {
  const t = z / bounds.depth; // 0=山顶 1=山脚
  const base = 1820 - 130 * t;
  // 高级道（东侧 x>320）附加坡度
  const steep = x > 320 ? -30 * t * ((x - 320) / (bounds.width - 320)) : 0;
  const ridge = 12 * Math.sin(x / 90) * Math.cos(z / 110);
  const noise =
    4 * Math.sin(x / 37 + z / 53) +
    2.5 * Math.sin(x / 17 + 1.7) * Math.cos(z / 23);
  const gully = -6 * Math.exp(-Math.pow((x - 250) / 60, 2)) * Math.sin(Math.PI * t);
  return base + steep + ridge + noise + gully;
}

/** Marching squares 提取等高线 */
export function generateContours(
  bounds: WorldBounds,
  step: number,
  levels: number[],
): ContourLine[] {
  const nx = Math.round(bounds.width / step);
  const nz = Math.round(bounds.depth / step);
  const values = new Float64Array((nx + 1) * (nz + 1));
  for (let k = 0; k <= nz; k++) {
    for (let i = 0; i <= nx; i++) {
      values[k * (nx + 1) + i] = analyticMountain(i * step, k * step, bounds);
    }
  }
  const at = (i: number, k: number): number => values[k * (nx + 1) + i];
  const interp = (a: number, b: number, level: number): number => (level - a) / (b - a);

  const result: ContourLine[] = [];
  for (const level of levels) {
    const segments: { x1: number; z1: number; x2: number; z2: number }[] = [];
    for (let k = 0; k < nz; k++) {
      for (let i = 0; i < nx; i++) {
        const tl = at(i, k);
        const tr = at(i + 1, k);
        const br = at(i + 1, k + 1);
        const bl = at(i, k + 1);
        const code =
          (tl > level ? 1 : 0) |
          (tr > level ? 2 : 0) |
          (br > level ? 4 : 0) |
          (bl > level ? 8 : 0);
        if (code === 0 || code === 15) continue;
        const x0 = i * step;
        const z0 = k * step;
        // 四条边的交点
        const top = { x: x0 + interp(tl, tr, level) * step, z: z0 };
        const right = { x: x0 + step, z: z0 + interp(tr, br, level) * step };
        const bottom = { x: x0 + interp(bl, br, level) * step, z: z0 + step };
        const left = { x: x0, z: z0 + interp(tl, bl, level) * step };
        const edge = { T: top, R: right, B: bottom, L: left };
        // 每个 case 是 0~2 条线段（5/10 为鞍部，两条）
        const edgePairs: Record<number, [keyof typeof edge, keyof typeof edge][]> = {
          1: [['L', 'T']],
          2: [['T', 'R']],
          3: [['L', 'R']],
          4: [['B', 'R']],
          5: [['L', 'B'], ['T', 'R']],
          6: [['T', 'B']],
          7: [['L', 'B']],
          8: [['B', 'L']],
          9: [['T', 'L'], ['R', 'B']],
          10: [['T', 'R'], ['L', 'B']],
          11: [['B', 'R']],
          12: [['L', 'R']],
          13: [['T', 'R']],
          14: [['L', 'T']],
        };
        for (const [ea, eb] of edgePairs[code]) {
          const a = edge[ea];
          const b = edge[eb];
          segments.push({ x1: a.x, z1: a.z, x2: b.x, z2: b.z });
        }
      }
    }
    // 把线段拼成折线（容差内首尾相接）
    const lines = stitchSegments(segments, step * 0.6);
    for (const points of lines) {
      if (points.length >= 2) {
        result.push({ elevation: level, points });
      }
    }
  }
  return result;
}

function stitchSegments(
  segments: { x1: number; z1: number; x2: number; z2: number }[],
  tol: number,
): { x: number; z: number }[][] {
  const remaining = segments.map((s) => ({ ...s, used: false }));
  const lines: { x: number; z: number }[][] = [];
  for (let start = 0; start < remaining.length; start++) {
    if (remaining[start].used) continue;
    const first = remaining[start];
    first.used = true;
    const pts = [{ x: first.x1, z: first.z1 }, { x: first.x2, z: first.z2 }];
    let extended = true;
    while (extended) {
      extended = false;
      const tail = pts[pts.length - 1];
      for (const s of remaining) {
        if (s.used) continue;
        if (dist(tail, { x: s.x1, z: s.z1 }) < tol) {
          pts.push({ x: s.x2, z: s.z2 }); s.used = true; extended = true; break;
        }
        if (dist(tail, { x: s.x2, z: s.z2 }) < tol) {
          pts.push({ x: s.x1, z: s.z1 }); s.used = true; extended = true; break;
        }
      }
    }
    lines.push(pts);
  }
  return lines;
}

function dist(a: { x: number; z: number }, b: { x: number; z: number }): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

/**
 * 由等高线 IDW 插值重建地形栅格。
 * 每个格点取最近 k 个等高线顶点做反距离加权；
 * 附近无样本时回退到解析趋势（真实导入时可替换为基准坡面）。
 */
export function terrainFromContours(
  bounds: WorldBounds,
  cols: number,
  rows: number,
  contours: ContourLine[],
  fallback?: (x: number, z: number) => number,
): TerrainGrid {
  const cellSize = Math.min(bounds.width / cols, bounds.depth / rows);
  const samples = contours.flatMap((c) => c.points.map((p) => ({ ...p, e: c.elevation })));
  const elevation = new Float64Array(cols * rows);
  const k = 10;
  const power = 2;
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const x = (col + 0.5) * cellSize;
      const z = (row + 0.5) * cellSize;
      const nearest = samples
        .map((s) => ({ s, d: Math.hypot(s.x - x, s.z - z) }))
        .sort((a, b) => a.d - b.d)
        .slice(0, k)
        .filter((n) => n.d < cellSize * 12);
      const i = idx({ cols }, col, row);
      if (nearest.length === 0) {
        elevation[i] = fallback ? fallback(x, z) : 0;
        continue;
      }
      if (nearest[0].d < 1e-9) {
        elevation[i] = nearest[0].s.e;
        continue;
      }
      let wSum = 0;
      let vSum = 0;
      for (const n of nearest) {
        const w = 1 / Math.pow(n.d, power);
        wSum += w;
        vSum += w * n.s.e;
      }
      elevation[i] = vSum / wSum;
    }
  }
  return { cols, rows, cellSize, elevation, runMask: new Int16Array(cols * rows).fill(-1) };
}

/** 中心线 + 带宽 → 带状多边形（双侧法线偏移） */
export function corridorPolygon(
  centerline: { x: number; z: number }[],
  width: number,
): { x: number; z: number }[] {
  const half = width / 2;
  const left: { x: number; z: number }[] = [];
  const right: { x: number; z: number }[] = [];
  for (let i = 0; i < centerline.length; i++) {
    const p = centerline[i];
    const prev = centerline[Math.max(0, i - 1)];
    const next = centerline[Math.min(centerline.length - 1, i + 1)];
    let dx = next.x - prev.x;
    let dz = next.z - prev.z;
    const len = Math.hypot(dx, dz) || 1;
    dx /= len;
    dz /= len;
    // 法线（左转 90°）
    const nx = -dz;
    const nz = dx;
    left.push({ x: p.x + nx * half, z: p.z + nz * half });
    right.push({ x: p.x - nx * half, z: p.z - nz * half });
  }
  return [...left, ...right.reverse()];
}

/** 测试雪场的三条雪道 */
export function sampleRuns(): SkiRun[] {
  return [
    {
      id: 'run-beginner',
      name: '晨曦初级道',
      level: 'beginner',
      targetDepth: 0.35,
      polygon: corridorPolygon(
        [
          { x: 90, z: 30 }, { x: 120, z: 120 }, { x: 105, z: 220 },
          { x: 135, z: 310 }, { x: 140, z: 385 },
        ],
        46,
      ),
    },
    {
      id: 'run-intermediate',
      name: '松林中级道',
      level: 'intermediate',
      targetDepth: 0.45,
      polygon: corridorPolygon(
        [
          { x: 250, z: 20 }, { x: 262, z: 110 }, { x: 238, z: 210 },
          { x: 252, z: 300 }, { x: 236, z: 390 },
        ],
        36,
      ),
    },
    {
      id: 'run-advanced',
      name: '黑鹰高级道',
      level: 'advanced',
      targetDepth: 0.55,
      polygon: corridorPolygon(
        [
          { x: 402, z: 25 }, { x: 388, z: 130 }, { x: 395, z: 240 },
          { x: 372, z: 385 },
        ],
        28,
      ),
    },
  ];
}

/** 测试雪场地形（8000 格 / 5m 格网，由等高线重建后写入雪道掩膜） */
export function buildSampleTerrain(): { terrain: TerrainGrid; runs: SkiRun[]; contours: ContourLine[] } {
  const bounds: WorldBounds = { width: 500, depth: 400 };
  const cols = 100;
  const rows = 80;
  const contours = generateContours(bounds, 10, [1660, 1670, 1680, 1690, 1700, 1710, 1720, 1730, 1740, 1750, 1760, 1770, 1780, 1790, 1800, 1810]);
  const terrain = terrainFromContours(
    bounds,
    cols,
    rows,
    contours,
    (x, z) => analyticMountain(x, z, bounds),
  );
  const runs = sampleRuns();
  terrain.runMask = rasterizeRuns(terrain, runs);
  return { terrain, runs, contours };
}
