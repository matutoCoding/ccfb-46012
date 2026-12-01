import 'fake-indexeddb/auto';
import { describe, expect, it, beforeEach } from 'vitest';
import {
  storage,
  idbClear,
  type NightPlan,
  type SeasonSummary,
} from './indexeddb';
import { buildSampleTerrain } from '../engine/terrain';
import { sampleGuns, sampleGroomingPasses, sampleWeather, nightWindow } from '../engine/resort';
import { runSimulation } from '../engine/simulator';

async function makePlan(nightIndex: number): Promise<NightPlan> {
  const { terrain, runs } = buildSampleTerrain();
  const weather = sampleWeather();
  const hours = nightWindow(weather, nightIndex);
  const result = runSimulation({
    planName: `存储测试第${nightIndex + 1}夜`,
    startTime: hours[0].time,
    weather: hours,
    guns: sampleGuns(),
    runs,
    terrain,
    groomingPasses: sampleGroomingPasses(),
  });
  return {
    id: `plan-test-${nightIndex}`,
    name: `测试方案 ${nightIndex}`,
    nightIndex,
    createdAt: new Date().toISOString(),
    guns: sampleGuns(),
    runs,
    groomingPasses: sampleGroomingPasses(),
    weather,
    selectedHours: hours.map((_, i) => i),
    result,
  };
}

beforeEach(async () => {
  await idbClear('plans');
  await idbClear('seasons');
  await idbClear('settings');
});

describe('IndexedDB 方案存取', () => {
  it('保存后能按 id 读回，推演结果数据完整', async () => {
    const plan = await makePlan(0);
    await storage.savePlan(plan);
    const loaded = await storage.getPlan(plan.id);
    expect(loaded).toBeDefined();
    expect(loaded!.name).toBe(plan.name);
    expect(loaded!.result.audit.passed).toBe(true);
    // 100×80 栅格逐格雪量
    expect(loaded!.result.finalSnowWE.length).toBe(8000);
    expect(loaded!.guns).toHaveLength(8);
  });

  it('列表读取与删除', async () => {
    await storage.savePlan(await makePlan(0));
    await storage.savePlan(await makePlan(1));
    const list = await storage.listPlans();
    expect(list).toHaveLength(2);
    await storage.deletePlan('plan-test-0');
    const after = await storage.listPlans();
    expect(after).toHaveLength(1);
    expect(after[0].id).toBe('plan-test-1');
  });

  it('整季汇总可存取，字段不丢失', async () => {
    const plan = await makePlan(0);
    await storage.savePlan(plan);
    const season: SeasonSummary = {
      id: 'season-1',
      name: '整季测试',
      createdAt: new Date().toISOString(),
      planIds: [plan.id],
      totalWater: 1234.5,
      totalEnergyKWh: 987.6,
      totalEdgeLoss: 50.2,
      avgRelativeError: 0.00001,
      nights: [{
        planId: plan.id,
        name: plan.name,
        date: plan.result.startTime,
        water: 1234.5,
        energyKWh: 987.6,
        compliance: 0.95,
        relativeError: 0.00001,
      }],
    };
    await storage.saveSeason(season);
    const loaded = (await storage.listSeasons())[0];
    expect(loaded.nights).toHaveLength(1);
    expect(loaded.totalWater).toBeCloseTo(1234.5);
    expect(loaded.avgRelativeError).toBeLessThan(0.02);
  });

  it('编辑设置自动保存/恢复', async () => {
    const weather = sampleWeather();
    await storage.saveSettings({
      id: 'current',
      guns: sampleGuns(),
      runs: buildSampleTerrain().runs,
      groomingPasses: sampleGroomingPasses(),
      weather,
      updatedAt: new Date().toISOString(),
    });
    const loaded = await storage.loadSettings();
    expect(loaded).toBeDefined();
    expect(loaded!.weather.hours).toHaveLength(168);
    expect(loaded!.guns.filter((g) => g.type === 'fan')).toHaveLength(4);
  });
});
