/**
 * 压雪车作业：影响带内的雪量守恒重分布。
 *
 * redistribute：把带内总 WE 按面积均摊回各格（推平雪包、填平雪沟）；
 * pull：刮出带内 surplusFraction 的雪，均匀补到指定雪道。
 * 两种模式都带逐路径账本，误差只来自浮点加法，应为 1e-12 量级。
 */
import type { GroomingLedger, GroomingPass, TerrainGrid } from './types';
import {
  cellCenter,
  idx,
  inBounds,
  pointInPolygon,
  totalSnowWE,
} from './grid';
import { GROOMED_SNOW_DENSITY_RATIO } from './physics';

/** 点到线段的最近距离 */
function distanceToSegment(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): number {
  const dx = bx - ax;
  const dz = bz - az;
  const len2 = dx * dx + dz * dz;
  if (len2 === 0) return Math.hypot(px - ax, pz - az);
  let t = ((px - ax) * dx + (pz - az) * dz) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
}

/** 距折线的最近距离 */
function distanceToPolyline(
  x: number,
  z: number,
  path: { x: number; z: number }[],
): number {
  let best = Infinity;
  for (let i = 0; i < path.length - 1; i++) {
    best = Math.min(
      best,
      distanceToSegment(x, z, path[i].x, path[i].z, path[i + 1].x, path[i + 1].z),
    );
  }
  return best;
}

/** 找出压雪影响带覆盖的格（雪道过滤在 applyGroomingPass 中做） */
export function affectedCells(terrain: TerrainGrid, pass: GroomingPass): number[] {
  const halfWidth = pass.width / 2;
  const cells: number[] = [];
  for (let row = 0; row < terrain.rows; row++) {
    for (let col = 0; col < terrain.cols; col++) {
      const i = idx(terrain, col, row);
      const c = cellCenter(terrain, col, row);
      if (distanceToPolyline(c.x, c.z, pass.path) <= halfWidth) {
        cells.push(i);
      }
    }
  }
  return cells;
}

export function applyGroomingPass(
  snowWE: Float64Array,
  densityRatio: Float32Array,
  terrain: TerrainGrid,
  pass: GroomingPass,
  /** 雪道序号 → 多边形，用于 runIds 过滤 */
  runPolygons?: { id: string; polygon: { x: number; z: number }[] }[],
): GroomingLedger {
  const before = totalSnowWE(snowWE);

  // 几何 + 雪道双重过滤
  const band = affectedCells(terrain, pass).filter((i) => {
    if (pass.runIds.length === 0 || !runPolygons) return true;
    const c = cellCenter(terrain, i % terrain.cols, Math.floor(i / terrain.cols));
    return pass.runIds.some((rid) => {
      const poly = runPolygons.find((r) => r.id === rid);
      return poly ? pointInPolygon(c.x, c.z, poly.polygon) : false;
    });
  });

  if (band.length === 0) {
    return { passId: pass.id, beforeMassWE: before, afterMassWE: before, movedWE: 0, error: 0 };
  }

  let bandMass = 0;
  for (const i of band) bandMass += snowWE[i];

  if (pass.mode === 'pull') {
    const surplus = bandMass * (pass.surplusFraction ?? 0.2);
    // 带内按比例减量（保证刮出量精确等于 surplus）
    if (bandMass > 0) {
      const keepRatio = 1 - surplus / bandMass;
      for (const i of band) {
        snowWE[i] *= keepRatio;
        densityRatio[i] = GROOMED_SNOW_DENSITY_RATIO;
      }
    }
    // 补到目标雪道的所有掩膜格（均分，面积相同即等体积）
    const targetCells = collectRunCells(terrain, pass.deficitRunIds ?? [], runPolygons);
    if (targetCells.length > 0) {
      const share = surplus / targetCells.length;
      for (const i of targetCells) {
        snowWE[i] += share;
        densityRatio[i] = GROOMED_SNOW_DENSITY_RATIO;
      }
    }
    // 无目标雪道时 surplus 留在系统内的要求：回退为带内均摊，避免凭空消失
    if (targetCells.length === 0 && bandMass > 0) {
      const share = surplus / band.length;
      for (const i of band) snowWE[i] += share;
    }
    const after = totalSnowWE(snowWE);
    return {
      passId: pass.id,
      beforeMassWE: before,
      afterMassWE: after,
      movedWE: surplus,
      error: after - before,
    };
  }

  // redistribute：带内均摊
  const share = bandMass / band.length;
  for (const i of band) {
    snowWE[i] = share;
    densityRatio[i] = GROOMED_SNOW_DENSITY_RATIO;
  }

  const after = totalSnowWE(snowWE);
  return {
    passId: pass.id,
    beforeMassWE: before,
    afterMassWE: after,
    movedWE: bandMass,
    error: after - before,
  };
}

function collectRunCells(
  terrain: TerrainGrid,
  runIds: string[],
  runPolygons?: { id: string; polygon: { x: number; z: number }[] }[],
): number[] {
  if (!runPolygons || runIds.length === 0) return [];
  const polys = runPolygons.filter((r) => runIds.includes(r.id));
  const out: number[] = [];
  for (let row = 0; row < terrain.rows; row++) {
    for (let col = 0; col < terrain.cols; col++) {
      if (!inBounds(terrain, col, row)) continue;
      const c = cellCenter(terrain, col, row);
      if (polys.some((p) => pointInPolygon(c.x, c.z, p.polygon))) {
        out.push(idx(terrain, col, row));
      }
    }
  }
  return out;
}
