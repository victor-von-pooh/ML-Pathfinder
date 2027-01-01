"""
前の問題で使った環境 (env.py と, 環境が読むファイル) を, 次の問題に引き継ぐ

次の問題を作るときに問題のディレクトリへコピーしておき, 学習のプロジェクトを
書き出した後に, そこからプロジェクトへコピーする. 前の問題のファイルを直接は
使わない. 次の問題で報酬を書き換えても前の問題の環境は変わらず, 前の問題を
消しても残る

ML-Quest の書き出した train.py は, 学習に使った環境のコピー (files/) と一覧
(environment.json) を実験に残す. コピーするのは, 一覧にあるファイルだけにする.
鍵や認証の情報が入っていそうなファイルは, train.py が一覧から外している
"""
import json
import shutil
from collections.abc import Callable
from pathlib import Path, PurePosixPath
from typing import Any, NamedTuple, Optional

import ml_quest

# 環境のコピーを置くディレクトリ (実験の中と, 問題の設定のディレクトリの中.
# 並びは同じ), コピーのディレクトリと一覧の名前
ENVIRONMENT_DIR = "environment"
COPY_DIR = "files"
COPY_LIST = "environment.json"

# プロジェクトの中の実験の一覧の場所 (実験の名前, 日付, 時刻の順に並ぶ)
COPY_LISTS = f"outputs/*/*/*/{ENVIRONMENT_DIR}/{COPY_LIST}"

# 学習を終えた実験だけにある, 方策パッケージのディレクトリ
POLICY_DIR = "policy"

# 自作の環境のコードの場所 (env.py か, env のパッケージ)
OWN_FILE = "env.py"
OWN_PACKAGE = "env/"
OWN_FILES = {OWN_FILE, f"{OWN_PACKAGE}__init__.py"}

# 環境のコードと一緒にコピーされるが, 次の問題では新しいテンプレートを使う, 方策の
# モデルのコード
MODEL_FILE = "model.py"

# 環境が使うのにコピーが無いファイルのうち, 使う人に知らせる理由 (鍵が入って
# いそう, 大きい, 読めない). プロジェクトの外のファイルは, 同じ場所から読める
# ので知らせない
LEFT_REASONS = ("secret", "large", "failed")


class Environment(NamedTuple):
    # コピー元のディレクトリと, その中のファイル (「/」で区切った場所)
    place: Path
    files: list[str]
    # 環境が使うのに, コピーの無いファイルと理由
    left: dict[str, str]
    # 学習に使った環境のコピーか (偽なら, プロジェクトの env.py だけ)
    trained: bool


def read_environment(folder: Path) -> Optional[Environment]:
    """
    環境のコピーの一覧を読む関数

    Parameters
    ----------
    folder: Path
        コピーと一覧を置いたディレクトリ

    Returns
    ----------
    found: Optional[Environment]
        自作の環境のコピー (一覧を読めないか, 自作の環境のコードが無ければ
        None)
    """
    # 一覧にあり, コピーのディレクトリの中に実物があるファイルだけ
    try:
        record = json.loads((folder / COPY_LIST).read_text(encoding="utf-8"))
        place = folder / COPY_DIR
        names = [item["path"] for item in record["files"]]
        files = [name for name in names
                 if name != MODEL_FILE and is_inside(place, name)]
        left = {str(item["path"]): item["reason"]
                for item in record["left_out"]
                if item["reason"] in LEFT_REASONS}
        trained = record.get("trained", True) is True
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        return None
    if OWN_FILES.isdisjoint(files):
        return None

    return Environment(place, files, left, trained)


def is_inside(place: Path, name: str) -> bool:
    """
    ディレクトリの中にある, 普通のファイルの場所かを返す関数

    Parameters
    ----------
    place: Path
        ディレクトリ
    name: str
        一覧に書いてある場所

    Returns
    ----------
    inside: bool
        中のファイルなら True (外を指す場所とリンクは False)
    """
    path = place / name
    inside = (
        not PurePosixPath(name).is_absolute() and path.is_file()
        and path.resolve() == place.resolve() / name
    )

    return inside


def find_environment(
    problem: dict[str, Any], previous: Path
) -> Optional[Environment]:
    """
    前の問題から引き継ぐ環境を探す関数

    Parameters
    ----------
    problem: dict[str, Any]
        前の問題の設定
    previous: Path
        前の問題の設定のディレクトリ

    Returns
    ----------
    found: Optional[Environment]
        学習を終えた一番新しい実験の環境. 無ければ, 学習のプロジェクトの
        env.py. 書き出していなければ, 前の問題がさらに前から引き継いだ環境
        (どれも無いか, 段に分けた問題なら None)
    """
    # 段に分けた問題は, どの段の環境かが決まらないので引き継がない
    if ml_quest.is_chained(problem):
        return None
    location = ml_quest.get_value(problem, "project.path")
    if not isinstance(location, str) or not Path(location).is_dir():
        return read_environment(previous / ENVIRONMENT_DIR)

    # 学習の後に書き換えた途中の env.py より, 学習に使ったコピーを先に
    project = Path(location)
    lists = sorted(project.glob(COPY_LISTS),
                   key=lambda path: path.parts[-4:-2], reverse=True)
    for path in lists:
        found = read_environment(path.parent)
        if found and (path.parent.parent / POLICY_DIR).is_dir():
            return found
    if (project / OWN_FILE).is_file():
        return Environment(project, [OWN_FILE], {}, False)

    return None


