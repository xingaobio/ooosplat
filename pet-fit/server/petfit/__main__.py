"""python -m petfit [--host 0.0.0.0] [--port 8000]"""
import argparse
import logging

import uvicorn

from .app import create_app
from .config import Config

parser = argparse.ArgumentParser(prog="petfit")
parser.add_argument("--host", default="127.0.0.1")
parser.add_argument("--port", type=int, default=8000)
args = parser.parse_args()
config = Config.from_env()
if args.host not in ("127.0.0.1", "localhost", "::1") and not config.key:
    parser.error("对外监听必须设置 PETFIT_KEY")
logging.basicConfig(level=logging.INFO)
# 不信任转发头，由 app.py 判断来源。
uvicorn.run(create_app(config), host=args.host, port=args.port, proxy_headers=False)
