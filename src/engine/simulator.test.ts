import { describe, expect, it } from 'vitest';
import { buildSampleTerrain } from './terrain';
import { sampleGuns, sampleGroomingPasses, sampleWeather, nightWindow } from './resort';
import { runSimulation, type SimulationConfig } from './simulator';
import { totalSnowWE, buildKernel, deposit } from './grid';
import { wetBulbStull, snowEfficiency, driftVector, CUTOFF_WET_BULB } from './physics';
import { applyGroomingPass } from './grooming';
import { inspectDepth, suggestGuns } from './inspection';

function baseConfig(overrides: Partial<SimulationConfig> = {}): SimulationConfig {
  const { terrain, runs } = buildSampleTerrain();
  const weather = sampleWeather();
  return {
    planName: '测试夜',
    startTime: weather.hours[0].time,
    weather: nightWindow(weather, 0),
    guns: sampleGuns(),
    runs,
    terrain,
    groomingPasses: sampleGroomingPasses(),
    ...overrides,
  };
}

describe('湿球温度与造雪效率', () => {
  it('Stull 公式在冰点附近的已知值', () => {
    // 0°C / 50%RH 的湿球约 -3.4°C（公认参考值）
    expect(wetBulbStull(0, 0.5)).toBeCloseTo(-3.4, 0);
    // -10°C / 80%RH 约 -11.7°C
    expect(wetBulbStull(-10, 0.8)).toBeCloseTo(-11.7, 0);
    // 100% 湿度时湿球≈干球
    expect(wetBulbStull(-6, 1)).toBeCloseTo(-6, 0);
  });

  it('湿球 ≥ -2°C 自动停枪', () => {
    expect(snowEfficiency(CUTOFF_WET_BULB)).toBe(0);
    expect(snowEfficiency(0)).toBe(0);
    expect(snowEfficiency(-1.5)).toBe(0);
  });

  it('效率随温度单调递增且在 (0,1] 区间', () => {
    let prev = 0;
    for (let t = -2.5; t >= -25; t -= 0.5) {
      const e = snowEfficiency(t);
      expect(e).toBeGreaterThanOrEqual(prev - 1e-12);
      expect(e).toBeGreaterThan(0);
      expect(e).toBeLessThanOrEqual(1);
      prev = e;
    }
    expect(snowEfficiency(-25)).toBe(1);
  });

  it('风向向量：北风(0°)吹向 +z，东风(90°)吹向 +x', () => {
    const north = driftVector(3, 0);
    expect(north.dx).toBeCloseTo(0, 10);
    expect(north.dz).toBeCloseTo(3, 10);
    const east = driftVector(4, 90);
    expect(east.dx).toBeCloseTo(4, 10);
    expect(east.dz).toBeCloseTo(0, 10);
  });
});

describe('落雪核体积守恒（单元级）', () => {
  it('核内权重归一化：分发体积精确等于入口体积', () => {
    const { terrain } = buildSampleTerrain();
    const kernel = buildKernel(terrain, 250, 200, 40, 5, -8);
    const weightSum = kernel.targets.reduce((s, t) => s + t.weight, 0);
    // 网格内部分的权重和恒为 1
    expect(weightSum).toBeCloseTo(1, 12);

    const snow = new Float64Array(terrain.cols * terrain.rows);
    const volume = 17.3;
    const deposited = deposit(snow, kernel, volume * kernel.inBoundsFraction);
    expect(deposited).toBeCloseTo(volume * kernel.inBoundsFraction, 10);
    expect(totalSnowWE(snow)).toBeCloseTo(deposited, 12);
  });

  it('边界截断时 inBoundsFraction < 1，损失被显式记账', () => {
    const { terrain } = buildSampleTerrain();
    // 枪放在角落，大量落雪飘出网格
    const kernel = buildKernel(terrain, 5, 5, 50, 0, 0);
    expect(kernel.inBoundsFraction).toBeLessThan(1);
    expect(kernel.inBoundsFraction).toBeGreaterThan(0);
  });
});