def keep_environment(found: Environment, folder: Path) -> None:
    """
    引き継ぐ環境を, 次の問題のディレクトリにコピーする関数

    Parameters
    ----------
    found: Environment
        引き継ぐ環境
    folder: Path
        コピーと一覧を置くディレクトリ

    Returns
    ----------
    None

    Raises
    ----------
    OSError
        コピーできない場合
    """
    for name in found.files:
        copy_file(found.place / name, folder / COPY_DIR / name)
    record = {
        "format_version": 1, "trained": found.trained,
        "files": [{"path": name} for name in found.files],
        "left_out": [{"path": name, "reason": reason}
                     for name, reason in found.left.items()],
    }
    (folder / COPY_LIST).write_text(
        json.dumps(record, ensure_ascii=False, indent=2), encoding="utf-8"
    )


def copy_file(source: Path, target: Path) -> None:
    """
    ディレクトリを作って, ファイルをコピーする関数

    Parameters
    ----------
    source: Path
        コピー元
    target: Path
        コピー先

    Returns
    ----------
    None
    """
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(source, target)


def make_with_environment(
    folder: Path, problem: dict[str, Any], project: Path,
    make: Callable[[], list[str]]
) -> tuple[list[str], bool]:
    """
    学習のプロジェクトを書き出し, 引き継いだ環境を置く関数

    使う人が書き換えた env.py は, 上書きする指定でも残す. ほかのファイルも,
    同じ場所に既にあれば上書きしない

    Parameters
    ----------
    folder: Path
        引き継いだ環境を置いた, 問題の設定の中のディレクトリ
    problem: dict[str, Any]
        問題の設定
    project: Path
        書き出すディレクトリ
    make: Callable[[], list[str]]
        プロジェクトのテンプレートを書き出し, 書いたファイルを返す関数

    Returns
    ----------
    files: list[str]
        書いたファイル
    kept: bool
        既にある env.py を残したか

    Raises
    ----------
    OSError
        環境のファイルを置けない場合 (テンプレートのエラーはそのまま)
    """
    # 引き継いだ環境が無いか使わない (引き継いだ後に段に分けたなど) なら, テンプレート
    # を書き出すだけ
    found = read_environment(folder)
    if found is None or environment_view(folder, problem) is None:
        return make(), False
    own = project / OWN_FILE
    before = own.read_bytes() if own.is_file() else None
    kept = False
    try:
        files = make()
    finally:
        # テンプレートと同じ中身なら, 使う人はまだ書き換えていない
        if before is not None and own.read_bytes() != before:
            own.write_bytes(before)
            kept = True

    # テンプレートの env.py の代わりに, 引き継いだ環境を置く
    files.remove(OWN_FILE)
    names = [name for name in found.files
             if not (kept and (name == OWN_FILE
                               or name.startswith(OWN_PACKAGE)))]
    if not kept:
        own.unlink()
    for name in sorted(names, key=lambda name: name not in OWN_FILES):
        if not (project / name).exists():
            copy_file(found.place / name, project / name)
            files.append(name)

    return files, kept


def environment_view(
    folder: Path, problem: dict[str, Any]
) -> Optional[dict[str, Any]]:
    """
    引き継いだ環境のうち, 画面に出すものを返す関数

    Parameters
    ----------
    folder: Path
        引き継いだ環境を置いた, 問題の設定の中のディレクトリ
    problem: dict[str, Any]
        問題の設定

    Returns
    ----------
    view: Optional[dict[str, Any]]
        trained (学習に使った環境のコピーか), others (env.py のほかの
        ファイルの数), left (使う人がコピーするファイル). 引き継いだ環境が
        無いか, 書き出す学習のコードが使わなければ None
    """
    # 使うのは, 登録名を答えていない方策の問題だけ
    found = read_environment(folder)
    if found is None or ml_quest.is_chained(problem) or (
        ml_quest.skeleton_type(problem) != "policy"
        or ml_quest.get_value(problem, f"{ml_quest.PART}.env_id")
    ):
        return None

    # 使う人がプロジェクトに置いたものは, もう知らせない
    location = ml_quest.get_value(problem, "project.path")
    left = [name for name in found.left
            if not (isinstance(location, str)
                    and (Path(location) / name).exists())]
    view = {"trained": found.trained, "left": left,
            "others": len(set(found.files) - OWN_FILES)}

    return view
