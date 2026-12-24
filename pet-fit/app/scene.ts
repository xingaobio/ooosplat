import {
  Application, Asset, BLEND_NONE, BLEND_NORMAL, CULLFACE_NONE, Color, DEVICETYPE_WEBGL2, Entity, FILLMODE_NONE, FILTER_LINEAR, FILTER_LINEAR_MIPMAP_LINEAR,
  ADDRESS_CLAMP_TO_EDGE, ADDRESS_REPEAT, Mat4, Mesh, MeshInstance, PIXELFORMAT_RGBA8, PIXELFORMAT_SRGBA8, RESOLUTION_AUTO, Quat, SHADOW_PCF3_32F, StandardMaterial, Texture, TONEMAP_ACES, Vec3,
  calculateNormals, createGraphicsDevice, createSphere, type GSplatComponent, type Material,
} from "playcanvas";
import { configurePreviewRenderer } from "../../src/components/GaussianViewer/PreviewBackend";
import { alignToBody } from "../core/align";
import { Body, type BodyParams, type Mesh as BodyMesh } from "../core/body";
import type { CoatType, Dimension } from "../core/coat";
import { garmentPatches, loftFactor, patchMesh } from "../core/garment";
import { bodyPoints, photoMapping, type Look } from "../core/look";
import type { Product, SizeFit, Tightness } from "../core/sizing";

export const FIT_COLOURS: Record<Tightness, string> = { ok: "#1f9d78", edge: "#e8a317", tight: "#d63d3d", loose: "#3178d4" };

export interface SceneModel {
  body: BodyParams;
  coat: CoatType;
  loft: number;
  colour: string;
  /** 照片里的毛色花纹，只用于标准模型 */
  look?: Look;
  garment?: { product: Product; fit: SizeFit };
  /** body 标准模型；align 半透明身体加扫描，用来对齐；pet 只看扫描出来的宠物 */
  view: "body" | "align" | "pet";
}
export interface SplatPose { scale: number; yaw: number; pitch: number; roll: number; x: number; y: number; z: number }

type Surface = Pick<BodyMesh, "indices" | "columns" | "uvs"> & { positions: number[] | Float32Array; normals?: number[]; photo?: number[] };

export function eulerAngles([x, y, z, w]: [number, number, number, number]): Pick<SplatPose, "yaw" | "pitch" | "roll"> {
  const angles = new Quat(x, y, z, w).getEulerAngles();
  return { pitch: angles.x, yaw: angles.y, roll: angles.z };
}

const SHELLS: Record<CoatType, number> = { short: 5, double: 9, long: 10, curly: 10 };

function colourOf(hex: string, factor = 1): Color {
  const value = Number.parseInt(hex.slice(1), 16);
  return new Color(...[16, 8, 0].map(shift => Math.min(1, (((value >> shift) & 255) / 255) * factor)) as [number, number, number]);
}

export class PetScene {
  private readonly root = new Entity("pet");
  private readonly camera = new Entity("camera");
  private readonly sun = new Entity("sun");
  private readonly noise: Texture;
  private readonly observer: ResizeObserver;
  private readonly abort = new AbortController();
  private readonly pointers = new Map<number, { x: number; y: number }>();
  private materials: Material[] = [];
  private coatPhoto?: { look: Look; texture: Texture };
  private pending?: SceneModel;
  private splat?: { entity: Entity; asset: Asset };
  private yaw = 62;
  private pitch = 12;
  private zoom = 1;
  private size = 60;
  private middle = 30;
  private centre = 0;

  static async create(canvas: HTMLCanvasElement): Promise<PetScene> {
    const device = await createGraphicsDevice(canvas, { deviceTypes: [DEVICETYPE_WEBGL2], antialias: true });
    return new PetScene(canvas, new Application(canvas, { graphicsDevice: device }));
  }

