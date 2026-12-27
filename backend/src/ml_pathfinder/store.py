import hashlib
import json
import re
import shutil
import threading
import time
import uuid
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, NamedTuple, Optional

import ml_quest
import yaml
from ml_quest.data import copy_data

from ml_pathfinder.environment import (
    ENVIRONMENT_DIR,
    find_environment,
    keep_environment,
    read_environment,
)

# 問題の設定の識別子の形 (保存場所の外を指せないように)
ID_PATTERN = re.compile(r"[0-9a-f]{12}")

# 読めない問題の設定のファイルのエラー
READ_ERRORS = (OSError, ValueError, yaml.YAMLError)

# 「答えない」を選んだ問いを置くファイル (問題の設定のディレクトリの中)
DECLINED_FILE = "declined.json"

# データのコピーを置くディレクトリ (問題の設定のディレクトリの中)
DATA_DIR = "data"

# 作っている途中の問題の設定のディレクトリの名前の頭 (一覧に出ない)
MAKING = ".making-"

# 作っている途中のディレクトリを, アプリが止まって残ったものとみなすまでの
# 秒数. 大きなデータを写している, ほかに起動したアプリのものを消さない長さ
LEFTOVER_SECONDS = 24 * 60 * 60

# 前の問題のデータの代わりに渡したデータの, 元になった場所の並びを書く項目
# (data の中). 使う人のファイルを消さないためだけに使う. origin に書くと,
# コピーが消えたときに元のデータの全ての行を読み, 評価に使う行まで学習に入る
# ため, 別の項目にする
TAKEN_FROM = "taken_from"


class PassedData(NamedTuple):
    # 前の問題のデータの代わりに渡すファイル (絶対パス) と, ML-EDA の読み方の
    # 設定 (None なら推定のまま)
    path: Path
    options: Optional[dict[str, Any]]


class PassedDataError(ValueError):
    """代わりに渡されたデータを読めないときのエラー"""


