# 重建服务

数据平台也用这里的代码，见 [../studio/README.md](../studio/README.md)。

收一段绕宠物拍的视频（或 20 张以上照片），返回转正的高斯泼溅模型。流程：FFmpeg 挑清楚的画面，COLMAP 算拍摄位置，DeepLab 和 GrabCut 抠出猫狗，Brush 训练，最后裁剪、转正、压缩。它直接调用这些引擎，不经过桌面应用，也不发送统计。

## 运行

需要 Python 3.12 以上、FFmpeg、Node，以及带 Vulkan 驱动的 NVIDIA 显卡。COLMAP 用显卡加速需要 580 以上的驱动。

```bash
npm ci && npm run setup:engines && npm run build:pet-fit
mkdir -p .cache/pet-fit-models
curl -fL -o .cache/pet-fit-models/deeplab_v3.tflite \
  https://storage.googleapis.com/mediapipe-models/image_segmenter/deeplab_v3/float32/latest/deeplab_v3.tflite
pip install -r pet-fit/server/requirements.txt
cd pet-fit/server && PETFIT_KEY=换成长口令 python -m petfit --host 0.0.0.0
```

服务同时提供网页，打开 `http://服务器:8000/` 即可。公网使用时必须在前面加 HTTPS，否则口令和照片都是明文。没有口令时只接受本机访问。

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `PETFIT_KEY` | 空 | 访问口令 |
| `PETFIT_DATA` | `.cache/pet-fit-server` | 任务和模型 |
| `PETFIT_GPU` | `auto` | COLMAP 是否用显卡，`1` 或 `0` |
| `PETFIT_FRAMES` / `PETFIT_LONG_EDGE` | 120 / 1280 | 画面数和长边像素 |
| `PETFIT_STEPS` / `PETFIT_MAX_SPLATS` | 7000 / 200000 | 训练步数和点数上限 |
| `PETFIT_KEEP_DAYS` | 7 | 模型保留天数 |

测试：`pip install -r requirements-dev.txt && python -m pytest`

## 隐私

照片会重新编码，去掉定位等信息。原始素材和中间文件在任务结束后立即删除，只留模型，到期自动清理。用户也可以随时删除。

## 限制

- 所有用户共用一个口令，只适合内部试用。正式上线要接用户账号，并限制每人的次数。
- 宠物走动会失败，并提示重拍。
- 单张或少量照片不能做几何重建，需要另接生成模型，而且结果只能看，不能用来量尺寸。
- 模型没有真实尺度，量尺寸前仍要用软尺或带卡片的照片给出背长。