  private constructor(private readonly canvas: HTMLCanvasElement, private readonly app: Application) {
    configurePreviewRenderer(app);
    app.graphicsDevice.maxPixelRatio = Math.min(2, window.devicePixelRatio);
    app.setCanvasFillMode(FILLMODE_NONE);
    app.setCanvasResolution(RESOLUTION_AUTO);
    app.autoRender = false;
    app.scene.ambientLight = new Color(0.52, 0.52, 0.56);
    this.camera.addComponent("camera", { clearColor: new Color(0, 0, 0, 0), fov: 32, nearClip: 1, farClip: 2000, toneMapping: TONEMAP_ACES });
    this.sun.addComponent("light", { type: "directional", intensity: 1.7, castShadows: true, shadowType: SHADOW_PCF3_32F, shadowDistance: 600, shadowResolution: 2048, shadowBias: 0.25, normalOffsetBias: 0.3 });
    this.sun.setLocalEulerAngles(48, 38, 0);
    const fill = new Entity("fill");
    fill.addComponent("light", { type: "directional", intensity: 0.5, color: new Color(0.85, 0.9, 1) });
    fill.setLocalEulerAngles(60, -130, 0);
    for (const entity of [this.camera, this.sun, fill, this.root]) app.root.addChild(entity);
    this.noise = furNoise(app);
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(canvas.parentElement ?? canvas);
    this.bindPointer();
    app.start();
    this.resize();
  }

  destroy() {
    this.abort.abort();
    this.observer.disconnect();
    this.removeSplat();
    this.app.destroy();
  }

  setView(yaw: number, pitch: number) { this.yaw = yaw; this.pitch = pitch; this.zoom = 1; this.placeCamera(); }

  /** 拖动滑块时一帧最多重建一次。 */
  update(model: SceneModel) {
    if (!this.pending) requestAnimationFrame(() => { const next = this.pending; this.pending = undefined; if (next && !this.abort.signal.aborted) this.rebuild(next); });
    this.pending = model;
  }

  private rebuild(model: SceneModel) {
    this.clear();
    const body = new Body(model.body), { backLength, height, neckGirth } = model.body;
    // 左边留尾巴，右边留脖子和头。
    this.size = Math.max(backLength * 1.3 + neckGirth, height * 1.7);
    this.centre = (neckGirth * 0.85 - backLength * 0.25) / 2;
    this.middle = height * 0.62;
    // 抬头的狗要连耳朵一起放进画面。
    let peak = 0;
    for (const { positions } of body.meshes()) for (let i = 1; i < positions.length; i += 3) peak = Math.max(peak, positions[i]);
    if (peak * 1.2 > this.size * 0.78) { this.size = (peak * 1.2) / 0.78; this.middle = peak * 0.5; }
    const patches = model.garment ? garmentPatches(model.garment.product, model.garment.fit.size, body) : [];
    const inner = model.view === "pet" ? [] : body.meshes(), solid = model.view === "body";
    if (this.splat) this.splat.entity.enabled = !solid;

    const look = solid ? model.look : undefined, picture = look && this.photoTexture(look), mapping = look && photoMapping(body, look);
    // 每根毛从根到梢用同一处的颜色，所以按贴身的那层取坐标。
    // 照片里的耳朵形状各不相同，模型的耳朵统一取头顶的颜色。
    const crown = look && mapping!(bodyPoints(body).crown.x, bodyPoints(body).crown.y * 0.97);
    const photos = inner.map(mesh => { const out: number[] = []; if (mapping) for (let i = 0; i < mesh.positions.length; i += 3) out.push(...(mesh.part === "ear" ? crown! : mapping(mesh.positions[i], mesh.positions[i + 1]))); return out; });
    const coat = (factor: number) => {
      const material = this.material(picture ? new Color(1, 1, 1).mulScalar(Math.min(1, factor)) : colourOf(model.colour, factor));
      if (picture) { material.diffuseMap = picture; material.diffuseMapUv = 1; material.update(); }
      return material;
    };
    const skin = coat(model.loft > 1 ? 0.72 : 0.95);
    // 耳朵没有毛层，直接用梢部的亮度。
    const ear = solid ? coat(1.05) : skin;
    if (!solid) { skin.opacity = 0.35; skin.blendType = BLEND_NORMAL; skin.depthWrite = false; skin.update(); }
    inner.forEach((mesh, k) => this.add({ ...mesh, photo: photos[k] }, mesh.part === "ear" ? ear : skin, solid));
    const curly = model.coat === "curly", tile = curly ? 0.09 : model.coat === "short" ? 0.2 : 0.12;
    // 只算最内和最外两层，中间各层按比例插值，法线共用。
    const outer = !solid ? [] : body.meshes((q, phi) => model.loft * loftFactor(patches, q, phi, backLength)).map(mesh => ({ ...mesh, normals: smoothNormals(mesh) }));
    const shells = SHELLS[model.coat];
    if (solid) for (let i = 1; i <= shells; i++) {
      const share = i / shells, fur = coat(0.72 + share * 0.42);
      fur.opacityMap = this.noise;
      fur.opacityMapChannel = "r";
      fur.opacityMapTiling.set(tile, tile * (model.coat === "long" ? 0.45 : 1));
      fur.alphaTest = 0.12 + share * 0.7;
      fur.blendType = BLEND_NONE;
      fur.update();
      outer.forEach((mesh, k) => {
        if (mesh.part === "ear") return;
        const from = inner[k].positions, positions = new Float32Array(from.length);
        for (let n = 0; n < positions.length; n++) positions[n] = from[n] + (mesh.positions[n] - from[n]) * share;
        this.add({ ...mesh, positions, photo: photos[k] }, fur, false);
      });
    }
    if (solid) {
      const { eyes, nose, radius } = body.face(), dark = this.material(new Color(0.035, 0.03, 0.03));
      dark.gloss = 0.85; dark.metalness = 0; dark.update();
      const lift = model.loft * 0.3;
      for (const eye of eyes) this.ball([eye[0] + lift, eye[1], eye[2] + Math.sign(eye[2]) * lift], radius * 0.9, dark);
      this.ball([nose[0] + lift, nose[1], nose[2]], radius * 1.35, dark);
    }
    for (const patch of patches) {
      const state = model.garment!.fit.tightness[patch.dimension] ?? "ok";
      const cloth = this.material(colourOf(FIT_COLOURS[state]));
      // 扫描的表面含蓬松的毛，商品要放到毛外面才看得见。
      const mesh = patchMesh(model.view === "pet" ? { ...patch, offset: patch.offset + model.loft + 1 } : patch, body);
      this.add({ ...mesh, columns: 0, uvs: [] }, cloth, true);
    }
    this.placeCamera();
  }

