import hashlib
import threading
from collections.abc import Callable, Collection
from pathlib import Path
from typing import Any, Optional

import ml_quest
from ml_quest.data import data_stat
from ml_quest.parts import parts_of
from ml_quest.problem import data_location


class ListRows:
    """
    前に計算した一覧の行を残し, 変わっていない問題では使い回すクラス

    行の計算は, 問いと確認を全て求め直し, 配列のデータではファイルも読むので,
    1 件に 0.03〜0.3 秒かかる. 一覧は画面を移るたびに開くので, 問題が増えると
    待ち時間が長くなるため
    """

    def __init__(self) -> None:
        # 識別子ごとの (目印, 行) と, 同じ行を同時に計算しないための鍵
        self.kept: dict[str, tuple[str, dict[str, Any]]] = {}
        self.lock = threading.Lock()

    def row(
        self, place: Path, problem: dict[str, Any],
        make: Callable[[str, dict[str, Any]], dict[str, Any]]
    ) -> dict[str, Any]:
        """
        一覧の行を返す関数 (目印が前と同じなら, 前に計算した行)

        Parameters
        ----------
        place: Path
            問題の設定のディレクトリ (名前が識別子)
        problem: dict[str, Any]
            問題の設定
        make: Callable[[str, dict[str, Any]], dict[str, Any]]
            識別子と問題の設定から行を計算する関数

        Returns
        ----------
        row: dict[str, Any]
            一覧の行 (使い回すので, 受け取った側で書き換えない)
        """
        # 目印は計算の前に作る (計算の間にデータが変わったら, 次に計算し直す
        # ように)
        name = place.name
        mark = row_mark(place, problem)
        row = self.find(name, mark)
        if row is not None:
            return row
        with self.lock:
            row = self.find(name, mark)
            if row is None:
                row = make(name, problem)
                # 作れなかった値のある行は残さない (メモリの不足のように,
                # 問題を直さなくても次は作れることがあるため)
                if not row["failed"]:
                    self.kept[name] = (mark, row)

        return row

    def find(self, name: str, mark: str) -> Optional[dict[str, Any]]:
        """
        目印が同じ行を返す関数

        Parameters
        ----------
        name: str
            識別子
        mark: str
            今の目印

        Returns
        ----------
        row: Optional[dict[str, Any]]
            残してある行 (無いか, 目印が違えば None)
        """
        kept = self.kept.get(name)
        row = kept[1] if kept is not None and kept[0] == mark else None

        return row

    def forget_others(self, names: Collection[str]) -> None:
        """
        一覧に無い問題の行を捨てる関数

        Parameters
        ----------
        names: Collection[str]
            一覧にある問題の識別子

        Returns
        ----------
        None
        """
        for name in set(self.kept) - set(names):
            self.kept.pop(name, None)


def row_mark(place: Path, problem: dict[str, Any]) -> str:
    """
    一覧の行を計算し直すかを決める目印を返す関数

    行は, 問題の設定と, 入れたデータのファイルから決まる. 問題の設定は, 更新の
    時刻でなく中身で見る (読み込みは 1 件に 0.002 秒ほどで, 読んだ後に
    書き換わっても, 古い行を新しい設定の行とみなさないため)

    Parameters
    ----------
    place: Path
        問題の設定のディレクトリ
    problem: dict[str, Any]
        問題の設定

    Returns
    ----------
    mark: str
        設定の中身と, 段ごとのデータの場所と大きさと更新の時刻から作った
        16 進の文字
    """
    parts = ([ml_quest.part_problem(problem, index)
              for index in range(len(parts_of(problem)))]
             if ml_quest.is_chained(problem) else [problem])
    # コピーの場所はリンクをたどった形で書かれているので, 問題の場所もそろえる
    place = place.resolve()
    sources = [data_location(part) for part in parts]
    stats = [None if source is None else source_stat(place, Path(source))
             for source in sources]
    text = repr([problem, sources, stats])
    mark = hashlib.sha256(text.encode("utf-8", "surrogatepass")).hexdigest()

    return mark


def source_stat(place: Path, source: Path) -> Optional[list[Any]]:
    """
    データの大きさと更新の時刻を返す関数

    Parameters
    ----------
    place: Path
        問題の設定のディレクトリ
    source: Path
        データの場所

    Returns
    ----------
    stat: Optional[list[Any]]
        問題の中のコピーなら, その場所だけの大きさと更新の時刻. 問題の外の
        データなら, 中の全てのファイルの大きさと更新の時刻. 無ければ None
    """
    # 問題の中のコピーは, 入れるたびに新しい場所に作り, 後から書き換えない.
    # 写真が何万枚もあると, 全ての時刻を見るだけで 0.1 秒を超えるため
    if not source.is_relative_to(place):
        stat: Optional[list[Any]] = data_stat(source)
        return stat
    try:
        found = source.stat()
    except OSError:
        return None

    return [found.st_size, found.st_mtime_ns]