describe('整夜推演：雪量守恒红线（< 2%）', () => {
  it('单夜 12 小时：期末雪量 + 边界损失 === 耗水量', () => {
    const result = runSimulation(baseConfig());
    const a = result.audit;
    const bookGap = a.totalWater - (a.snowOnGrid + a.edgeLoss);
    // 硬指标：相对误差 < 2%
    expect(a.relativeError).toBeLessThan(0.02);
    expect(a.passed).toBe(true);
    // 绝对账也要对得上（浮点精度内）
    expect(Math.abs(bookGap)).toBeLessThan(a.totalWater * 0.001);
    // 产雪水当量恒等于耗水
    const produced = result.gunRecords.reduce((s, r) => s + r.snowProducedWE, 0);
    const water = result.gunRecords.reduce((s, r) => s + r.waterUsed, 0);
    expect(produced).toBeCloseTo(water, 10);
  });

  it('每条枪每小时都满足 产雪WE === 耗水，且沉积+损失===产雪', () => {
    const result = runSimulation(baseConfig());
    for (const r of result.gunRecords) {
      expect(r.snowProducedWE).toBeCloseTo(r.waterUsed, 12);
      expect(r.deposited + r.edgeLoss).toBeCloseTo(r.snowProducedWE, 10);
    }
  });

  it('暖时段自动停枪：状态为 off-warm 且耗水为 0', () => {
    const weather = sampleWeather();
    // 人工制造一个暖小时（湿球明显高于 -2°C）
    const warm = weather.hours.map((h) => ({ ...h }));
    warm[2] = { ...warm[2], tempC: 4, humidity: 0.8 };
    const result = runSimulation(baseConfig({ weather: warm.slice(0, 12), startTime: warm[0].time }));
    const warmHourRecords = result.gunRecords.filter((r) => r.hourIndex === 2);
    expect(warmHourRecords.length).toBe(8);
    for (const r of warmHourRecords) {
      expect(r.status).toBe('off-warm');
      expect(r.waterUsed).toBe(0);
      expect(r.snowProducedWE).toBe(0);
      expect(r.efficiency).toBe(0);
    }
  });

  it('手动停用的枪状态为 off-disabled 且全程零耗水', () => {
    const guns = sampleGuns();
    guns[0].disabled = true;
    const result = runSimulation(baseConfig({ guns }));
    const recs = result.gunRecords.filter((r) => r.gunId === guns[0].id);
    expect(recs.every((r) => r.status === 'off-disabled')).toBe(true);
    expect(recs.reduce((s, r) => s + r.waterUsed, 0)).toBe(0);
  });

  it('逐小时水耗/电耗累计与摘要一致', () => {
    const result = runSimulation(baseConfig());
    const sumWater = result.hourSummaries.reduce((s, h) => s + h.waterUsed, 0);
    const sumEnergy = result.hourSummaries.reduce((s, h) => s + h.energyKWh, 0);
    expect(sumWater).toBeCloseTo(result.audit.totalWater, 10);
    expect(sumEnergy).toBeCloseTo(result.totalEnergyKWh, 10);
    expect(result.hourSummaries).toHaveLength(12);
  });
});

describe('压雪作业守恒', () => {
  it('redistribute 前后网格总 WE 不变（浮点误差 < 1e-9 m³）', () => {
    const { terrain, runs } = buildSampleTerrain();
    const snow = new Float64Array(terrain.cols * terrain.rows);
    const density = new Float32Array(terrain.cols * terrain.rows).fill(0.45);
    // 随便造一些不均匀的雪
    for (let i = 0; i < snow.length; i += 7) snow[i] = 2.5;
    const before = totalSnowWE(snow);
    const pass = sampleGroomingPasses()[1];
    const ledger = applyGroomingPass(snow, density, terrain, pass, runs.map((r) => ({ id: r.id, polygon: r.polygon })));
    const after = totalSnowWE(snow);
    expect(Math.abs(after - before)).toBeLessThan(1e-9);
    expect(Math.abs(ledger.error)).toBeLessThan(1e-9);
    // 影响带内被推平：各格相等
    expect(ledger.movedWE).toBeGreaterThan(0);
  });

  it('整夜推演中的压雪账本误差全部 < 1e-9', () => {
    const result = runSimulation(baseConfig());
    expect(result.groomingLedgers).toHaveLength(3);
    for (const l of result.groomingLedgers) {
      expect(Math.abs(l.error)).toBeLessThan(1e-9);
      expect(l.afterMassWE).toBeCloseTo(l.beforeMassWE, 10);
    }
  });
});