  async loadSplat(file: File): Promise<void> {
    const filename = file.name.toLowerCase();
    if (!filename.endsWith(".ply") && !filename.endsWith(".sog")) throw new Error("请选择 .ply 或 .sog 文件");
    const url = URL.createObjectURL(file);
    const asset = new Asset(file.name, "gsplat", { url, filename, contents: new Response(await file.arrayBuffer()) as unknown as ArrayBuffer }, { reorder: false } as object);
    try {
      await new Promise<void>((resolve, reject) => {
        asset.once("load", () => resolve());
        asset.once("error", (reason: string) => reject(new Error(`无法读取这个模型：${reason}`)));
        this.app.assets.add(asset);
        this.app.assets.load(asset);
      });
    } catch (error) {
      this.app.assets.remove(asset);
      throw error;
    } finally { URL.revokeObjectURL(url); }
    this.removeSplat();
    const entity = new Entity("scan");
    entity.addComponent("gsplat", { asset, unified: true } as Partial<GSplatComponent>);
    this.app.root.addChild(entity);
    this.splat = { entity, asset };
    // 泼溅的排序在后台线程完成，需要持续绘制。
    this.app.autoRender = true;
  }

  removeSplat() {
    if (!this.splat) return;
    this.splat.entity.destroy();
    this.app.assets.remove(this.splat.asset);
    this.splat.asset.unload();
    this.splat = undefined;
    this.app.autoRender = false;
    this.app.renderNextFrame = true;
  }

  /** 按稳健包围盒把扫描粗略放到身体上，剩下的由用户微调。trim 是两端当作漂浮点忽略的比例。 */
  guessPose(body: BodyParams, angles = { yaw: 0, pitch: 0, roll: 180 }, trim = 0.02): SplatPose {
    const points = this.splatPoints({ ...angles, scale: 1, x: 0, y: 0, z: 0 });
    const range = [0, 1, 2].map(axis => {
      const step = Math.max(1, Math.floor(points.length / 3 / 50000)), values: number[] = [];
      for (let i = axis; i < points.length; i += 3 * step) values.push(points[i]);
      values.sort((a, b) => a - b);
      return [values[Math.floor(values.length * trim)], values[Math.floor((values.length - 1) * (1 - trim))]];
    });
    // 按狗体模型从脚到耳尖的高度定大小，前后居中。
    const low = [Infinity, Infinity], high = [-Infinity, -Infinity];
    for (const { positions } of new Body(body).meshes()) for (let i = 0; i < positions.length; i += 3) for (const axis of [0, 1]) {
      low[axis] = Math.min(low[axis], positions[i + axis]); high[axis] = Math.max(high[axis], positions[i + axis]);
    }
    const scale = high[1] / Math.max(1e-6, range[1][1] - range[1][0]);
    return { ...angles, scale, x: (low[0] + high[0] - scale * (range[0][0] + range[0][1])) / 2, y: -scale * range[1][0], z: (-scale * (range[2][0] + range[2][1])) / 2 };
  }

