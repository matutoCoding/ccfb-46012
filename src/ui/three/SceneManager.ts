/**
 * three.js 三维场景：地形、雪厚热力层、雪枪标记、压雪路径、缺口标注。
 * 引擎层产出的是纯数据栅格，这里只负责可视化，不参与守恒计算。
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { GroomingPass, GunStatus, SkiRun, SnowGun, TerrainGrid } from '../../engine/types';
import { cellCenter, idx } from '../../engine/grid';

const RUN_COLORS: Record<SkiRun['level'], number> = {
  beginner: 0x4caf50,
  intermediate: 0x2196f3,
  advanced: 0xff5252,
};

/** 雪厚 → 热力色（蓝薄 → 绿 → 黄 → 红厚） */
export function depthColor(depth: number, target: number): THREE.Color {
  const ratio = Math.min(1, Math.max(0, depth / Math.max(target, 1e-6)));
  const c = new THREE.Color();
  if (ratio < 0.5) {
    c.setHSL(0.62 - ratio * 0.44, 0.85, 0.5);
  } else {
    c.setHSL(0.4 - (ratio - 0.5) * 0.8, 0.9, 0.48);
  }
  return c;
}

export interface GunMarker {
  gunId: string;
  group: THREE.Group;
  beam: THREE.Mesh;
}

export class SceneManager {
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly renderer: THREE.WebGLRenderer;
  readonly controls: OrbitControls;
  private terrainMesh!: THREE.Mesh;
  private snowMesh!: THREE.Mesh;
  private gunGroup = new THREE.Group();
  private pathGroup = new THREE.Group();
  private issueGroup = new THREE.Group();
  private gunMarkers = new Map<string, GunMarker>();
  private raycaster = new THREE.Raycaster();
  private pointer = new THREE.Vector2();
  private onClickHandlers: ((x: number, z: number) => void)[] = [];
  private resizeObserver?: ResizeObserver;

  constructor(container: HTMLElement) {
    const width = container.clientWidth;
    const height = container.clientHeight;

    this.camera = new THREE.PerspectiveCamera(52, width / height, 1, 5000);
    this.camera.position.set(320, 360, 520);
    this.camera.lookAt(250, 1700, 200);

    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.setSize(width, height);
    this.renderer.shadowMap.enabled = true;
    container.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.set(250, 1700, 200);
    this.controls.enableDamping = true;
    this.controls.maxPolarAngle = Math.PI * 0.49;
    this.controls.minDistance = 120;
    this.controls.maxDistance = 1400;
    this.controls.update();

    const hemi = new THREE.HemisphereLight(0xdfefff, 0x6b7a5e, 1.1);
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(200, 600, 150);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    this.scene.add(hemi, sun);
    this.scene.background = new THREE.Color(0x101826);
    this.scene.fog = new THREE.Fog(0x101826, 900, 2200);

    this.scene.add(this.gunGroup, this.pathGroup, this.issueGroup);

    this.renderer.domElement.addEventListener('click', (e) => this.handleClick(e, container));
    this.resizeObserver = new ResizeObserver(() => this.resize(container));
    this.resizeObserver.observe(container);

    this.animate();
  }

  onClick(fn: (x: number, z: number) => void): void {
    this.onClickHandlers.push(fn);
  }

