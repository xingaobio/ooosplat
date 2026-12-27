"""python -m petfit.studio [--host 0.0.0.0] [--port 8010]"""
import argparse
import logging
import os
from dataclasses import replace
from pathlib import Path

import uvicorn

from ..config import REPO, Config
from .app import create_app
from .db import InUse

parser = argparse.ArgumentParser(prog="petfit.studio")
parser.add_argument("--host", default="127.0.0.1")
parser.add_argument("--port", type=int, default=8010)
args = parser.parse_args()
config = Config.from_env()
# 这里的数据要长期保存，所以不放在 .cache 里。
config = replace(config, data=Path(os.environ.get("PETFIT_STUDIO_DATA", Path.home() / "PetStudio")).expanduser().resolve(), max_file_bytes=4 * 1024**3)
if args.host not in ("127.0.0.1", "localhost", "::1") and not config.key:
    parser.error("让其他设备访问时必须设置 PETFIT_KEY")
logging.basicConfig(level=logging.INFO)
try:
    app = create_app(config, REPO / ".cache/pet-studio-cli/measure.mjs", REPO / ".cache/pet-studio")
except InUse:
    raise SystemExit("平台已经打开了，请直接用浏览器里的页面。如果找不到，关掉之前的窗口再启动。") from None
print(f"\n猫狗数据平台：http://localhost:{args.port}\n数据保存在：{config.data}\n", flush=True)
uvicorn.run(app, host=args.host, port=args.port, proxy_headers=False, access_log=False)
