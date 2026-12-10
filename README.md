# 提灯夜游 · LANTERN 3D

单张 2D 静图，零 3D 建模，直接在浏览器里实现 **60 FPS 实时重打光、动态投影、3D 环绕、四通道 X-Ray 拆解与 58,101 粒子发光点云**。

在线体验：<https://lantern.xxcode.cc> · 更新日志：[CHANGELOG.md](CHANGELOG.md)

![提灯夜游 · LANTERN 3D](public/og-cover.jpg)

## 技术亮点

- **零依赖原生 WebGL2 引擎**：`640×360` 高密深度位移网格（点云为 `320×180`） + 14 步屏幕空间射线步进自阴影 + Cavity AO 凹缝环境光遮蔽 + 空气微尘光束。
- **跨模型资产管线**：高质量 2D 母图 + Nano Banana 3 像素级 1:1 对齐 2K Depth Map & OpenGL Tangent-Space Normal Map。
- **4 套电影光影剧本**：提灯夜游 / 赛博双色 / 日照移影 / 雷雨惊蛰。
- **一键出片工具**：内置 21 秒「三连大片」自动混剪运镜与 60 FPS Canvas 内录视频（`MediaRecorder`，固定输出 1920×1080，与窗口大小无关）。地址加 `?reel=portrait` 时改录 45.6 秒的 1080×1920 竖屏短片，供抖音、小红书使用。

## 本地预览

```bash
npm run dev
# 访问 http://localhost:8188/
```

## 部署到 Cloudflare Workers（纯静态零成本）

本项目无后端 API 调用、无运行期密钥，使用 Cloudflare Workers Static Assets 静态托管（静态请求免费且不限流量）：

```bash
npx wrangler deploy
```

自定义域名在 `wrangler.jsonc` 的 `routes` 中配置（当前为 `lantern.xxcode.cc`）。

## 使用自定义图生成三通道资产

依赖 Python 3.10+ 与 Pillow（`pip install pillow`）。配置 `~/.env.ai`（`GEMINI_BASE_URL`、`GEMINI_API_KEY`、`GEMINI_IMAGE_MODEL`）后，把源图按 `scene1/001.png`、`scene2/001.png`、`scene3/004.png` 放进同一目录并运行：

```bash
python3 scripts/extract_maps.py --src-dir ./work/gallery
```

输出为 `public/assets/<scene>-{color,depth,normal}.webp`。替换资产后记得同步提升 `public/src/app.js` 中的 `?v=` 版本号，以绕过一年期的 immutable 缓存。

## 字体（自托管子集）

页面不依赖任何第三方字体 CDN，字体全部以 WOFF2 子集放在 `public/fonts/`（均为 SIL OFL 1.1）：

| 用途 | 字体 |
|---|---|
| 中文标题、展品名、字幕 | [霞鹜文楷 LXGW WenKai](https://github.com/lxgw/LxgwWenKai) Regular / Medium |
| 英文点缀 `LANTERN 3D` | [Cormorant Garamond](https://github.com/CatharsisFonts/Cormorant) SemiBold |
| 序号、数值、快捷键 | [JetBrains Mono](https://github.com/JetBrains/JetBrainsMono) Regular / Medium |
| 按钮等界面文字 | 系统字体（苹方 / HarmonyOS Sans / 微软雅黑等），不下载 |

子集只包含 `index.html` 与 `src/*.js` 中出现的字符。**修改页面文案后需重新生成**：从上面三个仓库的 Release 下载原始字体放进同一目录，然后运行：

```bash
python3 -m pip install fonttools brotli
python3 scripts/subset_fonts.py --src-dir ~/Downloads/fonts
```

再把 `public/styles.css` 里字体 URL 的 `?v=` 加 1（`/fonts/*` 是一年期 immutable 缓存）。

## 网站图标

- `public/favicon.svg`：浏览器标签页图标（源文件）。
- `public/favicon-32.png`、`public/apple-touch-icon.png`：分别由 `favicon.svg` 和 `scripts/icons/apple-touch-icon.svg` 导出，尺寸为 32×32 和 180×180。
- 修改图标后重新导出 PNG：在任意页面的浏览器控制台里，用 `new Image()` 加载 SVG，画到宽高分别为 32 和 180 的 `<canvas>` 上（`drawImage(img, 0, 0, size, size)`），再用 `canvas.toDataURL('image/png')` 导出保存。最后把 `index.html` 里三条图标链接的 `?v=` 都加 1。

## License

代码：[MIT](LICENSE)。字体：各自的 SIL OFL 1.1，见 `public/fonts/OFL-*.txt`。
