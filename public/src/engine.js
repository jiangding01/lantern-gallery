import { VERTEX_SHADER, FRAGMENT_SHADER } from "./shaders.js?v=9";

function createPerspective(fovRad, aspect, near, far) {
  const f = 1.0 / Math.tan(fovRad / 2);
  const nf = 1 / (near - far);
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0,
  ]);
}

function createLookAt(eye, target, up) {
  let zx = eye[0] - target[0];
  let zy = eye[1] - target[1];
  let zz = eye[2] - target[2];
  let zlen = Math.hypot(zx, zy, zz) || 1;
  zx /= zlen; zy /= zlen; zz /= zlen;

  let xx = up[1] * zz - up[2] * zy;
  let xy = up[2] * zx - up[0] * zz;
  let xz = up[0] * zy - up[1] * zx;
  let xlen = Math.hypot(xx, xy, xz) || 1;
  xx /= xlen; xy /= xlen; xz /= xlen;

  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;

  return new Float32Array([
    xx, yx, zx, 0,
    xy, yy, zy, 0,
    xz, yz, zz, 0,
    -(xx * eye[0] + xy * eye[1] + xz * eye[2]),
    -(yx * eye[0] + yy * eye[1] + yz * eye[2]),
    -(zx * eye[0] + zy * eye[1] + zz * eye[2]),
    1,
  ]);
}

// Portrait (9:16) reel for Douyin / Xiaohongshu, timed to the 99.4 BPM score: bar lines at
// 2.414s steps from -0.04s, drop at 24.10s, sub boom at 43.30s. Recorded via ?reel=portrait.
export const PORTRAIT_REEL_DURATION = 45.6;
const PR = { lantern: 4.79, orbit: 9.62, depth: 14.44, normal: 16.86, lit: 19.27, cyber: 24.10, watch: 31.34, presets: 33.76, points: 38.59, boom: 43.30 };

export class RelightEngine {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext("webgl2", {
      antialias: true,
      alpha: false,
      powerPreference: "high-performance",
      preserveDrawingBuffer: false,
    });
    if (!gl) {
      throw new Error("当前浏览器不支持 WebGL2，请使用最新版 Chrome / Edge / Safari。");
    }
    this.gl = gl;

    this.program = this._buildProgram(VERTEX_SHADER, FRAGMENT_SHADER);
    this._cacheUniforms();
    // Dense mesh for the relief surface: depth-gap facets (and their dark notches) follow the grid,
    // so a finer grid halves the stair-steps along figure silhouettes. The point cloud keeps its own
    // 320×180 grid (58,101 particles) so its look, cost and on-screen copy stay unchanged.
    this.mesh = this._buildGeometry(640, 360, true);
    this.points = this._buildGeometry(320, 180, false);

    // Active bound texture triplet
    this.textures = {
      color: this._createPlaceholderTex([30, 30, 36, 255]),
      depth: this._createPlaceholderTex([128, 128, 128, 255]),
      normal: this._createPlaceholderTex([128, 128, 255, 255]),
    };

    // GPU Texture cache per artwork id for zero-latency switching & 3-artwork showcase reel
    this.artworkCache = new Map();

    this.state = {
      aspect: 16 / 9,
      depthScale: 0.50,
      normalStrength: 1.45,
      lightIntensity: 2.55,
      specularPower: 0.50,
      ambient: 0.09,
      preset: 0,
      revealMode: 0,
      splitX: 0.5,
      useShadow: 1,
      flipNormalY: 0,
      isPoints: 0,
      pointSize: 3.4,
      lightning: 0,
      fade: 1.0,
      dustStyle: 0.0,
      quadPresets: 0, // 1: portrait reel 2×2 grid, one light preset per cell
    };

    this.cam = {
      yaw: 0,
      pitch: 0,
      dist: 2.68,
      targetYaw: 0,
      targetPitch: 0,
      targetDist: 2.68,
      parallaxX: 0,
      parallaxY: 0,
      // Pans eye and target together (portrait reel only; stays 0 elsewhere)
      panX: 0,
      panY: 0,
      targetPanX: 0,
      targetPanY: 0,
    };

    // Portrait reel fingertip ring opacity (0 = hidden)
    this.touch = { alpha: 0, target: 0 };

    this.light = {
      u: 0.5,
      v: 0.46,
      targetU: 0.5,
      targetV: 0.46,
    };

    // Cinema Tour orchestration (mode: "single" 16s | "reel" 21s across all 3 artworks)
    this.cinema = {
      active: false,
      mode: "single",
      startTime: 0,
      duration: 16.0,
      loop: true,
      savedState: null,
      artworksList: [],
      lastReelIdx: -1,
      onPhaseChange: null,
      onArtworkSwitch: null,
      onEnd: null,
    };

    this._lastTime = performance.now();
    this._elapsed = 0;
    this._nextStormBolt = 2.6;
    this._raf = null;