  /** 在大致位置的基础上自动贴合身体模型。 */
  alignSplat(pose: SplatPose, body: BodyParams): SplatPose {
    const { scale, yaw, pitch, move, centre } = alignToBody(this.splatPoints(pose), new Body(body)), degrees = 180 / Math.PI;
    const turn = new Quat().setFromEulerAngles(0, 0, pitch * degrees).mul(new Quat().setFromEulerAngles(0, yaw * degrees, 0));
    const at = turn.transformVector(new Vec3(pose.x - centre[0], pose.y - centre[1], pose.z - centre[2])).mulScalar(scale);
    const angles = turn.mul(new Quat().setFromEulerAngles(pose.pitch, pose.yaw, pose.roll)).getEulerAngles();
    return { scale: pose.scale * scale, pitch: angles.x, yaw: angles.y, roll: angles.z, x: at.x + centre[0] + move[0], y: at.y + centre[1] + move[1], z: at.z + centre[2] + move[2] };
  }

  poseSplat(pose: SplatPose) {
    if (!this.splat) return;
    const { entity } = this.splat;
    entity.setLocalPosition(pose.x, pose.y, pose.z);
    entity.setLocalEulerAngles(pose.pitch, pose.yaw, pose.roll);
    entity.setLocalScale(pose.scale, pose.scale, pose.scale);
    this.app.renderNextFrame = true;
  }

  /** 扫描中心点，换算到身体坐标（厘米）。 */
  splatPoints(pose: SplatPose): Float32Array {
    const centres = (this.splat?.asset.resource as { centers?: Float32Array } | undefined)?.centers;
    if (!centres?.length) throw new Error("这个模型没有可读取的点");
    this.poseSplat(pose);
    const matrix = new Mat4().copy(this.splat!.entity.getWorldTransform()), point = new Vec3(), out = new Float32Array(centres.length);
    for (let i = 0; i < centres.length; i += 3) {
      matrix.transformPoint(point.set(centres[i], centres[i + 1], centres[i + 2]), point);
      out[i] = point.x; out[i + 1] = point.y; out[i + 2] = point.z;
    }
    return out;
  }

  private material(diffuse: Color): StandardMaterial {
    const material = new StandardMaterial();
    material.diffuse = diffuse;
    material.gloss = 0.25;
    material.useMetalness = true;
    material.metalness = 0;
    material.cull = CULLFACE_NONE;
    material.twoSidedLighting = true;
    material.update();
    this.materials.push(material);
    return material;
  }

  private photoTexture(look: Look): Texture {
    if (this.coatPhoto?.look === look) return this.coatPhoto.texture;
    this.coatPhoto?.texture.destroy();
    const texture = new Texture(this.app.graphicsDevice, { width: look.width, height: look.height, format: PIXELFORMAT_SRGBA8, levels: [new Uint8Array(look.rgba)], mipmaps: true, minFilter: FILTER_LINEAR_MIPMAP_LINEAR, magFilter: FILTER_LINEAR, addressU: ADDRESS_CLAMP_TO_EDGE, addressV: ADDRESS_CLAMP_TO_EDGE, anisotropy: 4 });
    this.coatPhoto = { look, texture };
    return texture;
  }

  private add(source: Surface, material: Material, shadow: boolean) {
    const mesh = new Mesh(this.app.graphicsDevice);
    mesh.setPositions(source.positions);
    mesh.setNormals(source.normals ?? smoothNormals(source));
    if (source.uvs.length) mesh.setUvs(0, source.uvs);
    if (source.photo?.length) mesh.setUvs(1, source.photo);
    mesh.setIndices(source.indices);
    mesh.update();
    this.attach(mesh, material, shadow);
  }

  private ball(at: number[], radius: number, material: Material) {
    this.attach(createSphere(this.app.graphicsDevice, { radius }), material, false).setLocalPosition(at[0], at[1], at[2]);
  }

  private attach(mesh: Mesh, material: Material, shadow: boolean): Entity {
    const entity = new Entity();
    entity.addComponent("render", { meshInstances: [new MeshInstance(mesh, material)], castShadows: shadow });
    this.root.addChild(entity);
    return entity;
  }

  private clear() {
    for (const child of [...this.root.children]) (child as Entity).destroy();
    for (const material of this.materials) material.destroy();
    this.materials = [];
  }