class Store:
    def __init__(
        self, problems_dir: Path,
        check: Optional[Callable[[dict[str, Any]], None]] = None
    ):
        # 問題の設定の保存場所を保存
        self.problems_dir = problems_dir
        # 保存の前の確認 (断るときは例外を出す)
        self.check = check
        self.lock = threading.Lock()

    def place(self, problem_id: str) -> Path:
        """
        問題の設定のディレクトリを返す関数

        Parameters
        ----------
        problem_id: str
            識別子

        Returns
        ----------
        path: Path
            ディレクトリ

        Raises
        ----------
        KeyError
            形の違う識別子か, 無い問題の設定の場合
        """
        # 識別子の形と, ファイルの有無
        if not ID_PATTERN.fullmatch(problem_id):
            raise KeyError(problem_id)
        path = self.problems_dir / problem_id
        if not (path / "problem.yaml").is_file():
            raise KeyError(problem_id)

        return path

    def list_all(self) -> list[tuple[str, Any]]:
        """
        問題の設定を, 更新の新しい順に返す関数

        Parameters
        ----------
        None

        Returns
        ----------
        items: list[tuple[str, Any]]
            識別子と問題の設定の組 (読めないファイルは問題の設定の代わりに
            読めない理由の例外)
        """
        # 保存場所が無ければ空
        items: list[tuple[str, Any]] = []
        if not self.problems_dir.is_dir():
            return items
        for child in self.problems_dir.iterdir():
            if not ID_PATTERN.fullmatch(child.name) or not (
                child / "problem.yaml"
            ).is_file():
                continue
            try:
                items.append((child.name, ml_quest.load_problem(child)))
            except READ_ERRORS as error:
                items.append((child.name, error))
        items.sort(key=updated_of, reverse=True)

        return items

    def load(self, problem_id: str) -> dict[str, Any]:
        """
        問題の設定を読む関数

        Parameters
        ----------
        problem_id: str
            識別子

        Returns
        ----------
        problem: dict[str, Any]
            問題の設定
        """
        # 場所の確認と読み込み
        problem: dict[str, Any] = ml_quest.load_problem(
            self.place(problem_id)
        )

        return problem

    def load_versioned(
        self, problem_id: str
    ) -> tuple[dict[str, Any], str, Optional[int]]:
        """
        問題の設定と, 同じ中身のハッシュ値と, ファイルに書いてあるバージョンを
        読む関数

        他のアプリが読む間に書き換えても, 中身とハッシュ値がずれないように,
        読む前と後のハッシュ値が同じになるまで読み直す (保存は置き換えなので,
        書きかけは読まない)

        Parameters
        ----------
        problem_id: str
            識別子

        Returns
        ----------
        loaded: tuple[dict[str, Any], str, Optional[int]]
            問題の設定 (バージョン 1 は ML-Quest がバージョン 2 に移したもの),
            中身の sha256 の 16 進, ファイルに書いてあるバージョン
        """
        # 前後のハッシュ値が同じ読み込み (書き換えが続けば最後の読み込み)
        before = self.version(problem_id)
        for _ in range(3):
            problem = self.load(problem_id)
            written = self.file_version(problem_id)
            after = self.version(problem_id)
            if after == before:
                break
            before = after
        loaded = (problem, before, written)

        return loaded

    def file_version(self, problem_id: str) -> Optional[int]:
        """
        問題の設定のファイルに書いてあるバージョンを返す関数

        ML-Quest はバージョン 1 を読むとバージョン 2 に移すので,
        ファイルがまだバージョン 1 かを画面に出すため

        Parameters
        ----------
        problem_id: str
            識別子

        Returns
        ----------
        written: Optional[int]
            format_version の値 (数でなければ None)
        """
        # 移す前の YAML のバージョンの欄
        path = self.place(problem_id) / "problem.yaml"
        raw = yaml.safe_load(path.read_text(encoding="utf-8"))
        value = raw.get("format_version") if isinstance(raw, dict) else None
        written = value if isinstance(value, int) and not isinstance(
            value, bool
        ) else None

        return written

    def version(self, problem_id: str) -> str:
        """
        問題の設定のファイルの中身のハッシュ値を返す関数

        他のアプリ (ML-Fathom の反映など) が書き換えたことに画面が
        気付くため. 更新の時刻は秒の単位なので中身で

        Parameters
        ----------
        problem_id: str
            識別子

        Returns
        ----------
        version: str
            中身の sha256 の 16 進
        """
        # ファイルの中身の要約
        path = self.place(problem_id) / "problem.yaml"
        version = hashlib.sha256(path.read_bytes()).hexdigest()

        return version

    def create(
        self, problem: dict[str, Any], numbered: bool = False
    ) -> str:
        """
        新しい問題の設定を置く関数

        Parameters
        ----------
        problem: dict[str, Any]
            問題の設定
        numbered: bool
            一覧に同じ名前があれば, 名前に番号を付けるか (テスト用の問題の設定のコピー)

        Returns
        ----------
        problem_id: str
            識別子
        """
        # 重ならない識別子のディレクトリ (名前は保存と同じ鍵の中で決め,
        # 同時に作っても番号が重ならないように)
        with self.lock:
            if numbered:
                problem = {
                    **problem,
                    "name": free_name(problem["name"], self.names()),
                }
            problem_id = uuid.uuid4().hex[:12]
            place = self.problems_dir / problem_id
            place.mkdir(parents=True)
            ml_quest.save_problem(problem, place / "problem.yaml")

        return problem_id

    def create_next(
        self, previous_id: str, problem: dict[str, Any],
        passed: Optional[PassedData] = None,
        environment: Optional[Path] = None
    ) -> str:
        """
        前の問題のデータと環境のコピーと「答えない」の記録を写して, 次の
        問いの問題の設定を作る関数

        データは読み直さずにファイルのまま写し, 前の問題の中を指す場所だけを
        書き換える. 使う人の元のファイルの場所は変えない (書き出した
        フォルダを消すときに, 元のファイルのあるフォルダを残す判断に使う
        ため). 代わりのデータを渡されたら, 前のコピーは写さずにそれを入れる

        Parameters
        ----------
        previous_id: str
            前の問題の識別子
        problem: dict[str, Any]
            次の問いの問題の設定 (データの場所は前の問題のまま)
        passed: Optional[PassedData] = None
            前の問題のデータの代わりに渡すデータ (段に分けていない問題だけ)
        environment: Optional[Path] = None
            引き継ぐ環境のコピーを置いた, 実験の中のディレクトリ (無ければ
            前の問題から探す)

        Returns
        ----------
        problem_id: str
            識別子

        Raises
        ----------
        KeyError
            前の問題が無い場合 (写している途中で消えた場合も)
        PassedDataError
            代わりのデータを読めない場合
        OSError
            写せない場合 (写している途中で前の問題のデータが外されたか,
            替えられた場合も)
        ValueError
            ディスクの空きが足りない場合
        """
        # 一覧に出ない名前で作り, 全て写し終えてから識別子の名前に変える
        # (途中で止まっても, 半分だけの問題が一覧に残らないように)
        previous = self.place(previous_id)
        self.clear_unfinished()
        problem_id = uuid.uuid4().hex[:12]
        place = self.problems_dir / problem_id
        making = self.problems_dir / f"{MAKING}{uuid.uuid4().hex}"
        making.mkdir()
        try:
            if passed is not None:
                problem = with_passed(problem, passed, previous,
                                      making / DATA_DIR)
            names = used_copies(problem, previous)
            for name in names:
                copy_data(previous / DATA_DIR / name, making / DATA_DIR)
            declined = previous / DECLINED_FILE
            if declined.is_file():
                shutil.copy2(declined, making / DECLINED_FILE)
            found = (find_environment(self.load(previous_id), previous)
                     if environment is None
                     else read_environment(environment))
            if found is not None:
                keep_environment(found, making / ENVIRONMENT_DIR)

            # 写し終えたときに前の問題が同じコピーを指していれば, 写している間に
            # 外されていない
            if not named_copies(problem, previous) <= named_copies(
                self.load(previous_id), previous
            ):
                raise OSError("写している間に前の問題のデータが替わりました")
            moved = moved_paths(problem, previous, place)
            moved = moved_paths(moved, making, place)
            for name in names:
                # データのディレクトリがリンクなら, 場所はリンクの先で書かれる
                moved = moved_paths(moved, previous / DATA_DIR / name,
                                    place / DATA_DIR / name)
            ml_quest.save_problem(moved, making / "problem.yaml")
            making.rename(place)
        finally:
            shutil.rmtree(making, ignore_errors=True)

        return problem_id

    def clear_unfinished(self) -> None:
        """
        次の問いの問題を作っている途中でアプリが止まり, 残ったディレクトリを
        消す関数

        Parameters
        ----------
        None

        Returns
        ----------
        None
        """
        # 新しいものは, 今作っている途中のことがあるので残す
        limit = time.time() - LEFTOVER_SECONDS
        for child in self.problems_dir.glob(f"{MAKING}*"):
            try:
                old = child.lstat().st_mtime < limit
            except OSError:
                continue
            if old and child.is_dir() and not child.is_symlink():
                shutil.rmtree(child, ignore_errors=True)

    def names(self) -> set[str]:
        """
        一覧の問題の設定の名前を返す関数

        Parameters
        ----------
        None

        Returns
        ----------
        names: set[str]
            名前 (読めないファイルと, 名前が文字列でないものは除く)
        """
        # 保存場所の全ての名前
        names = {
            problem["name"]
            for _, problem in self.list_all()
            if isinstance(problem, dict)
            and isinstance(problem.get("name"), str)
        }

        return names

    def save(self, problem_id: str, problem: dict[str, Any]) -> dict[str, Any]:
        """
        問題の設定を書き直す関数

        Parameters
        ----------
        problem_id: str
            識別子
        problem: dict[str, Any]
            問題の設定

        Returns
        ----------
        saved: dict[str, Any]
            更新の時刻を入れた問題の設定
        """
        # 開けなくなる問題の設定は書かない
        if self.check is not None:
            self.check(problem)
        # 書き換えは 1 つずつ
        with self.lock:
            place = self.place(problem_id)
            saved: dict[str, Any] = ml_quest.save_problem(
                problem, place / "problem.yaml"
            )

        return saved

    def declined(self, problem_id: str) -> list[str]:
        """
        流れで問う任意の問いのうち, 「答えない」を選んだ問いを返す関数

        答えではないので問題の設定のファイルには書かず, 同じディレクトリの
        declined.json に置く (問題の画面と「次にすること」が同じ問いを
        飛ばすため). 読めないファイルは選んでいないものとする

        Parameters
        ----------
        problem_id: str
            識別子

        Returns
        ----------
        ids: list[str]
            問いの識別子 (選んだ順)
        """
        # 読めなければ空
        path = self.place(problem_id) / DECLINED_FILE
        try:
            value = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return []
        ids = ([item for item in value if isinstance(item, str)]
               if isinstance(value, list) else [])

        return ids

    def decline(self, problem_id: str, question_id: str) -> list[str]:
        """
        流れで問う任意の問いに「答えない」を選んだことを記録する関数

        Parameters
        ----------
        problem_id: str
            識別子
        question_id: str
            問いの識別子

        Returns
        ----------
        ids: list[str]
            記録した後の問いの識別子
        """
        # 書き換えは 1 つずつ. 同じ問いは 1 回だけ
        with self.lock:
            ids = self.declined(problem_id)
            if question_id not in ids:
                ids.append(question_id)
                self.write_declined(problem_id, ids)

        return ids

    def set_declined(self, problem_id: str, ids: list[str]) -> None:
        """
        「答えない」を選んだ問いの記録を書き直す関数

        段を足すか消して問いの識別子が替わったときに, 付け替えた並びを
        書く. 空なら記録を消す

        Parameters
        ----------
        problem_id: str
            識別子
        ids: list[str]
            問いの識別子

        Returns
        ----------
        None
        """
        # 書き換えは 1 つずつ
        with self.lock:
            self.write_declined(problem_id, ids)

    def write_declined(self, problem_id: str, ids: list[str]) -> None:
        """
        「答えない」の記録を一時ファイルに書いてから置き換える関数
        (ロックは呼び出し側が取る)

        Parameters
        ----------
        problem_id: str
            識別子
        ids: list[str]
            問いの識別子

        Returns
        ----------
        None
        """
        # 空ならファイルごと消す
        path = self.place(problem_id) / DECLINED_FILE
        if not ids:
            path.unlink(missing_ok=True)
            return
        temporary = path.with_suffix(".tmp")
        temporary.write_text(json.dumps(ids, ensure_ascii=False),
                             encoding="utf-8")
        temporary.replace(path)

    def delete(self, problem_id: str) -> Path:
        """
        問題の設定を消す関数

        大きなコピーを消す間も他の保存を止めないように, ここでは識別子の形に
        合わない名前に変えるだけ. 返した場所は呼び出し側が鍵の外で消す

        Parameters
        ----------
        problem_id: str
            識別子

        Returns
        ----------
        removing: Path
            名前を変えたディレクトリ (一覧には出ない)
        """
        # ディレクトリごとの名前の変更
        with self.lock:
            removing = self.problems_dir / f".removing-{uuid.uuid4().hex}"
            self.place(problem_id).rename(removing)

        return removing


