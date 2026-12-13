"""
画面とバックエンドの文が, 前処理の手順の名前を書き写していないことを確認するテスト

名前は ML-EDA の STEP_NAMES にだけ置き, 画面は GET /api/names から読む.
書き写すと, ML-EDA の表を直したときに, 書き写した文だけが古い名前のまま残るため
"""

import re
from pathlib import Path

from ml_eda import STEP_NAMES

# リポジトリのルート
ROOT = Path(__file__).resolve().parents[2]

# 文を見るファイル (テストのファイルは, 画面に出た文を確かめるので除く)
SOURCES = [
    *sorted((ROOT / "backend" / "src").rglob("*.py")),
    *sorted(
        path for path in (ROOT / "frontend" / "src").rglob("*.ts*")
        if ".test." not in path.name
    ),
]


def test_no_step_name_copied() -> None:
    """
    文に手順の名前を「」で書き写していないかを確認する関数

    Returns
    ----------
    None
    """
    assert SOURCES
    copied = []
    for path in SOURCES:
        text = path.read_text(encoding="utf-8")
        for name in STEP_NAMES.values():
            if re.search(f"「{re.escape(name)}」", text):
                copied.append(f"{path.relative_to(ROOT)}: {name}")

    assert copied == []
