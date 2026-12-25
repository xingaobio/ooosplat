# 量体试穿原型

手机优先的网页原型：调整狗的 3D 体型，从照片或扫描量尺寸，按毛发修正，再推荐胸背、衣服和项圈的尺码并试穿。它独立于仓库里的桌面应用，不发送统计。只有使用“拍视频自动建模”时才会把素材传到你自己的重建服务。

```bash
npm ci
npm run dev:pet-fit      # http://localhost:1430，第一次会下载并校验抠图模型
npm run build:pet-fit    # 输出到 .cache/pet-fit
npx vitest run pet-fit
```

## 结构

- `core/`：不依赖界面的计算，可以搬到 App 或服务端。
  - `body.ts` 自有参数化狗体，不使用 SMAL；`coat.ts` 毛发三层和软尺校准；`photo.ts` 卡片定尺度；`silhouette.ts` 从轮廓自动标点；`look.ts` 把照片的比例和毛色贴到狗体上；`scan.ts` 从点云量围度；`measure.ts` 合并各来源；`sizing.ts` 选码和 CSV；`garment.ts` 示意版型。
- `app/`：React 界面和 PlayCanvas 场景。`segment.ts` 在浏览器里抠图。
- `prepare.mjs`：把 LiteRT.js 运行时和 DeepLab v3 模型（都是 Apache-2.0）放到 `.cache/pet-fit-public/vision`。部署时它们和页面放在一起，约 25 MB，每台设备只会下载其中约 14 MB。
- `studio/`：猫狗数据平台的页面，见 [studio/README.md](studio/README.md)。
- `server/`：上传视频自动重建的服务，见 [server/README.md](server/README.md)。

## 规则

- 每个尺寸的来源优先级是软尺、照片或扫描、手动、示例体型。界面上的 ± 是两个标准差。
- 长毛和卷毛只有照片时，必须再量一次软尺胸围，否则不会给出“有把握”。
- 侧面照里的毛色只用于显示，不参与量尺寸。没有卡片或软尺时，照片只给出比例，尺寸仍标为示例值。
- 扫描没有真实尺度，要先用软尺或照片得到背长。
- 围度范围填的是“适合的身体尺寸”，不是成衣尺寸。

## 还不能当真的部分

- 体型、商品和尺码都是示例数据（`core/samples.ts`）。
- 毛厚和各项误差是初始经验值，还没有用真狗验证。
- 自动标点只适合站立、正侧面、看着前方的狗，标完要检查；卡片仍要手动点，且假定卡片和狗身在同一平面。
- 照片只有一面，模型左右两侧用同一张，背部和正面的花纹是拉伸出来的；耳朵和尾巴用标准形状。
- 3D 版型是示意，不是布料模拟。
- 重建服务只用合成视频在 CPU 上跑通过，还没有用显卡和真狗视频验证。
