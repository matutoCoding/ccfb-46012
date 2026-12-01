/**
 * 规则栅格工具 + 雪枪落雪高斯核。
 *
 * 守恒关键设计：落雪核先把权重写进一张临时数组，
 * 再按核内权重总和归一化，所以无论射程、风向、
 * 边界截断怎么变，实际分发出去的体积恒等于入口体积。
 */
import type { TerrainGrid } from './types';

export function idx(grid: { cols: number }, col: number, row: number): number {
  return row * grid.cols + col;
}

export function inBounds(grid: { cols: number; rows: number }, col: number, row: number): boolean {
  return col >= 0 && row >= 0 && col < grid.cols && row < grid.rows;
}

export function worldToCell(
  grid: { cols: number; rows: number; cellSize: number },
  x: number,
  z: number,
): { col: number; row: number } {
  return {
    col: Math.floor(x / grid.cellSize),
    row: Math.floor(z / grid.cellSize),
  };
}

export function cellCenter(
  grid: { cellSize: number },
  col: number,
  row: number,
): { x: number; z: number } {
  return { x: (col + 0.5) * grid.cellSize, z: (row + 0.5) * grid.cellSize };
}

/** 点是否落在多边形内（射线法） */
export function pointInPolygon(x: number, z: number, poly: { x: number; z: number }[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const zi = poly[i].z;
    const xj = poly[j].x;
    const zj = poly[j].z;
    const intersect =
      zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/** 栅格化雪道多边形 → runMask */
export function rasterizeRuns(
  grid: TerrainGrid,
  runs: { id: string; polygon: { x: number; z: number }[] }[],
): Int16Array {
  const mask = new Int16Array(grid.cols * grid.rows).fill(-1);
  runs.forEach((run, runIndex) => {
    for (let row = 0; row < grid.rows; row++) {
      for (let col = 0; col < grid.cols; col++) {
        const c = cellCenter(grid, col, row);
        if (pointInPolygon(c.x, c.z, run.polygon)) {
          mask[idx(grid, col, row)] = runIndex;
        }
      }
    }
  });
  return mask;
}

export interface KernelTarget {
  index: number;
  col: number;
  row: number;
  /** 归一化后的权重（和为 1，仅统计落在网格内的部分） */
  weight: number;
}

export interface DepositionKernel {
  targets: KernelTarget[];
  /** 网格内权重占比（其余为飘出网格的边界损失） */
  inBoundsFraction: number;
}

/**
 * 构造单个雪枪在给定风场下的落雪核。
 *
 * 高斯中心 = 枪位 + 风漂移（漂移量与风速成正比，上限 0.6×射程）；
 * 各向同性高斯，σ = range/2.5，截断半径 = range。
 * 权重按网格内总和归一化 → 体积守恒。
 *
 * @param maskOnly 传入 runMask 后，只有雪道内的格参与沉积，
 *                 雪道外的权重计入边界损失（雪枪只对雪道造雪）。
 */
export function buildKernel(
  grid: { cols: number; rows: number; cellSize: number; runMask?: Int16Array },
  gunX: number,
  gunZ: number,
  range: number,
  driftX: number,
  driftZ: number,
  maskOnly = true,
): DepositionKernel {
  const centerX = gunX + driftX;
  const centerZ = gunZ + driftZ;
  const sigma = range / 2.5;
  const twoSigma2 = 2 * sigma * sigma;

  const minCol = Math.max(0, Math.floor((centerX - range) / grid.cellSize));
  const maxCol = Math.min(grid.cols - 1, Math.floor((centerX + range) / grid.cellSize));
  const minRow = Math.max(0, Math.floor((centerZ - range) / grid.cellSize));
  const maxRow = Math.min(grid.rows - 1, Math.floor((centerZ + range) / grid.cellSize));

  const raw: { index: number; col: number; row: number; w: number }[] = [];
  let sumIn = 0;
  let sumAll = 0;

  for (let row = minRow; row <= maxRow; row++) {
    for (let col = minCol; col <= maxCol; col++) {
      const c = cellCenter(grid, col, row);
      const dx = c.x - centerX;
      const dz = c.z - centerZ;
      const dist2 = dx * dx + dz * dz;
      if (dist2 > range * range) continue;
      const w = Math.exp(-dist2 / twoSigma2);
      sumAll += w;
      const maskOk = !maskOnly || !grid.runMask || grid.runMask[idx(grid, col, row)] >= 0;
      if (inBounds(grid, col, row) && maskOk) {
        raw.push({ index: idx(grid, col, row), col, row, w });
        sumIn += w;
      }
    }
  }

  // 无界域上的理论总权重（用于估算飘出网格的比例）
  const theoreticalTotal = (Math.PI * twoSigma2) / (grid.cellSize * grid.cellSize);
  const inBoundsFraction = Math.min(1, sumAll / theoreticalTotal);

  const targets: KernelTarget[] = raw.map((t) => ({
    index: t.index,
    col: t.col,
    row: t.row,
    weight: sumIn > 0 ? t.w / sumIn : 0,
  }));

  return { targets, inBoundsFraction };
}

/**
 * 按核分发体积（水当量 m³），返回网格内实际沉积量。
 * 调用方负责把 volume × (1 - inBoundsFraction) 记为边界损失。
 */
export function deposit(
  snowWE: Float64Array,
  kernel: DepositionKernel,
  volumeWE: number,
): number {
  let deposited = 0;
  for (const t of kernel.targets) {
    const v = volumeWE * t.weight;
    snowWE[t.index] += v;
    deposited += v;
  }
  return deposited;
}

/** 网格内雪水当量总量 */
export function totalSnowWE(snowWE: Float64Array): number {
  let s = 0;
  for (let i = 0; i < snowWE.length; i++) s += snowWE[i];
  return s;
}

/** 深度数组（m），按当前密度比逐格计算 */
export function snowDepths(
  grid: { cols: number; rows: number; cellSize: number },
  snowWE: Float64Array,
  densityRatio: Float32Array | number[],
): Float64Array {
  const area = grid.cellSize * grid.cellSize;
  const out = new Float64Array(grid.cols * grid.rows);
  for (let i = 0; i < out.length; i++) {
    out[i] = snowWE[i] / area / densityRatio[i];
  }
  return out;
}
