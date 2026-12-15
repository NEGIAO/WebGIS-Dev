/**
 * 体积云帧预算。
 *
 * 两条相互独立的约束，取更严的一条：
 *
 * 1. **分辨率上限**（`cloudResolutionScale`，由质量档给出）——画质选择。
 * 2. **像素预算**（`pixelBudget`）——硬件约束。体积云 raymarch 的成本与
 *    「绘制缓冲像素数 × 步数」成正比；而 Viewer 关闭了
 *    `useBrowserRecommendedResolution`，2× DPR 的 1080p 屏幕实际绘制
 *    3840×2160 ≈ 830 万像素，即使 0.55 缩放仍有 250 万像素进入 raymarch，
 *    这是「流畅档也卡」的主要原因。像素预算把云 pass 的绝对像素数钉在
 *    一个可承受的量级，与 DPR / 窗口尺寸解耦。
 *
 * 3. **自适应调节**（`adaptiveQuality`）在像素预算未触顶时按实际帧间隔微调。
 *
 * 本类不读取 GPU 计时（WebGL 无跨厂商可靠接口），只用帧间隔作为端到端代理，
 * 并显式忽略后台/断点造成的超长帧。
 */
export class CloudRenderBudget {
  /** 质量档给出的分辨率上限 */
  private ceiling = 1;
  /** 绝对分辨率缩放（含质量档上限，自适应在其间调整） */
  private scale = 1;
  /** 像素预算换算出的分辨率上限 */
  private pixelCap = 1;
  /** 当前绘制缓冲像素数 */
  private viewportPixels = 0;
  private pixelBudget = 0;
  private targetMs = 1000 / 60;
  private enabled = true;
  private signature = '';
  private average = 0;
  private elapsed = 0;
  private slowMs = 0;
  private fastMs = 0;
  private sinceChange = 0;

  configure(params: Record<string, unknown>) {
    const ceiling = Number(params.cloudResolutionScale);
    const target = Number(params.targetFps);
    const budget = Number(params.pixelBudget);
    const signature = `${params.quality}/${ceiling}/${target}/${params.adaptiveQuality}/${budget}`;
    if (signature === this.signature) return;
    this.signature = signature;
    this.ceiling = Number.isFinite(ceiling) ? Math.min(1, Math.max(0.25, ceiling)) : 1;
    this.scale = this.ceiling;
    this.pixelBudget = Number.isFinite(budget) && budget > 0 ? budget : 0;
    this.targetMs = 1000 / (Number.isFinite(target) ? Math.min(60, Math.max(24, target)) : 60);
    this.enabled = params.adaptiveQuality !== false;
    this.updatePixelCap();
    this.resetSamples();
  }

  /**
   * 更新绘制缓冲尺寸（每帧调用，内部按值去重）。
   * @param width 绘制缓冲宽（像素）
   * @param height 绘制缓冲高（像素）
   */
  setViewport(width: any, height: any) {
    const pixels = Math.max(0, Math.round(Number(width) || 0) * Math.round(Number(height) || 0));
    if (pixels === this.viewportPixels) return;
    this.viewportPixels = pixels;
    this.updatePixelCap();
  }

  private updatePixelCap() {
    if (!this.pixelBudget || !this.viewportPixels) {
      this.pixelCap = 1;
      return;
    }
    const ratio = Math.sqrt(this.pixelBudget / this.viewportPixels);
    // 下限 0.25 与管线 setCloudResolutionScale 的合法区间一致；
    // 超过 1 表示预算充足，交由质量档 ceiling 决定。
    this.pixelCap = Math.min(1, Math.max(0.25, ratio));
  }

  /** 实际下发给管线的分辨率缩放。 */
  get resolutionScale() {
    return Math.min(this.scale, this.pixelCap);
  }

  /** 诊断用：像素预算当前是否生效（UI 可据此提示「已按像素预算降采样」）。 */
  get pixelLimited() {
    return this.pixelCap < this.scale - 1e-6;
  }

  resetSamples() {
    this.average = this.elapsed = this.slowMs = this.fastMs = this.sinceChange = 0;
  }

  /** 使用实际帧间隔而非宣称 GPU 耗时；后台/断点/加载造成的长帧不参与预算。 */
  sample(frameMs: number): number | null {
    if (!this.enabled || !Number.isFinite(frameMs) || frameMs <= 0 || frameMs > 1000) {
      this.resetSamples();
      return null;
    }
    this.average = this.average ? this.average + (frameMs - this.average) * 0.08 : frameMs;
    this.elapsed += frameMs;
    this.sinceChange += frameMs;
    if (this.elapsed < 2000) return null;
    this.slowMs = this.average > this.targetMs * 1.18 ? this.slowMs + frameMs : 0;
    this.fastMs = this.average < this.targetMs * 1.03 ? this.fastMs + frameMs : 0;
    if (this.sinceChange < 4000) return null;
    // 像素预算已经触顶时不再叠加自适应降采样：此时降低 scale 对实际成本没有影响，
    // 只会让窗口放大后突然变糊。
    if (this.pixelLimited) {
      this.sinceChange = this.slowMs = this.fastMs = 0;
      return null;
    }
    const floor = Math.min(this.ceiling, 0.4);
    const before = this.resolutionScale;
    let next = this.scale;
    if (this.slowMs > 1000) next = Math.max(floor, Math.round((this.scale - 0.08) * 100) / 100);
    else if (this.fastMs > 6000) next = Math.min(this.ceiling, Math.round((this.scale + 0.04) * 100) / 100);
    if (Math.abs(next - this.scale) < 1e-3) {
      // 已在上限/下限：不重置计时器，否则会不断打断 fastMs 的恢复判定。
      return null;
    }
    this.scale = next;
    this.sinceChange = this.slowMs = this.fastMs = 0;
    const after = this.resolutionScale;
    return Math.abs(after - before) < 1e-3 ? null : after;
  }
}
