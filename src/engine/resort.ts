/**
 * 测试雪场：三条雪道、八台雪枪（4 风扇枪 + 4 杆枪）、
 * 三条压雪路径、一周 168 小时确定性天气。
 */
import type { GroomingPass, SnowGun, WeatherForecast, WeatherHour } from './types';
import { mulberry32 } from './terrain';

export function sampleGuns(): SnowGun[] {
  return [
    // —— 晨曦初级道（中心线 x≈90~140，3 台）——
    { id: 'gun-1', name: 'F1 初级道顶', type: 'fan', x: 92, z: 55, waterFlow: 28, range: 58, powerKW: 18, disabled: false },
    { id: 'gun-2', name: 'P1 初级道中', type: 'pole', x: 108, z: 175, waterFlow: 16, range: 42, powerKW: 7.5, disabled: false },
    { id: 'gun-3', name: 'F3 初级道底', type: 'fan', x: 136, z: 310, waterFlow: 26, range: 58, powerKW: 16, disabled: false },
    // —— 松林中级道（中心线 x≈236~262，3 台）——
    { id: 'gun-4', name: 'F2 中级道顶', type: 'fan', x: 252, z: 50, waterFlow: 30, range: 58, powerKW: 20, disabled: false },
    { id: 'gun-5', name: 'P3 中级道中', type: 'pole', x: 246, z: 175, waterFlow: 17, range: 42, powerKW: 8, disabled: false },
    { id: 'gun-6', name: 'P5 中级道底', type: 'pole', x: 244, z: 300, waterFlow: 16, range: 42, powerKW: 7.5, disabled: false },
    // —— 黑鹰高级道（中心线 x≈372~402，2 台）——
    { id: 'gun-7', name: 'F4 高级道顶', type: 'fan', x: 398, z: 60, waterFlow: 32, range: 60, powerKW: 21, disabled: false },
    { id: 'gun-8', name: 'P4 高级道中', type: 'pole', x: 390, z: 225, waterFlow: 18, range: 44, powerKW: 8.5, disabled: false },
  ];
}

export function sampleGroomingPasses(): GroomingPass[] {
  return [
    {
      // 压雪车蛇形全覆盖：作业带宽度 ≥ 雪道宽度
      id: 'groom-1', name: '初级道全程推雪', runIds: ['run-beginner'], width: 50, mode: 'redistribute',
      path: [
        { x: 95, z: 40 }, { x: 118, z: 130 }, { x: 108, z: 225 }, { x: 132, z: 315 }, { x: 138, z: 380 },
      ],
    },
    {
      id: 'groom-2', name: '中级道全程推雪', runIds: ['run-intermediate'], width: 40, mode: 'redistribute',
      path: [
        { x: 250, z: 30 }, { x: 260, z: 120 }, { x: 240, z: 215 }, { x: 250, z: 305 }, { x: 238, z: 385 },
      ],
    },
    {
      id: 'groom-3', name: '高级道全程推雪', runIds: ['run-advanced'], width: 32, mode: 'redistribute',
      path: [
        { x: 400, z: 35 }, { x: 390, z: 140 }, { x: 394, z: 245 }, { x: 375, z: 380 },
      ],
    },
  ];
}

/**
 * 一周天气（168h）。白天回暖、夜间严寒的典型开板季周期，
 * 中段有一次暖湿过程（演示自动停枪），确定性可复现。
 */
export function sampleWeather(startISO = '2026-11-23T18:00:00'): WeatherForecast {
  const rand = mulberry32(20261123);
  const start = new Date(startISO);
  const hours: WeatherHour[] = [];
  for (let h = 0; h < 168; h++) {
    const day = Math.floor(h / 24);
    const hourOfDay = h % 24;
    // 日变化：14 点最暖、凌晨 5 点最冷
    const diurnal = 6 * Math.cos((2 * Math.PI * (hourOfDay - 14)) / 24);
    // 周趋势：前半周冷，中段暖湿过程，后半周再转冷
    const trend = day === 3 || day === 4 ? 5.5 : day >= 5 ? -1.5 : 0;
    const noise = (rand() - 0.5) * 1.6;
    const tempC = -8 + diurnal + trend + noise;
    const humidity = Math.min(
      0.95,
      Math.max(0.35, 0.62 + (day === 3 || day === 4 ? 0.22 : 0) + 0.12 * Math.sin(h / 9) + (rand() - 0.5) * 0.08),
    );
    const windSpeed = Math.min(9, Math.max(0.5, 2.8 + 2 * Math.sin(h / 11 + 1) + rand() * 1.5));
    // 以北风为主，逐日缓慢摆动
    const windDirDeg = (350 + 40 * Math.sin(h / 27) + (rand() - 0.5) * 20 + 360) % 360;
    const time = new Date(start.getTime() + h * 3600_000).toISOString();
    hours.push({ time, tempC, humidity, windSpeed, windDirDeg });
  }
  return {
    id: 'weather-week-1',
    name: '开板季一周预报（含暖湿过程）',
    generatedAt: new Date(start.getTime() - 86400_000).toISOString(),
    hours,
  };
}

/** 提取某一夜（18:00 起 12 小时）的天气窗口 */
export function nightWindow(forecast: WeatherForecast, nightIndex: number, durationH = 12): WeatherHour[] {
  const start = nightIndex * 24 + 18; // 每天 18:00 起
  return forecast.hours.slice(start, start + durationH);
}