def moved_paths(value: Any, before: Path, after: Path) -> Any:
    """
    値の中の, 前のディレクトリの中を指す場所を, 新しいディレクトリの同じ
    場所に書き換えた値を返す関数

    Parameters
    ----------
    value: Any
        問題の設定か, その中の値 (元は変えない)
    before: Path
        前のディレクトリ
    after: Path
        新しいディレクトリ (まだ無くてよい)

    Returns
    ----------
    moved: Any
        書き換えた値
    """
    # 辞書と並びは中まで. 場所はリンクをたどった形でも書かれる
    if isinstance(value, dict):
        return {key: moved_paths(item, before, after)
                for key, item in value.items()}
    if isinstance(value, list):
        return [moved_paths(item, before, after) for item in value]
    if not isinstance(value, str):
        return value
    for old, new in ((before, after), (before.resolve(), after.resolve())):
        if value == str(old) or value.startswith(f"{old}/"):
            return f"{new}{value[len(str(old)):]}"

    return value


def with_passed(
    problem: dict[str, Any], passed: PassedData, previous: Path, copies: Path
) -> dict[str, Any]:
    """
    前の問題のデータの代わりに, 渡されたデータを写して読み, 問題の設定に
    入れる関数

    Parameters
    ----------
    problem: dict[str, Any]
        次の問いの問題の設定 (段に分けていない. 元は変えない)
    passed: PassedData
        渡されたデータ
    previous: Path
        前の問題の設定のディレクトリ
    copies: Path
        コピー先のディレクトリ

    Returns
    ----------
    updated: dict[str, Any]
        データを入れた問題の設定. 使えるデータの列に前の答えがあれば残す

    Raises
    ----------
    PassedDataError
        読めない場合
    """
    # 読み方と大きさなどは, 渡されたファイルから書き直す
    try:
        attached = ml_quest.attach_data(
            problem, passed.path, copy_to=copies, options=passed.options
        )
    except ValueError as error:
        raise PassedDataError(str(error)) from error
    data = {key: value for key, value in attached["data"].items()
            if key not in ("origin", TAKEN_FROM)}

    # 書き出しの入力と正解は前のデータのフォルダを指すので, 下書きに戻す.
    # 分割とグループの対応は残す (外すと無作為の分割に替わり, 同じ人の
    # 写真などが学習と検証の両方に入るため)
    if isinstance(data.get("export"), dict):
        data["export"] = {**data["export"], "inputs": None, "targets": None}

    # 使う人のファイルでありうる場所を全て残す (前の問題のデータの元と,
    # 渡されたファイル). 前の問題の中のコピーは除く
    old = problem.get("data")
    places = [*original_places(old if isinstance(old, dict) else {}),
              str(passed.path.expanduser().resolve())]
    data[TAKEN_FROM] = list(dict.fromkeys(
        place for place in places if copy_name(place, previous) is None
    ))
    updated = {**problem, "data": data}
    if not ml_quest.get_value(problem, "information.columns"):
        updated = ml_quest.answer(
            updated, "information.columns",
            ml_quest.get_value(attached, "information.columns")
        )

    return updated


