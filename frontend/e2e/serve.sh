#!/usr/bin/env bash
# 画面の E2E テスト (Playwright) 用に, 作業用の保存場所でアプリを起動する.
# 画面は pnpm build で作っておく
set -euo pipefail

cd "$(dirname "$0")"
WORK="$PWD/.work"
PORT="${E2E_PORT:-8795}"

# 前回の結果を消し, 保存場所を作業用のディレクトリにして決まったトークンで起動
rm -rf "$WORK"
mkdir -p "$WORK"
cd ../../backend

# 点群の問題に入れる, ML-EDA の合成の撮影と点群から書き出した小さなバージョン 2 のデータセット
uv run python - "$WORK" <<'PY'
import sys
from pathlib import Path

import ml_eda
from ml_eda import synthetic

work = Path(sys.argv[1])
synthetic.write_shape_captures(work / "raw_c", count=6, views=3,
                               size=(16, 16), points=64)
ml_eda.export_capture_clouds(
    work / "raw_c" / "captures", work / "raw_c" / "clouds",
    work / "clouds", split={"method": "random", "valid": 0.25, "seed": 0}
)

# 図形の写真の仕分けの問題に入れる, 種類ごとのフォルダに分けた小さな画像のフォルダ
import numpy as np
from ml_eda.synthetic import write_png

for kind in ("circle", "square"):
    (work / "shapes" / kind).mkdir(parents=True)
    yy, xx = np.mgrid[:16, :16]
    if kind == "circle":
        shape = (yy - 7.5) ** 2 + (xx - 7.5) ** 2 <= 36
    else:
        shape = (abs(yy - 7.5) <= 5) & (abs(xx - 7.5) <= 5)
    for index in range(4):
        image = np.where(shape, 120 + 40 * index, 20).astype(np.uint8)
        write_png(work / "shapes" / kind / f"{index}.png", image)
PY

# LLM のモデルは空の場所から探させる (入れてある PC でも, 入っていないときの画面を確かめるため)
HF_HOME="$WORK/hf" ML_PATHFINDER_HOME="$WORK/home" ML_PATHFINDER_TOKEN=e2e-token \
  exec uv run ml-pathfinder --port "$PORT"
