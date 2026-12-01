/**
 * 造雪推演引擎（纯 TypeScript，无 DOM / three.js 依赖）。
 *
 * 守恒铁律：
 *   每台枪每小时  snowProducedWE === waterUsed
 *   落雪核归一化 → 网格内沉积 + 边界损失 === snowProducedWE
 *   压雪只在格间搬运，总 WE 不变
 * 所以任意时刻：
 *   期末雪量 + 边界损失 === 耗水总量 (+ 期初存量)
 */
import type {
  ConservationAudit,
  GroomingLedger,
  GroomingPass,
  GunHourRecord,
  GunStatus,
  HourSummary,
  SimulationResult,
  SkiRun,
  SnowGun,
  TerrainGrid,
  WeatherHour,
} from './types';
import {
  driftVector,
  FRESH_SNOW_DENSITY_RATIO,
  snowEfficiency,
  wetBulbStull,
} from './physics';
import { buildKernel, deposit, totalSnowWE } from './grid';
import { applyGroomingPass } from './grooming';

export interface SimulationConfig {
  planName: string;
  startTime: string;
  weather: WeatherHour[];
  guns: SnowGun[];
  runs: SkiRun[];
  terrain: TerrainGrid;
  groomingPasses: GroomingPass[];
  /** 多夜连推：承接上一夜的存量 */
  initialSnowWE?: Float64Array;
  initialDensityRatio?: Float32Array;
}

export interface SimulationState {
  snowWE: Float64Array;
  densityRatio: Float32Array;
  gunRecords: GunHourRecord[];
  hourSummaries: HourSummary[];
  groomingLedgers: GroomingLedger[];
}

export function createInitialState(terrain: TerrainGrid): SimulationState {
  const n = terrain.cols * terrain.rows;
  return {
    snowWE: new Float64Array(n),
    densityRatio: new Float32Array(n).fill(FRESH_SNOW_DENSITY_RATIO),
    gunRecords: [],
    hourSummaries: [],
    groomingLedgers: [],
  };
}

/** 单小时推演（原地更新 state） */
export function simulateHour(
  state: SimulationState,
  terrain: TerrainGrid,
  weather: WeatherHour,
  guns: SnowGun[],
  hourIndex: number,
): void {
  const wetBulb = wetBulbStull(weather.tempC, weather.humidity);
  const efficiency = snowEfficiency(wetBulb);
  const wind = driftVector(weather.windSpeed, weather.windDirDeg);
  const windMag = Math.hypot(wind.dx, wind.dz) || 1;

  let hourWater = 0;
  let hourEnergy = 0;
  let hourProduced = 0;
  let hourEdgeLoss = 0;
  let active = 0;

  for (const gun of guns) {
    let status: GunStatus;
    let eff = 0;
    let waterUsed = 0;
    let energyKWh = 0;
    let produced = 0;
    let deposited = 0;
    let edgeLoss = 0;

    if (gun.disabled) {
      status = 'off-disabled';
    } else if (efficiency <= 0) {
      status = 'off-warm';
    } else {
      status = 'on';
      active++;
      eff = efficiency;
      // 守恒约定：过阀的水全部变成雪（水当量）
      waterUsed = gun.waterFlow * eff;
      energyKWh = gun.powerKW * eff;
      produced = waterUsed;

      // 风漂移：漂移距离与风速成正比，封顶 0.6×射程
      const driftDist = Math.min(0.6 * gun.range, weather.windSpeed * 4);
      const driftX = (wind.dx / windMag) * driftDist;
      const driftZ = (wind.dz / windMag) * driftDist;

      const kernel = buildKernel(terrain, gun.x, gun.z, gun.range, driftX, driftZ);
      const inGridVolume = produced * kernel.inBoundsFraction;
      deposited = deposit(state.snowWE, kernel, inGridVolume);
      edgeLoss = produced - deposited;
    }

    state.gunRecords.push({
      gunId: gun.id,
      hourIndex,
      status,
      wetBulbC: wetBulb,
      efficiency: eff,
      waterUsed,
      energyKWh,
      snowProducedWE: produced,
      deposited,
      edgeLoss,
    });

    hourWater += waterUsed;
    hourEnergy += energyKWh;
    hourProduced += produced;
    hourEdgeLoss += edgeLoss;
  }

  state.hourSummaries.push({
    hourIndex,
    time: weather.time,
    waterUsed: hourWater,
    energyKWh: hourEnergy,
    snowProducedWE: hourProduced,
    edgeLoss: hourEdgeLoss,
    activeGuns: active,
  });
}

/** 运行完整推演并产出可序列化结果 */
export function runSimulation(config: SimulationConfig): SimulationResult {
  const { terrain, weather, guns, groomingPasses } = config;
  const state = createInitialState(terrain);

  let baselineWE = 0;
  if (config.initialSnowWE) {
    state.snowWE.set(config.initialSnowWE);
    baselineWE = totalSnowWE(config.initialSnowWE);
  }
  if (config.initialDensityRatio) {
    state.densityRatio.set(config.initialDensityRatio);
  }

  weather.forEach((w, h) => simulateHour(state, terrain, w, guns, h));

  // 夜间收工后压雪（逐路径，账内搬运）
  const runPolygons = config.runs.map((r) => ({ id: r.id, polygon: r.polygon }));
  for (const pass of groomingPasses) {
    state.groomingLedgers.push(
      applyGroomingPass(state.snowWE, state.densityRatio, terrain, pass, runPolygons),
    );
  }

  const totalWater = state.hourSummaries.reduce((s, h) => s + h.waterUsed, 0);
  const totalEnergy = state.hourSummaries.reduce((s, h) => s + h.energyKWh, 0);
  const totalEdgeLoss = state.hourSummaries.reduce((s, h) => s + h.edgeLoss, 0);
  const snowOnGrid = totalSnowWE(state.snowWE);
  const groomingError = state.groomingLedgers.reduce((s, l) => s + Math.abs(l.error), 0);

  const bookGap = totalWater - (snowOnGrid - baselineWE + totalEdgeLoss);
  const relativeError = totalWater > 0 ? Math.abs(bookGap) / totalWater : 0;

  const audit: ConservationAudit = {
    totalWater,
    snowOnGrid,
    edgeLoss: totalEdgeLoss,
    groomingError,
    relativeError,
    passed: relativeError < 0.02,
  };

  return {
    id: `sim-${config.startTime.replace(/[:.]/g, '-')}`,
    planName: config.planName,
    startTime: config.startTime,
    hours: weather.length,
    terrain: { cols: terrain.cols, rows: terrain.rows, cellSize: terrain.cellSize },
    finalSnowWE: Array.from(state.snowWE),
    finalDensityRatio: Array.from(state.densityRatio),
    gunRecords: state.gunRecords,
    hourSummaries: state.hourSummaries,
    groomingLedgers: state.groomingLedgers,
    audit,
    gunIds: guns.map((g) => g.id),
    runIds: config.runs.map((r) => r.id),
    createdAt: new Date().toISOString(),
    totalEnergyKWh: totalEnergy,
  };
}
