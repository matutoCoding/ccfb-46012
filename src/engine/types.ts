/**
 * 核心领域模型 —— 纯数据类型，不依赖 DOM / three.js，
 * 这样整个推演引擎可以在 Node (Vitest) 下直接跑守恒测试。
 */

/** 雪道难度等级 */
export type RunLevel = 'beginner' | 'intermediate' | 'advanced';

/** 雪枪类型：风扇枪 / 杆枪 */
export type GunType = 'fan' | 'pole';

/** 雪枪运行状态（每小时推演输出） */
export type GunStatus = 'on' | 'off-warm' | 'off-disabled';

/** 网格坐标（列, 行） */
export interface CellIndex {
  col: number;
  row: number;
}

/**
 * 地形栅格。
 * 高度单位 m；cellSize 为单格边长 m。
 * runMask 标记每个格属于哪条雪道（-1 = 雪道外）。
 */
export interface TerrainGrid {
  cols: number;
  rows: number;
  cellSize: number;
  /** 长度 cols*rows，行优先 (row*cols+col) */
  elevation: Float64Array;
  /** 长度 cols*rows，雪道 id 或 -1 */
  runMask: Int16Array;
}

/** 雪道定义（多边形 + 等级 + 目标雪厚） */
export interface SkiRun {
  id: string;
  name: string;
  level: RunLevel;
  /** 世界坐标多边形顶点（沿雪道走向的带状区域，m） */
  polygon: { x: number; z: number }[];
  /** 目标压实雪厚 m（初级 0.5、中级 0.6、高级 0.7） */
  targetDepth: number;
}

/** 等高线（导入用，也用于测试数据生成） */
export interface ContourLine {
  elevation: number;
  points: { x: number; z: number }[];
}

/** 雪枪定义 */
export interface SnowGun {
  id: string;
  name: string;
  type: GunType;
  /** 世界坐标 m */
  x: number;
  z: number;
  /** 额定水量 m³/h */
  waterFlow: number;
  /** 射程 m（落点高斯核的特征半径） */
  range: number;
  /** 额定功率 kW */
  powerKW: number;
  /** 管理员手动停用 */
  disabled: boolean;
}

/** 单小时天气 */
export interface WeatherHour {
  /** 整点时刻（ISO 字符串） */
  time: string;
  /** 气温 °C */
  tempC: number;
  /** 相对湿度 0~1 */
  humidity: number;
  /** 风速 m/s */
  windSpeed: number;
  /** 风向（来风方向，度，0=北, 顺时针） */
  windDirDeg: number;
}

/** 一周天气 = 168 小时 */
export interface WeatherForecast {
  id: string;
  name: string;
  generatedAt: string;
  hours: WeatherHour[];
}

/** 单台雪枪单小时的运行记录 */
export interface GunHourRecord {
  gunId: string;
  hourIndex: number;
  status: GunStatus;
  /** 湿球温度 °C */
  wetBulbC: number;
  /** 阀门效率 0~1（温度不够时为 0） */
  efficiency: number;
  /** 实际耗水 m³（= 额定水量 × 效率） */
  waterUsed: number;
  /** 实际耗电 kWh（= 额定功率 × 效率） */
  energyKWh: number;
  /** 造雪水当量体积 m³（守恒约定：= waterUsed） */
  snowProducedWE: number;
  /** 该核内正常落雪 m³ / 飘出网格损失 m³ */
  deposited: number;
  edgeLoss: number;
}

/** 逐小时汇总（时间轴回放用） */
export interface HourSummary {
  hourIndex: number;
  time: string;
  waterUsed: number;
  energyKWh: number;
  snowProducedWE: number;
  edgeLoss: number;
  activeGuns: number;
}

/** 压雪车作业路径 */
export interface GroomingPass {
  id: string;
  name: string;
  /** 作用雪道 id（空数组 = 全场） */
  runIds: string[];
  /** 路径折线（世界坐标），同时决定顺序 */
  path: { x: number; z: number }[];
  /** 推雪影响宽度 m */
  width: number;
  /**
   * 作业模式：
   *  - redistribute: 影响带内雪量守恒地重新摊平（默认）
   *  - pull: 从带内刮出 surplusFraction 的雪，均匀补到 deficitRunIds 指定雪道
   */
  mode: 'redistribute' | 'pull';
  surplusFraction?: number;
  deficitRunIds?: string[];
}

/** 一次压雪作业的守恒账本 */
export interface GroomingLedger {
  passId: string;
  beforeMassWE: number;
  afterMassWE: number;
  movedWE: number;
  error: number;
}

/** 一整夜推演结果（可序列化存 IndexedDB） */
export interface SimulationResult {
  id: string;
  planName: string;
  /** 推演起始 ISO 时间 */
  startTime: string;
  hours: number;
  terrain: { cols: number; rows: number; cellSize: number };
  /** 终态：每格雪的水当量体积 m³（行优先） */
  finalSnowWE: number[];
  /** 终态：每格压实密度比（雪深 = WE / cellArea / ratio） */
  finalDensityRatio: Float32Array | number[];
  gunRecords: GunHourRecord[];
  hourSummaries: HourSummary[];
  groomingLedgers: GroomingLedger[];
  /** 守恒审计 */
  audit: ConservationAudit;
  /** 总耗电 kWh（= 逐小时摘要累加） */
  totalEnergyKWh: number;
  /** 参与推演的雪枪/雪道快照 id */
  gunIds: string[];
  runIds: string[];
  createdAt: string;
}

/** 守恒审计结果 —— 本系统的红线指标 */
export interface ConservationAudit {
  /** 总耗水 m³ */
  totalWater: number;
  /** 网格内现存雪（水当量）m³ */
  snowOnGrid: number;
  /** 飘出网格损失 m³ */
  edgeLoss: number;
  /** 压雪前后总质量误差 m³ */
  groomingError: number;
  /**
   * 相对误差 = |water - (snowOnGrid + edgeLoss)| / totalWater
   * 目标 < 2%
   */
  relativeError: number;
  passed: boolean;
}

/** 雪厚检查结果 */
export interface DepthIssue {
  runId: string;
  runName: string;
  level: RunLevel;
  cell: CellIndex;
  x: number;
  z: number;
  /** 当前雪厚 m */
  depth: number;
  targetDepth: number;
  /** 缺口（水当量体积 m³） */
  deficitWE: number;
}

/** 补枪建议 */
export interface GunSuggestion {
  issueCell: CellIndex;
  x: number;
  z: number;
  /** 推荐使用的现有雪枪 id（按距离+射程覆盖排序） */
  candidateGunIds: string[];
  /** 建议补雪水当量 m³ */
  neededWE: number;
  /** 在推荐枪额定流量下需要的时长 h */
  estimatedHours: number;
  reason: string;
}
