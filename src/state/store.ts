/**
 * 应用全局状态：雪场数据、当前方案、逐小时回放游标。
 * 极简发布订阅，不引入框架；变更后自动写入 IndexedDB。
 */
import type {
  ContourLine,
  GroomingPass,
  SkiRun,
  SnowGun,
  TerrainGrid,
  WeatherForecast,
} from '../engine/types';
import { buildSampleTerrain, sampleRuns } from '../engine/terrain';
import { rasterizeRuns } from '../engine/grid';
import { sampleGuns, sampleGroomingPasses, sampleWeather } from '../engine/resort';
import { storage, type NightPlan, type PersistedSettings } from '../db/indexeddb';

export interface AppState {
  terrain: TerrainGrid;
  contours: ContourLine[];
  runs: SkiRun[];
  guns: SnowGun[];
  weather: WeatherForecast;
  groomingPasses: GroomingPass[];
  /** 当前选中的夜（0~6） */
  selectedNight: number;
  /** 回放小时游标（-1 = 未推演） */
  replayHour: number;
  /** 当前方案结果（推演后填充） */
  currentPlan: NightPlan | null;
}

type Listener = (state: AppState) => void;

function freshSampleState(): AppState {
  const { terrain, runs, contours } = buildSampleTerrain();
  return {
    terrain,
    contours,
    runs,
    guns: sampleGuns(),
    weather: sampleWeather(),
    groomingPasses: sampleGroomingPasses(),
    selectedNight: 0,
    replayHour: -1,
    currentPlan: null,
  };
}

let state: AppState = freshSampleState();
const listeners = new Set<Listener>();
let saveTimer: ReturnType<typeof setTimeout> | null = null;

export function getState(): AppState {
  return state;
}

export function subscribe(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function emit(): void {
  for (const fn of listeners) fn(state);
  schedulePersist();
}

/** 可变更新入口（修改 draft 后调用 commit） */
export function update(mutator: (draft: AppState) => void): void {
  mutator(state);
  emit();
}

export function replaceState(next: AppState): void {
  state = next;
  emit();
}

function schedulePersist(): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    const settings: PersistedSettings = {
      id: 'current',
      guns: state.guns,
      runs: state.runs,
      groomingPasses: state.groomingPasses,
      weather: state.weather,
      updatedAt: new Date().toISOString(),
    };
    try {
      await storage.saveSettings(settings);
    } catch (err) {
      console.warn('设置自动保存失败', err);
    }
  }, 400);
}

/** 启动时恢复上次编辑；失败则保留内置测试雪场 */
export async function hydrate(): Promise<void> {
  try {
    const saved = await storage.loadSettings();
    if (saved) {
      const sample = freshSampleState();
      state = {
        ...sample,
        guns: saved.guns,
        runs: saved.runs.length > 0 ? saved.runs : sampleRuns(),
        groomingPasses: saved.groomingPasses,
        weather: saved.weather,
      };
      // 重新栅格化雪道掩膜
      state.terrain.runMask = rasterizeRuns(state.terrain, state.runs);
      emit();
    }
  } catch (err) {
    console.warn('恢复设置失败，使用内置雪场', err);
  }
}
