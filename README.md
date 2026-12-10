# 提灯夜游 · LANTERN 3D

单张 2D 静图，零 3D 建模，直接在浏览器里实现 **60 FPS 实时重打光、动态投影、3D 环绕、四通道 X-Ray 拆解与 58,101 粒子发光点云**。

在线体验：<https://lantern.xxcode.cc>

![提灯夜游 · LANTERN 3D](public/og-cover.jpg)

## 技术亮点

- **零依赖原生 WebGL2 引擎**：`320×180` 高密深度位移网格 + 14 步屏幕空间射线步进自阴影 + Cavity AO 凹缝环境光遮蔽 + 空气微尘光束。
- **跨模型资产管线**：高质量 2D 母图 + Nano Banana 3 像素级 1:1 对齐 2K Depth Map & OpenGL Tangent-Space Normal Map。
- **4 套电影光影剧本**：提灯夜游 / 赛博双色 / 日照移影 / 雷雨惊蛰。
- **一键出片工具**：内置 21 秒「三连大片」自动混剪运镜与 60 FPS Canvas 内录视频（`MediaRecorder`）。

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

## License

[MIT](LICENSE)