def original_places(data: dict[str, Any]) -> list[str]:
    """
    手元のデータの記録から, 使う人のファイルでありうる場所を全て返す関数

    Parameters
    ----------
    data: dict[str, Any]
        問題か段の data

    Returns
    ----------
    places: list[str]
        source, origin と, taken_from の並びの場所 (文字でないものは除く)
    """
    taken = data.get(TAKEN_FROM)
    values = [*(taken if isinstance(taken, list) else []),
              data.get("origin"), data.get("source")]
    places = [value for value in values if isinstance(value, str)]

    return places


def copy_name(value: str, place: Path) -> Optional[str]:
    """
    場所が問題のディレクトリの中のデータのコピーを指していれば, その名前を
    返す関数

    Parameters
    ----------
    value: str
        場所
    place: Path
        問題の設定のディレクトリ

    Returns
    ----------
    name: Optional[str]
        データのディレクトリの直下の名前. コピーでなければ None
    """
    # 場所はリンクをたどった形でも書かれる
    direct, real = place / DATA_DIR, place.resolve() / DATA_DIR
    linked = (place / DATA_DIR).resolve()
    for root in (direct, real, linked):
        if not value.startswith(f"{root}/"):
            continue
        name = value[len(str(root)) + 1:].split("/")[0]
        if name in ("", ".", ".."):
            continue
        # データのディレクトリがリンクなら, その先には使う人の元のファイルも
        # ありうるので, コピーの名前の形だけ
        if root in (direct, real) or ml_quest.COPY_NAME.fullmatch(name):
            return name

    return None


