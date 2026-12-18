/**
 * 4K增强（默认关闭，用户在播放器控制栏或「播放与过滤」设置里开启）。
 *
 * 诚实说明：源站最高就是 1080P，这里不是真 4K。做的是本地 WebGL 单遍
 * unsharp 锐化（只锐亮度、增量钳制）+ 轻微对比/饱和，画面更通透利落，
 * 720P 源收益最明显。徽章继续显示真实画质，不拿增强冒充 4K。
 *
 * 原理：canvas 覆盖在 <video> 上，每帧把视频帧上传为纹理过一遍 fragment
 * shader 再画出来。video 已带 crossOrigin="anonymous"，直连（源站开 CORS
 * 才能播）与本站代理（带 ACAO）两条路径读帧都不被跨域挡，
 * 因此不需要为增强强制走代理烧流量。读帧失败（SecurityError）即静默回退。
 *
 * 保守设计（仿 volume-boost.ts）：
 * - 默认不接入：关闭时不创建 GL 上下文、不碰播放链路。
 * - 纯附加模块；WebGL 不可用 / context lost / CORS 读帧失败都回退原 video，
 *   并通过 onError 通知调用方提示一次、把开关拨回关闭。
 * - canvas 首帧成功绘制后才显示，避免黑闪盖住正在播的画面。
 * - 渲染分辨率不超过显示尺寸 × min(dpr, 2)，不渲染 3840 浪费性能/发热。
 * - 页面不可见暂停渲染；暂停播放时只在 seek/新帧时补画一帧。
 * - iPhone 原生全屏 / PiP / AirPlay 走系统播放器，canvas 不在其中，
 *   增强只在网页内 / 网页全屏有效（调用方负责全屏按钮的优先策略）。
 */
'use client';

/** 按源宽度定锐化强度：低清源强一点，1080P 克制（源多为重压缩，锐过头放大块效应） */
export function enhanceStrengthForWidth(videoWidth: number): number {
  if (!Number.isFinite(videoWidth) || videoWidth <= 0) return 0.5;
  if (videoWidth <= 854) return 0.85;
  if (videoWidth <= 1280) return 0.7;
  if (videoWidth <= 1920) return 0.45;
  return 0.25;
}

/** 对比/饱和提升随强度走：强度越高提升略多，但始终克制 */
export function enhanceColorForStrength(strength: number): { contrast: number; saturation: number } {
  const s = Math.min(1, Math.max(0, strength));
  return { contrast: 1 + 0.05 * s, saturation: 1 + 0.08 * s };
}

export interface EnhanceRect {
  /** canvas 在播放器内的 CSS 位置/尺寸 */
  left: number;
  top: number;
  width: number;
  height: number;
  /** canvas 后备像素尺寸（不超过显示尺寸 × dpr 上限） */
  pixelWidth: number;
  pixelHeight: number;
}

/**
 * 计算 canvas 覆盖区域：默认按视频宽高比 contain 居中（与 video 元素
 * letterbox 一致）；ArtPlayer 画幅比模式（object-fit: fill 拉伸）时铺满。
 */
export function computeEnhanceRect(
  playerWidth: number,
  playerHeight: number,
  videoWidth: number,
  videoHeight: number,
  devicePixelRatio: number,
  stretch = false
): EnhanceRect | null {
  if (playerWidth <= 0 || playerHeight <= 0) return null;
  let width = playerWidth;
  let height = playerHeight;
  if (!stretch && videoWidth > 0 && videoHeight > 0) {
    const scale = Math.min(playerWidth / videoWidth, playerHeight / videoHeight);
    width = Math.round(videoWidth * scale);
    height = Math.round(videoHeight * scale);
  }
  if (width <= 0 || height <= 0) return null;
  const dpr = Math.min(2, Math.max(1, devicePixelRatio || 1));
  return {
    left: Math.round((playerWidth - width) / 2),
    top: Math.round((playerHeight - height) / 2),
    width,
    height,
    pixelWidth: Math.max(1, Math.round(width * dpr)),
    pixelHeight: Math.max(1, Math.round(height * dpr)),
  };
}

const VERTEX_SHADER = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