    this.renderSizeOverride = null;
    this.resize();
    window.addEventListener("resize", () => this.resize());
  }

  _compile(type, source) {
    const { gl } = this;
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(shader);
      gl.deleteShader(shader);
      throw new Error(`Shader compile error: ${log}`);
    }
    return shader;
  }

  _buildProgram(vsSrc, fsSrc) {
    const { gl } = this;
    const vs = this._compile(gl.VERTEX_SHADER, vsSrc);
    const fs = this._compile(gl.FRAGMENT_SHADER, fsSrc);
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error(`Program link error: ${gl.getProgramInfoLog(prog)}`);
    }
    return prog;
  }

  _cacheUniforms() {
    const { gl, program } = this;
    const names = [
      "uColorMap", "uDepthMap", "uNormalMap",
      "uResolution", "uProj", "uView", "uCamPos", "uLightUv",
      "uTime", "uAspect", "uDepthScale", "uNormalStrength",
      "uLightIntensity", "uSpecularPower", "uAmbient",
      "uSplitX", "uLightning", "uFade", "uDustStyle",
      "uPreset", "uRevealMode", "uUseShadow", "uFlipNormalY",
      "uIsPoints", "uPointSize", "uTouch",
    ];
    this.u = {};
    for (const name of names) {
      this.u[name] = gl.getUniformLocation(program, name);
    }
  }

  _buildGeometry(cols, rows, withIndices) {
    const { gl, program } = this;
    const vertCount = (cols + 1) * (rows + 1);
    const uvs = new Float32Array(vertCount * 2);
    let ptr = 0;
    for (let y = 0; y <= rows; y++) {
      const v = y / rows;
      for (let x = 0; x <= cols; x++) {
        uvs[ptr++] = x / cols;
        uvs[ptr++] = v;
      }
    }

    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);

    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, uvs, gl.STATIC_DRAW);

    const loc = gl.getAttribLocation(program, "aUv");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    let indexCount = 0;
    if (withIndices) {
      const indices = new Uint32Array(cols * rows * 6);
      let idx = 0;
      const stride = cols + 1;
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
          const a = y * stride + x;
          const b = a + 1;
          const c = a + stride;
          const d = c + 1;
          indices[idx++] = a;
          indices[idx++] = c;
          indices[idx++] = b;
          indices[idx++] = b;
          indices[idx++] = c;
          indices[idx++] = d;
        }
      }
      indexCount = indices.length;
      const ibo = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
    }

    gl.bindVertexArray(null);
    return { vao, vertCount, indexCount };
  }

  _createPlaceholderTex(rgba) {
    const { gl } = this;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(rgba));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  _createTextureFromImage(img) {
    const { gl } = this;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  _loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error(`加载纹理失败: ${src}`));
      img.src = src;
    });
  }

  async preloadArtwork(art) {
    if (this.artworkCache.has(art.id)) return this.artworkCache.get(art.id);
    const [cImg, dImg, nImg] = await Promise.all([
      this._loadImage(art.color),
      this._loadImage(art.depth),
      this._loadImage(art.normal),
    ]);
    const entry = {
      color: this._createTextureFromImage(cImg),
      depth: this._createTextureFromImage(dImg),
      normal: this._createTextureFromImage(nImg),
      aspect: cImg.naturalWidth / Math.max(1, cImg.naturalHeight),
    };
    this.artworkCache.set(art.id, entry);
    return entry;
  }

  async bindCachedArtwork(art) {
    const entry = await this.preloadArtwork(art);
    this.textures.color = entry.color;
    this.textures.depth = entry.depth;
    this.textures.normal = entry.normal;
    this.state.aspect = entry.aspect;
  }

  async loadCustomImages({ color, depth, normal }) {
    const [cImg, dImg, nImg] = await Promise.all([
      color ? this._loadImage(color) : Promise.resolve(null),
      depth ? this._loadImage(depth) : Promise.resolve(null),
      normal ? this._loadImage(normal) : Promise.resolve(null),
    ]);
    if (cImg) {
      this.textures.color = this._createTextureFromImage(cImg);
      this.state.aspect = cImg.naturalWidth / Math.max(1, cImg.naturalHeight);
    }
    if (dImg) this.textures.depth = this._createTextureFromImage(dImg);
    if (nImg) this.textures.normal = this._createTextureFromImage(nImg);
  }

  // Fixed drawing-buffer size (e.g. 1920x1080 while recording) independent of the window;
  // pass null to follow the window again.
  setRenderSize(size) {
    this.renderSizeOverride = size;
    this.resize();
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = this.renderSizeOverride?.width ?? Math.floor(window.innerWidth * dpr);
    const h = this.renderSizeOverride?.height ?? Math.floor(window.innerHeight * dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.gl.viewport(0, 0, w, h);
  }

  setPointerLight(normX, normY) {
    if (this.cinema.active) return;
    this.light.targetU = Math.max(0.02, Math.min(0.98, normX));
    this.light.targetV = Math.max(0.02, Math.min(0.98, normY));
    this.cam.parallaxX = (normX - 0.5) * 0.13;
    this.cam.parallaxY = (0.5 - normY) * 0.085;
  }

  orbitDelta(dx, dy) {
    if (this.cinema.active) return;
    // About ±35° / ±22°: past this the single image has little real surface left to show and the
    // occlusion gaps behind foreground figures dominate the frame
    this.cam.targetYaw = Math.max(-0.61, Math.min(0.61, this.cam.targetYaw - dx * 0.0045));
    this.cam.targetPitch = Math.max(-0.38, Math.min(0.38, this.cam.targetPitch + dy * 0.0045));
  }

  zoomDelta(deltaY) {
    if (this.cinema.active) return;
    this.cam.targetDist = Math.max(1.5, Math.min(4.6, this.cam.targetDist + deltaY * 0.0022));
  }

  resetCamera() {
    this.cam.targetYaw = 0;
    this.cam.targetPitch = 0;
    this.cam.targetDist = 2.68;
    this.cam.targetPanX = 0;
    this.cam.targetPanY = 0;
  }

  triggerLightning() {
    this.state.lightning = 1.0;
  }

  startCinemaTour({ mode = "single", loop = true, artworks = [], onPhaseChange, onArtworkSwitch, onEnd } = {}) {
    if (this.cinema.active) this.stopCinemaTour();
    this.cinema.active = true;
    this.cinema.mode = mode;
    this.cinema.loop = loop;
    this.cinema.duration = { reel: 21.0, portrait: PORTRAIT_REEL_DURATION }[mode] ?? 16.0;
    this.cinema.fired = new Set();
    this.cinema.startTime = this._elapsed;
    this.cinema.artworksList = artworks;
    this.cinema.lastReelIdx = -1;
    this.cinema.onPhaseChange = onPhaseChange;
    this.cinema.onArtworkSwitch = onArtworkSwitch;
    this.cinema.onEnd = onEnd;
    this.cinema.savedState = {
      revealMode: this.state.revealMode,
      splitX: this.state.splitX,
      isPoints: this.state.isPoints,
      preset: this.state.preset,
      depthScale: this.state.depthScale,
      normalStrength: this.state.normalStrength,
      lightIntensity: this.state.lightIntensity,
      specularPower: this.state.specularPower,
      ambient: this.state.ambient,
      dustStyle: this.state.dustStyle,
      pointSize: this.state.pointSize,
      quadPresets: this.state.quadPresets,
    };
  }

  stopCinemaTour() {
    if (!this.cinema.active) return;
    this.cinema.active = false;
    this.state.fade = 1.0;
    this.touch.target = 0;
    this.touch.alpha = 0;
    if (this.cinema.savedState) {
      Object.assign(this.state, this.cinema.savedState);
    }
    this.resetCamera();
    if (this.cinema.onEnd) this.cinema.onEnd();
  }

  _switchReelArtwork(idx) {
    if (this.cinema.lastReelIdx === idx) return;
    const art = this.cinema.artworksList[idx];
    if (!art) return;
    this.cinema.lastReelIdx = idx;
    const cached = this.artworkCache.get(art.id);
    if (cached) {
      this.textures.color = cached.color;
      this.textures.depth = cached.depth;
      this.textures.normal = cached.normal;
      this.state.aspect = cached.aspect;
    }
    Object.assign(this.state, art.defaults);
    this.cinema.onArtworkSwitch?.(idx);
  }

  _updateCinemaTour() {
    const rawElapsed = this._elapsed - this.cinema.startTime;
    if (!this.cinema.loop && rawElapsed >= this.cinema.duration) {
      this.stopCinemaTour();
      return;
    }
    const t = rawElapsed % this.cinema.duration;
    const ease = (x) => {
      const c = Math.max(0, Math.min(1, x));
      return c * c * (3 - 2 * c);
    };

    if (this.cinema.mode === "portrait" && this.cinema.artworksList.length >= 3) {
      this._updatePortraitReel(t, ease);
      return;
    }

    if (this.cinema.mode === "reel" && this.cinema.artworksList.length >= 3) {
      // 21-second viral 3-artwork showcase reel (7s each with smooth fade cuts)
      // Keep frame 0 of seg 0 at full brightness so X/social thumbnails never show a black first frame!
      const seg = Math.min(2, Math.floor(t / 7.0));
      const local = t - seg * 7.0;
      const fadeIn = seg === 0 ? 1.0 : Math.min(1.0, local / 0.42);
      const fadeOut = Math.min(1.0, (7.0 - local) / 0.42);
      this.state.fade = ease(Math.min(fadeIn, fadeOut));
      this._switchReelArtwork(seg);

      if (seg === 0) {
        // 0-7s: Dunhuang Grotto (Lantern sweep -> 3D orbit -> Depth/Normal X-Ray)
        this.state.isPoints = 0;
        if (local < 2.6) {
          const p = local / 2.6;
          this.state.revealMode = 0;
          this.light.targetU = 0.24 + 0.52 * ease(p);
          this.light.targetV = 0.44 + 0.12 * Math.sin(p * Math.PI * 2);
          this.cam.targetYaw = -0.06 + 0.18 * ease(p);
          this.cam.targetPitch = 0.04 * Math.sin(p * Math.PI);
          this.cam.targetDist = 2.58;
          this.cinema.onPhaseChange?.("01 敦煌石窟 · 提灯实时重打光");
        } else if (local < 4.8) {
          const p = (local - 2.6) / 2.2;
          this.state.revealMode = 2;
          this.state.splitX = 0.92 - 0.78 * ease(p);
          this.cam.targetYaw = 0.22 * Math.cos(p * Math.PI);
          this.cam.targetPitch = 0.07;
          this.cam.targetDist = 2.62;
          this.light.targetU = 0.48 + 0.18 * Math.sin(p * Math.PI);
          this.light.targetV = 0.46;
          this.cinema.onPhaseChange?.("01 敦煌石窟 · X-Ray 深度图揭秘");
        } else {
          const p = (local - 4.8) / 2.2;
          this.state.revealMode = 3;
          this.state.splitX = 0.14 + 0.78 * ease(p);
          this.cam.targetYaw = -0.18 + 0.24 * ease(p);
          this.cam.targetPitch = 0.03;
          this.cam.targetDist = 2.64;
          this.cinema.onPhaseChange?.("01 敦煌石窟 · X-Ray 法线图揭秘");
        }
      } else if (seg === 1) {
        // 7-14s: Cyber Rain Alley (Dual neon orbit -> 4-channel quad reveal)
        this.state.isPoints = 0;
        if (local < 4.2) {
          const p = local / 4.2;
          this.state.revealMode = 0;
          this.cam.targetYaw = -0.28 + 0.56 * ease(p);
          this.cam.targetPitch = 0.10 * Math.sin(p * Math.PI);
          this.cam.targetDist = 2.48 + 0.16 * Math.sin(p * Math.PI);
          this.light.targetU = 0.30 + 0.42 * ease(p);
          this.light.targetV = 0.48 + 0.12 * Math.cos(p * Math.PI * 2);
          this.cinema.onPhaseChange?.("02 雨夜深巷 · 赛博双色 3D 纵深环绕");
        } else {
          const p = (local - 4.2) / 2.8;
          this.state.revealMode = 4;
          this.cam.targetYaw = 0.22 * (1 - ease(p));
          this.cam.targetPitch = 0.04;
          this.cam.targetDist = 2.66;
          this.light.targetU = 0.55 + 0.2 * Math.sin(p * Math.PI);
          this.light.targetV = 0.46;
          this.cinema.onPhaseChange?.("02 雨夜深巷 · 四通道同屏拆解");
        }
      } else {
        // 14-21s: Open Baroque Pocket Watch (Metallic specular -> 3D Glowing Point Cloud -> Hero hold)
        if (local < 3.0) {
          const p = local / 3.0;
          this.state.isPoints = 0;
          this.state.revealMode = 0;
          this.cam.targetYaw = -0.22 + 0.40 * ease(p);
          this.cam.targetPitch = 0.12 * Math.sin(p * Math.PI);
          this.cam.targetDist = 2.52;
          this.light.targetU = 0.26 + 0.52 * ease(p);
          this.light.targetV = 0.42 + 0.15 * Math.sin(p * Math.PI * 2);
          this.cinema.onPhaseChange?.("03 开盖怀表 · 巴洛克金属实时流光");
        } else if (local < 5.6) {
          const p = (local - 3.0) / 2.6;
          this.state.isPoints = 1;
          this.state.revealMode = 0;
          this.cam.targetYaw = 0.28 - 0.56 * ease(p);
          this.cam.targetPitch = 0.16 * Math.sin(p * Math.PI);
          this.cam.targetDist = 2.58;
          this.light.targetU = 0.35 + 0.32 * Math.sin(p * Math.PI * 2);
          this.light.targetV = 0.44;
          this.cinema.onPhaseChange?.("03 开盖怀表 · 58,101 粒子 3D 发光点云");
        } else {
          const p = (local - 5.6) / 1.4;
          this.state.isPoints = 0;
          this.state.revealMode = 0;
          this.cam.targetYaw = -0.28 * (1 - ease(p));
          this.cam.targetPitch = 0;
          this.cam.targetDist = 2.65;
          this.light.targetU = 0.5;
          this.light.targetV = 0.46;
          this.cinema.onPhaseChange?.("单张 2D 图 · 实时 3D 重打光");
        }
      }
      return;
    }

    // Default 16-second single-artwork showcase
    this.state.fade = 1.0;
    if (t < 3.6) {
      const p = t / 3.6;
      this.state.revealMode = 0;
      this.state.isPoints = 0;
      this.state.preset = this.cinema.savedState.preset;
      this.light.targetU = 0.22 + 0.56 * ease(p);
      this.light.targetV = 0.44 + 0.14 * Math.sin(p * Math.PI * 2);
      this.cam.targetYaw = -0.08 + 0.16 * ease(p);
      this.cam.targetPitch = 0.03 * Math.sin(p * Math.PI);
      this.cam.targetDist = 2.58;
      this.cinema.onPhaseChange?.("提灯实时重打光 · 单张 2D 图");
    } else if (t < 7.5) {
      const p = (t - 3.6) / 3.9;
      this.state.revealMode = 0;
      this.state.isPoints = 0;
      this.cam.targetYaw = 0.32 * Math.sin(p * Math.PI * 2 - 0.4);
      this.cam.targetPitch = 0.13 * Math.sin(p * Math.PI);
      this.cam.targetDist = 2.50 + 0.16 * Math.cos(p * Math.PI * 2);
      this.light.targetU = 0.5 + 0.32 * Math.cos(p * Math.PI * 2);
      this.light.targetV = 0.42 + 0.16 * Math.sin(p * Math.PI * 2);
      this.cinema.onPhaseChange?.("真 3D 深度位移网格 + 实时动态投影");
    } else if (t < 11.4) {
      const p = (t - 7.5) / 3.9;
      this.cam.targetYaw = 0.10 * Math.cos(p * Math.PI);
      this.cam.targetPitch = 0.04;
      this.cam.targetDist = 2.66;
      this.light.targetU = 0.5 + 0.2 * Math.sin(p * Math.PI * 2);
      this.light.targetV = 0.45;
      if (p < 0.34) {
        this.state.revealMode = 2;
        this.state.splitX = 0.94 - ease(p / 0.34) * 0.80;
        this.cinema.onPhaseChange?.("X-Ray 揭秘 · Depth 深度图");
      } else if (p < 0.68) {
        this.state.revealMode = 3;
        this.state.splitX = 0.14 + ease((p - 0.34) / 0.34) * 0.74;
        this.cinema.onPhaseChange?.("X-Ray 揭秘 · Normal 法线图");
      } else {
        this.state.revealMode = 4;
        this.cinema.onPhaseChange?.("四通道同屏拆解 · 原图 | 深度 | 法线 | 3D 重打光");
      }
    } else if (t < 14.3) {
      const p = (t - 11.4) / 2.9;
      this.state.revealMode = 0;
      this.state.isPoints = 1;
      this.cam.targetYaw = -0.34 + 0.68 * ease(p);
      this.cam.targetPitch = 0.15 * Math.sin(p * Math.PI);
      this.cam.targetDist = 2.60;
      this.light.targetU = 0.35 + 0.3 * Math.sin(p * Math.PI * 2);
      this.light.targetV = 0.42;
      this.cinema.onPhaseChange?.("58,101 粒子 · 实时重打光 3D 点云");
    } else {
      const p = (t - 14.3) / 1.7;
      this.state.isPoints = 0;
      this.state.revealMode = 0;
      this.cam.targetYaw = 0.34 * (1 - ease(p));
      this.cam.targetPitch = 0;
      this.cam.targetDist = 2.68;
      this.light.targetU = 0.5;
      this.light.targetV = 0.46;
      this.cinema.onPhaseChange?.("Nano Banana 3 + Antigravity");
    }
  }

  _updatePortraitReel(t, ease) {
    const st = this.state;
    const cam = this.cam;
    const light = this.light;
    const seg = (a, b) => Math.max(0, Math.min(1, (t - a) / (b - a)));
    const label = (text) => this.cinema.onPhaseChange?.(text);
    let touch = 0;

    // Scene dips: fade to black in the pre-drop break, short dip between the alley and the watch
    let fade = 1;
    if (t > PR.cyber - 0.65 && t < PR.cyber) fade = 1 - ease((t - (PR.cyber - 0.65)) / 0.6);
    else if (t >= PR.cyber && t < PR.cyber + 0.2) fade = ease((t - PR.cyber) / 0.18);
    else if (t > PR.watch - 0.28 && t < PR.watch) fade = 1 - ease((t - (PR.watch - 0.28)) / 0.28);
    else if (t >= PR.watch && t < PR.watch + 0.25) fade = ease((t - PR.watch) / 0.25);
    st.fade = fade;
    const artIdx = t < PR.cyber ? 0 : t < PR.watch ? 1 : 2;
    this._switchReelArtwork(artIdx);
    const def = this.cinema.artworksList[artIdx].defaults ?? {};
    st.isPoints = 0;
    st.revealMode = 0;
    st.quadPresets = 0;
    // Re-derived every frame from the artwork defaults, so the per-shot multipliers below never compound
    st.ambient = def.ambient ?? st.ambient;
    st.lightIntensity = def.lightIntensity ?? st.lightIntensity;
    st.pointSize = this.cinema.savedState.pointSize;

    if (t < PR.lantern) {
      // Flat, unlit original: "this is just a photo"
      const p = seg(0, PR.lantern);
      st.revealMode = 1;
      st.splitX = -0.05;
      cam.targetYaw = 0;
      cam.targetPitch = 0;
      cam.targetDist = 2.95 - 0.2 * ease(p);
      cam.targetPanX = 0;
      cam.targetPanY = 0.05;
      light.targetU = 0.32;
      light.targetV = 0.5;
      label("P1 只是一张 2D 图片");
    } else if (t < PR.orbit) {
      // A gold seam wipes the photo into the lit relief, then the fingertip leads the lantern up to the face
      const p = seg(PR.lantern, PR.orbit);
      const wipe = seg(PR.lantern, PR.lantern + 1.15);
      st.revealMode = wipe < 1 ? 1 : 0;
      st.splitX = -0.05 + 1.12 * ease(wipe);
      const push = ease(seg(PR.lantern + 0.9, PR.orbit - 0.2));
      st.ambient *= 0.45;
      cam.targetYaw = 0.05 * Math.sin(p * Math.PI);
      cam.targetPitch = 0.03;
      cam.targetDist = 2.75 - 0.75 * push;
      cam.targetPanX = 0;
      cam.targetPanY = 0.05 + 0.22 * push;
      light.targetU = 0.32 + 0.3 * ease(seg(PR.lantern, PR.lantern + 2.2)) - 0.12 * ease(seg(PR.lantern + 2.4, PR.orbit - 0.4));
      light.targetV = 0.5 - 0.3 * push + 0.05 * Math.sin(p * Math.PI * 3);
      touch = t > PR.lantern + 0.5 && t < PR.orbit - 0.35 ? 1 : 0;
      label("P2 手指拖到哪，光就照到哪");
    } else if (t < PR.depth) {
      // Orbit across the grotto: foreground figures slide against the relief behind
      const p = seg(PR.orbit, PR.depth);
      cam.targetYaw = -0.46 + 0.92 * ease(p);
      cam.targetPitch = 0.08 * Math.sin(p * Math.PI);
      cam.targetDist = 2.4;
      cam.targetPanX = -0.42 + 0.84 * ease(p);
      cam.targetPanY = 0.12;
      light.targetU = 0.36 + 0.28 * ease(p);
      light.targetV = 0.42;
      label("P3 转动视角，前后景真实错位");
    } else if (t < PR.lit) {
      // X-Ray: depth sweeps in, hard switch to normals on the bar, normals sweep out to the lit relief
      cam.targetYaw = 0.12 * Math.cos(seg(PR.depth, PR.lit) * Math.PI);
      cam.targetPitch = 0.03;
      cam.targetDist = 2.62;
      cam.targetPanX = 0;
      cam.targetPanY = 0.08;
      light.targetU = 0.5 + 0.14 * Math.sin(seg(PR.depth, PR.lit) * Math.PI * 2);
      light.targetV = 0.44;
      if (t < PR.normal) {
        st.revealMode = 2;
        st.splitX = 1.05 - 1.1 * ease(seg(PR.depth, PR.depth + 1.6));
        label("P4 AI 推算的深度图");
      } else {
        st.revealMode = 3;
        st.splitX = -0.05 + 1.1 * ease(seg(PR.normal + 1.3, PR.lit));
        label("P5 再加一张法线图");
      }
    } else if (t < PR.cyber) {
      // Quiet bar before the drop: slow pull back with the lantern drifting low
      const p = seg(PR.lit, PR.cyber);
      cam.targetYaw = 0.1 * Math.sin(p * Math.PI);
      cam.targetPitch = 0.05;
      cam.targetDist = 2.55 + 0.35 * ease(p);
      cam.targetPanX = 0;
      cam.targetPanY = 0.05;
      light.targetU = 0.62 - 0.24 * ease(p);
      light.targetV = 0.4 + 0.16 * ease(p);
      label("P6 全部在浏览器里实时计算");
    } else if (t < PR.watch) {
      // Drop: rain alley, push down the street while the neon pair circles
      const p = seg(PR.cyber, PR.watch);
      cam.targetYaw = 0.22 * Math.sin(p * Math.PI * 1.5 - 0.5);
      cam.targetPitch = 0.05 + 0.05 * Math.sin(p * Math.PI);
      cam.targetDist = 2.8 - 0.6 * ease(seg(PR.cyber, PR.cyber + 4.0)) + 0.2 * ease(seg(PR.cyber + 4.6, PR.watch));
      cam.targetPanX = 0;
      cam.targetPanY = 0.02;
      light.targetU = 0.5 + 0.22 * Math.sin(p * Math.PI * 3);
      light.targetV = 0.48 + 0.1 * Math.cos(p * Math.PI * 2);
      label("P7 换一张图，换一种光");
    } else if (t < PR.points) {
      // Watch: fingertip sweeps the lantern over the gears, then the light presets change every half bar
      const p = seg(PR.watch, PR.points);
      cam.targetYaw = -0.22 + 0.44 * ease(p);
      cam.targetPitch = 0.06 * Math.sin(p * Math.PI);
      cam.targetDist = 2.28;
      cam.targetPanX = 0;
      cam.targetPanY = 0.02;
      if (t < PR.presets) {
        const q = seg(PR.watch, PR.presets);
        st.preset = 0;
        st.ambient *= 0.6;
        light.targetU = 0.3 + 0.4 * ease(q);
        light.targetV = 0.36 + 0.2 * Math.sin(q * Math.PI);
        touch = t > PR.watch + 0.35 && t < PR.presets - 0.45 ? 1 : 0;
        label("P8 金属高光随手指流动");
      } else {
        // Same watch, four light presets side by side in a 2×2 grid; lightning on the storm cell hits on the beat.
        // Keep revealMode 0 here: gl_FragCoord is not cell-local, so screen-space reveals would misplace.
        const q = seg(PR.presets, PR.points);
        st.quadPresets = 1;
        cam.targetDist = 2.62;
        light.targetU = 0.5 + 0.2 * Math.sin(q * Math.PI * 2);
        light.targetV = 0.42 + 0.08 * Math.cos(q * Math.PI * 2);
        for (const [key, at] of [["bolt1", PR.presets + 0.6], ["bolt2", PR.presets + 2.41], ["bolt3", PR.presets + 3.62]]) {
          if (t >= at && !this.cinema.fired.has(key)) {
            this.cinema.fired.add(key);
            st.lightning = 1.0;
          }
        }
        label("P9 四宫格 · 提灯 赛博 日光 雷雨");
      }
    } else if (t < PR.boom) {
      // Break before the boom: the watch dissolves into its point cloud
      const p = seg(PR.points, PR.boom);
      st.isPoints = 1;
      st.preset = 0;
      // Portrait frames sit closer than the landscape reel: bigger, brighter particles keep the cloud dense
      st.pointSize *= 1.45;
      st.lightIntensity *= 1.3;
      cam.targetYaw = 0.4 - 0.8 * ease(p);
      cam.targetPitch = 0.14 * Math.sin(p * Math.PI);
      cam.targetDist = 2.45;
      cam.targetPanX = 0;
      cam.targetPanY = 0;
      light.targetU = 0.4 + 0.24 * Math.sin(p * Math.PI * 2);
      light.targetV = 0.44;
      label("P10 58,101 个粒子");
    } else {
      // Boom: solid again, settle on the hero frame for the end card
      const p = seg(PR.boom, PORTRAIT_REEL_DURATION);
      st.preset = 0;
      cam.targetYaw = -0.12 * (1 - ease(p * 1.6));
      cam.targetPitch = 0;
      cam.targetDist = 2.6;
      cam.targetPanX = 0;
      cam.targetPanY = 0;
      light.targetU = 0.5;
      light.targetV = 0.42;
      label("P11 提灯夜游");
    }
    this.touch.target = touch;
  }

  // Project the light's spot on the relief to pixels (gl_FragCoord space) for the fingertip ring
  _setTouchUniform(proj, view) {
    const { gl, u } = this;
    const a = this.touch.alpha;
    // The ring is positioned in whole-canvas pixels, so it is meaningless inside the 2×2 cells
    if (a < 0.002 || this.state.quadPresets) {
      gl.uniform3f(u.uTouch, 0, 0, 0);
      return;
    }
    const p = [(this.light.u - 0.5) * 2 * this.state.aspect, (0.5 - this.light.v) * 2, 0.04, 1];
    const mul = (m, v) => [0, 1, 2, 3].map((r) => m[r] * v[0] + m[4 + r] * v[1] + m[8 + r] * v[2] + m[12 + r] * v[3]);
    const c = mul(proj, mul(view, p));
    const w = Math.max(c[3], 1e-3);
    gl.uniform3f(u.uTouch, (c[0] / w * 0.5 + 0.5) * this.canvas.width, (c[1] / w * 0.5 + 0.5) * this.canvas.height, a);
  }

  start() {
    if (this._raf) return;
    const loop = (now) => {
      const dt = Math.min(0.05, (now - this._lastTime) / 1000);
      this._lastTime = now;
      this._elapsed += dt;

      if (this.cinema.active) {
        this._updateCinemaTour();
      }

      if (this.state.preset === 3) {
        this._nextStormBolt -= dt;
        if (this._nextStormBolt <= 0) {
          this.state.lightning = 0.85 + Math.random() * 0.35;
          this._nextStormBolt = 2.8 + Math.random() * 3.8;
        }
      }
      this.state.lightning = Math.max(0, this.state.lightning - dt * 3.2);

      const k = 1 - Math.exp(-dt * 8.5);
      this.cam.yaw += (this.cam.targetYaw - this.cam.yaw) * k;
      this.cam.pitch += (this.cam.targetPitch - this.cam.pitch) * k;
      this.cam.dist += (this.cam.targetDist - this.cam.dist) * k;
      this.cam.panX += (this.cam.targetPanX - this.cam.panX) * k;
      this.cam.panY += (this.cam.targetPanY - this.cam.panY) * k;
      this.touch.alpha += (this.touch.target - this.touch.alpha) * (1 - Math.exp(-dt * 10.0));

      const lk = 1 - Math.exp(-dt * 14.0);
      this.light.u += (this.light.targetU - this.light.u) * lk;
      this.light.v += (this.light.targetV - this.light.v) * lk;

      this._render();
      this._raf = requestAnimationFrame(loop);
    };
    this._raf = requestAnimationFrame(loop);
  }

  _render() {
    const { gl, program, u, state } = this;
    const canvasAspect = this.canvas.width / Math.max(1, this.canvas.height);

    gl.clearColor(0.027, 0.031, 0.043, 1.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);

    if (state.isPoints) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    } else {
      gl.disable(gl.BLEND);
    }

    gl.useProgram(program);

    const effYaw = this.cam.yaw + (this.cinema.active ? 0 : this.cam.parallaxX);
    const effPitch = this.cam.pitch + (this.cinema.active ? 0 : this.cam.parallaxY);
    const r = this.cam.dist;

    const { panX, panY } = this.cam;
    const camX = r * Math.sin(effYaw) * Math.cos(effPitch) + panX;
    const camY = r * Math.sin(effPitch) + panY;
    const camZ = r * Math.cos(effYaw) * Math.cos(effPitch);

    // Landscape narrower than the artwork: widen FOV to keep the whole piece in frame.
    // Portrait (phones / tablets upright): "contain" would leave a thin strip between big
    // black bands, so frame the artwork to ~80% of the screen height and crop the sides
    // (pinch-out still zooms back to see more).
    let baseFov = 0.70;
    if (canvasAspect < 1) {
      baseFov = 0.88;
    } else if (canvasAspect < state.aspect) {
      baseFov = Math.min(1.16, 0.70 * (state.aspect / canvasAspect));
    }

    const proj = createPerspective(baseFov, canvasAspect, 0.1, 30.0);
    const view = createLookAt([camX, camY, camZ], [panX, panY, 0.04], [0, 1, 0]);

    gl.uniform2f(u.uResolution, this.canvas.width, this.canvas.height);
    gl.uniformMatrix4fv(u.uProj, false, proj);
    gl.uniformMatrix4fv(u.uView, false, view);
    gl.uniform3f(u.uCamPos, camX, camY, camZ);
    gl.uniform2f(u.uLightUv, this.light.u, this.light.v);

    gl.uniform1f(u.uTime, this._elapsed);
    gl.uniform1f(u.uAspect, state.aspect);
    gl.uniform1f(u.uDepthScale, state.depthScale);
    gl.uniform1f(u.uNormalStrength, state.normalStrength);
    gl.uniform1f(u.uLightIntensity, state.lightIntensity);
    gl.uniform1f(u.uSpecularPower, state.specularPower);
    gl.uniform1f(u.uAmbient, state.ambient);
    gl.uniform1f(u.uSplitX, state.splitX);
    gl.uniform1f(u.uLightning, state.lightning);
    gl.uniform1f(u.uFade, state.fade);
    gl.uniform1f(u.uDustStyle, state.dustStyle);
    gl.uniform1f(u.uPointSize, state.pointSize);
    this._setTouchUniform(proj, view);

    gl.uniform1i(u.uPreset, state.preset);
    gl.uniform1i(u.uRevealMode, state.revealMode);
    gl.uniform1i(u.uUseShadow, state.useShadow);
    gl.uniform1i(u.uFlipNormalY, state.flipNormalY);
    gl.uniform1i(u.uIsPoints, state.isPoints);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.textures.color);
    gl.uniform1i(u.uColorMap, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.textures.depth);
    gl.uniform1i(u.uDepthMap, 1);

    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.textures.normal);
    gl.uniform1i(u.uNormalMap, 2);

    const draw = () => {
      if (state.isPoints) {
        gl.bindVertexArray(this.points.vao);
        gl.drawArrays(gl.POINTS, 0, this.points.vertCount);
      } else {
        gl.bindVertexArray(this.mesh.vao);
        gl.drawElements(gl.TRIANGLES, this.mesh.indexCount, gl.UNSIGNED_INT, 0);
      }
      gl.bindVertexArray(null);
    };

    if (!state.quadPresets) {
      draw();
      return;
    }
    // 2×2 grid: each cell keeps the canvas aspect, so the same camera frames it identically.
    // Order (top-left, top-right, bottom-left, bottom-right): lantern, cyber, daylight, storm.
    const W = this.canvas.width;
    const H = this.canvas.height;
    const w = Math.floor(W / 2);
    const h = Math.floor(H / 2);
    gl.uniform2f(u.uResolution, w, h);
    for (const [x, y, preset] of [[0, h, 0], [w, h, 1], [0, 0, 2], [w, 0, 3]]) {
      gl.viewport(x, y, w, h);
      gl.uniform1i(u.uPreset, preset);
      draw();
    }
    gl.viewport(0, 0, W, H);
    // Thin gold seams between the cells
    const seam = Math.max(2, Math.round(H / 640));
    gl.enable(gl.SCISSOR_TEST);
    gl.clearColor(0.95, 0.8, 0.48, 1.0);
    gl.scissor(w - (seam >> 1), 0, seam, H);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.scissor(0, h - (seam >> 1), W, seam);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.disable(gl.SCISSOR_TEST);
  }
}