  private resize() {
    const box = this.canvas.parentElement!.getBoundingClientRect();
    if (box.width < 1 || box.height < 1) return;
    this.app.resizeCanvas(box.width, box.height);
    this.placeCamera();
  }

  private placeCamera() {
    const yaw = (this.yaw * Math.PI) / 180, pitch = (this.pitch * Math.PI) / 180;
    const aspect = Math.max(0.3, this.canvas.clientWidth / Math.max(1, this.canvas.clientHeight));
    const distance = ((this.size / Math.min(1.6, aspect)) / (2 * Math.tan((16 * Math.PI) / 180))) / this.zoom;
    const target = new Vec3(this.centre, this.middle, 0);
    this.camera.setPosition(target.x + Math.cos(yaw) * Math.cos(pitch) * distance, target.y + Math.sin(pitch) * distance, Math.sin(yaw) * Math.cos(pitch) * distance);
    this.camera.lookAt(target);
    this.app.renderNextFrame = true;
  }

  private bindPointer() {
    const { canvas, pointers } = this, signal = this.abort.signal;
    const spread = () => { const [a, b] = [...pointers.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
    canvas.addEventListener("pointerdown", event => { canvas.setPointerCapture(event.pointerId); pointers.set(event.pointerId, { x: event.clientX, y: event.clientY }); }, { signal });
    canvas.addEventListener("pointermove", event => {
      const last = pointers.get(event.pointerId);
      if (!last) return;
      const before = pointers.size === 2 ? spread() : 0;
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pointers.size === 2) this.zoom *= spread() / Math.max(1, before);
      else { this.yaw += (event.clientX - last.x) * 0.45; this.pitch += (event.clientY - last.y) * 0.35; }
      this.limit();
    }, { signal });
    for (const name of ["pointerup", "pointercancel"] as const) canvas.addEventListener(name, event => pointers.delete(event.pointerId), { signal });
    canvas.addEventListener("wheel", event => { event.preventDefault(); this.zoom *= Math.exp(-event.deltaY * 0.0012); this.limit(); }, { signal, passive: false });
    canvas.addEventListener("keydown", event => {
      const move: Record<string, [number, number, number]> = { ArrowLeft: [-10, 0, 1], ArrowRight: [10, 0, 1], ArrowUp: [0, 8, 1], ArrowDown: [0, -8, 1], "+": [0, 0, 1.15], "=": [0, 0, 1.15], "-": [0, 0, 0.87] };
      const step = move[event.key];
      if (!step) return;
      event.preventDefault();
      this.yaw += step[0]; this.pitch += step[1]; this.zoom *= step[2];
      this.limit();
    }, { signal });
  }

  private limit() {
    this.pitch = Math.min(85, Math.max(-25, this.pitch));
    this.zoom = Math.min(5, Math.max(0.5, this.zoom));
    this.placeCamera();
  }
}

function smoothNormals({ positions, indices, columns }: Pick<Surface, "positions" | "indices" | "columns">): number[] {
  const normals = calculateNormals(positions as number[], indices);
  // 每圈首尾重合，法线取平均才不会出现接缝。
  if (columns) for (let start = 0; start < normals.length; start += columns * 3) for (let axis = 0; axis < 3; axis++) {
    const a = start + axis, b = start + (columns - 1) * 3 + axis;
    normals[a] = normals[b] = (normals[a] + normals[b]) / 2;
  }
  return normals;
}

/** 毛发丝的高度图：越亮的点毛越长。 */
function furNoise(app: Application): Texture {
  const size = 256, data = new Uint8Array(size * size * 4);
  let seed = 11;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let k = 0; k < 5200; k++) {
    const cx = random() * size, cy = random() * size, peak = 90 + random() * 165, radius = 1.6 + random() * 1.6;
    for (let y = -4; y <= 4; y++) for (let x = -4; x <= 4; x++) {
      const px = (Math.floor(cx) + x + size) % size, py = (Math.floor(cy) + y + size) % size, d = Math.hypot(x, y) / radius;
      if (d >= 1.4) continue;
      const i = (py * size + px) * 4;
      data[i] = Math.max(data[i], peak * (1 - d / 1.4));
    }
  }
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  return new Texture(app.graphicsDevice, { width: size, height: size, format: PIXELFORMAT_RGBA8, levels: [data], mipmaps: true, minFilter: FILTER_LINEAR_MIPMAP_LINEAR, magFilter: FILTER_LINEAR, addressU: ADDRESS_REPEAT, addressV: ADDRESS_REPEAT, anisotropy: 4 });
}
