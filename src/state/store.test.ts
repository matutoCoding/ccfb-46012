import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { getState, hydrate, subscribe, update } from './store';
import { storage } from '../db/indexeddb';
import { sampleGuns } from '../engine/resort';

describe('全局状态仓库', () => {
  it('初始状态包含测试雪场完整数据', () => {
    const s = getState();
    expect(s.runs).toHaveLength(3);
    expect(s.guns).toHaveLength(8);
    expect(s.weather.hours).toHaveLength(168);
    expect(s.terrain.runMask.some((m) => m >= 0)).toBe(true);
  });

  it('update 触发订阅，且修改可被读到', () => {
    const listener = vi.fn();
    const unsub = subscribe(listener);
    update((d) => {
      d.guns[0].waterFlow = 33.3;
    });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(getState().guns[0].waterFlow).toBeCloseTo(33.3);
    unsub();
    update((d) => {
      d.guns[0].waterFlow = 34;
    });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('自动保存到 IndexedDB 并可 hydrate 恢复', async () => {
    update((d) => {
      d.guns = sampleGuns();
      d.selectedNight = 4;
    });
    // 自动保存有 400ms 防抖
    await new Promise((r) => setTimeout(r, 600));
    const saved = await storage.loadSettings();
    expect(saved).toBeDefined();
    expect(saved!.guns).toHaveLength(8);

    // 改坏当前值后 hydrate 应恢复
    update((d) => {
      d.guns = [];
    });
    expect(getState().guns).toHaveLength(0);
    await hydrate();
    expect(getState().guns).toHaveLength(8);
    expect(getState().runs).toHaveLength(3);
  });
});