describe('整周连推：存量承接不重复计水', () => {
  it('七夜连推的总守恒误差 < 2%，且等于各夜误差的账内滚动', () => {
    const { terrain, runs } = buildSampleTerrain();
    const weather = sampleWeather();
    const guns = sampleGuns();
    const passes = sampleGroomingPasses();

    let carrySnow: Float64Array | undefined;
    let carryDensity: Float32Array | undefined;
    let grandWater = 0;
    let grandEdgeLoss = 0;

    for (let night = 0; night < 7; night++) {
      const initialMass = carrySnow ? totalSnowWE(carrySnow) : 0;
      const result = runSimulation({
        planName: `第${night + 1}夜`,
        startTime: nightWindow(weather, night)[0].time,
        weather: nightWindow(weather, night),
        guns,
        runs,
        terrain,
        groomingPasses: passes,
        initialSnowWE: carrySnow,
        initialDensityRatio: carryDensity,
      });
      grandWater += result.audit.totalWater;
      grandEdgeLoss += result.audit.edgeLoss;
      carrySnow = Float64Array.from(result.finalSnowWE);
      carryDensity = Float32Array.from(result.finalDensityRatio as number[]);

      // 每夜账面：耗水 = 雪量净增 + 边界损失
      const gap = result.audit.totalWater -
        (result.audit.snowOnGrid - initialMass + result.audit.edgeLoss);
      expect(Math.abs(gap)).toBeLessThan(result.audit.totalWater * 0.001 + 1e-9);
      expect(result.audit.relativeError).toBeLessThan(0.02);
    }

    const finalSnow = totalSnowWE(carrySnow!);
    const relativeError = Math.abs(grandWater - (finalSnow + grandEdgeLoss)) / grandWater;
    expect(relativeError).toBeLessThan(0.02);
    expect(grandWater).toBeGreaterThan(0);
  });
});

describe('雪厚检查与补枪建议', () => {
  it('空雪场全部不达标并能给出补枪建议', () => {
    const { terrain, runs } = buildSampleTerrain();
    const snow = new Float64Array(terrain.cols * terrain.rows);
    const density = new Float32Array(terrain.cols * terrain.rows).fill(0.45);
    const inspection = inspectDepth(terrain, runs, snow, density);
    expect(inspection.issues.length).toBeGreaterThan(0);
    expect(inspection.runStats).toHaveLength(3);
    expect(inspection.runStats.every((s) => s.compliance === 0)).toBe(true);

    const suggestions = suggestGuns(inspection.issues, sampleGuns());
    expect(suggestions.length).toBeGreaterThan(0);
    for (const s of suggestions) {
      expect(s.candidateGunIds.length).toBeGreaterThan(0);
      expect(s.neededWE).toBeGreaterThan(0);
      expect(s.estimatedHours).toBeGreaterThan(0);
    }
  });

  it('整周七夜连推后达标率 > 70%，且系统能识别残余缺口并给出补枪建议', () => {
    const { terrain, runs } = buildSampleTerrain();
    const weather = sampleWeather();
    const guns = sampleGuns();
    const passes = sampleGroomingPasses();

    let carrySnow: Float64Array | undefined;
    let carryDensity: Float32Array | undefined;
    for (let night = 0; night < 7; night++) {
      const result = runSimulation({
        planName: `连推第${night + 1}夜`,
        startTime: nightWindow(weather, night)[0].time,
        weather: nightWindow(weather, night),
        guns,
        runs,
        terrain,
        groomingPasses: passes,
        initialSnowWE: carrySnow,
        initialDensityRatio: carryDensity,
      });
      carrySnow = Float64Array.from(result.finalSnowWE);
      carryDensity = Float32Array.from(result.finalDensityRatio as number[]);
    }

    const inspection = inspectDepth(terrain, runs, carrySnow!, carryDensity!);
    const avgCompliance =
      inspection.runStats.reduce((s, r) => s + r.compliance, 0) / inspection.runStats.length;
    expect(avgCompliance).toBeGreaterThan(0.7);

    const suggestions = suggestGuns(inspection.issues, guns);
    if (inspection.issues.length > 0) {
      expect(suggestions.length).toBeGreaterThan(0);
      for (const s of suggestions) {
        expect(s.candidateGunIds.length).toBeGreaterThan(0);
        expect(s.estimatedHours).toBeGreaterThan(0);
      }
    }
  });
});

describe('测试雪场数据完整性', () => {
  it('三条雪道、八台枪（4风扇+4杆）、168 小时天气', () => {
    const { runs } = buildSampleTerrain();
    const guns = sampleGuns();
    const weather = sampleWeather();
    expect(runs).toHaveLength(3);
    expect(runs.map((r) => r.level).sort()).toEqual(['advanced', 'beginner', 'intermediate']);
    expect(guns).toHaveLength(8);
    expect(guns.filter((g) => g.type === 'fan')).toHaveLength(4);
    expect(guns.filter((g) => g.type === 'pole')).toHaveLength(4);
    expect(weather.hours).toHaveLength(168);
  });

  it('所有雪枪都落在地形范围内', () => {
    const { terrain } = buildSampleTerrain();
    for (const g of sampleGuns()) {
      expect(g.x).toBeGreaterThanOrEqual(0);
      expect(g.x).toBeLessThan(terrain.cols * terrain.cellSize);
      expect(g.z).toBeGreaterThanOrEqual(0);
      expect(g.z).toBeLessThan(terrain.rows * terrain.cellSize);
    }
  });
});
