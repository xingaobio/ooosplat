import { describe as suite, expect, it } from "vitest";
import { checkFiles, describe, type Job } from "./reconstruct";

const limits = { maxFileBytes: 1000, maxFiles: 30 };
const photo = (i: number) => ({ name: `${i}.jpg`, size: 10, type: "image/jpeg" }), video = { name: "a.MOV", size: 900, type: "" };
const photos = (count: number) => Array.from({ length: count }, (_, i) => photo(i));

suite("上传前检查", () => {
  it("接受一段视频或足够的照片", () => {
    expect(checkFiles([video], limits)).toBeUndefined();
    expect(checkFiles(photos(20), limits)).toBeUndefined();
  });
  it.each([["没有文件", [], "请先选择"], ["混着传", [video, photo(1)], "只传一段视频"], ["照片不够", photos(3), "至少要 20 张"], ["照片太多", photos(31), "最多 30 张"], ["文件太大", [{ ...video, size: 2000 }], "不能超过"]])("%s时说明原因", (_, files, text) => expect(checkFiles(files, limits)).toContain(text));
});

suite("进度说明", () => {
  const job = { id: "", stage: "", progress: 0, error: "拍摄角度对不上", result: {} } as unknown as Job;
  it("显示排队、阶段和失败原因", () => {
    expect(describe({ ...job, state: "queued", ahead: 2 })).toContain("2 个");
    expect(describe({ ...job, state: "running", stage: "cutout" })).toContain("抠出宠物");
    expect(describe({ ...job, state: "failed" })).toBe("拍摄角度对不上");
  });
});
