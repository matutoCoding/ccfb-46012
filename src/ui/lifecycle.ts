/**
 * 页面级生命周期注册。
 * 三维 WebGL 上下文、事件监听等在页面重建/切换时必须显式释放，
 * 每个页面把清理函数注册进来，路由在重建前统一执行。
 */
const disposers: (() => void)[] = [];

export function registerDisposer(fn: () => void): void {
  disposers.push(fn);
}

export function runDisposers(): void {
  while (disposers.length > 0) {
    const fn = disposers.pop()!;
    try {
      fn();
    } catch (err) {
      console.warn('页面清理失败', err);
    }
  }
}