def named_copies(problem: dict[str, Any], place: Path) -> set[str]:
    """
    問題の設定が指している, 問題のディレクトリの中のデータのコピーの名前を
    返す関数

    Parameters
    ----------
    problem: dict[str, Any]
        問題の設定
    place: Path
        問題の設定のディレクトリ

    Returns
    ----------
    names: set[str]
        データのディレクトリの直下の名前 (もう無いものも含む)
    """
    # 設定の中の文字列を全て見る (場所の項目は段ごとの記録と書き出しの設定に
    # 分かれているため)
    names = set()
    waiting: list[Any] = [problem]
    while waiting:
        value = waiting.pop()
        if isinstance(value, dict):
            waiting.extend(value.values())
        elif isinstance(value, list):
            waiting.extend(value)
        elif isinstance(value, str):
            name = copy_name(value, place)
            if name is not None:
                names.add(name)

    return names


def used_copies(problem: dict[str, Any], place: Path) -> list[str]:
    """
    問題の設定が指しているデータのコピーのうち, 今あるものの名前を返す関数

    Parameters
    ----------
    problem: dict[str, Any]
        問題の設定
    place: Path
        問題の設定のディレクトリ

    Returns
    ----------
    names: list[str]
        データのディレクトリの直下の名前 (名前の順)
    """
    found = sorted(name for name in named_copies(problem, place)
                   if (place / DATA_DIR / name).exists())

    return found


def free_name(name: str, names: set[str]) -> str:
    """
    一覧に無い名前を返す関数

    Parameters
    ----------
    name: str
        元の名前
    names: set[str]
        一覧の名前

    Returns
    ----------
    free: str
        元の名前が無ければそのまま, あれば「名前 (2)」のように, 一覧に無い
        最小の 2 以上の番号を付けた名前
    """
    # 元の名前か, 空いている最小の番号
    free = name
    number = 2
    while free in names:
        free = f"{name} ({number})"
        number += 1

    return free


def updated_of(item: tuple[str, Any]) -> datetime:
    """
    一覧の並びに使う, 問題の設定の更新の時刻を返す関数

    Parameters
    ----------
    item: tuple[str, Any]
        識別子と, 問題の設定か読めない理由

    Returns
    ----------
    stamp: datetime
        時差付きの時刻 (読めないものは最も古い時刻)
    """
    # 時差の違う時刻も比べられるように, 時差付きにそろえる
    oldest = datetime.min.replace(tzinfo=UTC)
    value = item[1].get("updated_at") if isinstance(item[1], dict) else None
    try:
        stamp = value if isinstance(value, datetime) else (
            datetime.fromisoformat(str(value))
        )
    except ValueError:
        return oldest
    if stamp.tzinfo is None:
        stamp = stamp.replace(tzinfo=UTC)

    return stamp