// unsharp：只锐亮度，detail 钳制 ±0.12 防块效应/蚊噪被放大；再轻微对比+饱和。
// 用 WebGL1 语法（texture2D/gl_FragColor），WebGL2 上下文同样兼容。
const FRAGMENT_SHADER = `
precision mediump float;
varying vec2 v_uv;
uniform sampler2D u_tex;
uniform vec2 u_texel;
uniform float u_strength;
uniform float u_contrast;
uniform float u_saturation;
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
void main() {
  vec3 center = texture2D(u_tex, v_uv).rgb;
  float blur = (
    luma(texture2D(u_tex, v_uv + vec2(u_texel.x, 0.0)).rgb) +
    luma(texture2D(u_tex, v_uv - vec2(u_texel.x, 0.0)).rgb) +
    luma(texture2D(u_tex, v_uv + vec2(0.0, u_texel.y)).rgb) +
    luma(texture2D(u_tex, v_uv - vec2(0.0, u_texel.y)).rgb)
  ) * 0.25;
  float detail = clamp(luma(center) - blur, -0.12, 0.12);
  vec3 color = center + detail * u_strength;
  color = (color - 0.5) * u_contrast + 0.5;
  float gray = luma(color);
  color = mix(vec3(gray), color, u_saturation);
  gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
}
`;

export interface VideoEnhanceHandle {
  setEnabled(enabled: boolean): void;
  dispose(): void;
}


