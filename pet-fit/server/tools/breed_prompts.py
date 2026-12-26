"""重新生成品种的文字向量。改了 pet-fit/reference/breeds.csv 的行或 prompt 列之后运行一次。

    pip install tokenizers
    python tools/breed_prompts.py 文字模型.onnx tokenizer.json

两个文件来自 https://huggingface.co/onnx-community/siglip2-base-patch16-224-ONNX（onnx/text_model.onnx 和 tokenizer.json）。
"""
import sys
from pathlib import Path

import numpy as np
import onnxruntime
from tokenizers import Tokenizer

sys.path.insert(0, str(Path(__file__).parents[1]))
from petfit.studio.breeds import breeds  # noqa: E402
from petfit.studio.recognise import PROMPTS  # noqa: E402

LENGTH = 64
tokenizer, net = Tokenizer.from_file(sys.argv[2]).compile(), onnxruntime.InferenceSession(sys.argv[1])
prompts = [breed.prompt for breed in breeds()]
ids = np.zeros((len(prompts), LENGTH), np.int64)
for row, prompt in zip(ids, prompts):
    found = tokenizer.encode(f"a photo of a {prompt}".lower()).ids[:LENGTH]
    row[: len(found)] = found
values = np.concatenate([net.run(["pooler_output"], {"input_ids": ids[i : i + 16]})[0] for i in range(0, len(ids), 16)])
np.savez_compressed(PROMPTS, prompts=np.array(prompts), values=(values / np.linalg.norm(values, axis=1, keepdims=True)).astype(np.float16))
print(f"{len(prompts)} 个品种，已写入 {PROMPTS}")
