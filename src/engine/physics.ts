/**
 * 造雪物理：湿球温度、效率曲线、风场、雪密度换算。
 * 全部纯函数，无副作用。
 */

/** 水的密度 kg/m³ */
export const WATER_DENSITY = 1000;
/** 新造雪密度比（雪密度 / 水密度）。造雪机产出湿雪，比天然干粉雪密 */
export const FRESH_SNOW_DENSITY_RATIO = 0.4;
/** 压雪后密度比 */
export const GROOMED_SNOW_DENSITY_RATIO = 0.55;

/** 自动停枪湿球阈值 °C */
export const CUTOFF_WET_BULB = -2;

/**
 * Stull (2011) 湿球温度经验公式，误差通常 <0.4°C，
 * 适用 RH 5~99%、气温 -20~50°C，覆盖造雪场景。
 * @param tempC 干球气温 °C
 * @param humidity 相对湿度 0~1
 */
export function wetBulbStull(tempC: number, humidity: number): number {
  const rh = Math.min(100, Math.max(0, humidity * 100));
  return (
    tempC * Math.atan(0.151977 * Math.sqrt(rh + 8.313659)) +
    Math.atan(tempC + rh) -
    Math.atan(rh - 1.676733) +
    0.00391838 * Math.pow(rh, 1.5) * Math.atan(0.0231015 * rh) -
    4.686035
  );
}

/**
 * 造雪阀门效率（额定水量的可开启比例），分段线性：
 *
 *   Tw ≥ -2°C   → 0      （温度不够，自动停枪）
 *   -2 ~ -5°C   → 0.3→0.6
 *   -5 ~ -10°C  → 0.6→0.9
 *   -10 ~ -20°C → 0.9→1.0
 *   Tw < -20°C  → 1.0
 *
 * 守恒约定：通过阀门的水 100% 转化为雪的水当量，
 * 效率只决定"开多大阀门"，不制造账外蒸发损失。
 */
export function snowEfficiency(wetBulbC: number): number {
  const t = wetBulbC;
  if (t >= CUTOFF_WET_BULB) return 0;
  if (t >= -5) return lerp(0.3, 0.6, (-2 - t) / 3);
  if (t >= -10) return lerp(0.6, 0.9, (-5 - t) / 5);
  if (t >= -20) return lerp(0.9, 1.0, (-10 - t) / 10);
  return 1.0;
}

function lerp(a: number, b: number, f: number): number {
  return a + (b - a) * Math.min(1, Math.max(0, f));
}

/**
 * 风的飘移向量（m/s，世界坐标 x=东, z=南）。
 * 风向定义为"来风方向"：0°=北风，吹向 +z；90°=东风，吹向 +x。
 */
export function driftVector(windSpeed: number, windDirDeg: number): { dx: number; dz: number } {
  const rad = (windDirDeg * Math.PI) / 180;
  return { dx: Math.sin(rad) * windSpeed, dz: Math.cos(rad) * windSpeed };
}

/**
 * 雪水当量体积 (m³) → 雪深 (m)
 * depth = WE / cellArea / densityRatio
 */
export function weToDepth(volumeWE: number, cellArea: number, densityRatio: number): number {
  return volumeWE / cellArea / densityRatio;
}

/** 雪深 → 水当量体积 */
export function depthToWE(depth: number, cellArea: number, densityRatio: number): number {
  return depth * cellArea * densityRatio;
}

/** 单位换算：m³ 水 → 吨 */
export function waterToTons(volumeM3: number): number {
  return (volumeM3 * WATER_DENSITY) / 1000;
}