  private handleClick(event: MouseEvent, container: HTMLElement): void {
    const rect = container.getBoundingClientRect();
    this.pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -this.terrainHeightAtPointer());
    const hit = new THREE.Vector3();
    if (this.raycaster.ray.intersectPlane(plane, hit)) {
      for (const fn of this.onClickHandlers) fn(hit.x, hit.z);
    }
  }

  private terrainHeightAtPointer(): number {
    // 用一个高平面近似，点击后由各页面按地形高程吸附
    return 1700;
  }

  /** 构建地形（含雪道着色） */
  buildTerrain(terrain: TerrainGrid, runs: SkiRun[]): void {
    if (this.terrainMesh) {
      this.scene.remove(this.terrainMesh);
      this.terrainMesh.geometry.dispose();
    }
    const geo = this.gridToGeometry(terrain);
    const colors = new Float32Array(terrain.cols * terrain.rows * 3);
    const runColorById = new Map(runs.map((r) => [r.id, new THREE.Color(RUN_COLORS[r.level])]));
    const snowBg = new THREE.Color(0xd8e2ea);
    const rock = new THREE.Color(0x5a5148);
    for (let row = 0; row < terrain.rows; row++) {
      for (let col = 0; col < terrain.cols; col++) {
        const i = idx(terrain, col, row);
        const runIndex = terrain.runMask[i];
        const c = runIndex >= 0 && runs[runIndex]
          ? runColorById.get(runs[runIndex].id)!.clone().lerp(snowBg, 0.45)
          : rock.clone().lerp(snowBg, 0.25);
        colors[i * 3] = c.r;
        colors[i * 3 + 1] = c.g;
        colors[i * 3 + 2] = c.b;
      }
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.95 });
    this.terrainMesh = new THREE.Mesh(geo, mat);
    this.terrainMesh.receiveShadow = true;
    this.scene.add(this.terrainMesh);

    // 雪厚热力层（初始透明）
    const snowGeo = this.gridToGeometry(terrain, 1.2);
    const snowMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.82,
      roughness: 0.7,
    });
    this.snowMesh = new THREE.Mesh(snowGeo, snowMat);
    this.scene.add(this.snowMesh);
  }

  private gridToGeometry(terrain: TerrainGrid, heightOffset = 0): THREE.BufferGeometry {
    const { cols, rows, cellSize, elevation } = terrain;
    const positions: number[] = [];
    const indices: number[] = [];
    for (let row = 0; row <= rows; row++) {
      for (let col = 0; col <= cols; col++) {
        const cc = Math.min(cols - 1, col);
        const rr = Math.min(rows - 1, row);
        const h = elevation[idx(terrain, cc, rr)] + heightOffset;
        positions.push(col * cellSize, h, row * cellSize);
      }
    }
    const stride = cols + 1;
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const a = row * stride + col;
        const b = a + 1;
        const c = a + stride;
        const d = c + 1;
        indices.push(a, c, b, b, c, d);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  /** 更新雪厚热力层（雪深数组 + 每条雪道目标厚度） */
  updateSnowLayer(
    terrain: TerrainGrid,
    depths: Float64Array,
    runs: SkiRun[],
    showOutsideRuns = false,
  ): void {
    const colors = new Float32Array(terrain.cols * terrain.rows * 3);
    const transparent = new THREE.Color(0, 0, 0);
    for (let row = 0; row < terrain.rows; row++) {
      for (let col = 0; col < terrain.cols; col++) {
        const i = idx(terrain, col, row);
        const runIndex = terrain.runMask[i];
        const target = runIndex >= 0 && runs[runIndex] ? runs[runIndex].targetDepth : 0.3;
        const inside = runIndex >= 0;
        const c = inside || showOutsideRuns ? depthColor(depths[i], target) : transparent;
        colors[i * 3] = c.r;
        colors[i * 3 + 1] = c.g;
        colors[i * 3 + 2] = c.b;
      }
    }
    const geo = this.snowMesh.geometry;
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    (this.snowMesh.material as THREE.MeshStandardMaterial).opacity = showOutsideRuns ? 0.75 : 0.85;
  }

  /** 雪枪标记（风扇枪=圆柱塔，杆枪=细杆；颜色随状态变化） */
  buildGuns(terrain: TerrainGrid, guns: SnowGun[]): void {
    this.clearGroup(this.gunGroup);
    this.gunMarkers.clear();
    for (const gun of guns) {
      const group = new THREE.Group();
      const h = this.elevationAt(terrain, gun.x, gun.z);
      group.position.set(gun.x, h, gun.z);

      const isFan = gun.type === 'fan';
      const towerGeo = isFan
        ? new THREE.CylinderGeometry(1.4, 2.2, 7, 10)
        : new THREE.CylinderGeometry(0.5, 0.9, 9, 8);
      const tower = new THREE.Mesh(
        towerGeo,
        new THREE.MeshStandardMaterial({ color: gun.type === 'fan' ? 0xffb300 : 0x80d8ff, roughness: 0.5, metalness: 0.3 }),
      );
      tower.position.y = 4;
      tower.castShadow = true;
      group.add(tower);

      if (isFan) {
        const nozzle = new THREE.Mesh(
          new THREE.ConeGeometry(2.4, 5, 10),
          new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.4 }),
        );
        nozzle.position.y = 9;
        nozzle.rotation.x = Math.PI / 2.4;
        group.add(nozzle);
      }

      // 射程环
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(gun.range * 0.96, gun.range, 48),
        new THREE.MeshBasicMaterial({ color: 0x9fd8ff, side: THREE.DoubleSide, transparent: true, opacity: 0.35 }),
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 0.6;
      group.add(ring);

      // 状态光束（停枪时变红/灰）
      const beam = new THREE.Mesh(
        new THREE.CylinderGeometry(0.6, 0.6, 14, 8),
        new THREE.MeshBasicMaterial({ color: 0x66ff99, transparent: true, opacity: 0.55 }),
      );
      beam.position.y = 14;
      group.add(beam);

      this.gunGroup.add(group);
      this.gunMarkers.set(gun.id, { gunId: gun.id, group, beam });
    }
  }

  setGunStatus(gunId: string, status: GunStatus): void {
    const marker = this.gunMarkers.get(gunId);
    if (!marker) return;
    const mat = marker.beam.material as THREE.MeshBasicMaterial;
    if (status === 'on') {
      mat.color.setHex(0x66ff99);
      mat.opacity = 0.6;
    } else if (status === 'off-warm') {
      mat.color.setHex(0xff5252);
      mat.opacity = 0.45;
    } else {
      mat.color.setHex(0x888888);
      mat.opacity = 0.3;
    }
  }

  resetGunStatuses(): void {
    for (const { beam } of this.gunMarkers.values()) {
      const mat = beam.material as THREE.MeshBasicMaterial;
      mat.color.setHex(0x66ff99);
      mat.opacity = 0.55;
    }
  }

  /** 压雪路径折线 */
  buildGroomingPaths(passes: GroomingPass[], terrain: TerrainGrid, colorHex = 0xffd54f): void {
    this.clearGroup(this.pathGroup);
    for (const pass of passes) {
      const pts = pass.path.map((p) => new THREE.Vector3(p.x, this.elevationAt(terrain, p.x, p.z) + 2.5, p.z));
      const geo = new THREE.BufferGeometry().setFromPoints(pts);
      const mat = new THREE.LineDashedMaterial({ color: colorHex, dashSize: 8, gapSize: 5, linewidth: 2 });
      const line = new THREE.Line(geo, mat);
      line.computeLineDistances();
      this.pathGroup.add(line);
      // 影响带半透明管
      const tube = new THREE.Mesh(
        new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 64, pass.width / 2, 8, false),
        new THREE.MeshBasicMaterial({ color: colorHex, transparent: true, opacity: 0.08, side: THREE.DoubleSide }),
      );
      this.pathGroup.add(tube);
    }
  }

  /** 追加一条路径（草稿用，不清除已有路径） */
  appendGroomingPath(pass: GroomingPass, terrain: TerrainGrid, colorHex: number): void {
    const pts = pass.path.map((p) => new THREE.Vector3(p.x, this.elevationAt(terrain, p.x, p.z) + 2.5, p.z));
    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    const line = new THREE.Line(geo, new THREE.LineDashedMaterial({ color: colorHex, dashSize: 8, gapSize: 5 }));
    line.computeLineDistances();
    this.pathGroup.add(line);
    this.pathGroup.add(new THREE.Mesh(
      new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 64, pass.width / 2, 8, false),
      new THREE.MeshBasicMaterial({ color: colorHex, transparent: true, opacity: 0.12, side: THREE.DoubleSide }),
    ));
  }

  /** 雪厚缺口红色立柱 */
  showIssues(
    terrain: TerrainGrid,
    issues: { x: number; z: number; deficitWE: number }[],
    maxMarkers = 120,
  ): void {
    this.clearGroup(this.issueGroup);
    for (const issue of issues.slice(0, maxMarkers)) {
      const h = this.elevationAt(terrain, issue.x, issue.z);
      const pole = new THREE.Mesh(
        new THREE.CylinderGeometry(1.2, 1.2, 10 + Math.min(10, issue.deficitWE), 8),
        new THREE.MeshBasicMaterial({ color: 0xff1744, transparent: true, opacity: 0.85 }),
      );
      pole.position.set(issue.x, h + 8, issue.z);
      this.issueGroup.add(pole);
    }
  }

  clearIssues(): void {
    this.clearGroup(this.issueGroup);
  }

  private elevationAt(terrain: TerrainGrid, x: number, z: number): number {
    const col = Math.min(terrain.cols - 1, Math.max(0, Math.floor(x / terrain.cellSize)));
    const row = Math.min(terrain.rows - 1, Math.max(0, Math.floor(z / terrain.cellSize)));
    return terrain.elevation[idx(terrain, col, row)];
  }

  /** 把世界坐标吸附到地形表面（页面放枪时用） */
  snapToTerrain(terrain: TerrainGrid, x: number, z: number): { x: number; z: number; y: number } {
    const col = Math.min(terrain.cols - 1, Math.max(0, Math.floor(x / terrain.cellSize)));
    const row = Math.min(terrain.rows - 1, Math.max(0, Math.floor(z / terrain.cellSize)));
    const c = cellCenter(terrain, col, row);
    return { x: c.x, z: c.z, y: terrain.elevation[idx(terrain, col, row)] };
  }

  private clearGroup(group: THREE.Group): void {
    for (const child of [...group.children]) {
      group.remove(child);
      child.traverse((obj) => {
        if (obj instanceof THREE.Mesh || obj instanceof THREE.Line) {
          obj.geometry.dispose();
          const m = obj.material as THREE.Material | THREE.Material[];
          if (Array.isArray(m)) m.forEach((mm) => mm.dispose());
          else m.dispose();
        }
      });
    }
  }

  private resize(container: HTMLElement): void {
    const width = container.clientWidth;
    const height = container.clientHeight;
    if (width === 0 || height === 0) return;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
  }

  private animate = (): void => {
    requestAnimationFrame(this.animate);
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  };

  dispose(): void {
    this.resizeObserver?.disconnect();
    this.renderer.domElement.remove();
    this.renderer.dispose();
  }
}
