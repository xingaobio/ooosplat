import { useEffect, useState } from "react";
import type { MeasurementInput } from "../core/measure";
import { PRESETS, SAMPLE_PRODUCTS } from "../core/samples";
import type { Product } from "../core/sizing";

export interface PetState extends MeasurementInput {
  preset: string;
  colour: string;
  products: Product[];
  sampleProducts: boolean;
  productId?: string;
  /** 用户自己选的尺码；空表示用推荐尺码 */
  size?: string;
}

export function fromPreset(id: string): PetState {
  const preset = PRESETS.find(item => item.id === id) ?? PRESETS[0];
  return { preset: preset.id, shape: { ...preset.body }, coat: preset.coat, colour: preset.colour, manual: {}, tape: {}, outer: {}, products: SAMPLE_PRODUCTS, sampleProducts: true, productId: SAMPLE_PRODUCTS[0].id };
}

const KEY = "pet-fit-state-v1";

function load(): PetState {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as PetState | null;
    if (saved?.shape && saved.products?.length) return saved;
  } catch { /* 存储不可用或内容损坏时用默认值 */ }
  return fromPreset("shiba");
}

/** 只存在这台设备的浏览器里，不上传。照片不保存。 */
export function usePet() {
  const [pet, setPet] = useState(load);
  useEffect(() => { try { localStorage.setItem(KEY, JSON.stringify(pet)); } catch { /* 忽略 */ } }, [pet]);
  return [pet, setPet] as const;
}
