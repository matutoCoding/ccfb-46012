/**
 * 雪厚检查 + 补枪建议。
 */
import type {
  DepthIssue,
  GunSuggestion,
  SkiRun,
  SnowGun,
  TerrainGrid,
} from './types';
import { cellCenter, idx, pointInPolygon, snowDepths } from './grid';
import { depthToWE } from './physics';

export interface InspectionResult {
  issues: DepthIssue[];
  suggestions: GunSuggestion[];
  /** 每条雪道的达标率统计 */
  runStats: {
    runId: string;
    runName: string;
    level: SkiRun['level'];
    totalCells: number;
    deficientCells: number;
    compliance: number;
    avgDepth: number;
    minDepth: number;
  }[];
}

/**
 * 检查雪道内所有格的雪厚，输出不达标清单。
 * @param thresholdRatio 低于目标雪厚的比例即判不达标（默认 0.9，留 10% 余量）
 */
export function inspectDepth(
  terrain: TerrainGrid,
  runs: SkiRun[],
  snowWE: Float64Array,
  densityRatio: Float32Array | number[],
  thresholdRatio = 0.9,
): InspectionResult {
  const depths = snowDepths(terrain, snowWE, densityRatio);
  const area = terrain.cellSize * terrain.cellSize;
  const issues: DepthIssue[] = [];
  const runStats: InspectionResult['runStats'] = [];

  for (const run of runs) {
    let total = 0;
    let deficient = 0;
    let depthSum = 0;
    let minDepth = Infinity;

    for (let row = 0; row < terrain.rows; row++) {
      for (let col = 0; col < terrain.cols; col++) {
        const c = cellCenter(terrain, col, row);
        if (!pointInPolygon(c.x, c.z, run.polygon)) continue;
        const i = idx(terrain, col, row);
        const depth = depths[i];
        total++;
        depthSum += depth;
        minDepth = Math.min(minDepth, depth);
        if (depth < run.targetDepth * thresholdRatio) {
          deficient++;
          issues.push({
            runId: run.id,
            runName: run.name,
            level: run.level,
            cell: { col, row },
            x: c.x,
            z: c.z,
            depth,
            targetDepth: run.targetDepth,
            deficitWE: depthToWE(run.targetDepth * thresholdRatio - depth, area, densityRatio[i]),
          });
        }
      }
    }

    runStats.push({
      runId: run.id,
      runName: run.name,
      level: run.level,
      totalCells: total,
      deficientCells: deficient,
      compliance: total > 0 ? 1 - deficient / total : 1,
      avgDepth: total > 0 ? depthSum / total : 0,
      minDepth: total > 0 ? minDepth : 0,
    });
  }

  return { issues, suggestions: [], runStats };
}

/**
 * 基于不达标格生成补枪建议：
 * 把相邻的缺口格聚类，按"射程覆盖 + 距离"给每簇推荐现有雪枪，
 * 估算补雪时长（取候选枪的额定流量）。
 */
export function suggestGuns(
  issues: DepthIssue[],
  guns: SnowGun[],
  clusterCellRadius = 3,
): GunSuggestion[] {
  const clusters = clusterIssues(issues, clusterCellRadius);
  const suggestions: GunSuggestion[] = [];

  for (const cluster of clusters) {
    const cx = cluster.reduce((s, p) => s + p.x, 0) / cluster.length;
    const cz = cluster.reduce((s, p) => s + p.z, 0) / cluster.length;
    const neededWE = cluster.reduce((s, p) => s + p.deficitWE, 0);

    const ranked = guns
      .filter((g) => !g.disabled)
      .map((g) => {
        const d = Math.hypot(g.x - cx, g.z - cz);
        const inRange = d <= g.range;
        // 射程内优先；否则按距离惩罚排序
        return { gun: g, distance: d, inRange, score: (inRange ? 0 : 1e6) + d };
      })
      .sort((a, b) => a.score - b.score)
      .slice(0, 3);

    if (ranked.length === 0) continue;
    const best = ranked[0].gun;
    suggestions.push({
      issueCell: cluster[0].cell,
      x: cx,
      z: cz,
      candidateGunIds: ranked.map((r) => r.gun.id),
      neededWE,
      estimatedHours: neededWE / best.waterFlow,
      reason:
        `缺口簇 ${cluster.length} 格，需补水当量 ${neededWE.toFixed(1)} m³；` +
        `首选 ${best.name}（${ranked[0].inRange ? '射程内' : `距离 ${ranked[0].distance.toFixed(0)}m`}），` +
        `按额定 ${best.waterFlow} m³/h 约需 ${(neededWE / best.waterFlow).toFixed(1)} 小时`,
    });
  }

  return suggestions;
}

/** 简单网格聚类：同雪道内、格距 ≤ radius 的缺口归为一簇 */
function clusterIssues(issues: DepthIssue[], radius: number): DepthIssue[][] {
  const clusters: DepthIssue[][] = [];
  const assigned = new Set<number>();
  for (let i = 0; i < issues.length; i++) {
    if (assigned.has(i)) continue;
    const seed = issues[i];
    const cluster: DepthIssue[] = [seed];
    assigned.add(i);
    const queue = [seed];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (let j = 0; j < issues.length; j++) {
        if (assigned.has(j) || issues[j].runId !== cur.runId) continue;
        const dc = Math.max(
          Math.abs(issues[j].cell.col - cur.cell.col),
          Math.abs(issues[j].cell.row - cur.cell.row),
        );
        if (dc <= radius) {
          assigned.add(j);
          cluster.push(issues[j]);
          queue.push(issues[j]);
        }
      }
    }
    clusters.push(cluster);
  }
  return clusters;
}
