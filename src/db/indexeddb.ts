/**
 * IndexedDB 持久化。
 * 三个 store：
 *   plans       —— 每晚方案（含推演结果、雪枪/天气/压雪快照）
 *   seasons     —— 整季对比汇总
 *   settings    —— 编辑中的雪场配置（自动保存）
 */
import type {
  GroomingPass,
  SimulationResult,
  SkiRun,
  SnowGun,
  WeatherForecast,
} from '../engine/types';

const DB_NAME = 'snowmaking-sim-db';
const DB_VERSION = 1;

export interface NightPlan {
  id: string;
  name: string;
  nightIndex: number;
  createdAt: string;
  guns: SnowGun[];
  runs: SkiRun[];
  groomingPasses: GroomingPass[];
  weather: WeatherForecast;
  selectedHours: number[];
  result: SimulationResult;
}

export interface SeasonSummary {
  id: string;
  name: string;
  createdAt: string;
  planIds: string[];
  totalWater: number;
  totalEnergyKWh: number;
  totalEdgeLoss: number;
  avgRelativeError: number;
  nights: {
    planId: string;
    name: string;
    date: string;
    water: number;
    energyKWh: number;
    compliance: number;
    relativeError: number;
  }[];
}

export interface PersistedSettings {
  id: 'current';
  guns: SnowGun[];
  runs: SkiRun[];
  groomingPasses: GroomingPass[];
  weather: WeatherForecast;
  updatedAt: string;
}

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('plans')) {
        db.createObjectStore('plans', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('seasons')) {
        const store = db.createObjectStore('seasons', { keyPath: 'id' });
        store.createIndex('createdAt', 'createdAt');
      }
      if (!db.objectStoreNames.contains('settings')) {
        db.createObjectStore('settings', { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(
  storeName: string,
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, mode);
    const req = fn(transaction.objectStore(storeName));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    transaction.oncomplete = () => db.close();
  });
}

export async function idbPut<T extends object>(storeName: string, value: T): Promise<void> {
  await tx(storeName, 'readwrite', (s) => s.put(value) as IDBRequest<IDBValidKey>);
}

export async function idbGet<T>(storeName: string, key: string): Promise<T | undefined> {
  return tx(storeName, 'readonly', (s) => s.get(key) as IDBRequest<T | undefined>);
}

export async function idbGetAll<T>(storeName: string): Promise<T[]> {
  return tx(storeName, 'readonly', (s) => s.getAll() as IDBRequest<T[]>);
}

export async function idbDelete(storeName: string, key: string): Promise<void> {
  await tx(storeName, 'readwrite', (s) => s.delete(key) as IDBRequest<undefined>);
}

export async function idbClear(storeName: string): Promise<void> {
  await tx(storeName, 'readwrite', (s) => s.clear() as IDBRequest<undefined>);
}

export const storage = {
  savePlan: (plan: NightPlan) => idbPut('plans', plan),
  listPlans: () => idbGetAll<NightPlan>('plans'),
  getPlan: (id: string) => idbGet<NightPlan>('plans', id),
  deletePlan: (id: string) => idbDelete('plans', id),

  saveSeason: (season: SeasonSummary) => idbPut('seasons', season),
  listSeasons: () => idbGetAll<SeasonSummary>('seasons'),
  deleteSeason: (id: string) => idbDelete('seasons', id),

  saveSettings: (settings: PersistedSettings) => idbPut('settings', settings),
  loadSettings: () => idbGet<PersistedSettings>('settings', 'current'),
};
