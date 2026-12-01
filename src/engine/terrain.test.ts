import { describe, expect, it } from 'vitest';
import {
  analyticMountain,
  buildSampleTerrain,
  generateContours,
  terrainFromContours,
} from './terrain';
import { rasterizeRuns } from './grid';

describe('等高线 → 地形重建（雪道导入路径）', () => {
  it('marching squares 产出的等高线高程层级正确', () => {
    const bounds = { width: 500, depth: 400 };
    const levels = [1680, 1700, 1720, 1740, 1760];
    const contours = generateContours(bounds, 10, levels);
    const elevations = new Set(contours.map((c) => c.elevation));
    for (const lv of levels) expect(elevations.has(lv)).toBe(true);
    // 每根等高线至少 2 个点
    expect(contours.every((c) => c.points.length >= 2)).toBe(true);
  });

  it('IDW 重建地形与解析山体的高程偏差在可接受范围', () => {
    const bounds = { width: 500, depth: 400 };
    const levels = Array.from({ length: 16 }, (_, i) => 1660 + i * 10);
    const contours = generateContours(bounds, 10, levels);
    const rebuilt = terrainFromContours(bounds, 50, 40, contours, (x, z) => analyticMountain(x, z, bounds));

    let sumAbs = 0;
    let maxAbs = 0;
    let n = 0;
    for (let row = 0; row < rebuilt.rows; row++) {
      for (let col = 0; col < rebuilt.cols; col++) {
        const x = (col + 0.5) * rebuilt.cellSize;
        const z = (row + 0.5) * rebuilt.cellSize;
        const truth = analyticMountain(x, z, bounds);
        const diff = Math.abs(rebuilt.elevation[row * rebuilt.cols + col] - truth);
        sumAbs += diff;
        maxAbs = Math.max(maxAbs, diff);
        n++;
      }
    }
    const mae = sumAbs / n;
    // 等高线间距 10m，IDW 平均误差应远小于半个等高距（实测 ~1.7m）
    expect(mae).toBeLessThan(2.5);
    // 最大误差出现在冲沟等等高线稀疏处，IDW 会平滑掉局部极值，
    // 约束在约 2.5 个等高距内（实测 ~23m）
    expect(maxAbs).toBeLessThan(25);
  });

  it('雪道多边形栅格化后掩膜与雪道一一对应', () => {
    const { terrain, runs } = buildSampleTerrain();
    const counts = runs.map((_, i) => terrain.runMask.filter((m) => m === i).length);
    expect(counts.every((c) => c > 100)).toBe(true);
    // 重新栅格化结果稳定
    const again = rasterizeRuns(terrain, runs);
    expect(Array.from(again)).toEqual(Array.from(terrain.runMask));
  });
});