function compileShader(gl: WebGLRenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

class Handle implements VideoEnhanceHandle {
  private canvas: HTMLCanvasElement;
  private gl: WebGLRenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private texture: WebGLTexture | null = null;
  private uniforms: Record<string, WebGLUniformLocation | null> = {};
  private enabled = false;
  private disposed = false;
  private failed = false;
  private rafId = 0;
  private rvfcId = 0;
  private resizeObserver: ResizeObserver | null = null;
  private hasDrawn = false;

  constructor(
    private video: HTMLVideoElement,
    private onError: () => void
  ) {
    this.canvas = document.createElement('canvas');
    this.canvas.setAttribute('aria-hidden', 'true');
    // z-index 11：压在 video(10) 之上、控制栏/字幕之下；不拦截任何指针事件，
    // 点按播放/暂停、长按倍速等手势照常落到播放器表面。
    this.canvas.style.cssText =
      'position:absolute;z-index:11;pointer-events:none;display:none;background:#000;';
    video.insertAdjacentElement('afterend', this.canvas);
    this.canvas.addEventListener('webglcontextlost', this.onContextLost);
    this.canvas.addEventListener('webglcontextrestored', this.onContextRestored);
    document.addEventListener('visibilitychange', this.onVisibility);
    video.addEventListener('seeked', this.drawOnce);
    video.addEventListener('loadeddata', this.drawOnce);
    video.addEventListener('resize', this.onVideoResize);
    const parent = video.parentElement;
    if (parent && typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.layout());
      this.resizeObserver.observe(parent);
    }
  }

  setEnabled(enabled: boolean) {
    if (this.disposed) return;
    this.enabled = enabled;
    if (!enabled) {
      this.stopLoop();
      this.canvas.style.display = 'none';
      return;
    }
    if (this.failed) {
      this.onError();
      return;
    }
    if (!this.gl && !this.initGl()) {
      this.fail();
      return;
    }
    this.layout();
    this.startLoop();
    this.drawOnce();
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.enabled = false;
    this.stopLoop();
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.video.removeEventListener('seeked', this.drawOnce);
    this.video.removeEventListener('loadeddata', this.drawOnce);
    this.video.removeEventListener('resize', this.onVideoResize);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.canvas.removeEventListener('webglcontextlost', this.onContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onContextRestored);
    const gl = this.gl;
    if (gl) {
      if (this.texture) gl.deleteTexture(this.texture);
      if (this.program) gl.deleteProgram(this.program);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
    this.gl = null;
    this.canvas.remove();
  }

  private fail() {
    this.failed = true;
    this.enabled = false;
    this.stopLoop();
    this.canvas.style.display = 'none';
    this.onError();
  }

  private onContextLost = (e: Event) => {
    // preventDefault 允许浏览器稍后恢复上下文；恢复前先回退原 video
    e.preventDefault();
    this.stopLoop();
    this.canvas.style.display = 'none';
    this.hasDrawn = false;
  };

  private onContextRestored = () => {
    this.gl = null;
    this.program = null;
    this.texture = null;
    if (this.enabled && this.initGl()) {
      this.layout();
      this.startLoop();
      this.drawOnce();
    } else if (this.enabled) {
      this.fail();
    }
  };

  private onVisibility = () => {
    if (!this.enabled) return;
    if (document.visibilityState === 'hidden') {
      this.stopLoop();
    } else {
      this.startLoop();
      this.drawOnce();
    }
  };

  private onVideoResize = () => {
    this.layout();
    this.drawOnce();
  };

  private initGl(): boolean {
    try {
      const gl =
        (this.canvas.getContext('webgl2', { antialias: false, depth: false, stencil: false }) as
          | WebGLRenderingContext
          | null) ??
        this.canvas.getContext('webgl', { antialias: false, depth: false, stencil: false });
      if (!gl) return false;
      const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
      const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
      if (!vs || !fs) return false;
      const program = gl.createProgram();
      if (!program) return false;
      gl.attachShader(program, vs);
      gl.attachShader(program, fs);
      gl.linkProgram(program);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return false;
      gl.useProgram(program);

      const buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(
        gl.ARRAY_BUFFER,
        new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
        gl.STATIC_DRAW
      );
      const posLoc = gl.getAttribLocation(program, 'a_pos');
      gl.enableVertexAttribArray(posLoc);
      gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

      const texture = gl.createTexture();
      if (!texture) return false;
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);

      this.gl = gl;
      this.program = program;
      this.texture = texture;
      this.uniforms = {
        tex: gl.getUniformLocation(program, 'u_tex'),
        texel: gl.getUniformLocation(program, 'u_texel'),
        strength: gl.getUniformLocation(program, 'u_strength'),
        contrast: gl.getUniformLocation(program, 'u_contrast'),
        saturation: gl.getUniformLocation(program, 'u_saturation'),
      };
      gl.uniform1i(this.uniforms.tex, 0);
      return true;
    } catch {
      return false;
    }
  }

  /** 按播放器尺寸与视频宽高比摆好 canvas；画幅比拉伸模式下铺满 */
  private layout() {
    const parent = this.video.parentElement;
    if (!parent) return;
    const stretch = parent.hasAttribute('data-aspect-ratio');
    const rect = computeEnhanceRect(
      parent.clientWidth,
      parent.clientHeight,
      this.video.videoWidth,
      this.video.videoHeight,
      typeof window !== 'undefined' ? window.devicePixelRatio : 1,
      stretch
    );
    if (!rect) return;
    this.canvas.style.left = `${rect.left}px`;
    this.canvas.style.top = `${rect.top}px`;
    this.canvas.style.width = `${rect.width}px`;
    this.canvas.style.height = `${rect.height}px`;
    if (this.canvas.width !== rect.pixelWidth || this.canvas.height !== rect.pixelHeight) {
      this.canvas.width = rect.pixelWidth;
      this.canvas.height = rect.pixelHeight;
      this.hasDrawn = false;
      this.drawOnce();
    }
  }

  private startLoop() {
    this.stopLoop();
    if (!this.enabled || document.visibilityState === 'hidden') return;
    const tick = () => {
      if (!this.enabled || this.disposed) return;
      this.draw();
      this.schedule(tick);
    };
    this.schedule(tick);
  }

  private schedule(tick: () => void) {
    // rVFC 只在有新帧时触发（暂停自动停）；无 rVFC 的浏览器退回 rAF，
    // 暂停时 draw() 直接跳过，不空转上传纹理。
    if (typeof this.video.requestVideoFrameCallback === 'function') {
      this.rvfcId = this.video.requestVideoFrameCallback(tick);
    } else {
      this.rafId = requestAnimationFrame(tick);
    }
  }

  private stopLoop() {
    if (this.rafId) cancelAnimationFrame(this.rafId);
    if (this.rvfcId) this.video.cancelVideoFrameCallback?.(this.rvfcId);
    this.rafId = 0;
    this.rvfcId = 0;
  }

  /** 暂停/seek/切集后补画一帧（循环在暂停时不跑） */
  private drawOnce = () => {
    if (this.enabled && !this.disposed) this.draw(true);
  };

  private draw(force = false) {
    const gl = this.gl;
    const video = this.video;
    if (!gl || !this.enabled || this.disposed) return;
    if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
    if (!force && video.paused && this.hasDrawn) return;
    if (video.videoWidth <= 0 || video.videoHeight <= 0) return;
    try {
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
      const strength = enhanceStrengthForWidth(video.videoWidth);
      const { contrast, saturation } = enhanceColorForStrength(strength);
      gl.uniform2f(this.uniforms.texel, 1 / video.videoWidth, 1 / video.videoHeight);
      gl.uniform1f(this.uniforms.strength, strength);
      gl.uniform1f(this.uniforms.contrast, contrast);
      gl.uniform1f(this.uniforms.saturation, saturation);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    } catch {
      // CORS 读帧 SecurityError 等：回退原 video，不影响播放
      this.fail();
      return;
    }
    if (!this.hasDrawn) {
      this.hasDrawn = true;
      this.canvas.style.display = 'block';
    }
  }
}

/**
 * 给一个 video 元素挂上 4K增强。返回句柄（卸载时 dispose）；
 * 环境不支持时返回 null，播放器照常工作。默认不开启，调用 setEnabled(true) 才建 GL。
 */
export function attachVideoEnhance(
  video: HTMLVideoElement | null | undefined,
  onError: () => void
): VideoEnhanceHandle | null {
  if (!video || typeof document === 'undefined' || !video.parentElement) return null;
  try {
    return new Handle(video, onError);
  } catch {
    return null;
  }
}
