import importlib
import json
import logging
import os
import re
import shutil
import threading
import uuid
from collections import Counter, OrderedDict
from collections.abc import Callable, Collection
from copy import deepcopy
from pathlib import Path
from typing import Annotated, Any, Literal, Optional

import ml_quest
import yaml
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import Response
from ml_quest import COPY_NAME, inspect_key
from ml_quest.parts import chained_key, part_name, parts_of
from ml_quest.questions import QUESTIONS
from pydantic import BaseModel, Field, StringConstraints

from ml_pathfinder import finder
from ml_pathfinder.advisor import Advisor, AdvisorMissingError
from ml_pathfinder.environment import (
    COPY_LIST,
    ENVIRONMENT_DIR,
    environment_view,
    make_with_environment,
)
from ml_pathfinder.rows import ListRows
from ml_pathfinder.settings import get_projects_dir
from ml_pathfinder.store import (
    ID_PATTERN,
    READ_ERRORS,
    PassedData,
    PassedDataError,
    Store,
    original_places,
)
from ml_pathfinder.unexpected import (
    UNEXPECTED_REASON,
    is_unexpected,
    log_unexpected,
    message_of,
)

# 頭なしの router (頭は mount する側が決める)
router = APIRouter()

# 読んで答えて書く間を 1 つずつにする鍵 (答えが消えないように)
EDIT_LOCK = threading.Lock()

# 成功の基準の問い
SUCCESS = "verification.success"

# 次の問いの問題を作れない理由の文
NO_PREVIOUS = "前の問題がありません。一覧を開き直してください。"
NOT_COPIED = (
    "前の問題のデータを写せなかったので、次の問いの問題を作っていません。"
    "ディスクの空きと、前の問題のデータがあるかを確かめて、もう一度試して"
    "ください。"
)
PASSED_UNREAD = (
    "渡されたデータを読めなかったので、次の問いの問題を作っていません。"
    "ディスクの空きを確かめて、もう一度試してください。"
)
NO_ENVIRONMENT = (
    "渡された環境のコピーが無いので、次の問いの問題を作っていません。"
    "方策を学習した実験が残っているかを確かめてください。"
)
PASSED_PARTS = (
    "段に分けた問題では、別のデータを渡して次の問いの問題を作ることは"
    "できません。"
)

# 名前に使える長さ
MAX_NAME = 80

# 相談の質問に使える長さ
MAX_MESSAGE = 500

# データからの候補をキャッシュする数と鍵
INSIGHT_CACHE_SIZE = 16
INSIGHTS: OrderedDict[str, dict[str, Any]] = OrderedDict()
INSIGHT_LOCK = threading.Lock()

# Finder のダイアログを 1 つずつにする鍵
FINDER_LOCK = threading.Lock()

# 問題の設定ごとの, データを写している途中の数 (古いコピーの片付けは 0 の
# ときだけ. 途中のコピーを消さないように)
ATTACHING: Counter[str] = Counter()

# 「読み方を決める」の案を出すファイルの拡張子 (ML-EDA の csv の読み込みと
# 同じ. 大文字と小文字は区別しない)
SHAPE_SUFFIXES = (".csv", ".tsv", ".txt", ".dat", ".data")

# ファイルを組にしたデータセットを入れたときに, ML-Quest が data.loader に
# 書く値 (ML-EDA の load_data では読めない)
ITEMS_LOADER = "items"

# 頂点と辺の表を入れたときに, ML-Quest が data.loader に書く値
GRAPH_LOADER = "graph"

# 数値の配列を入れたときに, ML-Quest が data.loader に書く値
ARRAY_LOADERS = ("array_file", "array_folder")

def condition_ids(node: Any) -> set[str]:
    """
    問いの条件 (when, ask_when) が見る問いの識別子を集める関数

    Parameters
    ----------
    node: Any
        条件 (辞書, 並び, 値の入れ子)

    Returns
    ----------
    ids: set[str]
        条件が見る問いの識別子
    """
    found: set[str] = set()
    if isinstance(node, dict):
        if isinstance(node.get("id"), str):
            found.add(node["id"])
        for value in node.values():
            found |= condition_ids(value)
    elif isinstance(node, list):
        for value in node:
            found |= condition_ids(value)

    return found


# 答えで他の問いを出すか決める問い (段の問いは 1 段目の識別子). 画面は,
# 任意の問いでもこの問いは決める欄に残す (答えで後の問いが変わり, 問題の
# 形を決めるため)
GATES = frozenset(
    key
    for question in QUESTIONS
    for key in condition_ids([question.get("when"), question.get("ask_when")])
)

# 段の問いの識別子の段の番号
PART_PREFIX = re.compile(r"^ml\.parts\.\d+\.")


def is_gate(question_id: str) -> bool:
    """
    答えで他の問いを出すか決める問いかを返す関数

    Parameters
    ----------
    question_id: str
        問いの識別子 (段の問いは段の番号付き)

    Returns
    ----------
    gate: bool
        他の問いの条件が見る問いなら True
    """
    return PART_PREFIX.sub("ml.parts.0.", question_id) in GATES


# 表に整える読み方の設定の名前 (どれかがあれば「読み方を決める」で決めた
# 読み方)
SHAPE_KEYS = ("header_row", "data_start", "columns", "names", "headers",
              "derive")

# 「読み方を決める」に見せる先頭の行の数 (ML-EDA が案の推定に使う行と同じ.
# 案の行が画面で選べるように)
SHAPE_LINES = 60

# 画面に返すエラーとする例外 (手元のファイルのエラーを含む)
USER_ERRORS = (ValueError, OSError, ImportError, yaml.YAMLError)

# 場所を調べられないとき (読む権限が無いなど) に残す記録
LOGGER = logging.getLogger(__name__)

# 学習・評価の段階 (ML-Found) の登録簿の関数 (入っていなければ None. 読み込みは
# 重いので 1 回だけ試す. ML-Found には依存しない)
FOUND: dict[str, Optional[Callable[..., list[dict[str, Any]]]]] = {}

# ML-Found が入っていない場合の入れ方の補足
FEATURE_NOTE = (
    "入れ方と足りないかは、学習・評価の段階の「学習の準備」で確認できます。"
)


class ProblemCreate(BaseModel):
    name: Optional[str] = Field(default=None, max_length=MAX_NAME)
    # テスト用の問題の設定の名前 (ML-Quest の EXAMPLES の鍵). 画面は送らず,
    # テストが答えの埋まった問題を作るときだけ使う
    example: Optional[str] = None


class NameRequest(BaseModel):
    name: str = Field(min_length=1, max_length=MAX_NAME)


class PassedDataRequest(BaseModel):
    # 渡すデータの場所と, ML-EDA の読み方の設定 (無ければ推定のまま)
    path: str = Field(min_length=1)
    options: Optional[dict[str, Any]] = None


class NextRequest(NameRequest):
    # 前の問題のデータの代わりに渡すデータ (評価に使う行を除いた残りの行など.
    # 無ければ前の問題のデータを写す)
    data: Optional[PassedDataRequest] = None
    # 引き継ぐ環境のコピーの場所 (実験の中の environment. 無ければ, 前の問題の
    # 一番新しい実験から探す)
    environment: Optional[str] = Field(default=None, min_length=1)


class ThemeCopy(BaseModel):
    # テーマの識別子, 問いの中身, 使う評価 (形は ML-Quest の with_theme が
    # 確かめる)
    id: str = Field(min_length=1, max_length=MAX_NAME)
    question: dict[str, Any]
    evaluation: dict[str, Any]


class ThemeRequest(BaseModel):
    # null は写しを外す. 欠けた本文で外さないよう必須 (欠ければ 422)
    theme: Optional[ThemeCopy] = Field(...)


class BaseRequest(BaseModel):
    # 元にする公開のモデルと層 (形は ML-Quest の with_base が確かめる). null は
    # 外す. 欠けた本文で外さないよう必須 (欠ければ 422)
    base: Optional[dict[str, Any]] = Field(...)


class AnswerRequest(BaseModel):
    id: str
    value: Any = None


class AdviceRequest(BaseModel):
    # 迷っている問いの識別子と, ユーザーの質問
    id: str = Field(min_length=1, max_length=200)
    message: Annotated[str, StringConstraints(
        strip_whitespace=True, min_length=1, max_length=MAX_MESSAGE
    )]


class DeclineRequest(BaseModel):
    id: str = Field(min_length=1, max_length=200)


class PathRequest(BaseModel):
    path: str = Field(min_length=1)


class RepositoryRequest(BaseModel):
    # リポジトリのフォルダ (絶対パス)
    path: str = Field(min_length=1)
    # ml-studio フォルダの中のファイルの名前
    file: str = Field(min_length=1, max_length=255)


class DataRequest(BaseModel):
    path: str = Field(min_length=1)
    # 段に分けた問題で入れる段の番号 (段が 1 つなら省く)
    part: Optional[int] = Field(default=None, ge=0)
    # 「読み方を決める」で選んだ ML-EDA の読み方の設定 (無ければ推定のまま)
    options: Optional[dict[str, Any]] = None


class RereadRequest(BaseModel):
    # 段に分けた問題で読み直す段の番号 (段が 1 つなら省く)
    part: Optional[int] = Field(default=None, ge=0)


class ShapeRequest(BaseModel):
    # 無ければ入れたデータの場所から読む
    path: Optional[str] = Field(default=None, min_length=1)
    part: Optional[int] = Field(default=None, ge=0)


class ColumnsRequest(BaseModel):
    # 無ければ入れたデータの場所から読む
    path: Optional[str] = Field(default=None, min_length=1)
    part: Optional[int] = Field(default=None, ge=0)


class PartRequest(BaseModel):
    name: str = Field(min_length=1, max_length=MAX_NAME)


class TypeRequest(BaseModel):
    # 段の型の値 (ML-Quest の PART_TYPES の value). null は型を外して 1 つずつ
    # 答える形にする
    # 欠けた本文や綴りの違うキーで型を外さないよう, 必須 (欠ければ 422)
    type: Optional[str] = Field(...)


class SensitivityRequest(BaseModel):
    # 形の確認は ML-Quest に任せる (エラーメッセージを画面に出すため. 整数の幅
    # を整数のまま渡すため)
    ranges: Any = None
    points: Any = 5


class FinderRequest(BaseModel):
    kind: Literal["file", "folder"]


class ProjectRequest(BaseModel):
    path: str = Field(min_length=1)
    name: Optional[str] = Field(default=None, max_length=MAX_NAME)
    overwrite: bool = False
    accept_errors: bool = False
    part: Optional[int] = Field(default=None, ge=0)


def get_store(request: Request) -> Store:
    """
    アプリの保存場所を返す関数

    Parameters
    ----------
    request: Request
        リクエスト

    Returns
    ----------
    store: Store
        保存場所
    """
    store: Store = request.app.state.store

    return store


# ML-Quest が既にあるファイルの文に添える, 上書きの引数の名前
OVERWRITE_HINT = " (上書きするなら overwrite)"

# 入れたデータの読み直しが要るかを確認できなかったときに, 画面に出す名前
REREAD_CHECK = "読み直しの要るデータの確認"


def user_error(error: Exception) -> HTTPException:
    """
    問題の設定のエラーを, 画面に出す 400 の例外にする関数

    Parameters
    ----------
    error: Exception
        起きた例外

    Returns
    ----------
    exception: HTTPException
        400 の例外 (文は元のエラーメッセージ)
    """
    # 手元のファイルのエラーは日本語に, 他はエラーメッセージをそのまま
    name = Path(str(getattr(error, "filename", "") or "")).name or "ファイル"
    if isinstance(error, FileNotFoundError):
        message = f"{name} が見つかりません。"
    elif isinstance(error, PermissionError):
        message = f"{name} を読み書きする権限がありません。"
    elif isinstance(error, IsADirectoryError):
        message = f"{name} はフォルダです。"
    elif isinstance(error, UnicodeDecodeError):
        message = "文字コードを読めません。UTF-8 で保存してください。"
    elif isinstance(error, ImportError):
        message = ("このデータを読むには足りない部品があります "
                   f"({getattr(error, 'name', None) or error})。")
    elif isinstance(error, yaml.YAMLError):
        message = "YAML として読めません。"
    elif isinstance(error, OSError):
        message = f"{name} を読み書きできません。"
    else:
        # ML-Quest の文に残る引数の名前 (上書きの指定) は外す. 画面に
        # overwrite という欄は無く, どこで上書きを選ぶかは画面が添えるため
        message = (str(error) or type(error).__name__).replace(
            OVERWRITE_HINT, "。"
        )
    exception = HTTPException(400, message)

    return exception


def load_or_404(store: Store, problem_id: str) -> dict[str, Any]:
    """
    問題の設定を読み, 無ければ 404 にする関数

    Parameters
    ----------
    store: Store
        保存場所
    problem_id: str
        識別子

    Returns
    ----------
    problem: dict[str, Any]
        問題の設定

    Raises
    ----------
    HTTPException
        無い場合は 404, ファイルが壊れている場合は 422
    """
    # 形の違う識別子も無いものと同じ. 壊れたファイルは消せるように 422
    try:
        problem = store.load(problem_id)
    except KeyError as error:
        raise HTTPException(
            404,
            f"問題 {problem_id} が見つかりません。"
            "問題の一覧から開き直してください。",
        ) from error
    except READ_ERRORS as error:
        raise read_failure(store, problem_id, error) from error

    return problem


def scoped(problem: dict[str, Any], part: Optional[int]) -> dict[str, Any]:
    """
    段に分けた問題から, 1 つの段だけを持つ問題の設定を取り出す関数

    段が 1 つの問題はそのまま返す (段の番号は見ない)

    Parameters
    ----------
    problem: dict[str, Any]
        問題の設定
    part: Optional[int]
        段の番号

    Returns
    ----------
    projected: dict[str, Any]
        段が 1 つの問題の設定 (ML-Quest の part_problem)

    Raises
    ----------
    HTTPException
        段に分けた問題で段を選んでいない場合は 400, 無い段は 404
    """
    # 段が 1 つなら今までと同じ
    if not ml_quest.is_chained(problem):
        return problem
    if part is None:
        raise HTTPException(400, "段に分けた問題です。段を選んでください。")
    if part >= len(problem["ml"]["parts"]):
        raise HTTPException(
            404, "その段はありません。問題を開き直してください。"
        )
    projected: dict[str, Any] = ml_quest.part_problem(problem, part)

    return projected


def unscoped(
    problem: dict[str, Any], part: Optional[int], updated: dict[str, Any]
) -> dict[str, Any]:
    """
    scoped で取り出して変えた段を, 元の問題の設定に戻す関数

    Parameters
    ----------
    problem: dict[str, Any]
        元の問題の設定
    part: Optional[int]
        段の番号 (段が 1 つの問題では見ない)
    updated: dict[str, Any]
        取り出して変えた, 段が 1 つの問題の設定

    Returns
    ----------
    merged: dict[str, Any]
        戻した問題の設定 (段が 1 つの問題は updated のまま)
    """
    # 段が 1 つなら取り出していない
    if not ml_quest.is_chained(problem) or part is None:
        return updated
    merged: dict[str, Any] = ml_quest.merge_part(problem, part, updated)

    return merged


def moved_ids(
    items: list[dict[str, Any]], problem: dict[str, Any],
    part: Optional[int]
) -> list[dict[str, Any]]:
    """
    段から求めた候補と確認の問いの識別子を, 段に分けた問題の場所にする関数

    Parameters
    ----------
    items: list[dict[str, Any]]
        id を持つ候補か確認の並び
    problem: dict[str, Any]
        元の問題の設定
    part: Optional[int]
        段の番号

    Returns
    ----------
    moved: list[dict[str, Any]]
        id を段の場所 (ml.parts.<番号>.task など. 最後でない段の
        action.current は段の比べる相手 ml.parts.<番号>.current) にした並び
    """
    # 段が 1 つならそのまま
    if not ml_quest.is_chained(problem) or part is None:
        return items
    moved = [{**item, "id": chained_key(problem, part, item["id"])}
             if isinstance(item.get("id"), str) else item for item in items]

    return moved


def moved_declined(
    before: dict[str, Any], after: dict[str, Any], ids: list[str],
    removed: Optional[int] = None
) -> list[str]:
    """
    段を足すか消した後の, 「答えない」を選んだ問いの識別子を返す関数

    段が 1 つから 2 つになると段の問いは ml.parts.0 の下へ移り, 段を消すと
    後ろの段の番号が詰まる. 同じ問いを指すように付け替え, 消した段の問いは
    捨てる (残った段の同じ番号の問いを飛ばさないため). どの段にも関係する
    問いはそのまま

    Parameters
    ----------
    before: dict[str, Any]
        変える前の問題の設定
    after: dict[str, Any]
        変えた後の問題の設定
    ids: list[str]
        変える前の「答えない」を選んだ問いの識別子
    removed: Optional[int] = None
        消した段の番号 (段を足したときは None)

    Returns
    ----------
    moved: list[str]
        付け替えた識別子 (選んだ順)
    """
    # 前の識別子から後の識別子への対応 (段ごとに, 取り出した段の問いで結ぶ)
    def key(problem: dict[str, Any], index: int, question: str) -> str:
        return (chained_key(problem, index, question)
                if ml_quest.is_chained(problem) else question)

    def count(problem: dict[str, Any]) -> int:
        return (len(problem["ml"]["parts"]) if ml_quest.is_chained(problem)
                else 1)

    mapping: dict[str, str] = {}
    for index in range(count(after)):
        old = (index if removed is None or index < removed
               else index + 1)
        # 足した段には前の問いが無い
        if old >= count(before):
            continue
        for item in ml_quest.questions(scoped(after, index)):
            mapping[key(before, old, item["id"])] = key(
                after, index, item["id"])
    moved = []
    for question_id in ids:
        target = mapping.get(question_id)
        if target is None and not question_id.startswith("ml.parts."):
            target = question_id
        if target is not None and target not in moved:
            moved.append(target)

    return moved


def read_failure(
    store: Store, problem_id: str, error: Exception
) -> HTTPException:
    """
    読めない問題のファイルの 422 を作る関数

    知っているバージョンより新しいファイルは壊れていないので, 消すことを勧めず,
    アプリを新しくするように伝える (新しいアプリが書いた正しいファイルを
    消さないように)

    Parameters
    ----------
    store: Store
        保存場所
    problem_id: str
        識別子
    error: Exception
        読めない理由

    Returns
    ----------
    failure: HTTPException
        422 と, 新しいバージョンか壊れているかの文
    """
    # ファイルに書いてあるバージョン (読めなければ壊れたもの)
    try:
        written = store.file_version(problem_id)
    except (*READ_ERRORS, KeyError):
        written = None
    if written is not None and written > ml_quest.FORMAT_VERSION:
        failure = HTTPException(
            422, f"新しいバージョン (format_version: {written}) の問題のファイルです。"
            f"このアプリが読めるのはバージョン {ml_quest.FORMAT_VERSION} までです。"
            "ファイルは壊れていないので、消さずにこのアプリを新しくして"
            "から開いてください。"
        )
    else:
        failure = HTTPException(
            422, "問題のファイルが壊れています "
            f"({user_error(error).detail.rstrip('。')})。消すか、ファイルを直してください。"
        )

    return failure


def exists_or_404(store: Store, problem_id: str) -> None:
    """
    問題のファイルがあるかだけを確かめる関数 (中身は読まない)

    Parameters
    ----------
    store: Store
        保存場所
    problem_id: str
        識別子

    Returns
    ----------
    None

    Raises
    ----------
    HTTPException
        無い場合は 404
    """
    # 壊れたファイルも消せるように, 場所だけ
    try:
        store.place(problem_id)
    except KeyError as error:
        raise HTTPException(
            404,
            f"問題 {problem_id} が見つかりません。"
            "問題の一覧から開き直してください。",
        ) from error


def local_path(text: str) -> Path:
    """
    画面から受け取った場所を, 絶対パスにして返す関数

    Parameters
    ----------
    text: str
        場所 (~ から書ける)

    Returns
    ----------
    path: Path
        絶対パス

    Raises
    ----------
    HTTPException
        相対パスの場合は 400 (起動した場所で意味が変わるため)
    """
    # ~ を展開した後に絶対パスであること
    path = Path(text.strip()).expanduser()
    if not path.is_absolute():
        raise HTTPException(400, f"{text} は絶対パスで書いてください。")

    return path


def progress_of(
    items: list[dict[str, Any]], titles: dict[int, str]
) -> dict[str, Any]:
    """
    要る問いのうち答えた数を, 節ごとと全体で数える関数

    Parameters
    ----------
    items: list[dict[str, Any]]
        問いの並び (ml_quest.questions の結果)
    titles: dict[int, str]
        節の番号から名前 (ml_quest.section_titles の結果. 課題の種類で
        変わる)

    Returns
    ----------
    progress: dict[str, Any]
        answered, required (全体) と, sections (節ごとの同じ数)
    """
    # 今要る問いのうち, 要るものだけの数え上げ
    sections: dict[int, dict[str, int]] = {
        number: {"answered": 0, "required": 0} for number in titles
    }
    for item in items:
        if not item["applies"] or not item["required"]:
            continue
        counts = sections[item["section"]]
        counts["required"] += 1
        counts["answered"] += int(item["answered"])
    progress = {
        "answered": sum(c["answered"] for c in sections.values()),
        "required": sum(c["required"] for c in sections.values()),
        "sections": [
            {"number": number, "title": titles[number], **counts}
            for number, counts in sections.items()
        ],
    }

    return progress


def found_describer() -> Optional[Callable[..., list[dict[str, Any]]]]:
    """
    ML-Found の describe_requirements を, 入っていれば返す関数

    Parameters
    ----------
    None

    Returns
    ----------
    describe: Optional[Callable[..., list[dict[str, Any]]]]
        登録簿の関数, 入っていないか読めない場合は None
    """
    # 1 回だけ読み込みを試し, 結果をキャッシュする (PyTorch などの読み込みの
    # 失敗も入っていないものとして扱う)
    if "describe" not in FOUND:
        try:
            module = importlib.import_module("ml_found")
            FOUND["describe"] = getattr(
                module, "describe_requirements", None
            )
        except Exception:
            FOUND["describe"] = None
    describe = FOUND["describe"]

    return describe


def feature_item(
    name: str, describe: Optional[Callable[..., list[dict[str, Any]]]]
) -> dict[str, Any]:
    """
    要る機能 1 つの名前, 説明, 入れ方をまとめる関数

    Parameters
    ----------
    name: str
        機能の名前 (ML-Quest の FEATURES)
    describe: Optional[Callable[..., list[dict[str, Any]]]]
        ML-Found の describe_requirements, 無ければ None

    Returns
    ----------
    item: dict[str, Any]
        name, label, description, install (入れ方. 分からなければ None),
        note, source (入れ方の出どころ. ml_found か ml_quest)
    """
    # 名前の見出しは ML-Quest から
    labels = {entry["value"]: entry["label"] for entry in ml_quest.FEATURES}
    item: dict[str, Any] = {
        "name": name,
        "label": labels.get(name, name),
        "description": None,
        "install": None,
        "note": FEATURE_NOTE,
        "source": "ml_quest",
    }

    # ML-Found があれば登録簿の入れ方 (この画面の環境は学習の環境と
    # 違うので, 入っているかは確かめない. 登録簿に無い名前は補足のまま)
    if describe is None:
        return item
    try:
        entry = describe([name], check=False)[0]
    except Exception:
        return item
    install = entry.get("install") or {}
    item.update(
        description=entry.get("description"),
        install={
            "kind": install.get("kind"),
            "command": install.get("command"),
            "extra_command": install.get("extra_command"),
            "url": install.get("url"),
        },
        note=entry.get("note"),
        source="ml_found",
    )

    return item


def requires_of(problem: dict[str, Any]) -> list[dict[str, Any]]:
    """
    答えから要る機能と, その入れ方の並びを作る関数

    受け渡しの前 (答えの途中) でも返す (学習・評価の段階の準備を早めに
    通知するため)

    Parameters
    ----------
    problem: dict[str, Any]
        問題の設定

    Returns
    ----------
    items: list[dict[str, Any]]
        機能ごとの feature_item の結果 (ML-Quest の FEATURES の順)
    """
    # バージョンのエラーなどで導けない場合は空 (他のエラーとして出るため)
    try:
        names = ml_quest.required_features(problem)
    except ValueError:
        names = []
    describe = found_describer() if names else None
    items = [feature_item(name, describe) for name in names]

    return items


# 画面の値を作れない理由が想定外のときの文. 画面に「再実行」する操作は無いので,
# 他の想定外のエラーの文 (UNEXPECTED_REASON) とは分ける
FAILED_REASON = (
    "想定していないエラーが起きたためで、不具合の可能性があります。直らない"
    "ときは、サーバーを起動した端末に出ているログを確認してください。"
)


def failure_reason(error: Exception, action: str) -> str:
    """
    画面の値を作れなかった理由の文を返す関数

    想定外の例外は, 文を出さずにログに残す

    Parameters
    ----------
    error: Exception
        起きた例外
    action: str
        ログに残す, 起きたことの文

    Returns
    ----------
    reason: str
        画面に出す理由の文
    """
    if is_unexpected(error):
        log_unexpected(error, action)
        return FAILED_REASON
    detail = user_error(error).detail.rstrip("。")

    return f"{detail}。"


def part_head(problem: dict[str, Any], index: int) -> str:
    """
    段に分けた問題で, 値の名前の前に添える段の呼び方を返す関数

    Parameters
    ----------
    problem: dict[str, Any]
        問題の設定
    index: int
        段の番号

    Returns
    ----------
    head: str
        「<段の名前>」の段の, 名前が無ければ「段 <番号> の」
    """
    entry = problem["ml"]["parts"][index]
    name = entry.get("id") if isinstance(entry, dict) else None

    return (f"「{name}」の段の" if isinstance(name, str) and name
            else f"段 {index + 1} の")


def note_failure(
    failed: list[dict[str, str]], key: str, name: str, error: Exception
) -> str:
    """
    画面の値を 1 つ作れなかったことを, 一覧に足して文を返す関数

    Parameters
    ----------
    failed: list[dict[str, str]]
        作れなかった値の一覧 (足す先)
    key: str
        画面が作れなかった値を見分ける名前
    name: str
        画面に出す値の名前
    error: Exception
        起きた例外

    Returns
    ----------
    message: str
        何を作れなかったかと, 理由の文
    """
    # 理由は画面がまとめて出せるように, 名前と分けて持つ
    action = f"{name}を作れませんでした"
    reason = failure_reason(error, action)
    item = {"key": key, "name": name, "reason": reason}
    if item not in failed:
        failed.append(item)

    return f"{action}。{reason}"


def made(
    failed: Optional[list[dict[str, str]]], key: str, name: str,
    fallback: Any, make: Callable[..., Any], *args: Any
) -> Any:
    """
    画面の値を 1 つ作り, 作れなければ記録して代わりの値を返す関数

    1 つの値を作れないだけで, 問いと答えの欄まで出せなくならないようにする.
    答えを直せるのは画面の欄だけのため

    Parameters
    ----------
    failed: Optional[list[dict[str, str]]]
        作れなかった値の一覧. None なら例外をそのまま出す (問題の設定の
        崩れを調べるとき)
    key: str
        画面が作れなかった値を見分ける名前
    name: str
        画面に出す値の名前
    fallback: Any
        作れなかったときに返す値
    make: Callable[..., Any]
        値を作る関数
    *args: Any
        make に渡す引数

    Returns
    ----------
    value: Any
        作った値か, 代わりの値
    """
    if failed is None:
        return make(*args)
    try:
        value = make(*args)
    except Exception as error:
        note_failure(failed, key, name, error)
        value = fallback

    return value


def summary_of(
    problem: dict[str, Any], part: Optional[int] = None
) -> list[str]:
    """
    問題の要約を返す関数

    Parameters
    ----------
    problem: dict[str, Any]
        問題の設定
    part: Optional[int] = None
        段に分けた問題で, 要約する段の番号

    Returns
    ----------
    lines: list[str]
        要約の行
    """
    # 段を選ばないときは問題の全体
    lines: list[str] = (
        ml_quest.describe(problem) if part is None
        else ml_quest.describe(problem, part=part)
    )

    return lines


def base_view(problem: dict[str, Any]) -> Optional[dict[str, Any]]:
    """
    元にする公開のモデルと層の記録を, 画面に出す形にする関数

    Parameters
    ----------
    problem: dict[str, Any]
        段が 1 つの問題の設定

    Returns
    ----------
    view: Optional[dict[str, Any]]
        text (モデルの名前と層の言い方), revision (配布元での変更の番号. 無け
        れば None), kind_name (モデルに渡すデータの種類の名前), example (その層
        から組むテンプレートの名前. 今の答えと入れたデータで記録を使わなければ None),
        drafted (データの分析の手順の下書きも, その層に合わせて作るか. 記録を
        使わないか, レシピを反映してあれば偽). 記録が無いか, 読めなければ None
    """
    base = ml_quest.base_of(problem)
    if base is None:
        return None
    kind = ml_quest.content_kind_of(problem)
    used = bool(ml_quest.example_params(problem, kind))
    view = {
        "text": ml_quest.base_text(base), "revision": base["revision"],
        "kind_name": ml_quest.BASE_KIND_NAMES[base["kind"]],
        "example": (ml_quest.column_model_example(problem, kind) if used
                    else None),
        "drafted": used and not isinstance(
            (problem.get("data") or {}).get("recipe"), dict
        ),
    }

    return view


def data_needed_of(
    problem: dict[str, Any], part: Optional[int] = None
) -> bool:
    """
    データの分析の段階が要るかを返す関数

    Parameters
    ----------
    problem: dict[str, Any]
        問題の設定
    part: Optional[int] = None
        段に分けた問題で見る段の番号

    Returns
    ----------
    needed: bool
        ML-Quest の stage_needs の結果
    """
    needs = (ml_quest.stage_needs(problem) if part is None
             else ml_quest.stage_needs(problem, part=part))
    needed = bool(needs["data"]["needed"])

    return needed


def problem_view(
    problem_id: str, problem: dict[str, Any], with_requires: bool = True,
    failed: Optional[list[dict[str, str]]] = None
) -> dict[str, Any]:
    """
    問題の設定と, 問い, 確認, 要約, 受け渡しをまとめる関数

    Parameters
    ----------
    problem_id: str
        識別子
    problem: dict[str, Any]
        問題の設定
    with_requires: bool = True
        要る機能と入れ方, 残っている直すところ, 列の予測のテンプレートの候補を含める
        場合は True (一覧
        では使わないので False. ML-Found の読み込みとデータの分析を一覧で
        起こさないため)
    failed: Optional[list[dict[str, str]]] = None
        渡すと, 作れない値があっても例外にせず, ここに記録して代わりの値で
        返す. 問いと進み具合は作れなければ例外

    Returns
    ----------
    view: dict[str, Any]
        画面に出す全て (受け渡せない場合は handoff が None で, 理由を
        handoff_error に). failed は作れなかった値の一覧
    """
    # 機械学習を使わない出口と, 直すところの残る問題の設定は受け渡し不可.
    # 段に分けた問題の受け渡しと書き出しは段ごと (parts)
    derived = made(failed, "derived", "自動で決まった答えの表示", set(),
                   derived_ids, problem)
    items = [{**item, "gate": is_gate(item["id"]),
              "derived": item["answered"] and item["id"] in derived}
             for item in ml_quest.questions(problem)]
    findings = made(failed, "findings", "確認の一覧", [], findings_of,
                    problem)
    # 確認の一覧を作れないときも, 画面は残りの問いをこの一覧から数えるので,
    # まだ答えていない必須の問いの項目は残す
    if any(item["key"] == "findings" for item in failed or []):
        findings = unanswered_findings(items)
    uses = ml_quest.get_value(problem, "ml.use")
    chained = ml_quest.is_chained(problem)
    # 段ごとの要約は, 画面が段を選んで見せる
    parts = ([{**part_view(problem_id, problem, index, with_requires, failed),
               "summary": made(failed, "summary",
                               f"{part_head(problem, index)}要約", [],
                               summary_of, problem, index)}
              for index in range(len(problem["ml"]["parts"]))]
             if chained else [])
    if chained:
        whole: dict[str, Any] = {
            "own": all(part["own"] for part in parts),
            "support": None,
            "handoff": None,
            "handoff_error": ("段に分けた問題です。後続の段階に渡す値は"
                              "段ごとに見ます。"),
            "exportable": False,
            "export_error": ("段に分けた問題です。学習のプロジェクトは段ごとに"
                             "書き出します。"),
            "skeleton_type": None, "data_table": False, "data_needed": True,
            "column_examples": {}, "open_errors": [], "project": None,
            "shaped": False, "graph_count": None, "pairs": None,
            "arrays": None,
            "base": None,
            "requires": (merged_requires(parts) if with_requires else []),
        }
    else:
        whole = part_view(problem_id, problem, 0, with_requires, failed)
        del whole["index"], whole["name"], whole["final"]
        whole["requires"] = (
            made(failed, "requires", "要る機能の一覧", [], requires_of,
                 problem)
            if with_requires else []
        )
    view = {
        "id": problem_id,
        "name": problem.get("name", ""),
        "created_at": problem.get("created_at"),
        "updated_at": problem.get("updated_at"),
        "uses_ml": uses,
        "questions": items,
        "progress": progress_of(items, ml_quest.section_titles(problem)),
        "findings": findings,
        "summary": made(failed, "summary", "要約", [], summary_of, problem),
        **whole,
        # 合うテンプレートの無い問題は, 書き終えても後続の段階に渡す物が無い
        "ready": not failed and not whole["own"] and (
            all(part["handoff"] is not None for part in parts)
            if chained else whole["handoff"] is not None),
        # 確認できないものがあれば, 終えたことにしない
        "written": not failed and whole["own"] and not any(
            item["level"] == "error" for item in findings),
        "parts": parts,
        "reread": made(failed, "reread", REREAD_CHECK, [], reread_parts,
                       problem),
        "part_types": made(failed, "part_types", "型の一覧", [],
                           part_types_of, problem),
        "finished": not failed and finished_without_ml(problem, findings),
    }
    view["failed"] = list(failed or [])

    return view


def unanswered_findings(
    questions: list[dict[str, Any]]
) -> list[dict[str, Any]]:
    """
    まだ答えていない必須の問いの, 確認の項目を作る関数

    Parameters
    ----------
    questions: list[dict[str, Any]]
        問いの並び (ml_quest.questions の結果)

    Returns
    ----------
    findings: list[dict[str, Any]]
        今要る問いのうち, 答えが空のものの error の項目
    """
    findings = [
        {"level": "error", "id": item["id"],
         "message": f"「{item['title']}」に答えてください。"}
        for item in questions
        if item["applies"] and item["required"] and not item["answered"]
    ]

    return findings


def reread_parts(problem: dict[str, Any]) -> list[dict[str, Any]]:
    """
    入れたデータの読み直しが要る段を返す関数

    時刻の列や入力データのように, データの読み方に効く答えが, データを入れた後に
    変わった段. 読み直すまでは, 前の答えで読んだ列や時刻の間隔のまま

    Parameters
    ----------
    problem: dict[str, Any]
        問題の設定

    Returns
    ----------
    parts: list[dict[str, Any]]
        part (段の番号. 段が 1 つの問題では None), ids (答えが変わった問いの識別
        子. 読み直している間, 画面はこの問いの「直す」を出さない) と key (どの
        データを何の答えで読み直すかを表す文字列. 同じなら, 読めなかった読み直
        しを画面が自動で繰り返さない). 読み直しが要らなければ空
    """
    numbers: list[Optional[int]] = [None]
    if ml_quest.is_chained(problem):
        numbers = list(range(len(problem["ml"]["parts"])))
    parts = []
    for number in numbers:
        part = scoped(problem, number)
        stale = ml_quest.stale_reading(part)
        if stale:
            answers = [[key, ml_quest.get_value(part, key)] for key in stale]
            key = json.dumps([number, *data_place(part), answers],
                             ensure_ascii=False, sort_keys=True, default=str)
            ids = [name if number is None
                   else chained_key(problem, number, name) for name in stale]
            parts.append({"part": number, "ids": ids, "key": key})

    return parts


def stale_message(problem: dict[str, Any]) -> Optional[str]:
    """
    入れたデータを読み直すまで書き出せない理由を返す関数

    前の答えで読んだ列や時刻の間隔のまま書き出すと, 学習の設定が今の答えと食
    い違うため

    Parameters
    ----------
    problem: dict[str, Any]
        問題の設定 (段に分けた問題は, 段を取り出したもの)

    Returns
    ----------
    message: Optional[str]
        画面の文 (読み直しが要らなければ None)
    """
    stale = ml_quest.stale_reading(problem)
    if not stale:
        return None
    titles = {item["id"]: item["title"]
              for item in ml_quest.questions(problem)}
    names = "".join(f"「{titles[key]}」" for key in stale)
    message = (f"入れたデータの読み方が、{names}の今の答えと合っていません。"
               "データを読み直してから書き出してください。読み直せないときは、"
               "答えを元に戻すか、データを入れ直すと書き出せます。")

    return message


def derived_ids(problem: dict[str, Any]) -> set[str]:
    """
    他の答えから自動で決まった答えの, 問いの識別子を返す関数

    課題の形の答えの全てを使うテンプレートが 1 つなら, ML-Quest が役割を自動で入れる.
    近いテンプレートも無い, 学ばない課題では「合うテンプレートは無い」が入る. 反対に, 型か役
    割から先に答えた段では, 成果物が役割から決まる. 観測から動作
    を決める役割は, 部品の答えでテンプレートが決まると, そのテンプレートの役割に替わる. 答え
    た覚えの無い答えが入っている理由を, 画面で伝えるため

    Parameters
    ----------
    problem: dict[str, Any]
        問題の設定

    Returns
    ----------
    ids: set[str]
        役割と, 成果物のうち, 自動で決まった問いの識別子
    """
    # 役割は, ML-Quest が自動で入れたことを残した記録と比べる (自分で選び
    # 直した役割は, 記録と違うか記録が無い. 観測から動作を決める役割から替
    # わったときの記録は act)
    ids: set[str] = set()
    chained = ml_quest.is_chained(problem)
    for index, part in enumerate(parts_of(problem)):
        # 手で崩したファイルの段は, 辞書でないことがある
        role = part.get("role") if isinstance(part, dict) else None
        if role is None:
            continue
        found = []
        if part.get("keeps") is None:
            found.append("ml.parts.0.keeps")
        if part.get(ml_quest.PART_SETTLED) in (role, "act"):
            found.append("ml.parts.0.role")
        ids.update(chained_key(problem, index, key) if chained else key
                   for key in found)

    return ids


def part_types_of(problem: dict[str, Any]) -> list[dict[str, Any]]:
    """
    段ごとに, 選べる型の並びと選んでいる型を返す関数

    段が 1 つの問題と, 役割にまだ答えていない問題も 1 つの組を返す

    Parameters
    ----------
    problem: dict[str, Any]
        問題の設定

    Returns
    ----------
    pairs: list[dict[str, Any]]
        段の順に並べた一覧で, 要素は 1 段ごとに, 選べる型 types (ML-Quest の
        part_types) と選んでいる型 state (ML-Quest の part_type) をまとめた
        もの. 段が 1 つの問題と, 役割にまだ答えていない問題でも, 要素を 1 つ
        返す. ML-Quest が型を求められない段 (段の中身が正しくないなど) は,
        types を空にし, state は何も選んでいない値 (value が None, chosen が
        False) にする
    """
    # 段が 1 つの問題と段が無い問題は 1 段目 (番号 0) だけ
    count = (len(problem["ml"]["parts"]) if ml_quest.is_chained(problem)
             else 1)
    pairs = []
    for index in range(count):
        try:
            pair = {"types": ml_quest.part_types(problem, index),
                    "state": ml_quest.part_type(problem, index)}
        except ValueError:
            pair = {"types": [],
                    "state": {"value": None, "chosen": False,
                              "manual": False, "keys": [], "changed": []}}
        pairs.append(pair)

    return pairs


def part_view(
    problem_id: str, problem: dict[str, Any], index: int,
    with_requires: bool, failed: Optional[list[dict[str, str]]] = None
) -> dict[str, Any]:
    """
    1 つの段の受け渡しと書き出しの様子をまとめる関数

    段が 1 つの問題では問題そのものの様子になる

    Parameters
    ----------
    problem_id: str
        識別子
    problem: dict[str, Any]
        問題の設定
    index: int
        段の番号
    with_requires: bool
        要る機能, 残っている直すところ, 列の予測のテンプレートの候補を含める場合は
        True
    failed: Optional[list[dict[str, str]]] = None
        渡すと, 作れない値があっても例外にせず, ここに記録して代わりの値で
        返す

    Returns
    ----------
    view: dict[str, Any]
        index, name (段の名前. 段が 1 つなら None), final (最終の答えを決める
        段か), own (合うテンプレートが無い段か), support (課題の形の答えで学習の
        コードを書き出せるか. support_of の結果), handoff, handoff_error,
        exportable, export_error, skeleton_type, data_table, data_needed
        (データの分析の段階が要るか. ML-Quest の stage_needs),
        column_examples, open_errors, project, requires, base (元にする公開
        のモデル. base_view の結果)
    """
    # 段を取り出して, 段が 1 つの問題と同じに求める. 受け渡しは段のつなぎ
    # を足した ML-Quest の handoff(part=...)
    chained = ml_quest.is_chained(problem)
    single = scoped(problem, index) if chained else problem
    entry = problem["ml"]["parts"][index] if chained else None
    name = entry.get("id") if isinstance(entry, dict) else None
    name = name if isinstance(name, str) else None
    # 作れなかった値の名前には, 段の呼び方を添える
    head = part_head(problem, index) if chained else ""
    try:
        handoff: Optional[dict[str, Any]] = (
            ml_quest.handoff(problem, part=index) if chained
            else ml_quest.handoff(problem)
        )
        reason = None
    except ValueError as error:
        handoff = None
        reason = message_of(error, "受け渡しの確認に失敗しました")
    except Exception as error:
        if failed is None:
            raise
        handoff = None
        reason = note_failure(failed, "handoff",
                              f"{head}後続の段階に渡す値", error)
    # 骨組みを組めない理由 (ML-Quest の make_project の文). 直すところが
    # 残っていても組めれば, 確かめた上で書き出せる. 理由か直すところを
    # 確かめられないときは書き出せない
    remaining: list[dict[str, Any]] = []
    try:
        export_error = ml_quest.project_error(single)
        if with_requires and export_error is None:
            remaining = open_errors_of(single, insight_of(problem_id, single))
    except Exception as error:
        if failed is None:
            raise
        export_error = note_failure(failed, "open_errors",
                                    f"{head}書き出せるかの確認", error)
    if export_error is None:
        export_error = made(failed, "reread", REREAD_CHECK, None,
                            stale_message, single)
    view = {
        "index": index,
        "name": name,
        "final": index == len(problem["ml"]["parts"]) - 1 if chained
        else True,
        "own": made(failed, "own", f"{head}テンプレートがあるかの確認", False,
                    ml_quest.is_own, single),
        "support": made(failed, "support",
                        f"{head}学習のコードを書き出せるかの説明", None,
                        support_of, single),
        "handoff": handoff,
        "handoff_error": reason,
        "exportable": export_error is None,
        "export_error": export_error,
        "skeleton_type": made(failed, "skeleton_type",
                              f"{head}書き出すコードの種類", None,
                              ml_quest.skeleton_type, single),
        "data_table": made(failed, "data_table", f"{head}データの形の確認",
                           False, data_table_of, single),
        "data_needed": made(failed, "data_needed",
                            f"{head}データの分析が要るかの確認", True,
                            data_needed_of, single),
        "column_examples": (
            made(failed, "column_examples", f"{head}モデルのテンプレートの候補", {},
                 column_examples_of, single)
            if with_requires else {}),
        "open_errors": moved_ids(remaining, problem, index),
        "project": made(failed, "project", f"{head}書き出した記録", None,
                        project_of, single),
        "requires": (
            made(failed, "requires", f"{head}要る機能の一覧", [], requires_of,
                 single)
            if with_requires and chained else []),
        "shaped": made(failed, "shaped", f"{head}データの読み方の確認", False,
                       shaped_of, single),
        "graph_count": made(failed, "graph_count",
                            f"{head}グラフの枚数の確認", None,
                            graph_count_of, single),
        "pairs": made(failed, "pairs", f"{head}組の読み方の確認", None,
                      pairs_of, single),
        "arrays": made(failed, "arrays", f"{head}数値の配列の形の確認", None,
                       arrays_of, single),
        "next_steps": made(failed, "next_steps",
                           f"{head}書き出した後にすること", None,
                           ml_quest.next_steps, single),
        "default_name": made(failed, "default_name",
                             f"{head}実験の名前の案", None,
                             ml_quest.default_name, single),
        "base": made(failed, "base", f"{head}元にする公開のモデルの確認", None,
                     base_view, single),
    }

    return view


def support_of(problem: dict[str, Any]) -> Optional[dict[str, Any]]:
    """
    課題の形の答えで学習のコードを書き出せるかと, 書き出せないときに足りない
    ものを返す関数

    判定も画面の文も ML-Quest の form_support だけが持ち, ここでは変えない

    Parameters
    ----------
    problem: dict[str, Any]
        段が 1 つの問題の設定

    Returns
    ----------
    support: Optional[dict[str, Any]]
        form_support の結果 (成果物, 出すものの形, 手がかりの 3 つに
        答えるまでは None)
    """
    support: Optional[dict[str, Any]] = ml_quest.form_support(problem)

    return support


def shaped_of(problem: dict[str, Any]) -> bool:
    """
    手元のデータを, 読み方を決めて入れたかを返す関数

    問題の画面の「調整する」の欄で, 既定から変えた項目に数えるため

    Parameters
    ----------
    problem: dict[str, Any]
        段が 1 つの問題の設定

    Returns
    ----------
    shaped: bool
        読み方 (data.options) に表に整える設定があれば True
    """
    options = ml_quest.get_value(problem, "data.options")

    return isinstance(options, dict) and any(
        key in options for key in SHAPE_KEYS
    )


def graph_count_of(problem: dict[str, Any]) -> Optional[int]:
    """
    入れたデータをグラフとして読んだときの, グラフの枚数を返す関数

    画面が, 辺の両端の列などを選び直す欄を出す目印に使う

    Parameters
    ----------
    problem: dict[str, Any]
        段が 1 つの問題の設定

    Returns
    ----------
    count: Optional[int]
        グラフの枚数 (グラフとして読んでいなければ None)
    """
    if ml_quest.get_value(problem, "data.loader") != GRAPH_LOADER:
        return None
    count = ml_quest.get_value(problem, "data.shapes")["graph"]["count"]

    return int(count)


def pairs_of(problem: dict[str, Any]) -> Optional[dict[str, Any]]:
    """
    フォルダに分けた画像, 音声, 点群の組として読んだときの, 組の数と, 式で使う名
    前ごとの種類とフォルダを返す関数

    式の名前は image や audio になり, フォルダの名前が残らない. 画面が, どれがど
    のフォルダのものかを出すのに使う

    Parameters
    ----------
    problem: dict[str, Any]
        段が 1 つの問題の設定

    Returns
    ----------
    pairs: Optional[dict[str, Any]]
        kind (1 件ずつのデータにした側の種類. image, audio, pointcloud),
        count (組の数), items (name, folder, kind の並び. 1 件ずつのデータにし
        たフォルダが始め). 組として読んでいなければ None
    """
    folders = ml_quest.get_value(problem, "data.reading.folders")
    if not isinstance(folders, dict) or not folders.get("paired"):
        return None
    shapes = ml_quest.get_value(problem, "data.shapes")
    partners = {name: trait for name, trait in shapes.items()
                if "kind" in trait}
    # 件の側の種類は, 種類の違う相手の main_kind にある. 無ければ全て同じ種類
    kind = next((trait["main_kind"] for trait in partners.values()
                 if trait.get("main_kind")),
                next(iter(partners.values()))["kind"])
    items = [{"name": name, "folder": trait["folder"], "kind": kind}
             for name, trait in shapes.items() if "folder" in trait]
    items += [{"name": name, "folder": trait["column"],
               "kind": trait["kind"]} for name, trait in partners.items()]
    pairs = {"kind": kind, "count": int(folders["count"]), "items": items}

    return pairs


def arrays_of(problem: dict[str, Any]) -> Optional[list[dict[str, Any]]]:
    """
    数値の配列として読んだデータの, 配列ごとの名前と 1 件の形を返す関数

    画面が, 表の列の数の代わりに出すのに使う

    Parameters
    ----------
    problem: dict[str, Any]
        段が 1 つの問題の設定

    Returns
    ----------
    arrays: Optional[list[dict[str, Any]]]
        name (元の配列の名前) と shape (1 件の形) の並び. 一緒に置いた表の列は
        除く. 数値の配列として読んでいないか, 形の記録が無ければ None
    """
    shapes = ml_quest.get_value(problem, "data.shapes")
    if ml_quest.get_value(problem, "data.loader") not in ARRAY_LOADERS or (
        not isinstance(shapes, dict)
    ):
        return None
    arrays = []
    for name, trait in shapes.items():
        if trait.get("beside") and not trait.get("packed"):
            continue
        # モデルに渡す配列には, 先頭にチャンネルの軸が足してある
        shape = trait["shape"]
        added = "origin" in trait and len(shape) > 1 and shape[0] == 1
        arrays.append({
            "name": trait.get("origin") or trait.get("column") or name,
            "shape": shape[1:] if added else shape
        })

    return arrays


def merged_requires(parts: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """
    段ごとの要る機能を, 重なりを除いて 1 つの並びにする関数

    Parameters
    ----------
    parts: list[dict[str, Any]]
        part_view の並び

    Returns
    ----------
    items: list[dict[str, Any]]
        機能ごとの feature_item の結果 (最初に出た段の順)
    """
    # 名前で重なりを除く
    seen: set[str] = set()
    items = []
    for part in parts:
        for item in part["requires"]:
            if item["name"] not in seen:
                seen.add(item["name"])
                items.append(item)

    return items


def data_table_of(problem: dict[str, Any]) -> bool:
    """
    入れたデータが, 表などの 1 つのファイルかを返す関数

    バージョン 2 のデータセットや画像のフォルダ (ディレクトリ) は False

    Parameters
    ----------
    problem: dict[str, Any]
        問題の設定

    Returns
    ----------
    table: bool
        ファイルが入っていれば True
    """
    # 場所が文字列で, 実在するファイルのとき
    source = ml_quest.get_value(problem, "data.source")
    if not isinstance(source, str) or not source:
        return False
    try:
        return Path(source).is_file()
    except OSError:
        return False


# 列の予測のテンプレートを引く入力の種類 (画面に候補を出す順. ML-Quest のテンプレートの表に
# ある種類を全て並べる)
EXAMPLE_KINDS = ("table", "image", "text", "audio", "pointcloud")


def column_examples_of(problem: dict[str, Any]) -> dict[str, str]:
    """
    一から学習するか学習済みの重みを元に学ぶ列の予測で, データセットの入力の
    種類ごとのモデルの作成のテンプレートの名前を返す関数

    列の予測のテンプレートは, 入力の種類 (EXAMPLE_KINDS) が決まる書き出した
    データセットから, モデルの作成・選定の段階が選ぶ (ML-Quest の
    column_model_example).
    問題の設定の画面は, 入力の種類ごとの候補を出す

    Parameters
    ----------
    problem: dict[str, Any]
        問題の設定

    Returns
    ----------
    examples: dict[str, str]
        入力の種類から同梱の例の名前 (画面に出す順. 当たらないか, 答えが
        崩れていて求められなければ空)
    """
    # 当たるかの判定と名前は ML-Quest だけが持つ. 手で崩した答え (数の並び
    # のタスクなど) では求められないので空
    examples: dict[str, str] = {}
    try:
        if not ml_quest.column_model_applies(problem):
            return examples
        for kind in EXAMPLE_KINDS:
            name = ml_quest.column_model_example(problem, kind)
            if name is not None:
                examples[kind] = name
    except (TypeError, ValueError, AttributeError):
        examples = {}

    return examples


def project_of(problem: dict[str, Any]) -> Optional[dict[str, Any]]:
    """
    書き出した学習のプロジェクトの記録 (ML-Quest の record_project) を返す
    関数

    Parameters
    ----------
    problem: dict[str, Any]
        問題の設定

    Returns
    ----------
    project: Optional[dict[str, Any]]
        path, dataset, model_spec (文字でない値は None. 記録が無ければ
        None)
    """
    # 手で崩した値は出さない
    record = problem.get("project")
    if not isinstance(record, dict):
        return None
    project = {
        key: record.get(key) if isinstance(record.get(key), str) else None
        for key in ("path", "dataset", "model_spec")
    }

    return project


def declined_of(store: Store, problem_id: str) -> list[str]:
    """
    「答えない」を選んだ問いを返す関数 (読む間に問題が消えれば空)

    Parameters
    ----------
    store: Store
        保存場所
    problem_id: str
        識別子

    Returns
    ----------
    ids: list[str]
        問いの識別子
    """
    # 消えた問題は記録も無い
    try:
        ids = store.declined(problem_id)
    except KeyError:
        ids = []

    return ids


def view_of(store: Store, problem_id: str) -> dict[str, Any]:
    """
    今のファイルを読み, 画面に出す全てと中身のハッシュ値を返す関数

    保存した後も読み直す (保存の直後に他のアプリが書き換えても, 画面の
    中身とハッシュ値がずれて, その変更を見逃さないように)

    Parameters
    ----------
    store: Store
        保存場所
    problem_id: str
        識別子

    Returns
    ----------
    view: dict[str, Any]
        problem_view と version (他で書き換わったことに気付くため) と
        file_version (ファイルに書いてあるバージョン. バージョン 1 は次の保存で
        バージョン 2 に), declined (「答えない」を選んだ問い), environment
        (前の問題から引き継いだ環境), 進み具合の through と left
        (answered_through の値)

    Raises
    ----------
    HTTPException
        無い (読む間に消えた場合も) 問題の設定は 404, 壊れたファイルは
        422
    """
    # 中身とハッシュ値は同じ読み込みから
    try:
        problem, version, written = store.load_versioned(problem_id)
    except KeyError as error:
        raise HTTPException(
            404,
            f"問題 {problem_id} が見つかりません。"
            "問題の一覧から開き直してください。",
        ) from error
    except FileNotFoundError as error:
        raise HTTPException(
            404,
            f"問題 {problem_id} が見つかりません。"
            "問題の一覧から開き直してください。",
        ) from error
    except READ_ERRORS as error:
        raise read_failure(store, problem_id, error) from error
    # 「答えない」を選んだ問い (読む間に消えた問題は空)
    declined = declined_of(store, problem_id)
    failed: list[dict[str, str]] = []
    view = {**problem_view(problem_id, problem, failed=failed),
            "version": version,
            "file_version": written, "declined": declined,
            "environment": made(
                failed, "environment", "引き継いだ環境の説明", None,
                environment_view,
                store.problems_dir / problem_id / ENVIRONMENT_DIR, problem)}
    view["failed"] = failed
    # 要点の進み具合 (一覧の行と同じ数え方)
    view["through"], view["left"] = answered_through(
        view["questions"], view["progress"]["sections"])

    return view


def answered_through(
    questions: list[dict[str, Any]], sections: list[dict[str, Any]]
) -> tuple[int, int]:
    """
    1 の節から順に答え終えた最後の節と, 書き出しに要る問いの残りの数を
    返す関数

    数えるのは書き出しに要る問い (今問う必須の問い) だけ. 流れで問う任意の
    問いは, 答えなくても書き出せるので数えない (画面の全ての数と同じ数え方).
    止まる節は, 必須の問いに答えた数が足りない節か, まだ答えていない必須の
    問いが残る節. 問いの無い節は終えたとみなす. 一覧の行も問題の応答も, この
    関数で数える (画面の要点は応答の値を使う). 一覧と要点の進み具合が
    食い違わないようにするため

    Parameters
    ----------
    questions: list[dict[str, Any]]
        問いの並び (ml_quest.questions の結果)
    sections: list[dict[str, Any]]
        節ごとの進み具合 (number, answered, required. 節の順)

    Returns
    ----------
    through: int
        答え終えた最後の節 (まだ 1 の節も終えていなければ 0)
    left: int
        全ての節を合わせた, 書き出しに要る問いの残りの数 (全ての節を終えて
        いれば 0). 節ごとに, 必須の問いにあと何問足りないかと, まだ答えて
        いない必須の問いの数を比べ, 大きい方を足す (節の一覧の「残り」の
        合計)
    """
    # 節ごとの, まだ答えていない必須の問いの数
    waiting: dict[int, int] = {}
    for item in questions:
        if item["applies"] and not item["answered"] and item["required"]:
            waiting[item["section"]] = waiting.get(item["section"], 0) + 1
    through = 0
    stopped = False
    left = 0
    for section in sections:
        rest = max(section["required"] - section["answered"],
                   waiting.get(section["number"], 0))
        left += rest
        if rest > 0:
            stopped = True
        if not stopped:
            through = section["number"]

    return through, left


def list_item(problem_id: str, problem: dict[str, Any]) -> dict[str, Any]:
    """
    一覧の 1 行 (名前, 進み具合, 渡せるか) を作る関数

    Parameters
    ----------
    problem_id: str
        識別子
    problem: dict[str, Any]
        問題の設定

    Returns
    ----------
    item: dict[str, Any]
        一覧の 1 行
    """
    # 画面の一覧に要るものだけ
    view = problem_view(problem_id, problem, with_requires=False, failed=[])
    item = {key: view[key] for key in (
        "id", "name", "updated_at", "uses_ml", "progress", "ready",
        "finished", "written", "failed"
    )}
    # まだ答えていない必須の問いのエラーは, 直すところに数えない (画面の
    # lib/findings.ts の isTodo と同じ決まり)
    todo = todo_ids(view["questions"])
    item["errors"] = sum(1 for f in view["findings"]
                         if f["level"] == "error" and f["id"] not in todo)
    item["broken"] = None
    item["parts"] = [part["name"] for part in view["parts"]]
    # 進み具合 (止まる節と, 書き出しに要る問いの残りの数)
    item["through"], item["left"] = answered_through(
        view["questions"], view["progress"]["sections"])

    return item


def broken_item(
    problem_id: str, error: Exception, name: object = None
) -> dict[str, Any]:
    """
    読めない問題の一覧の 1 行を作る関数

    Parameters
    ----------
    problem_id: str
        識別子
    error: Exception
        読めない理由
    name: object = None
        問題の設定は読めたときの, 問題の名前

    Returns
    ----------
    item: dict[str, Any]
        broken に理由を入れた 1 行 (消せるように識別子は残す)
    """
    # 名前が分からなければ識別子
    if not isinstance(name, str) or not name:
        name = f"(読めない問題 {problem_id})"
    item: dict[str, Any] = {
        "id": problem_id, "name": name,
        "updated_at": None, "uses_ml": None,
        "progress": {"answered": 0, "required": 0, "sections": []},
        "ready": False, "finished": False, "written": False, "errors": 0,
        "broken": message_of(
            error, "問題の読み込みに失敗しました", user_error(error).detail
        ),
        "parts": [], "through": 0,
        "left": 0, "failed": [],
    }

    return item


@router.get("/info")
def get_info() -> dict[str, Any]:
    """
    問いの節, 問題の設定の形のバージョン, 受け渡しの分割の名前を返す関数
    (分割の名前にはグループを使うかを添える)

    Parameters
    ----------
    None

    Returns
    ----------
    info: dict[str, Any]
        sections, home (動かしているユーザーのホーム), projects_dir (学習の
        プロジェクトの書き出し先の既定の親), format_version, splits (受け渡しの分割の値と
        説明とグループを使うか. ML-Quest の SPLITS), sensitivity_fields
        (意思決定の型ごとの, 幅を渡せる損得と制約の項目. ML-Quest の
        SENSITIVITY_FIELDS)
    """
    # 画面が固定で持たずに済むもの
    info = {
        "format_version": ml_quest.FORMAT_VERSION,
        "sections": [{"number": number, "title": title}
                     for number, title in ml_quest.SECTIONS.items()],
        # このアプリを動かしているユーザーのホームの実パス (画面が場所を ~ から書くため. 記録や表示の
        # 場所は expanduser().resolve() なので, リンクを通るホームでも合うように解決する)
        "home": str(Path.home().resolve()),
        # 学習のプロジェクトの書き出し先の既定の親 (環境変数 ML_PATHFINDER_PROJECTS か
        # ホームの下. 画面が書き出す場所の既定に使う)
        "projects_dir": str(get_projects_dir()),
        "splits": [{"value": item["value"], "label": item["label"],
                    "grouped": item["grouped"]}
                   for item in ml_quest.SPLITS],
        "sensitivity_fields": {kind: list(fields) for kind, fields
                               in ml_quest.SENSITIVITY_FIELDS.items()},
    }

    return info


@router.get("/names")
def get_names() -> dict[str, Any]:
    """
    画面に出す名前の表を返す関数 (画面は名前の表を持たず, ここから読む)

    Parameters
    ----------
    None

    Returns
    ----------
    names: dict[str, Any]
        steps (前処理の手順の名前. ML-EDA の STEP_NAMES), kinds (データの
        種類の名前. ML-EDA の KIND_NAMES), options (読み込みの設定の名前.
        ML-EDA の OPTION_NAMES), params (手順の引数の名前. ML-EDA の
        PARAM_NAMES), decision_fields (意思決定の欄の名前. ML-Quest の
        DECISION_FIELD_NAMES), decision_type_fields (意思決定の型ごとに
        名前の変わる欄. ML-Quest の DECISION_TYPE_FIELD_NAMES),
        effect_units (効果の単位の名前. ML-Quest の EFFECT_UNIT_NAMES),
        decision_types (意思決定の型の名前. ML-Quest の
        DECISION_TYPE_NAMES), metrics (指標の名前. ML-Quest の
        METRIC_NAMES), formula_functions (式に使える関数の一覧. ML-Quest の
        formula_functions)
    """
    # ML-EDA は ml-quest[data] で入る. 起動を重くしないよう, 使うときに読む
    eda = importlib.import_module("ml_eda")
    names: dict[str, Any] = {
        "formula_functions": ml_quest.formula_functions(),
        "steps": dict(eda.STEP_NAMES),
        "kinds": dict(eda.KIND_NAMES),
        "options": dict(eda.OPTION_NAMES),
        "params": dict(eda.PARAM_NAMES),
        "decision_fields": dict(ml_quest.DECISION_FIELD_NAMES),
        "decision_type_fields": {
            kind: dict(fields)
            for kind, fields in ml_quest.DECISION_TYPE_FIELD_NAMES.items()
        },
        "effect_units": dict(ml_quest.EFFECT_UNIT_NAMES),
        "decision_types": dict(ml_quest.DECISION_TYPE_NAMES),
        "metrics": dict(ml_quest.METRIC_NAMES),
    }

    return names


# 手元のデータを入れるのにかかる時間の目安. 手元の Mac で 1 回ずつ測った値
# (コピー, 読み込み, データの確認の合計. 表は 17 MB で約 4 秒, 176 MB で
# 15〜90 秒. 画像は 1 枚 4 KB を 2000 枚 (8 MB) で約 15 秒) に幅を持たせたもの.
# TABLE_RATES は表が 1 秒に読める大きさ (速い時, 遅い時). ITEM_SECONDS は
# ファイルの集まりの 1 件あたりの秒数 (短い時, 長い時). ファイルの集まりは
# 1 件が大きいとコピーに時間がかかるので, 合計の大きさを TABLE_RATES で
# 割った秒を下限にする
TABLE_RATES = (10_000_000, 2_000_000)
ITEM_SECONDS = (0.004, 0.010)

# 表のように 1 つのファイルを丸ごと読む読み込み (時間とメモリは大きさで決まる)
TABLE_LOADERS = ("csv", "json", "parquet", "excel", "npy", "text_lines")

# 表を読むのに使うメモリの, ファイルの大きさに対する倍率 (100 万行の CSV で
# 測った値に幅を持たせたもの)
MEMORY_FACTORS = (2, 4)


@router.post("/data/check")
def check_data(body: PathRequest) -> dict[str, Any]:
    """
    手元のデータを入れる前に, 読めるか, 読めない理由と直し方, 使わない
    もの, 大きさ, 時間とメモリの目安を返す関数

    コピーも読み込みもせず, ファイルの数と大きさ, 先頭だけを見る (画像
    10 万枚で数秒. ファイルの情報が OS のキャッシュに無い 1 回目は数十秒).
    async でない def なので FastAPI のスレッドで走り, 確認の間も他の
    API は止まらない

    Parameters
    ----------
    body: PathRequest
        データの場所

    Returns
    ----------
    result: dict[str, Any]
        ML-EDA の check_place の値 (readable, reason, notes, bytes, files,
        truncated, loader) と, seconds (入れるのにかかる秒の目安の
        [短い, 長い]. 読めなければ None), memory (表を読むのに使う
        メモリのバイトの目安の [少ない, 多い]. 表でなければ None),
        choosable (そのままでは読めないが, 頂点と辺の表のフォルダとして,
        列を選べば読めるかもしれないか)

    Raises
    ----------
    HTTPException
        場所が無いか, 調べられない場合は 400
    """
    # 確認は ML-EDA. 目安は大きさとファイルの数から
    path = local_path(body.path)
    try:
        eda = importlib.import_module("ml_eda")
        found: dict[str, Any] = dict(eda.check_place(path))
    except USER_ERRORS as error:
        raise user_error(error) from error
    seconds: Optional[list[float]] = None
    memory: Optional[list[int]] = None
    if found["readable"] and found["loader"] in TABLE_LOADERS:
        seconds = [found["bytes"] / rate for rate in TABLE_RATES]
        memory = [found["bytes"] * factor for factor in MEMORY_FACTORS]
    elif found["readable"]:
        # 小さいファイルが多ければ件数, 大きいファイルなら大きさで決まる
        seconds = [max(found["files"] * each, found["bytes"] / rate)
                   for each, rate in zip(ITEM_SECONDS, TABLE_RATES, strict=True)]
    # 辺の両端の列が決まった名前でない表は, 入れるときに列を選べるので止めない
    try:
        choosable = not found["readable"] and path.is_dir() and len(
            eda.graph_tables(path)) >= 2
    except USER_ERRORS as error:
        raise user_error(error) from error
    result = {**found, "seconds": seconds, "memory": memory,
              "choosable": choosable}

    return result


@router.get("/browse")
def browse(path: str = "~") -> dict[str, Any]:
    """
    ファイルとディレクトリを選ぶための, ディレクトリの中身を返す関数

    Parameters
    ----------
    path: str = "~"
        ディレクトリ (~ から書ける)

    Returns
    ----------
    listing: dict[str, Any]
        path, parent, home, entries (名前, 場所, ディレクトリか, 大きさ,
        プロジェクトか, データセットか), truncated

    Raises
    ----------
    HTTPException
        無い場合と, ディレクトリでない場合は 404
    """
    # 隠しファイルを除いて, ディレクトリを先に名前の順 (読めない子は除く)
    target = Path(path).expanduser().resolve()
    if not target.exists():
        raise HTTPException(
            404,
            f"フォルダ {target} が見つかりません。"
            "場所を選び直してください。",
        )
    if not target.is_dir():
        raise HTTPException(404, f"{target} はフォルダではありません。場所を選び直してください。")
    try:
        children = [entry_of(c) for c in target.iterdir()
                    if not c.name.startswith(".")]
    except PermissionError as error:
        name = target.name or str(target)
        raise HTTPException(
            403,
            f"{name} には、読み出しの権限がありません。権限を付けるか、"
            "別のフォルダを選んでください。",
        ) from error
    visible = sorted((e for e in children if e is not None),
                     key=entry_order)
    entries = visible[:1000]
    listing = {
        "path": str(target),
        "parent": str(target.parent) if target.parent != target else None,
        "home": str(Path.home().resolve()),
        "entries": entries,
        "truncated": len(visible) > 1000,
    }

    return listing


# 骨組みの書き出しが必ず書く, 学習のプロジェクトの目印のファイル
# (train.yaml. bundle.yaml は, 選べなくなった「学習済みのモデルをそのまま」の
# 作り方で前に書き出したプロジェクトの目印. 古い問題の書き出しの記録を,
# 書き出していないと読まないため)
PROJECT_FILES = ("configs/default/train.yaml",
                 "configs/default/bundle.yaml")


def is_project(path: Path) -> bool:
    """
    ディレクトリが骨組みの書き出した学習のプロジェクトかを返す関数

    問題の答えを替えると書き出す種類が変わるので, 今の答えでなく, 目印の
    ファイルのどれかがあるかで決める (答えが変わった分はコピーの比べが
    古いと通知する)

    Parameters
    ----------
    path: Path
        ディレクトリ

    Returns
    ----------
    exists: bool
        目印のファイルのどれかがあるか

    Raises
    ----------
    OSError
        調べられない場合
    """
    # 1 つでもあれば書き出し済み
    exists = any((path / name).is_file() for name in PROJECT_FILES)

    return exists


def entry_of(child: Path) -> Optional[dict[str, Any]]:
    """
    ディレクトリの中の 1 つを, 一覧の 1 件にする関数

    Parameters
    ----------
    child: Path
        ファイルかディレクトリ

    Returns
    ----------
    entry: Optional[dict[str, Any]]
        名前, 場所, ディレクトリか, 大きさ, 学習のプロジェクトか (骨組みの
        書き出しの目印のファイルがあるか), ML-EDA のデータセット (dataset.yaml
        を持つディレクトリ) か (読めなければ None)
    """
    # 権限の無い子は除く (macOS の守られたディレクトリなど)
    try:
        is_dir = child.is_dir()
        entry: Optional[dict[str, Any]] = {
            "name": child.name, "path": str(child), "is_dir": is_dir,
            "size": None if is_dir else child.stat().st_size,
            "project": is_dir and is_project(child),
            "dataset": is_dir and (child / "dataset.yaml").is_file(),
        }
    except OSError:
        entry = None

    return entry


def entry_order(entry: dict[str, Any]) -> tuple[bool, str]:
    """
    一覧の並びの鍵を返す関数

    Parameters
    ----------
    entry: dict[str, Any]
        一覧の 1 件

    Returns
    ----------
    key: tuple[bool, str]
        ディレクトリが先, 名前の順
    """
    # 大文字と小文字を区別しない名前の順
    key = (not entry["is_dir"], entry["name"].lower())

    return key


@router.get("/problems")
def list_problems(request: Request) -> list[dict[str, Any]]:
    """
    問題の一覧を返す関数

    Parameters
    ----------
    request: Request
        リクエスト

    Returns
    ----------
    items: list[dict[str, Any]]
        更新の新しい順の一覧
    """
    # 保存場所の全て (読めないファイルと, 形の崩れで確認が落ちるものも
    # 消せるように行に残す). 前と変わっていない問題は, 前に計算した行
    items = []
    store = get_store(request)
    rows: ListRows = request.app.state.rows
    for problem_id, problem in store.list_all():
        try:
            if isinstance(problem, Exception):
                raise problem
            items.append(rows.row(store.problems_dir / problem_id, problem,
                                  list_item))
        except (*READ_ERRORS, TypeError, KeyError, AttributeError) as error:
            name = (problem.get("name")
                    if isinstance(problem, dict) else None)
            items.append(broken_item(problem_id, error, name))
    rows.forget_others([item["id"] for item in items])

    return items


@router.post("/problems", status_code=201)
def create_problem(
    request: Request, body: ProblemCreate
) -> dict[str, Any]:
    """
    空の問題の設定か, テスト用の問題の設定を作る関数

    Parameters
    ----------
    request: Request
        リクエスト
    body: ProblemCreate
        名前か, テスト用の問題の設定の名前

    Returns
    ----------
    view: dict[str, Any]
        作った問題の設定

    Raises
    ----------
    HTTPException
        名前もテスト用の名前も無い場合と, 無いテスト用の名前の場合は 400
    """
    # テスト用の問題の設定は答えを順に入れたもの. 名前の指定が無いときは, 一覧に
    # 同じ名前があれば番号を付ける (指定した名前はそのまま)
    numbered = False
    try:
        if body.example:
            problem = ml_quest.example_problem(body.example)
            if body.name and body.name.strip():
                problem["name"] = body.name.strip()
            else:
                numbered = True
        else:
            problem = ml_quest.new_problem(body.name or "")
    except ValueError as error:
        raise user_error(error) from error
    store = get_store(request)
    problem_id = store.create(problem, numbered=numbered)
    view = view_of(store, problem_id)

    return view


@router.post("/problems/import", status_code=201)
def import_problem(request: Request, body: PathRequest) -> dict[str, Any]:
    """
    手元の problem.yaml (か, それが入ったディレクトリ) を写して取り込む関数

    Parameters
    ----------
    request: Request
        リクエスト
    body: PathRequest
        場所

    Returns
    ----------
    view: dict[str, Any]
        取り込んだ問題の設定
    """
    # 元のファイルは変えず, 保存場所へのコピー. 確認が落ちる形は取り込まない
    path = local_path(body.path)
    try:
        problem = ml_quest.load_problem(path)
        if not isinstance(problem.get("name"), str) or not problem[
            "name"
        ].strip():
            problem["name"] = path.stem if path.is_file() else path.name
    except USER_ERRORS as error:
        raise user_error(error) from error
    except BROKEN_ERRORS as error:
        raise broken_error(error) from error
    problem = importable(problem)
    store = get_store(request)
    problem_id = store.create(problem)
    view = view_of(store, problem_id)

    return view


def importable(problem: dict[str, Any]) -> dict[str, Any]:
    """
    取り込む問題の設定から元の場所とテーマの写しを外し, 問題の画面に出せる
    形かを確かめる関数

    Parameters
    ----------
    problem: dict[str, Any]
        読んだ問題の設定

    Returns
    ----------
    problem: dict[str, Any]
        元の場所 (origin) とテーマの写し (theme) を外した問題の設定

    Raises
    ----------
    HTTPException
        項目の形が崩れているか, 確認が落ちる形の場合は 400
    """
    # 取り込んだものが元になる. コピーの元の場所 (origin) を持ち込むと,
    # ここから書き出したコピーが取り込み元の古い問題の設定をたどるため.
    # テーマの写しも外す. 残すと, 付いていないテーマの評価で測ってしまうため
    problem.pop("origin", None)
    problem = ml_quest.without_theme(problem)

    # 辞書でない項目や段は, 画面に出せても, 問いに答えて直せない. 形の崩れは
    # 使う人が書いたファイルの誤りなので, 崩れた項目を理由にする
    reason = shape_reason(problem)
    if reason is not None:
        raise HTTPException(
            400, f"問題の形が崩れていて取り込めません ({reason})。"
        )
    try:
        problem_view("0" * 12, problem, with_requires=False)
    except USER_ERRORS as error:
        raise user_error(error) from error
    except BROKEN_ERRORS as error:
        # 上の確認で見つからない崩れも, 想定外にしない (組み込みの例外の
        # 英語の文は出さない)
        raise HTTPException(
            400, "問題の形が崩れていて取り込めません (項目の形が問題の設定と"
                 "合いません)。"
        ) from error

    return problem


# 項目の辞書であるはずの, 問題の設定の上の項目
PROBLEM_DICTS = ("issue", "action", "ml", "information", "verification",
                 "data")


def shape_reason(problem: dict[str, Any]) -> Optional[str]:
    """
    取り込めない問題の設定の, 崩れた項目を文にする関数

    Parameters
    ----------
    problem: dict[str, Any]
        問題の設定

    Returns
    ----------
    reason: Optional[str]
        崩れた項目の文 (「。」は付けない. 見つからなければ None)
    """
    # 上の項目が辞書か, 役割の並びが辞書の並びか (ML-Quest の形の確認)
    for key in PROBLEM_DICTS:
        value = problem.get(key)
        if value is not None and not isinstance(value, dict):
            return f"{key} は項目の辞書にしてください"
    parts = (problem.get("ml") or {}).get("parts")
    if parts is not None and (not isinstance(parts, list) or not all(
        isinstance(part, dict) for part in parts
    )):
        return "ml.parts は役割の辞書の並びにしてください"

    return None


# 形の崩れた問題の設定を読むと出る組み込みの例外
BROKEN_ERRORS = (TypeError, KeyError, AttributeError)


def broken_error(error: Exception) -> HTTPException:
    """
    形の崩れた問題の設定を取り込めなかった例外を, 画面に出す 400 にする関数

    Parameters
    ----------
    error: Exception
        起きた組み込みの例外

    Returns
    ----------
    exception: HTTPException
        400 の例外
    """
    # 例外の文が「。」で終わると, 括弧の中で「。)。」になるので, 末尾の
    # 「。」を外す (組み込みの例外は文が理由にならないので, 固定の文にして
    # ログに残す)
    reason = str(error).strip().rstrip("。")
    exception = HTTPException(400, message_of(
        error, "問題の取り込みに失敗しました",
        f"問題の形が崩れていて取り込めません ({reason})。"
    ))

    return exception


def repository_root(text: str) -> Path:
    """
    画面から受け取ったリポジトリの場所を, 絶対パスのフォルダにして返す関数

    Parameters
    ----------
    text: str
        リポジトリのフォルダの場所 (絶対パス. ~ から書ける)

    Returns
    ----------
    root: Path
        リポジトリのフォルダ

    Raises
    ----------
    HTTPException
        相対パス, 無い場所, フォルダでない場所の場合は 400
    """
    # 絶対パスのフォルダだけ
    root = local_path(text)
    try:
        exists = root.exists()
        folder = root.is_dir()
    except OSError as error:
        raise user_error(error) from error
    if not exists:
        raise HTTPException(400, f"フォルダ {root} が見つかりません。"
                            "場所を選び直してください。")
    if not folder:
        raise HTTPException(400, f"{root} はフォルダではありません。"
                            "リポジトリのフォルダを選んでください。")

    return root


@router.get("/repository")
def list_repository(path: str) -> dict[str, Any]:
    """
    リポジトリの ml-studio フォルダに置いた問題のファイルを並べる関数

    Parameters
    ----------
    path: str
        リポジトリのフォルダ (絶対パス)

    Returns
    ----------
    listing: dict[str, Any]
        path (リポジトリのフォルダ), folder (ml-studio フォルダの場所),
        exists (ml-studio フォルダがあるか), items (ファイルごとの file,
        path, name, error. ml-studio フォルダが無ければ空)

    Raises
    ----------
    HTTPException
        場所がリポジトリのフォルダでない場合と, 読めない場合は 400
    """
    # 一覧と読めない理由は ML-Quest が決める (中身は読むだけで写さない)
    root = repository_root(path)
    folder = root / ml_quest.REPOSITORY_FOLDER
    try:
        items = ml_quest.list_repository_problems(root)
        exists = folder.is_dir()
    except OSError as error:
        raise user_error(error) from error
    # 読めたファイルも, 作るときと同じ確認にかける (一覧で作れると見せて,
    # 押すと断ることが無いように)
    for item in items:
        if item["error"] is None:
            item["error"] = repository_error(root, item["file"])
    listing = {
        "path": str(root), "folder": str(folder), "exists": exists,
        "items": items,
    }

    return listing


def repository_problem(root: Path, name: str) -> dict[str, Any]:
    """
    リポジトリの問題のファイルを読み, 取り込める問題の設定にする関数

    Parameters
    ----------
    root: Path
        リポジトリのフォルダ
    name: str
        ml-studio フォルダの中のファイルの名前

    Returns
    ----------
    problem: dict[str, Any]
        取り込める問題の設定

    Raises
    ----------
    HTTPException
        読めない場合と, 問題の画面に出せない形の場合は 400
    """
    # ファイルを読む場所の決まり (ml-studio の中だけ) は ML-Quest が守る
    try:
        problem = ml_quest.read_repository_problem(root, name)
    except USER_ERRORS as error:
        raise user_error(error) from error
    except BROKEN_ERRORS as error:
        raise broken_error(error) from error
    problem = importable(problem)

    return problem


def repository_error(root: Path, name: str) -> Optional[str]:
    """
    リポジトリの問題のファイルから問題を作れない理由を返す関数

    Parameters
    ----------
    root: Path
        リポジトリのフォルダ
    name: str
        ml-studio フォルダの中のファイルの名前

    Returns
    ----------
    error: Optional[str]
        作れない理由の文 (作れるなら None)
    """
    # 作るときと同じ読み方と確認
    error: Optional[str] = None
    try:
        repository_problem(root, name)
    except HTTPException as caught:
        error = str(caught.detail)

    return error


@router.post("/problems/repository", status_code=201)
def create_from_repository(
    request: Request, body: RepositoryRequest
) -> dict[str, Any]:
    """
    リポジトリの ml-studio フォルダに置いた問題のファイルから問題の設定を
    作る関数

    作った問題の設定は保存場所へのコピーで, 元のファイルの場所は覚えない.
    ファイルにデータの場所があれば, データを入れるときと同じく写して読む
    (読めなくても問題の設定は作る)

    Parameters
    ----------
    request: Request
        リクエスト
    body: RepositoryRequest
        リポジトリのフォルダと, ml-studio フォルダの中のファイルの名前

    Returns
    ----------
    view: dict[str, Any]
        作った問題の設定. data_errors に, 読めずに外したデータの場所と
        理由の文 (読めたか, データの場所が無ければ空)

    Raises
    ----------
    HTTPException
        場所がリポジトリのフォルダでない場合と, ファイルを読めない場合は
        400
    """
    # 作ってから, 書いてあるデータを読む
    root = repository_root(body.path)
    problem = repository_problem(root, body.file)
    store = get_store(request)
    problem_id = store.create(problem)
    errors = attach_written(store, problem_id, problem, root)
    view = {**view_of(store, problem_id), "data_errors": errors}

    return view


def attach_written(
    store: Store, problem_id: str, problem: dict[str, Any], root: Path
) -> list[str]:
    """
    リポジトリから作った問題の設定に書いてあるデータを, 書いた読み方の
    まま写して読む関数

    読めないデータ, リポジトリの外を指すデータ, 読み方が辞書でないデータ
    は読まずにデータの記録を外し, 理由の文を返す (読めていない場所を入れた
    データに見せないため. 問題の画面の手元のデータの欄で入れ直す)

    Parameters
    ----------
    store: Store
        保存場所
    problem_id: str
        作った問題の設定の識別子
    problem: dict[str, Any]
        作った問題の設定 (データの場所は絶対パス)
    root: Path
        リポジトリのフォルダ

    Returns
    ----------
    errors: list[str]
        読まなかったデータの場所と理由の文
    """
    # リポジトリの外は, 他人のリポジトリを選んだときに使う人が選んでいない
    # ファイルを読まないように, 読まない (リンクの行き先で決める)
    errors = []
    inside = Path(os.path.realpath(root))
    for part, data in written_data(problem):
        source = Path(data["source"])
        reason: Optional[str] = None
        try:
            if not Path(os.path.realpath(source)).is_relative_to(inside):
                reason = (f"{source} はリポジトリの外を指しているので、データ"
                          "は入れていません。画面で入れ直してください。")
            elif not isinstance(data["options"], (dict, type(None))):
                reason = (f"{source} の読み方 (data.options) が項目の辞書で"
                          "ないので、データは入れていません。")
            elif not source.exists():
                reason = (f"{source} が見つからないので、データは入れて"
                          "いません。")
            else:
                attach_and_clean(
                    store, problem_id, source, part, data["options"] or None,
                    columns=not ml_quest.get_value(
                        scoped(problem, part), "information.columns"
                    ),
                )
        except HTTPException as error:
            reason = (f"{source} を読めなかったので、データは入れていません "
                      f"({str(error.detail).rstrip('。')})。")
        except Exception as error:
            # 想定外の例外も, 問題の設定は残すので, ログに残して固定の文
            log_unexpected(error, "リポジトリのデータの読み込みに失敗しました")
            reason = f"{source} を読めなかったので、データは入れていません。"
        if reason is None:
            continue
        errors.append(reason)
        with EDIT_LOCK:
            whole = load_or_404(store, problem_id)
            unread = scoped(whole, part)
            unread.pop("data", None)
            store.save(problem_id, unscoped(whole, part, unread))

    return errors


def written_data(
    problem: dict[str, Any]
) -> list[tuple[Optional[int], dict[str, Any]]]:
    """
    リポジトリから読んだ問題の設定で, データの場所を書いた所を並べる関数

    Parameters
    ----------
    problem: dict[str, Any]
        問題の設定 (データの場所は絶対パス)

    Returns
    ----------
    written: list[tuple[Optional[int], dict[str, Any]]]
        段の番号 (段が 1 つなら None) と, データの記録 (source と, 書いた
        ままの options)
    """
    # 段が 1 つなら問題の直下, 段に分けたなら段ごと
    places: list[tuple[Optional[int], Any]] = [(None, problem.get("data"))]
    if ml_quest.is_chained(problem):
        places = [(index, part.get("data") if isinstance(part, dict) else None)
                  for index, part in enumerate(parts_of(problem))]
    written = []
    for part, data in places:
        if not isinstance(data, dict):
            continue
        source = data.get("source")
        if not isinstance(source, str) or not Path(source).is_absolute():
            continue
        written.append((part, {
            "source": source, "options": data.get("options"),
        }))

    return written


@router.get("/problems/{problem_id}")
def get_problem(request: Request, problem_id: str) -> dict[str, Any]:
    """
    問題の設定と, 問い, 確認, 要約, 受け渡しを返す関数

    Parameters
    ----------
    request: Request
        リクエスト
    problem_id: str
        識別子

    Returns
    ----------
    view: dict[str, Any]
        画面に出す全て
    """
    # 読み込みだけ
    view = view_of(get_store(request), problem_id)

    return view


@router.get("/progress")
def get_progress(
    request: Request, problem: str, part: Optional[str] = None
) -> dict[str, Any]:
    """
    ML-Studio の段階の並びに出す, 問題の設定の段階の進みを返す関数

    書き出した学習のプロジェクトの有無 (is_project) と, 書き出した後に
    答えか入力データが変わったかから決める. 書き出した答えのままでも, 答えていない必須の
    問いが残れば partial にする (with_left). 問題の設定の段階は全ての問題で要り, 前提の
    物が無く, 長く動く処理も無いので skip, blocked, running は返さない.
    機械学習を使わないと決めた問題は書き出さないので, 書き出しは見ずに,
    答え終えたら done を返す (declined_progress. 段に分けた問題でも同じ).
    合うテンプレートの無い問題も書き出さないので, 書き終えたら done を返す
    (own_state)

    Parameters
    ----------
    request: Request
        リクエスト
    problem: str
        問題の識別子
    part: Optional[str] = None
        段に分けた問題で見る段の名前 (段が 1 つの問題では見ない. 無いか
        知らない名前なら全ての段の書き出しから決める)

    Returns
    ----------
    progress: dict[str, Any]
        state (none, partial, done, stale), summary (短い文), back (常に None.
        比べる物が自分の段階の答えで, 戻る先が無いため), next (次にすること.
        することが無ければ None)

    Raises
    ----------
    HTTPException
        問題が保存場所に無いか識別子の形が違えば 404, 壊れたファイルは 422
    """
    # 状態は変えずに次にすることを添える
    store = get_store(request)
    current = load_or_404(store, problem)
    try:
        progress = progress_for(store, problem, current, part)
    except HTTPException:
        raise
    except Exception as error:
        # 確認の中の想定外の例外で帯ごと出せなくならないように, 進みを確認
        # できないことを返す. 直せるのは問題の画面なので, そこを指す
        failure_reason(error, "問題の設定の段階の進みを作れませんでした")
        summary = ("問題の設定の進みを確認できません。問題を開いて、画面の上の"
                   "案内を見てください。")
        progress = {"state": "partial", "summary": summary, "back": None,
                    "next": {"label": "問題を開く", "detail": summary,
                             "path": f"/problems/{problem}"}}

    return progress


def progress_for(
    store: Store, problem: str, current: dict[str, Any], part: Optional[str]
) -> dict[str, Any]:
    """
    問題の設定の段階の進みを, 問題の設定から決める関数

    Parameters
    ----------
    store: Store
        保存場所
    problem: str
        問題の識別子
    current: dict[str, Any]
        今の問題の設定
    part: Optional[str]
        段に分けた問題で見る段の名前

    Returns
    ----------
    progress: dict[str, Any]
        get_progress と同じ形
    """
    declined = declined_of(store, problem)
    if ml_quest.get_value(current, "ml.use") is False:
        progress = declined_progress(problem, current, declined)
        return progress
    if ml_quest.is_chained(current):
        progress = chained_progress(store, problem, current, part)
        return progress
    if ml_quest.is_own(current):
        state, summary = own_state(
            any(item["level"] == "error" for item in ml_quest.check(current)),
            restart_text(current, ml_quest.questions(current), 0)
        )
    else:
        state, summary = progress_state(store, problem, current)
        state, summary = with_left(state, summary, ml_quest.questions(current))
    record = project_of(current)
    recorded = record["path"] if record is not None else None
    progress = {"state": state, "summary": summary, "back": None,
                "next": next_step(problem, current, state, recorded,
                                  declined=declined)}

    return progress


def left_of(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """
    今要る必須の問いのうち, まだ答えていない問いを返す関数

    Parameters
    ----------
    items: list[dict[str, Any]]
        数える問い

    Returns
    ----------
    left: list[dict[str, Any]]
        まだ答えていない問い (並びはそのまま)
    """
    left = [item for item in items
            if item["applies"] and item["required"] and not item["answered"]]

    return left


def restart_text(
    single: dict[str, Any], items: list[dict[str, Any]], part: int
) -> str:
    """
    合うテンプレートの無い問題か段で, 「式で組み立てる」に選び直すと書き出せることの
    文を返す関数

    ここで終わりと受け取られないように, 問題の画面の終わりの案内と同じことを
    伝える

    Parameters
    ----------
    single: dict[str, Any]
        段が 1 つの問題の設定
    items: list[dict[str, Any]]
        問いの並び (段に分けた問題では, 全ての段の問い)
    part: int
        段の番号

    Returns
    ----------
    text: str
        文 (「式で組み立てる」を選べなければ空)
    """
    role = next((item for item in items
                 if item["id"] == f"ml.parts.{part}.role"), None)
    if role is None or ml_quest.COMPOSE not in [
        choice["value"] for choice in role["choices"]
    ]:
        return ""

    # 学ばない課題で書き出すのは, 学習でなく, 式を解くためのコード
    support = ml_quest.form_support(single)
    untrained = support is not None and support["status"] == "untrained"
    code = "解くためのコード" if untrained else "学習のコード"
    text = (f"{role['section']} の節で「式で組み立てる」に選び直すと、{code}を"
            "書き出せます。")

    return text


def own_state(waiting: bool, restart: str) -> tuple[str, str]:
    """
    合うテンプレートの無い問題か段の, 問題の設定の段階の状態と短い文を決める関数

    学習のプロジェクトは書き出さないので, 書き出しの記録は見ない. 必須の問い
    に答え終わり, 直すところも無ければ, 問題の設定はここで終わる

    Parameters
    ----------
    waiting: bool
        答えていない必須の問いか, 直すところが残っているか
    restart: str
        選び直すと書き出せることの文 (restart_text. 選び直せなければ空)

    Returns
    ----------
    result: tuple[str, str]
        状態 (none, done) と短い文
    """
    # 合うテンプレートがあっても「合うテンプレートは無い」を選べるので, 理由は言わない
    ending = (f"{restart}今のままなら、書き出しません。" if restart
              else "学習のコードは書き出しません。")
    result = (("none", "残りの問いに答え、直すところを直すと、課題の形を書き"
               "終えられます。") if waiting
              else ("done", f"課題の形を書き終えました。{ending}"))

    return result


def with_left(
    state: str, summary: str, items: list[dict[str, Any]]
) -> tuple[str, str]:
    """
    書き出し済み (done) でも答えていない必須の問いが残れば, 途中 (partial) に
    替える関数

    「答えていない問いが残ったまま書き出す」で書き出すと, 答えは書き出した
    ときと同じなので done になる. 済みの印を出すと, 次にすることの「問いに
    答える」と食い違うので, 途中にする. 書き出した学習のプロジェクトはある
    ので, データの分析には進める. stale と none は替えない (どちらも済みと
    読めず, 書き出し直すか書き出すことを先に伝えるため)

    Parameters
    ----------
    state: str
        書き出しから決めた状態 (none, done, stale)
    summary: str
        その状態の短い文
    items: list[dict[str, Any]]
        数える問い (段に分けた問題では, その段で見る問い)

    Returns
    ----------
    result: tuple[str, str]
        状態と短い文
    """
    left = len(left_of(items))
    if state != "done" or left == 0:
        return state, summary
    result = ("partial",
              f"学習のプロジェクトは書き出しましたが、答えていない必須の問いが "
              f"{left} 件残っています。データの分析には進めます。")

    return result


def findings_of(problem: dict[str, Any]) -> list[dict[str, Any]]:
    """
    確認の欄の項目を返す関数

    ML-Quest の確認 (check) に, 答えの組で学習のプロジェクトを書き出せない
    理由 (project_finding) を足す. 理由は直すために変える問いに付くので, 確認
    の欄から押すとその問いの節が開く. 次にすることのバーと書き出すボタンの
    下の文も, 同じ理由を出す. ML-Quest の check に入れないのは, 書き出せる
    かを決める関数が check を呼ぶため. 段に分けた問題は段ごとに書き出す
    ので, 段ごとの理由を段の順に足す (場所は段の問い)

    Parameters
    ----------
    problem: dict[str, Any]
        問題の設定

    Returns
    ----------
    findings: list[dict[str, Any]]
        check の結果と, 書き出せない理由 (あれば最後に. 段に分けた問題では
        段ごとに 1 件まで)
    """
    # 段が 1 つの問題は check の結果を使い回す
    findings: list[dict[str, Any]] = ml_quest.check(problem)
    if ml_quest.is_chained(problem):
        found = [ml_quest.project_finding(problem, part=index)
                 for index in range(len(problem["ml"]["parts"]))]
    else:
        found = [ml_quest.project_finding(problem, findings)]
    findings = [*findings, *(item for item in found if item is not None)]

    return findings


def finished_without_ml(
    problem: dict[str, Any],
    findings: Optional[list[dict[str, Any]]] = None
) -> bool:
    """
    機械学習を使わないと決めて, 問題の設定を終えたかを返す関数

    機械学習を使わないと答え, 確認に error が無ければ終えた. ML-Quest の
    確認は, 答えていない必須の問いも error にするので, 答えていない問いも含めて見る

    Parameters
    ----------
    problem: dict[str, Any]
        問題の設定
    findings: Optional[list[dict[str, Any]]] = None
        確認 (ml_quest.check の結果. 無ければここで求める)

    Returns
    ----------
    finished: bool
        終えたか
    """
    # 使わないと答えた問題だけ, 確認の error を見る
    if ml_quest.get_value(problem, "ml.use") is not False:
        return False
    if findings is None:
        findings = ml_quest.check(problem)
    finished = not any(item["level"] == "error" for item in findings)

    return finished


def declined_progress(
    problem_id: str, current: dict[str, Any],
    declined: Collection[str] = ()
) -> dict[str, Any]:
    """
    機械学習を使わないと決めた問題で, 問題の設定の段階がどこまで進んだかを
    返す関数

    学習のプロジェクトは書き出さないので, 書き出しの記録は見ない. 直すところ
    (確認の error) が無ければ, 問題の設定はここで終わるので done にする.
    後ろの 4 つの段階は不要 (skip) になる. done の短い文は, 使わない判断を
    データで確かめていないことを伝える. next は返さない (考えて決めた人に,
    問題を開くたびに戻る案内を出し続けないため)

    Parameters
    ----------
    problem_id: str
        識別子
    current: dict[str, Any]
        今の問題の設定 (機械学習を使わない)
    declined: Collection[str] = ()
        「答えない」を選んだ問いの識別子

    Returns
    ----------
    progress: dict[str, Any]
        get_progress と同じ形
    """
    # 確認に error が無ければ終えた (答えていない必須の問いも error に入る)
    progress: dict[str, Any]
    if finished_without_ml(current):
        progress = {"state": "done",
                    "summary": ("機械学習を使わないと決めました (データでは"
                                "確かめていません)。"),
                    "back": None, "next": None}
        return progress
    progress = {"state": "none",
                "summary": ("機械学習を使わないと決めました。残りの問いに答え、"
                            "直すところを直すと、問題の設定を終えられます。"),
                "back": None,
                "next": next_step(problem_id, current, "none", None,
                                  declined=declined)}

    return progress


def chained_progress(
    store: Store, problem_id: str, current: dict[str, Any],
    part: Optional[str]
) -> dict[str, Any]:
    """
    段に分けた問題の, 問題の設定の段階の進みを返す関数

    書き出しは段ごとなので, 選んだ段の書き出しから決める. 段を選んでいなければ
    全ての段から決める (書き出していない段があれば none, 次に古い段があれば
    stale, 次に答えていない必須の問いが残る段があれば partial, 全て書き出し
    済みで残る問いも無ければ done).
    次にすることは, 状態を決めた段の問い, データ, 直すところ, 書き出しと, 段に
    関係のない問いから決める (他の段の答えていない問いとデータは, その段で出す).
    ただし段を選んでいなければ, 答えの組で書き出せない段があるとき, 次にする
    ことだけはその段で決める (答えを進めても書き出せないため). 合うテンプレートの
    無い段は書き出しを見ずに, 書き終えたかだけを見る (own_state. この段の
    ために全体が済まないことが無いように)

    Parameters
    ----------
    store: Store
        保存場所
    problem_id: str
        識別子
    current: dict[str, Any]
        今の問題の設定 (段が 2 つ以上)
    part: Optional[str]
        段の名前

    Returns
    ----------
    progress: dict[str, Any]
        get_progress と同じ形
    """
    # 段ごとの書き出しの状態 (段の名前が当たればその段だけ)
    names = [entry.get("id") if isinstance(entry, dict) else None
             for entry in current["ml"]["parts"]]
    indexes = ([names.index(part)] if part is not None and part in names
               else list(range(len(names))))
    every = ml_quest.questions(current)
    declined = declined_of(store, problem_id)
    states = []
    for index in indexes:
        single = scoped(current, index)
        items = part_items(current, every, index, declined)
        if ml_quest.is_own(single):
            state, summary = own_state(
                part_error_section(current, index)[0] or bool(left_of(items)),
                restart_text(single, every, index)
            )
        else:
            state, summary = progress_state(store, problem_id, single)
            state, summary = with_left(state, summary, items)
        states.append((index, state, summary))
    first = next((item for item in states if item[1] == "none"), None)
    stale = next((item for item in states if item[1] == "stale"), None)
    partial = next((item for item in states if item[1] == "partial"), None)
    index, state, summary = first or stale or partial or states[0]
    label = names[index] if isinstance(names[index], str) else None
    if label is not None and len(indexes) > 1:
        summary = f"「{label}」の段: {summary}"

    # 次にすることは, 答えの組で書き出せない段があればその段 (確認の欄の
    # 「次は」も, 理由のある最初の段を指す). 無ければ状態を決めた段
    blocked = next((item for item in states if item[1] != "done"
                    and ml_quest.project_finding(current, part=item[0])
                    is not None), None)
    at, at_state = (index, state) if blocked is None else blocked[:2]
    base = f"/problems/{problem_id}"
    single = scoped(current, at)
    record = project_of(single)
    recorded = record["path"] if record is not None else None
    step = next_step(problem_id, current, at_state, recorded, part=at,
                     declined=declined)
    progress = {"state": state, "summary": summary, "back": None,
                "next": step if step is None or step["path"] != base
                else {**step, "path": f"{base}?handoff={at}"}}

    return progress


def error_path(
    base: str, current: dict[str, Any], items: list[dict[str, Any]]
) -> str:
    """
    最初の直すところ (確認の error) の問いの節への行き先を返す関数

    Parameters
    ----------
    base: str
        問題の画面の行き先
    current: dict[str, Any]
        今の問題の設定
    items: list[dict[str, Any]]
        問いの並び

    Returns
    ----------
    path: str
        節の引数付きの行き先 (問いに結べなければ base)
    """
    # 手元のデータの項目と元の場所の確認は, 手元のデータの問いで直す
    sections = {item["id"]: item["section"] for item in items}
    for finding in ml_quest.check(current):
        if finding["level"] != "error":
            continue
        target = ("data.source" if finding["id"] in ("data", "data.origin")
                  else finding["id"])
        if target in sections:
            return f"{base}?section={sections[target]}"

    return base


def part_error_section(
    current: dict[str, Any], part: int
) -> tuple[bool, Optional[int]]:
    """
    段に分けた問題の 1 つの段に, 直すところ (確認の error) があるかと,
    その最初の節を返す関数

    取り出した段の確認 (段の答えと, その段に掛かる段に関係のない答え) と,
    段に分けた問題の確認のうちその段の場所 (ml.parts.<番号>. の下. 前の段との
    つなぎなど) に付くものを見る. 最終の答えを決める段の確認は, その問いを出す
    最後の段で見る (part_items と同じ)

    Parameters
    ----------
    current: dict[str, Any]
        今の問題の設定 (段が 2 つ以上)
    part: int
        段の番号

    Returns
    ----------
    result: tuple[bool, Optional[int]]
        直すところがあるかと, 問いに結べた直すところの最も前の節 (結べな
        ければ None)
    """
    # 手元のデータの項目と元の場所の確認は, 手元のデータの問いで直す. 取り
    # 出した段の確認の識別子は, 2 段目以降でも ml.parts.0.* (ML-Quest の
    # part_problem は段を 1 つ目に置くため)
    single = scoped(current, part)
    prefix = f"ml.parts.{part}."
    final = part == len(current["ml"]["parts"]) - 1
    sections = {item["id"]: item["section"]
                for item in ml_quest.questions(single)}
    sections.update({item["id"]: item["section"]
                     for item in ml_quest.questions(current)
                     if item.get("part") == part
                     or item["id"] == "action.part"})
    errors = [finding["id"] for finding in ml_quest.check(single)
              if finding["level"] == "error"]
    errors += [finding["id"] for finding in ml_quest.check(current)
               if finding["level"] == "error"
               and (finding["id"].startswith(prefix)
                    or finding["id"] == "action.part" and final)]
    found = []
    for target in errors:
        for tail in ("data.origin", "data"):
            if target == tail or target.endswith(f".{tail}"):
                target = target[:len(target) - len(tail)] + "data.source"
                break
        if target in sections:
            found.append(sections[target])
    result = (bool(errors), min(found) if found else None)

    return result


def part_items(
    current: dict[str, Any], items: list[dict[str, Any]], part: int,
    declined: Collection[str] = ()
) -> list[dict[str, Any]]:
    """
    段に分けた問題の問いから, 1 つの段で次にすることを決める問いを選ぶ関数

    その段の問いと, 段に関係のない問いのうち, その段を取り出した問題でも
    要るものを残す (最後でない段は最終の答えの問いを持たないため). 段に
    分けた問題だけの段に関係のない問い (最終の答えを決める段など) は,
    最後の段で残す

    Parameters
    ----------
    current: dict[str, Any]
        今の問題の設定 (段が 2 つ以上)
    items: list[dict[str, Any]]
        段に分けた問題の問いの並び
    part: int
        段の番号
    declined: Collection[str] = ()
        「答えない」を選んだ問いの識別子 (流れで問う任意の問いのうち,
        これに無いものも要る問いとして残す)

    Returns
    ----------
    chosen: list[dict[str, Any]]
        残した問い (並びはそのまま)
    """
    # 取り出した段の問いの識別子と, そのうち今要るもの
    own = ml_quest.questions(scoped(current, part))
    known = {item["id"] for item in own}
    needed = {item["id"] for item in own
              if item["applies"] and (item["required"] or (
                  item.get("ask") and item["id"] not in declined))}
    final = part == len(current["ml"]["parts"]) - 1
    chosen = [item for item in items
              if item.get("part") == part
              or item.get("part") is None and (
                  item["id"] in needed or final and item["id"] not in known
              )]

    return chosen


def section_path(base: str, section: int, part: Optional[int]) -> str:
    """
    問題の画面で節を開く行き先を返す関数

    Parameters
    ----------
    base: str
        問題の画面の行き先
    section: int
        開く節
    part: Optional[int]
        段に分けた問題で見る段の番号 (段が 1 つの問題は None)

    Returns
    ----------
    path: str
        節の引数 (section) と, 段に分けた問題では受け渡しの欄の段の引数
        (handoff) 付きの行き先
    """
    # 段の欄と受け渡しの欄でもその段を開く
    path = f"{base}?section={section}"
    if part is not None:
        path += f"&handoff={part}"

    return path


def progress_state(
    store: Store, problem_id: str, current: dict[str, Any]
) -> tuple[str, str]:
    """
    問題の設定の段階の状態と短い文を決める関数

    Parameters
    ----------
    store: Store
        保存場所
    problem_id: str
        識別子
    current: dict[str, Any]
        今の問題の設定

    Returns
    ----------
    result: tuple[str, str]
        状態 (none, done, stale) と短い文

    Raises
    ----------
    HTTPException
        記録の場所を調べられなければ 422
    """
    # 選べなくなった作り方の答えが残っていれば, 書き出したファイルがあっても
    # none (後ろの段階は作り方を選び直すまで進めないため)
    retired = retired_method_summary(current)
    if retired is not None:
        return "none", retired
    # 記録が無い, 壊れている, 記録の場所に学習のプロジェクトが無い場合は
    # none
    record = project_of(current)
    path = record["path"] if record is not None else None
    if path is None:
        return "none", "学習のプロジェクトをまだ書き出していません。"
    if not path or not Path(path).is_absolute():
        return "none", ("書き出した場所の記録が壊れているので、書き出して"
                        "ください。")
    try:
        exists = is_project(Path(path))
    except OSError as error:
        # 調べられないのに済みと見せないよう, 他の段階と同じく読めない扱い
        LOGGER.warning("学習のプロジェクトを調べられません", exc_info=error)
        raise HTTPException(
            422, "書き出した学習のプロジェクトを調べられません。"
            "場所の権限を確かめてください。"
        ) from error
    if not exists:
        return "none", ("記録した場所に学習のプロジェクトが無いので、"
                        "書き出してください。")
    result = copy_state(store, problem_id, current, Path(path))

    return result


def retired_method_summary(problem: dict[str, Any]) -> Optional[str]:
    """
    作り方の答えが選べなくなった作り方なら, 選び直すよう伝える短い文を返す
    関数

    選べなくなった作り方 (規則, 学習済みのモデルをそのまま) の答えが残った古い
    問題は, 前に書き出した学習のプロジェクトがあっても後ろの段階へ渡せない.
    ML-Studio のバーが問題の設定の段階を済みと読んで飛ばさないよう, 進捗の
    状態を決める前に見る. 選べなくなった作り方の組は ML-Quest の
    RETIRED_METHODS

    Parameters
    ----------
    problem: dict[str, Any]
        問題の設定 (段に分けた問題は段を取り出したもの)

    Returns
    ----------
    summary: Optional[str]
        短い文 (選べなくなった作り方でなければ None)
    """
    # 機械学習を使い, 作り方の答えが選べなくなった作り方のときだけ (知らない
    # 値は ML-Quest の確認が別の文で伝える)
    method = ml_quest.active_value(problem, f"{ml_quest.PART}.method")
    if method not in ml_quest.RETIRED_METHODS:
        return None
    # 規則で足りる人の行き先は「いいえ」なので, 規則ではそれも伝える
    name = ml_quest.METHOD_NAMES.get(method, method)
    summary = (f"作り方の「{name}」は選べなくなりました。作り方を選び直すと"
               "、後ろの段階へ進めます。")
    if method == "rule":
        summary = (f"作り方の「{name}」は選べなくなりました。規則で足りるなら"
                   "「機械学習を使いますか」を「いいえ」にし、学習するなら"
                   "作り方を選び直してください。")

    return summary


def retired_step(
    current: dict[str, Any], every: list[dict[str, Any]],
    part: Optional[int]
) -> Optional[dict[str, Any]]:
    """
    選べなくなった作り方の答えが残っていれば, 作り方を選び直す「次に
    すること」を返す関数

    Parameters
    ----------
    current: dict[str, Any]
        今の問題の設定
    every: list[dict[str, Any]]
        問いの並び (ml_quest.questions の結果)
    part: Optional[int]
        段に分けた問題で見る段の番号 (段が 1 つの問題は None)

    Returns
    ----------
    step: Optional[dict[str, Any]]
        label, detail, path (問題の画面からの引数の部分. 先頭は「?」).
        選べる作り方なら None
    """
    # 段を取り出して見る. 文は取り出した段の確認の作り方の error
    single = current if part is None else scoped(current, part)
    summary = retired_method_summary(single)
    if summary is None:
        return None
    key = f"{ml_quest.PART}.method"
    detail = next((item["message"] for item in ml_quest.check(single)
                   if item["id"] == key and item["level"] == "error"),
                  summary)
    asked = key if part is None else f"ml.parts.{part}.method"
    section = next((item["section"] for item in every
                    if item["id"] == asked), 5)
    step = {"label": "作り方を選び直す", "detail": detail,
            "path": section_path("", section, part)}

    return step


def next_step(
    problem_id: str, current: dict[str, Any], state: str,
    recorded: Optional[str], part: Optional[int] = None,
    declined: Collection[str] = ()
) -> Optional[dict[str, Any]]:
    """
    ML-Studio の「次にすること」(label, detail, path) を決める関数

    決め方は part_step. 段に分けた問題では, 指す段の名前 (part) を添える
    (ML-Studio が, 他の段の問いを指すときもバーにその段の名前を出せるように)

    Parameters
    ----------
    problem_id: str
        識別子
    current: dict[str, Any]
        今の問題の設定
    state: str
        進みの状態 (none, partial, done, stale)
    recorded: Optional[str]
        書き出しの記録の場所 (記録が無いか場所が文字でなければ None)
    part: Optional[int] = None
        段に分けた問題で見る段の番号 (段が 1 つの問題は None)
    declined: Collection[str] = ()
        「答えない」を選んだ問いの識別子

    Returns
    ----------
    step: Optional[dict[str, Any]]
        label, detail, path と, 段に分けた問題では part (指す段の名前).
        することが無ければ None
    """
    # 他の段の問いを指すときは, part_step がその段の番号を添える
    step = part_step(problem_id, current, state, recorded, part, declined)
    if step is None or part is None:
        return step
    target = step.pop("target", part)
    step = {**step, "part": part_name(current, target)}

    return step


def part_step(
    problem_id: str, current: dict[str, Any], state: str,
    recorded: Optional[str], part: Optional[int] = None,
    declined: Collection[str] = ()
) -> Optional[dict[str, Any]]:
    """
    「次にすること」(label, detail, path) を決める関数. next_step から呼ばれる

    問いの並びのまま進める (1 から 4 の節はデータ無しで答える順のまま).
    答えていない問い, データ, 書き出しの順に見る. 段に分けた問題では, その段
    の問いと, どの段にも関係する問いだけを見る (他の段の答えていない問いと
    データで, その段ですることが隠れないように). ただし, その段で最初に答えて
    いない問いか, データを入れる問いのどちらかより前の節に, 他の段の必須の
    問いが残っていれば, その問いを指す (問題の画面は節の順に答えるので, 前の
    節の問いを残して次の節へ進ませないため). データの分析の段階が要らない
    問題 (ML-Quest の stage_needs. 段に分けた問題ではその段) では, データを
    指さない. 書き出しと直すところは段ごとにできるので, 他の段の問いを
    待たない. 流れで問う任意の問い (ask) は指さない (問題の画面の要点の
    進み具合, 確認の欄の「次は」, 書き出すダイアログの一覧と同じく, 必須の
    問いの残りだけを見る. 任意の問いは書き出しを止めないため)

    Parameters
    ----------
    problem_id: str
        識別子
    current: dict[str, Any]
        今の問題の設定
    state: str
        進みの状態 (none, partial, done, stale)
    recorded: Optional[str]
        書き出しの記録の場所 (記録が無いか場所が文字でなければ None.
        progress_state の文と合わせるため)
    part: Optional[int] = None
        段に分けた問題で見る段の番号 (段が 1 つの問題は None)
    declined: Collection[str] = ()
        「答えない」を選んだ問いの識別子

    Returns
    ----------
    step: Optional[dict[str, Any]]
        label, detail, path (段階の頭からの行き先). 他の段の問いを指す
        ときは target (その段の番号) も. することが無ければ None
    """
    # 段に分けた問題で書き出し済みの段には, 次にすることが無い (ML-Studio は
    # 全ての段階が済むと後ろから次にすることを探すので, 済んだ段に残さない)
    base = f"/problems/{problem_id}"
    if part is not None and state == "done":
        return None
    # 要る問いの最初の答えていない問いと, 今要るのに入っていない手元のデータ
    # まだ答えていない問いは, 答えていない必須の問いだけ. 前の節に流れで問う
    # 任意の問いが残っていても指さない (問題の画面の要点と確認の欄と同じ節を
    # 指すため)
    def waiting(item: dict[str, Any]) -> bool:
        return bool(item["applies"] and not item["answered"]
                    and item["required"])

    every = ml_quest.questions(current)
    items = (every if part is None
             else part_items(current, every, part, declined))
    left = next((item for item in items if waiting(item)), None)
    # データの分析の段階が要らない問題 (シミュレータで集める方策など. ML-Quest
    # の stage_needs) では, 手元のデータが空でも指さない (要らないデータを
    # 探させないため). 段に分けた問題では, その段で要るかを見る
    data = next((item for item in items
                 if item["id"].endswith("data.source")
                 and item["applies"] and not item["answered"]), None)
    # 要るかを調べられないときは, 要るものとして進める (進みの表示を止めないため)
    if data is not None and not made(
        [], "data_needed", "データの分析が要るかの確認", True,
        data_needed_of, current, part
    ):
        data = None
    # テンプレートを選ぶ問いが残る間は, データが要るかがまだ決まらないので, 指さずに
    # 問いに答えてもらう (式で組み立てる課題は, データが無くてもよい)
    if any(item["id"].endswith(".role") and waiting(item) for item in items):
        data = None

    def answer_step(
        item: dict[str, Any], at: Optional[int] = part
    ) -> dict[str, Any]:
        number = item["section"]
        title = ml_quest.section_titles(current)[number]
        detail = f"「{number}. {title}」に答えていない問いがあります。"
        if at != part and at is not None:
            detail = (f"「{part_name(current, at)}」の段の「{number}. {title}」"
                      "に、答えていない問いがあります。先にこの問いに答えて"
                      "ください。")
        step: dict[str, Any] = {"label": "問いに答える", "detail": detail,
                                "path": section_path(base, number, at)}
        if at != part:
            step["target"] = at
        return step

    def owner_of(item: dict[str, Any]) -> Optional[int]:
        # 段の番号が無い問いは, どの段にも関係する問い. part_items で, その
        # 問いを見る最初の段を探し, その段の問いとして指す. 最後の段でだけ見る
        # 問い (最終の答えをどの段から決めるか) は, 最後の段になる. どの段でも
        # 見ない問いは指さない. 指した段の次にすることが, その問いを飛ばす
        # ため
        owner: Optional[int] = item.get("part")
        if owner is not None:
            return owner
        for index in range(len(current["ml"]["parts"])):
            if any(entry["id"] == item["id"]
                   for entry in part_items(current, every, index, declined)):
                return index
        return None

    # 選べなくなった作り方の答えが残っていれば, 何より先に作り方の問いを
    # 指す (選び直すまで後ろの段階へ渡せないため). 文は ML-Quest の確認の文
    retired = retired_step(current, every, part)
    if retired is not None:
        return {**retired, "path": base + retired["path"]}

    # 答えの組で書き出せないなら, 答えていない問いとデータより先に, 変える
    # 問いを指す (答えを進めても書き出せないため). 文と行き先は確認の欄の
    # 項目と同じ. 段に分けた問題では, その段の理由と段の問い
    found = ml_quest.project_finding(current, part=part)
    if found is not None:
        sections = {item["id"]: item["section"] for item in every}
        section = sections.get(found["id"])
        return {"label": "直すところを直す", "detail": found["message"],
                "path": (base if section is None
                         else section_path(base, section, part))}

    # 段に分けた問題で, その段で最初に答えていない問いか, データを入れる
    # 問いのどちらかより前の節に残る, 他の段のまだ答えていない必須の問い
    if part is not None and (left is not None or data is not None):
        bound = min(item["section"] for item in (left, data)
                    if item is not None)
        own = {item["id"] for item in items}
        for item in every:
            if (item["id"] in own or not waiting(item)
                    or item["section"] >= bound):
                continue
            owner = owner_of(item)
            if owner is not None:
                return answer_step(item, owner)

    # 段に分けた問題は, 段の手元のデータの問いが段の問いの途中にあり, 画面は
    # 最初の答えていない問いより後の問いを畳むので, 節でなく問いの並びで比べる (画面
    # の「次に答える問い」と同じ問いを指すように)
    if left is not None and (data is None or (
        left["section"] < data["section"] if part is None
        else items.index(left) < items.index(data)
    )):
        return answer_step(left)
    if data is not None and part is None:
        detail = ("課題は答え済みです。足りないのはデータだけです。"
                  if left is None
                  else "データを入れると、残りの問いの答えの候補が出ます。")
        return {"label": "データを選ぶ", "detail": detail,
                "path": section_path(base, data["section"], part)}
    if data is not None and part is not None:
        # 他の段にデータを入れた後でも分かるように, 段ごとに入れることを言う
        name = part_name(current, part)
        detail = (f"「{name}」の段は、答えがそろっていて、データだけが"
                  "足りません。"
                  if left is None
                  else f"「{name}」の段に入れると、残りの問いの答えの候補が"
                  "出ます。")
        return {"label": "この段のデータを選ぶ",
                "detail": f"データは段ごとに入れます。{detail}",
                "path": section_path(base, data["section"], part)}
    if left is not None:
        return answer_step(left)
    # 機械学習を使わない問題と, 合うテンプレートの無い問題は書き出さない. 直すところ
    # が残れば直して終える
    if ml_quest.get_value(current, "ml.use") is False or (
        part is None and ml_quest.is_own(current)
    ):
        if not any(item["level"] == "error"
                   for item in ml_quest.check(current)):
            return None
        return {"label": "直すところを直す",
                "detail": ("確認で出た直すところを直すと、問題の設定を"
                           "終えられます。"),
                "path": error_path(base, current, items)}
    if part is None:
        if ml_quest.project_error(current) is not None:
            return {"label": "直すところを直す",
                    "detail": "確認で出た直すところを直すと書き出せます。",
                    "path": error_path(base, current, items)}
    else:
        # 段に分けた問題は, テンプレートを組めても直すところが残れば先に直す (前の段
        # とのつなぎや最終の答えの直すところを残して書き出すと, 段をつないだ
        # 推論で食い違うため)
        # 合うテンプレートの無い段は書き出さないので, 書き終えることだけを言う
        single = scoped(current, part)
        own_part = ml_quest.is_own(single)
        blocked = ml_quest.project_error(single) is not None
        errors, section = part_error_section(current, part)
        if own_part and not errors:
            return None
        if blocked or errors:
            return {"label": "確認で出た所を直す",
                    "detail": ("確認で「直す」と出た所を直すと、この段を書き"
                               "終えられます。" if own_part else
                               "確認で「直す」と出た所を直すと、書き出せます。"
                               if blocked else
                               "書き出す前に、確認で「直す」と出た所を"
                               "直します。"),
                    "path": (f"{base}?handoff={part}" if section is None
                             else section_path(base, section, part))}
    # 読み直しが要る間は書き出せないので, 読み方に関わる問いのある節を指す
    # (読み直すボタンは, どの節にも出る)
    chosen = current if part is None else scoped(current, part)
    reason = stale_message(chosen)
    if reason is not None:
        key = ml_quest.stale_reading(chosen)[0]
        key = key if part is None else chained_key(current, part, key)
        return {"label": "データを読み直す", "detail": reason,
                "path": section_path(base, next(
                    item["section"] for item in every if item["id"] == key
                ), part)}

    # 書き出すときは, 問題の画面で書き出すダイアログを開く (検索の引数 export
    # に段の番号. 段が 1 つの問題は 0). 段に分けた問題は, 段の欄のある 5 の節と,
    # 受け渡しの欄でその段を開く
    export = (f"{base}?export=0" if part is None
              else f"{base}?section=5&handoff={part}&export={part}")
    if state == "none":
        if recorded is not None:
            broken = not recorded or not Path(recorded).is_absolute()
            return {"label": "書き出す",
                    "detail": ("書き出した場所の記録が壊れています。"
                               if broken else
                               "記録した場所に学習のプロジェクトがありません。"),
                    "path": export}
        return {"label": "書き出す",
                "detail": ("答えがそろったので、学習のプロジェクトを書き出します。"
                           "書き出した後に次の段階へ進めます。"),
                "path": export}
    if state == "stale":
        return {"label": "書き出し直す",
                "detail": ("書き出した後に、答えか一緒に使う入力データが変わり"
                           "ました。"),
                "path": export}

    return None


# 書き出した学習のコードが古いときの文 (画面の書き出し直すボタンの説明にも使う).
# 入力データはデータの分析の段階で足すので, 答えを変えていなくても古くなる
STALE = {
    ml_quest.OUTDATED_ANSWERS: (
        "学習のプロジェクトを書き出した後に問題の答えが変わりました。書き出し直"
        "すと、後続の段階が新しい答えを使えます。"
    ),
    ml_quest.OUTDATED_MATERIALS: (
        "学習のプロジェクトを書き出した後に、データの分析で一緒に使う入力データを足した"
        "か外しました。書き出し直すと、学習のコードに反映されます。"
    ),
}

# コピーが使えず, 問題の答えが変わったか分からないときの文
UNKNOWN = ("学習のプロジェクトを書き出し済みです。"
           "問題の答えが変わったかは、コピーが使えず分かりません。")

# 記録した場所に, 別の問題から書き出した学習のプロジェクトがあるときの文
OTHER = ("記録した場所の学習のプロジェクトは別の問題から書き出したものなので、"
         "この問題から書き出してください。")


def copy_state(
    store: Store, problem_id: str, current: dict[str, Any], path: Path
) -> tuple[str, str]:
    """
    学習のプロジェクトの problem.yaml のコピーと, 今の問題の答えと入力データを比べる
    関数

    Parameters
    ----------
    store: Store
        保存場所
    problem_id: str
        識別子
    current: dict[str, Any]
        今の問題の設定
    path: Path
        学習のプロジェクトのディレクトリ

    Returns
    ----------
    result: tuple[str, str]
        状態 (none, done, stale) と短い文. コピーの元が別の問題なら none
        (この問題からは書き出していないため). コピーが無い, 読めない,
        元が書いていないか調べられない場合は, 古いと出さずに done で
        新しさが分からない文
    """
    # 目印が無いものは古いと出さない
    unknown = ("done", UNKNOWN)
    place = path / "problem.yaml"
    try:
        # FIFO や特殊ファイルへのリンクを開いて止まらないように
        if place.is_symlink() or not place.is_file():
            return unknown
        copy = ml_quest.load_problem(place)
        origin = copy.get("origin")
        if not isinstance(origin, str):
            return unknown
        if Path(origin).resolve() != (
            store.place(problem_id) / "problem.yaml"
        ).resolve():
            return "none", OTHER
        changed = ml_quest.outdated_code(copy, current)
        # 入力データを足すと書き出しを断られる問題 (コードを自分で書く人は, 入力データを足し
        # たまま進める) では, 書き出し直せないので古いと出さない
        if (changed == ml_quest.OUTDATED_MATERIALS
                and ml_quest.project_error(current) is not None):
            changed = None
    except (*READ_ERRORS, KeyError, TypeError, AttributeError, RuntimeError):
        return unknown
    if changed is None:
        return "done", "学習のプロジェクトを書き出し済みです。"

    return "stale", STALE[changed]


@router.get("/problems/{problem_id}/version")
def get_version(request: Request, problem_id: str) -> dict[str, Any]:
    """
    問題のファイルの中身のハッシュ値だけを返す関数 (画面が他での書き換えに
    気付くため. 軽いので何度も呼べる)

    Parameters
    ----------
    request: Request
        リクエスト
    problem_id: str
        識別子

    Returns
    ----------
    version: dict[str, Any]
        version (中身の sha256)
    """
    # 無い (確かめた直後に消えた場合も) 問題の設定は 404
    store = get_store(request)
    try:
        version = {"version": store.version(problem_id)}
    except (KeyError, OSError) as error:
        raise HTTPException(
            404,
            f"問題 {problem_id} が見つかりません。"
            "問題の一覧から開き直してください。",
        ) from error

    return version


def refuse_unopenable(problem: dict[str, Any]) -> None:
    """
    保存すると画面で開けなくなる問題の設定を, 保存の前に断る関数

    問いの一覧を作れないと, 画面には答えの欄が出ず, 直せなくなる. どの操作の
    保存でも断れるように, 保存場所 (Store) が保存のたびに呼ぶ

    Parameters
    ----------
    problem: dict[str, Any]
        保存する前の問題の設定

    Returns
    ----------
    None

    Raises
    ----------
    HTTPException
        問いの一覧か節の見出しを作れない場合は 400
    """
    try:
        ml_quest.questions(problem)
        ml_quest.section_titles(problem)
    except Exception as error:
        reason = failure_reason(error, "問いの一覧を作れません")
        raise HTTPException(
            400, "この答えを保存すると画面を開けなくなります。答えを直して、"
                 f"もう一度保存してください。{reason}"
        ) from error


@router.put("/problems/{problem_id}/answers")
def put_answer(
    request: Request, problem_id: str, body: AnswerRequest
) -> dict[str, Any]:
    """
    問いに答えて保存する関数

    Parameters
    ----------
    request: Request
        リクエスト
    problem_id: str
        識別子
    body: AnswerRequest
        問いの識別子と答え (null で消す)

    Returns
    ----------
    view: dict[str, Any]
        答えた後の全て
    """
    # 読み込み, 答え, 書き込み (形のエラーは 400). データの場所は読めるかを
    # 確かめる「データを入れる」だけで
    if body.id == "data.source" or (
        body.id.startswith("ml.parts.") and body.id.endswith(".data.source")
    ):
        raise HTTPException(400, "手元のデータは「データを入れる」で入れて"
                                 "ください。")
    store = get_store(request)
    with EDIT_LOCK:
        problem = load_or_404(store, problem_id)
        try:
            updated = ml_quest.answer(problem, body.id, body.value)
        except ValueError as error:
            raise user_error(error) from error
        store.save(problem_id, updated)
    view = view_of(store, problem_id)

    return view


@router.post("/problems/{problem_id}/advice")
def ask_advice(
    request: Request, problem_id: str, body: AdviceRequest
) -> dict[str, Any]:
    """
    迷っている問いに何を入れるとよいかを相談する関数 (問題の設定は読むだけ)

    Parameters
    ----------
    request: Request
        リクエスト
    problem_id: str
        識別子
    body: AdviceRequest
        問いの識別子と質問

    Returns
    ----------
    advice: dict[str, Any]
        ML-Advisor の返事 (text, kind, values, question_id)
    """
    # 今の問題に無い問い (ほかのタブで答えが変わったときなど) は 400
    problem = load_or_404(get_store(request), problem_id)
    if not any(item["id"] == body.id and item["applies"]
               for item in ml_quest.questions(problem)):
        raise HTTPException(400, "この問いは、今の問題にはありません。画面を"
                                 "読み込み直してください。")

    # LLM が入っていない PC では 503 (文は入れ方). LLM を動かすライブラリの
    # エラーは英語なので, 型に関係なく固定の文にし, 種類と場所をログに残す
    advisor: Advisor = request.app.state.advisor
    try:
        advice = advisor.ask(problem, body.message, body.id)
    except AdvisorMissingError as error:
        raise HTTPException(503, str(error)) from error
    except Exception as error:
        log_unexpected(error, "相談")
        raise HTTPException(
            500, f"相談に失敗しました。{UNEXPECTED_REASON}"
        ) from error

    return advice


@router.post("/problems/{problem_id}/declined")
def decline_question(
    request: Request, problem_id: str, body: DeclineRequest
) -> dict[str, Any]:
    """
    流れで問う任意の問いに「答えない」を選んだことを記録する関数

    答えは変えない. 問題の画面は次に答える問いから外し, ML-Studio の
    「次にすること」もこの問いを指さなくなる

    Parameters
    ----------
    request: Request
        リクエスト
    problem_id: str
        識別子
    body: DeclineRequest
        問いの識別子

    Returns
    ----------
    view: dict[str, Any]
        記録した後の問題の画面の値 (GET /problems/{id} と同じ形)

    Raises
    ----------
    HTTPException
        問題が無ければ 404, 流れで問う任意の問いでなければ 400
    """
    # 今の問いの並びにある, 流れで問う問いだけ記録する
    store = get_store(request)
    with EDIT_LOCK:
        problem = load_or_404(store, problem_id)
        asked = {item["id"] for item in ml_quest.questions(problem)
                 if item.get("ask")}
        if body.id not in asked:
            raise HTTPException(400, "この問いは「答えない」を選べません。")
        try:
            store.decline(problem_id, body.id)
        except KeyError as error:
            raise HTTPException(
                404,
                f"問題 {problem_id} が見つかりません。"
                "問題の一覧から開き直してください。",
            ) from error
    view = view_of(store, problem_id)

    return view


@router.post("/problems/{problem_id}/parts")
def add_part(
    request: Request, problem_id: str, body: PartRequest
) -> dict[str, Any]:
    """
    問題の最後に段を足す関数 (ML-Quest の add_part)

    Parameters
    ----------
    request: Request
        リクエスト
    problem_id: str
        識別子
    body: PartRequest
        足す段の名前

    Returns
    ----------
    view: dict[str, Any]
        足した後の全て

    Raises
    ----------
    HTTPException
        名前が空か既にある場合と, 段の問いにまだ答えていない場合は 400
    """
    # 段が 1 つから 2 つになると, 手元のデータと書き出しの記録は 1 段目へ
    store = get_store(request)
    with EDIT_LOCK:
        problem = load_or_404(store, problem_id)
        try:
            updated = ml_quest.add_part(problem, body.name)
        except ValueError as error:
            raise user_error(error) from error
        saved = store.save(problem_id, updated)
        # 「答えない」の記録を段の問いの場所へ付け替える
        store.set_declined(problem_id, moved_declined(
            problem, saved, store.declined(problem_id)))
    view = view_of(store, problem_id)

    return view


@router.delete("/problems/{problem_id}/parts/{index}")
def remove_part(
    request: Request, problem_id: str, index: int
) -> dict[str, Any]:
    """
    問題の段を消す関数 (ML-Quest の remove_part)

    Parameters
    ----------
    request: Request
        リクエスト
    problem_id: str
        識別子
    index: int
        消す段の番号

    Returns
    ----------
    view: dict[str, Any]
        消した後の全て

    Raises
    ----------
    HTTPException
        無い段と, 段が 1 つしか無い場合は 400
    """
    # 消した段を指すつなぎも消える. 段が 1 つに戻ると今までの形に.
    # 消した段の写したデータは, 片付けで消す
    store = get_store(request)
    with EDIT_LOCK:
        problem = load_or_404(store, problem_id)
        try:
            updated = ml_quest.remove_part(problem, index)
        except ValueError as error:
            raise user_error(error) from error
        saved = store.save(problem_id, updated)
        # 「答えない」の記録を詰めた段の番号へ付け替え, 消した段の分は捨てる
        store.set_declined(problem_id, moved_declined(
            problem, saved, store.declined(problem_id), index))
        removing = ([] if ATTACHING[problem_id] > 0
                    else stale_paths(store, problem_id))
    for stale in removing:
        shutil.rmtree(stale, ignore_errors=True)
    view = view_of(store, problem_id)

    return view


@router.put("/problems/{problem_id}/parts/{index}/type")
def choose_type(
    request: Request, problem_id: str, index: int, body: TypeRequest
) -> dict[str, Any]:
    """
    段の型を選んで, 型の答えをまとめて入れる関数 (ML-Quest の apply_type)

    型を外すと, 型が入れた役割も消す. 役割が残ると, 成果物, 入力データ,
    出すものの形, 手がかりを順に聞かず, 選んだ型と違う課題を書き始められない
    ため. 他の答えは残し, 型を選び直すと役割も入り直す

    Parameters
    ----------
    request: Request
        リクエスト
    problem_id: str
        識別子
    index: int
        段の番号 (役割にまだ答えていない問題は 0)
    body: TypeRequest
        型の値 (null は型を外して 1 つずつ答える形)

    Returns
    ----------
    view: dict[str, Any]
        選んだ後の全て

    Raises
    ----------
    HTTPException
        知らない型, その段で選べない型, 範囲の外の段の番号は 400
    """
    # 読み込み, 型の答えを入れる, 書き込み (答えの PUT と同じ扱い)
    store = get_store(request)
    with EDIT_LOCK:
        problem = load_or_404(store, problem_id)
        try:
            updated = ml_quest.apply_type(problem, index, body.type)
            if body.type is None:
                updated = ml_quest.answer(
                    updated, f"ml.parts.{index}.role", None)
        except ValueError as error:
            raise user_error(error) from error
        store.save(problem_id, updated)
    view = view_of(store, problem_id)

    return view


# 次の問いの問題に引き継がない項目 (作った時刻と, 前の問題だけの記録).
# project (書き出したプロジェクトの場所) を残すと, 新しい問題を消したときに
# 前の問題の学習の結果まで消えるため
NOT_CARRIED = (
    "created_at", "updated_at", "origin", "origin_part", "project"
)


def carried_problem(problem: dict[str, Any], name: str) -> dict[str, Any]:
    """
    前の問題の答えを引き継いだ, 次の問いの問題の設定を作る関数

    Parameters
    ----------
    problem: dict[str, Any]
        前の問題の設定 (元は変えない)
    name: str
        次の問いの問題の名前

    Returns
    ----------
    carried: dict[str, Any]
        データの場所が前の問題のままの問題の設定. 成功の基準は問いごとに
        違うので, 消して聞き直す
    """
    # 名前と時刻は新しいもの, 答えとファイルの形の番号は前のもの
    fresh = ml_quest.new_problem(name)
    carried: dict[str, Any] = {
        **deepcopy({key: value
                    for key, value in ml_quest.without_theme(problem).items()
                    if key not in NOT_CARRIED}),
        "name": fresh["name"], "created_at": fresh["created_at"],
    }
    for part in parts_of(carried):
        if isinstance(part, dict):
            part.pop("project", None)
    if ml_quest.get_value(carried, SUCCESS) is not None:
        carried = ml_quest.answer(carried, SUCCESS, None)

    return carried


@router.post("/problems/{problem_id}/next", status_code=201)
def create_next(
    request: Request, problem_id: str, body: NextRequest
) -> dict[str, Any]:
    """
    前の問題の答えとデータと環境を引き継いで, 次の問いの問題を作る関数

    データと環境のコピーは新しい問題の保存場所に写す (前の問題を消しても残る
    ように). 代わりのデータを渡されたら, 前の問題のデータは引き継がない

    Parameters
    ----------
    request: Request
        リクエスト
    problem_id: str
        前の問題の識別子
    body: NextRequest
        次の問いの問題の名前と, 代わりのデータと, 引き継ぐ環境の場所

    Returns
    ----------
    view: dict[str, Any]
        作った問題の設定

    Raises
    ----------
    HTTPException
        前の問題が無ければ 404, 名前が空か, 前の問題が画面に出せない形か,
        データか環境を写せないか, 代わりのデータを読めないか, 渡された環境が
        無ければ 400 (問題は作らない)
    """
    # 前の問題は変えない
    name = body.name.strip()
    if not name:
        raise HTTPException(400, "問題の名前を書いてください。")
    passed = (None if body.data is None
              else PassedData(local_path(body.data.path), body.data.options))
    environment = (None if body.environment is None
                   else local_path(body.environment))
    if environment is not None and not (environment / COPY_LIST).is_file():
        raise HTTPException(400, NO_ENVIRONMENT)
    store = get_store(request)
    try:
        carried = carried_problem(load_or_404(store, problem_id), name)
    except USER_ERRORS as error:
        raise user_error(error) from error
    except BROKEN_ERRORS as error:
        raise broken_error(error) from error
    carried = importable(carried)
    if passed is not None and ml_quest.is_chained(carried):
        raise HTTPException(400, PASSED_PARTS)
    try:
        next_id = store.create_next(problem_id, carried, passed, environment)
    except KeyError as error:
        raise HTTPException(404, NO_PREVIOUS) from error
    except PassedDataError as error:
        # 使う人が選んだファイルではないので, 理由はログに残して固定の文
        log_unexpected(error, "代わりに渡されたデータを読めませんでした")
        raise HTTPException(400, PASSED_UNREAD) from error
    except READ_ERRORS as error:
        # ファイルごとの英語のエラーが並ぶので, ログに残して固定の文
        log_unexpected(error, "前の問題のデータを写せませんでした")
        raise HTTPException(400, NOT_COPIED) from error
    view = view_of(store, next_id)

    return view


@router.put("/problems/{problem_id}/theme")
def write_theme(
    request: Request, problem_id: str, body: ThemeRequest
) -> dict[str, Any]:
    """
    ML-Studio が, 問題にテーマの写しを書くか外す関数

    ほかの保存と同じ鍵の中で書く (問題のファイルに直接書くと, 重なった保存で
    古い中身に戻るため)

    Parameters
    ----------
    request: Request
        リクエスト
    problem_id: str
        識別子
    body: ThemeRequest
        テーマの写し. null なら外す

    Returns
    ----------
    result: dict[str, Any]
        theme (書いた写し. 外したら null)

    Raises
    ----------
    HTTPException
        問題が無ければ 404, 問いか評価の形が違えば 400
    """
    # 同じ写しなら書かない (更新の時刻を変えないため)
    store = get_store(request)
    with EDIT_LOCK:
        problem = load_or_404(store, problem_id)
        try:
            updated = (
                ml_quest.without_theme(problem) if body.theme is None
                else ml_quest.with_theme(problem, body.theme.id,
                                         body.theme.question,
                                         body.theme.evaluation)
            )
        except USER_ERRORS as error:
            raise user_error(error) from error
        if updated != problem:
            store.save(problem_id, updated)
    result = {"theme": updated.get("theme")}

    return result


@router.put("/problems/{problem_id}/base")
def write_base(
    request: Request, problem_id: str, body: BaseRequest
) -> dict[str, Any]:
    """
    ML-Studio が, 問題に元にする公開のモデルと層を書くか外す関数

    ほかの保存と同じ鍵の中で書く (write_theme と同じ)

    Parameters
    ----------
    request: Request
        リクエスト
    problem_id: str
        識別子
    body: BaseRequest
        公開のモデルの種類, 名前, 変更の番号, 層, 周波数. null なら外す

    Returns
    ----------
    result: dict[str, Any]
        base (書いた記録. 外したら null)

    Raises
    ----------
    HTTPException
        問題が無ければ 404, 記録の形が違えば 400
    """
    # 同じ記録なら書かない (更新の時刻を変えないため)
    store = get_store(request)
    with EDIT_LOCK:
        problem = load_or_404(store, problem_id)
        try:
            updated = ml_quest.with_base(problem, body.base)
        except USER_ERRORS as error:
            raise user_error(error) from error
        if updated != problem:
            store.save(problem_id, updated)
    result = {"base": updated.get("base")}

    return result


@router.put("/problems/{problem_id}/name")
def rename_problem(
    request: Request, problem_id: str, body: NameRequest
) -> dict[str, Any]:
    """
    問題の名前を変える関数

    Parameters
    ----------
    request: Request
        リクエスト
    problem_id: str
        識別子
    body: NameRequest
        新しい名前

    Returns
    ----------
    view: dict[str, Any]
        名前を変えた後の全て
    """
    # 空の名前はエラー
    name = body.name.strip()
    if not name:
        raise HTTPException(400, "問題の名前を書いてください。")
    store = get_store(request)
    with EDIT_LOCK:
        problem = load_or_404(store, problem_id)
        problem["name"] = name
        store.save(problem_id, problem)
    view = view_of(store, problem_id)

    return view


def data_place(problem: dict[str, Any]) -> tuple[Any, Any, Any]:
    """
    入れたデータの場所と読み方を返す関数

    同じファイルの読み方だけを変えたときも, 別のデータとして見分けるため

    Parameters
    ----------
    problem: dict[str, Any]
        問題の設定

    Returns
    ----------
    place: tuple[Any, Any, Any]
        場所, 読み込みの名前, 読み方の設定
    """
    # 無い値は None
    source, loader, options = (
        ml_quest.get_value(problem, f"data.{key}")
        for key in ("source", "loader", "options")
    )
    place = (source, loader, options)

    return place


def attached_columns(problem: dict[str, Any], path: Path) -> list[str]:
    """
    入れたデータを, 入れたときと同じ読み方で読み, 列の名前を返す関数

    読み方をファイルの名前や今の答えから選び直さない. 選び直すと, 区切り文字
    を推定した表や, 入れた後に正解の種類を変えた数値の配列で, 入れたときと
    違う列になるため

    Parameters
    ----------
    problem: dict[str, Any]
        問題の設定
    path: Path
        入れたデータの場所

    Returns
    ----------
    columns: list[str]
        列の名前 (読み方で作る列を含む)

    Raises
    ----------
    ValueError
        列の無いデータセットの場合と, 読めない場合
    """
    # 読み込みの名前が無い問題 (手で書いて取り込んだファイルなど) は, ML-EDA の
    # 推定で読む (データの確認と同じ読み方)
    loader = ml_quest.get_value(problem, "data.loader")
    options = ml_quest.get_value(problem, "data.options") or {}
    if loader == ITEMS_LOADER:
        raise ValueError(
            "入れたデータは画像などのファイルを組にしたデータセットで、列が"
            "ありません。"
        )
    if not isinstance(options, dict):
        raise ValueError("データの読み方の設定が崩れています。データを入れ直して"
                         "ください。")

    # ML-EDA は ml-quest[data] で入る. 壊れたファイルで読み込みごとに違う例外が
    # 出るので, 画面に文を出せる ValueError にそろえる
    eda = importlib.import_module("ml_eda")
    try:
        data = eda.load_data(path, loader=loader or None, **options)
    except USER_ERRORS:
        raise
    except Exception as error:
        raise ValueError(f"データを読めません: {error}") from error
    columns = [str(name) for name in data.frame.columns]

    return columns


@router.post("/problems/{problem_id}/columns")
def read_columns(
    request: Request, problem_id: str, body: ColumnsRequest
) -> dict[str, Any]:
    """
    データのファイルから列の名前を読み, 使えるデータの列に答える関数

    場所が無ければ, 手元のデータとして入れたデータから, 入れたときと同じ列の
    名前を読む

    Parameters
    ----------
    request: Request
        リクエスト
    problem_id: str
        識別子
    body: ColumnsRequest
        データのファイルの場所 (無ければ入れたデータ)

    Returns
    ----------
    view: dict[str, Any]
        答えた後の全て
    """
    # 問題があることを先に確かめる. 読む間は鍵を持たない (大きなデータを読む
    # 間に, 他の答えの保存を待たせないため)
    store = get_store(request)
    place = None
    try:
        if body.path is None:
            with EDIT_LOCK:
                snapshot = scoped(load_or_404(store, problem_id), body.part)
            source = ml_quest.get_value(snapshot, "data.source")
            if not isinstance(source, str) or not source:
                raise HTTPException(400, "手元のデータが入っていません。")
            place = data_place(snapshot)
            columns = attached_columns(snapshot, local_path(source))
        else:
            exists_or_404(store, problem_id)
            columns = ml_quest.read_columns(local_path(body.path))
    except USER_ERRORS as error:
        raise user_error(error) from error
    with EDIT_LOCK:
        whole = load_or_404(store, problem_id)
        problem = scoped(whole, body.part)
        if place is not None and data_place(problem) != place:
            raise HTTPException(
                409, "列を読んでいる間に、入れたデータかその読み方が変わりました。"
                "もう一度読んでください。"
            )
        try:
            updated = ml_quest.answer(problem, "information.columns",
                                      columns)
        except ValueError as error:
            raise user_error(error) from error
        store.save(problem_id, unscoped(whole, body.part, updated))
    view = view_of(store, problem_id)

    return view


@router.post("/problems/{problem_id}/data")
def attach_data(
    request: Request, problem_id: str, body: DataRequest
) -> dict[str, Any]:
    """
    手元のデータを読み, 場所と読み方と列の名前を問題の設定に入れる関数

    Parameters
    ----------
    request: Request
        リクエスト
    problem_id: str
        識別子
    body: DataRequest
        データの場所 (ファイルか, 画像などのディレクトリか, ML-EDA のバージョン
        2 のデータセットのディレクトリ) と, 段に分けた問題で入れる段の番号

    Returns
    ----------
    view: dict[str, Any]
        入れた後の全て
    """
    # ML-EDA で読めるかを確かめてから, 問題の設定の保存場所に写して保存
    store = get_store(request)
    path = local_path(body.path)
    attach_and_clean(store, problem_id, path, body.part, body.options)
    view = view_of(store, problem_id)

    return view


def attach_and_clean(
    store: Store, problem_id: str, path: Path, part: Optional[int] = None,
    options: Optional[dict[str, Any]] = None, columns: bool = True
) -> None:
    """
    手元のデータを問題の設定の保存場所に写して読み, 保存してから古いコピー
    を片付ける関数

    Parameters
    ----------
    store: Store
        保存場所
    problem_id: str
        識別子
    path: Path
        データの場所 (絶対パス)
    part: Optional[int] = None
        段に分けた問題で入れる段の番号
    options: Optional[dict[str, Any]] = None
        ML-EDA の読み方の設定 (None なら推定のまま)
    columns: bool = True
        使えるデータの列を, 読んだ列の名前で答え直すか

    Raises
    ----------
    HTTPException
        読めない場合は 400, 問題の設定が無い場合は 404
    """
    # 大きなデータの読み込みの間も他の答えを止めないように, 読むのは鍵の
    # 外で, 書くときに今の問題の設定へ重ねる
    # コピー終えたら (失敗も), 写している途中が無ければ古いコピーの片付け
    snapshot = scoped(load_or_404(store, problem_id), part)
    copies = store.problems_dir / problem_id / "data"
    with EDIT_LOCK:
        ATTACHING[problem_id] += 1
    try:
        attach_and_save(store, problem_id, snapshot, path, copies,
                        part, options, columns)
    finally:
        finish_attaching(store, problem_id)


def finish_attaching(store: Store, problem_id: str) -> None:
    """
    データを写し終えたか読み終えたことを記録し, ほかに途中の処理が無ければ古い
    コピーを片付ける関数

    Parameters
    ----------
    store: Store
        保存場所
    problem_id: str
        識別子

    Returns
    ----------
    None
    """
    # 消すのはロックの外 (大きなコピーを消す間も他の保存を止めないように)
    removing: list[Path] = []
    with EDIT_LOCK:
        ATTACHING[problem_id] -= 1
        if ATTACHING[problem_id] <= 0:
            del ATTACHING[problem_id]
            removing = stale_paths(store, problem_id)
    for stale in removing:
        shutil.rmtree(stale, ignore_errors=True)


def attach_and_save(
    store: Store, problem_id: str, snapshot: dict[str, Any], path: Path,
    copies: Path, part: Optional[int] = None,
    options: Optional[dict[str, Any]] = None, columns: bool = True
) -> dict[str, Any]:
    """
    データを鍵の外で写して読み, 鍵の中で今の問題の設定へ重ねて保存する
    関数

    Parameters
    ----------
    store: Store
        保存場所
    problem_id: str
        識別子
    snapshot: dict[str, Any]
        写す前に読んだ問題の設定
    path: Path
        データの場所
    copies: Path
        コピー先のディレクトリ
    part: Optional[int] = None
        段に分けた問題で入れる段の番号 (snapshot はその段を取り出したもの)
    options: Optional[dict[str, Any]] = None
        ML-EDA の読み方の設定 (None なら推定のまま)
    columns: bool = True
        使えるデータの列を, 読んだ列の名前で答え直すか (偽なら今の答えを
        残す)

    Returns
    ----------
    saved: dict[str, Any]
        保存した問題の設定
    """
    # 写して読む (鍵の外)
    try:
        attached = ml_quest.attach_data(snapshot, path, copy_to=copies,
                                        options=options)
    except USER_ERRORS as error:
        raise user_error(error) from error
    with EDIT_LOCK:
        whole = load_attached(store, problem_id, attached)
        problem = scoped(whole, part)
        try:
            updated = ml_quest.overlay_data(problem, attached,
                                            keep=not columns)
        except ValueError as error:
            raise user_error(error) from error
        saved = store.save(problem_id, unscoped(whole, part, updated))

    return saved


@router.post("/problems/{problem_id}/data/reread")
def reread_data(
    request: Request, problem_id: str, body: RereadRequest
) -> dict[str, Any]:
    """
    入れたデータを, 今の答えに合わせて読み直す関数

    Parameters
    ----------
    request: Request
        リクエスト
    problem_id: str
        識別子
    body: RereadRequest
        段に分けた問題で読み直す段の番号

    Returns
    ----------
    result: dict[str, Any]
        view (読み直した後の, 画面に出す値の全て) と changes (変わった項目の
        文の並び)

    Raises
    ----------
    HTTPException
        読めない場合は 400, 問題の設定が無い場合は 404
    """
    # 読むのはロックの外. 読んでいる間はコピーを片付けない
    store = get_store(request)
    with EDIT_LOCK:
        snapshot = scoped(load_or_404(store, problem_id), body.part)
        ATTACHING[problem_id] += 1
    changes: list[str] = []
    try:
        if ml_quest.stale_reading(snapshot):
            attached = ml_quest.reread_data(snapshot)
            changes = save_reread(store, problem_id, body.part, snapshot,
                                  attached)
    except USER_ERRORS as error:
        raise user_error(error) from error
    finally:
        finish_attaching(store, problem_id)
    result = {"view": view_of(store, problem_id), "changes": changes}

    return result


def save_reread(
    store: Store, problem_id: str, part: Optional[int],
    snapshot: dict[str, Any], attached: dict[str, Any]
) -> list[str]:
    """
    読み直した結果を, 今の問題の設定に重ねて保存する関数

    読んでいる間に答えた内容は残す. 別のデータを入れたか外していれば, 読み直
    した結果は捨てる

    Parameters
    ----------
    store: Store
        保存場所
    problem_id: str
        識別子
    part: Optional[int]
        段の番号
    snapshot: dict[str, Any]
        読む前の問題の設定 (段を取り出したもの)
    attached: dict[str, Any]
        読み直した問題の設定

    Returns
    ----------
    changes: list[str]
        変わった項目の文の並び (捨てたら空)
    """
    with EDIT_LOCK:
        whole = load_or_404(store, problem_id)
        problem = scoped(whole, part)
        if data_place(problem) != data_place(snapshot):
            return []
        updated = ml_quest.overlay_data(problem, attached, keep=True)
        changes = [item["text"]
                   for item in ml_quest.data_changes(problem, updated)]
        store.save(problem_id, unscoped(whole, part, updated))

    return changes


@router.post("/problems/{problem_id}/shape")
def suggest_shape(
    request: Request, problem_id: str, body: ShapeRequest
) -> dict[str, Any]:
    """
    CSV の読み方の案 (「読み方を決める」の初めの値) を返す関数

    場所が無ければ, 入れたデータ (問題の設定の保存場所のコピー) から読み,
    今の読み方も返す

    Parameters
    ----------
    request: Request
        リクエスト
    problem_id: str
        識別子
    body: ShapeRequest
        CSV の場所 (無ければ入れたデータ) と段の番号

    Returns
    ----------
    result: dict[str, Any]
        shape (ML-EDA の suggest_shape の戻り値. CSV でないか, 表の形の
        行が見つからなければ None), options (入れたデータの今の読み方.
        場所を渡した場合は, 同じファイルを入れた他の段の読み方. 無ければ
        None), from_part (options を取った他の段の番号. 無ければ None),
        tables (頂点と辺の表として読むときに選べる列. 表のファイルの名前ご
        と. フォルダと, グラフとして読んで入れたファイル以外は空)
    """
    # 案は ML-EDA の推定をそのまま使う (読み込みと同じ推定にするため)
    store = get_store(request)
    current: Optional[dict[str, Any]] = None
    from_part: Optional[int] = None
    if body.path is None:
        with EDIT_LOCK:
            problem = scoped(load_or_404(store, problem_id), body.part)
        source = ml_quest.get_value(problem, "data.source")
        if not isinstance(source, str) or not source:
            raise HTTPException(400, "手元のデータが入っていません。")
        saved = ml_quest.get_value(problem, "data.options")
        current = dict(saved) if isinstance(saved, dict) else None
        path = local_path(source)
    else:
        path = local_path(body.path)
        with EDIT_LOCK:
            whole = load_or_404(store, problem_id)
        current, from_part = other_part_options(whole, path, body.part)
    shape: Optional[dict[str, Any]] = None
    if path.suffix.lower() in SHAPE_SUFFIXES and path.is_file():
        try:
            eda = importlib.import_module("ml_eda")
            shape = eda.suggest_shape(path, lines=SHAPE_LINES)
        except ValueError:
            shape = None
        except USER_ERRORS as error:
            raise user_error(error) from error
    # 表の先頭だけを読む. 新しく入れる 1 つのファイルは対象にしない (表として
    # 読めるため). 辺の表 1 つをグラフとして読んだ後は, 列を選び直せるようにする
    tables: dict[str, list[str]] = {}
    if path.is_dir() or body.path is None and (
        ml_quest.get_value(problem, "data.loader") == GRAPH_LOADER
    ):
        try:
            eda = importlib.import_module("ml_eda")
            tables = eda.graph_tables(path)
        except USER_ERRORS as error:
            raise user_error(error) from error
    result = {"shape": shape, "options": current, "from_part": from_part,
              "tables": tables}

    return result


def other_part_options(
    problem: dict[str, Any], path: Path, part: Optional[int]
) -> tuple[Optional[dict[str, Any]], Optional[int]]:
    """
    段に分けた問題で, 同じ元のファイルを入れた他の段の読み方を返す関数

    2 段目にも 1 段目と同じ CSV を入れるときに, 決めた読み方 (列の名前,
    作る列など) を選び直さずに済むように

    Parameters
    ----------
    problem: dict[str, Any]
        問題の設定 (段に分ける前の全体)
    path: Path
        入れる場所
    part: Optional[int]
        入れる段の番号

    Returns
    ----------
    found: tuple[Optional[dict[str, Any]], Optional[int]]
        読み方と段の番号 (無ければ両方 None)
    """
    # 元の場所か, コピーの場所が同じ段で, 表に整える設定がある読み方
    found: tuple[Optional[dict[str, Any]], Optional[int]] = (None, None)
    if not ml_quest.is_chained(problem):
        return found
    target = str(path.resolve())
    for index in range(len(problem["ml"]["parts"])):
        if index == part:
            continue
        place = f"ml.parts.{index}.data"
        options = ml_quest.get_value(problem, f"{place}.options")
        places = (ml_quest.get_value(problem, f"{place}.origin"),
                  ml_quest.get_value(problem, f"{place}.source"))
        if target in places and isinstance(options, dict) and any(
            key in options for key in SHAPE_KEYS
        ):
            found = (dict(options), index)
            return found

    return found


def stale_paths(store: Store, problem_id: str) -> list[Path]:
    """
    要らなくなったコピーを, 消す用の名前に変えて返す関数 (鍵の中で呼ぶ)

    問題の設定が消されていれば, コピーで作り直されたディレクトリごと. 残って
    いれば, 今のデータの場所のコピー以外のコピーと, 前に消し損ねたもの

    Parameters
    ----------
    store: Store
        保存場所
    problem_id: str
        識別子

    Returns
    ----------
    removing: list[Path]
        鍵の外で消す場所
    """
    # 消された問題の設定 (形の違う識別子は触らない)
    place = store.problems_dir / problem_id
    removing: list[Path] = []
    if not ID_PATTERN.fullmatch(problem_id) or not place.is_dir():
        return removing
    if not (place / "problem.yaml").exists():
        moved = store.problems_dir / f".removing-{uuid.uuid4().hex}"
        place.rename(moved)
        removing.append(moved)
        return removing

    # 今のコピー以外 (読めなければコピーは触らない) と, 消し損ねたもの
    removing.extend(place.glob(".removing-*"))
    try:
        sources = data_sources(store.load(problem_id))
    except (KeyError, *READ_ERRORS):
        return removing
    keeps = [Path(source).resolve() for source in sources]
    copies = place / "data"
    children = list(copies.iterdir()) if copies.is_dir() else []
    for child in children:
        if not COPY_NAME.fullmatch(child.name) or child.is_symlink() or (
            not child.is_dir()
        ):
            continue
        if any(keep.is_relative_to(child.resolve()) for keep in keeps):
            continue
        moved = place / f".removing-{uuid.uuid4().hex}"
        child.rename(moved)
        removing.append(moved)

    return removing


def data_sources(problem: dict[str, Any]) -> list[str]:
    """
    問題 (段に分けた問題では全ての段) の手元のデータの場所を返す関数

    Parameters
    ----------
    problem: dict[str, Any]
        問題の設定

    Returns
    ----------
    sources: list[str]
        データの場所 (文字でないものは除く)
    """
    # 段に分けた問題は段の中に, 段が 1 つなら上に
    values = [ml_quest.get_value(problem, "data.source")]
    if ml_quest.is_chained(problem):
        values = [
            ml_quest.get_value(problem, f"ml.parts.{index}.data.source")
            for index in range(len(problem["ml"]["parts"]))
        ]
    sources = [value for value in values if isinstance(value, str)]

    return sources


def load_attached(
    store: Store, problem_id: str, attached: dict[str, Any]
) -> dict[str, Any]:
    """
    データを写した後に, 鍵の中で今の問題の設定を読む関数

    写している間に問題の設定が消されたか, データを外されたか別のデータを
    入れられてコピーが消えた場合はエラーにする (片付けは呼び出し側)

    Parameters
    ----------
    store: Store
        保存場所
    problem_id: str
        識別子
    attached: dict[str, Any]
        写した後の問題の設定

    Returns
    ----------
    problem: dict[str, Any]
        今の問題の設定

    Raises
    ----------
    HTTPException
        消された場合は 404, 壊れた場合は 422, コピーが消えた場合は 409
    """
    # 今の問題の設定と, コピーが残っているか
    problem = load_or_404(store, problem_id)
    source = ml_quest.get_value(attached, "data.source")
    if not (isinstance(source, str) and Path(source).exists()):
        raise HTTPException(
            409, "データを入れている間に、外されたか別のデータが入れられ"
            "ました。もう一度入れてください。"
        )

    return problem


def insight_key(problem_id: str, problem: dict[str, Any]) -> str:
    """
    データからの候補をキャッシュする鍵を作る関数

    Parameters
    ----------
    problem_id: str
        識別子
    problem: dict[str, Any]
        問題の設定

    Returns
    ----------
    key: str
        識別子と, ML-Quest の分析の結果の目印 (inspect_key. 答えとデータの
        場所, 大きさ, 更新の時刻. ディレクトリは中のファイルまで) をつない
        だ文字列
    """
    # ML-Quest が open_errors と make_project でキャッシュした結果を確かめる目印と
    # 同じにする (食い違うと, 古い結果を返し続けるか毎回求め直すため).
    # 場所を調べる権限が無ければ答えの全てで
    try:
        mark = inspect_key(problem)
    except OSError:
        mark = None
    if mark is None:
        mark = json.dumps(
            {k: v for k, v in problem.items()
             if k not in ("created_at", "updated_at")},
            ensure_ascii=False, sort_keys=True, default=str
        )
    key = f"{problem_id}|{mark}"

    return key


@router.delete("/problems/{problem_id}/data")
def detach_data(
    request: Request, problem_id: str, part: Optional[int] = None
) -> dict[str, Any]:
    """
    入れた手元のデータを問題の設定から外す関数

    Parameters
    ----------
    request: Request
        リクエスト
    problem_id: str
        識別子
    part: Optional[int] = None
        段に分けた問題で外す段の番号

    Returns
    ----------
    view: dict[str, Any]
        外した後の全て (使えるデータの列は残す)
    """
    # 場所と読み方と, 保存場所に写したデータの消去 (元のデータは変えない)
    # (大きなコピーを消す間も他の保存を止めないように, 鍵の中では名前を変え
    # るだけ)
    # 段に分けた問題では, 他の段のコピーを残して, その段のコピーだけを
    # 片付けで消す
    store = get_store(request)
    removing: list[Path] = []
    with EDIT_LOCK:
        whole = load_or_404(store, problem_id)
        problem = scoped(whole, part)
        chained = ml_quest.is_chained(whole)
        copies = store.place(problem_id) / "data"
        if copies.exists() and not chained:
            moved = copies.with_name(f".removing-{uuid.uuid4().hex}")
            copies.rename(moved)
            removing.append(moved)
        problem.pop("data", None)
        store.save(problem_id, unscoped(whole, part, problem))
        if chained and ATTACHING[problem_id] <= 0:
            removing = stale_paths(store, problem_id)
    for stale in removing:
        shutil.rmtree(stale, ignore_errors=True)
    view = view_of(store, problem_id)

    return view


@router.get("/problems/{problem_id}/insight")
def get_insight(
    request: Request, problem_id: str, part: Optional[int] = None
) -> dict[str, Any]:
    """
    入れたデータからの概要, 答えの候補, 確認を返す関数

    Parameters
    ----------
    request: Request
        リクエスト
    problem_id: str
        識別子
    part: Optional[int] = None
        段に分けた問題で見る段の番号 (候補と確認の識別子は段の場所にする)

    Returns
    ----------
    insight: dict[str, Any]
        overview, suggestions, findings (データを入れていなければ空)
    """
    # 分析は重いので, データと答えが同じ間はキャッシュした結果の返却
    whole = load_or_404(get_store(request), problem_id)
    found = insight_of(problem_id, scoped(whole, part))
    insight = {
        **found,
        "suggestions": moved_ids(found["suggestions"], whole, part),
        "findings": moved_ids(found["findings"], whole, part),
    }

    return insight


def insight_of(problem_id: str, problem: dict[str, Any]) -> dict[str, Any]:
    """
    入れたデータの分析 (ML-Quest の inspect_data) を, キャッシュした結果か求めて
    返す関数

    Parameters
    ----------
    problem_id: str
        識別子
    problem: dict[str, Any]
        問題の設定

    Returns
    ----------
    insight: dict[str, Any]
        overview, suggestions, findings と, 求めた元の目印 key (データを
        入れていなければ空で key 無し)
    """
    # データと答えが同じ間はキャッシュした結果
    key = insight_key(problem_id, problem)
    with INSIGHT_LOCK:
        cached = INSIGHTS.get(key)
        if cached is not None:
            INSIGHTS.move_to_end(key)
            return cached
    # 読めない場合と場所が文字でない場合も inspect_data が確認の error
    # にして返す. 場所を調べる権限が無い (例外になる) 場合も error に
    try:
        found = ml_quest.inspect_data(problem)
    except OSError as error:
        found = {"overview": None, "suggestions": [],
                 "findings": [unreadable(error)]}
    insight: dict[str, Any] = found or {
        "overview": None, "suggestions": [], "findings": []
    }
    with INSIGHT_LOCK:
        INSIGHTS[key] = insight
        while len(INSIGHTS) > INSIGHT_CACHE_SIZE:
            INSIGHTS.popitem(last=False)

    return insight


def unreadable(error: OSError) -> dict[str, Any]:
    """
    データの場所を調べられないエラー (読む権限が無いなど) を, 確認の
    error にする関数

    Parameters
    ----------
    error: OSError
        場所を調べたときの例外

    Returns
    ----------
    finding: dict[str, Any]
        level, id (data.source), message の確認
    """
    # 画面の文 (権限なら日本語の文) と, 調べるための記録
    LOGGER.warning("データの場所を調べられません", exc_info=error)
    finding = {"level": "error", "id": "data.source",
               "message": f"データを読めません ({user_error(error).detail.rstrip('。')})。"}

    return finding


def open_errors_of(
    problem: dict[str, Any], inspected: Optional[dict[str, Any]]
) -> list[dict[str, Any]]:
    """
    骨組みを組める問題の設定の, 残っている直すところ (ML-Quest の
    open_errors) を返す関数

    Parameters
    ----------
    problem: dict[str, Any]
        問題の設定 (骨組みを組めるもの)
    inspected: Optional[dict[str, Any]]
        キャッシュしたデータの分析 (insight_of)

    Returns
    ----------
    errors: list[dict[str, Any]]
        直すところ. データの場所を調べられない (例外になる) 場合は,
        問題の設定の確認の error と, 読めないことの error
    """
    # 組めるなら問題の設定の確認の error は全て組める直すところなので,
    # 場所を調べられないときはそれと読めないことを並べる (詳しい画面を
    # 開けるように)
    try:
        errors: list[dict[str, Any]] = ml_quest.open_errors(
            problem, inspected=inspected
        )
    except OSError as error:
        errors = [item for item in ml_quest.check(problem)
                  if item["level"] == "error"] + [unreadable(error)]

    return errors


@router.post("/problems/{problem_id}/sensitivity")
def get_sensitivity(
    request: Request, problem_id: str, body: SensitivityRequest
) -> dict[str, Any]:
    """
    損得と制約の値を幅の中で 1 つずつ変えたときの結論を返す関数 (ML-Quest
    の decision_sensitivity)

    Parameters
    ----------
    request: Request
        リクエスト
    problem_id: str
        識別子
    body: SensitivityRequest
        項目ごとの幅と, 幅の中で求める点の数

    Returns
    ----------
    result: dict[str, Any]
        type, rule, base, fields, data, notes (ML-Quest の
        decision_sensitivity の結果)

    Raises
    ----------
    HTTPException
        意思決定しない問題の設定, 損得と制約に直すところがある, 幅を
        渡せない項目, 幅のエラーは 400 (文は ML-Quest のエラーメッセージ)
    """
    # データを読むので重い. 画面は値を決める手伝いを開いて求めるときだけ
    # 呼ぶ
    # 段に分けた問題の損得は最後の段の出力から決めるので, 最後の段で
    whole = load_or_404(get_store(request), problem_id)
    problem = (scoped(whole, len(whole["ml"]["parts"]) - 1)
               if ml_quest.is_chained(whole) else whole)
    try:
        result: dict[str, Any] = ml_quest.decision_sensitivity(
            problem, body.ranges, points=body.points
        )
    except USER_ERRORS as error:
        raise user_error(error) from error

    return result


@router.post("/problems/{problem_id}/project")
def write_project(
    request: Request, problem_id: str, body: ProjectRequest
) -> dict[str, Any]:
    """
    学習のプロジェクトの骨組みを書き出す関数

    Parameters
    ----------
    request: Request
        リクエスト
    problem_id: str
        識別子
    body: ProjectRequest
        書き出す場所, 実験の名前, 上書きするか, 直すところが残ったまま
        書き出すか

    Returns
    ----------
    result: dict[str, Any]
        path (書き出したディレクトリ), files (書いたファイル),
        kept_environment (引き継いだ env.py を置かずに, 既にある env.py を
        残したか), project (問題の設定に保存したプロジェクトの記録)

    Raises
    ----------
    HTTPException
        骨組みを組めない問題の設定と, 上書きしない既にあるファイルは 400.
        直すところが残っていて accept_errors でなければ 409 (detail に
        message と open_errors)
    """
    # 組めるなら, 重いデータの分析は鍵の外で先に求めてキャッシュする (他の保存を
    # 長く止めないように. 鍵の中で答えかデータが変わっていれば, 目印が違う
    # ので鍵の中で求め直す). 組めなければ 400 なので分析しない
    store = get_store(request)
    target = local_path(body.path).resolve()
    part = body.part
    before = scoped(load_or_404(store, problem_id), part)
    if ml_quest.project_error(before) is None:
        insight_of(problem_id, before)

    # 書き出したプロジェクトの場所 (データセットとモデルの定義の保存場所も)
    # は問題の設定に保存し, 後ろの段階のアプリが写さずに使えるように
    # 段に分けた問題は段ごとに書き出し, 記録も段の中に
    with EDIT_LOCK:
        whole = load_or_404(store, problem_id)
        problem = scoped(whole, part)
        chained = ml_quest.is_chained(whole)
        inspected = (insight_of(problem_id, problem)
                     if ml_quest.project_error(problem) is None else None)
        try:
            if inspected is not None:
                refuse_stale_data(problem)
            refuse_open_errors(problem, inspected, body.accept_errors)
            # コピーが保存場所の元の問題の設定を指すように, 元の場所を渡す
            place = store.place(problem_id)
            files, kept = make_with_environment(
                place / ENVIRONMENT_DIR, whole, target,
                lambda: ml_quest.make_project(
                    whole, target, name=body.name, overwrite=body.overwrite,
                    origin=place / "problem.yaml",
                    accept_errors=body.accept_errors, inspected=inspected,
                    part=part if chained else None
                )
            )
            recorded = ml_quest.record_project(
                whole, target, part=part if chained else None
            )
        except USER_ERRORS as error:
            raise user_error(error) from error
        store.save(problem_id, recorded)
    result = {"path": str(target), "files": files,
              "kept_environment": kept,
              "project": scoped(recorded, part)["project"]}

    return result


def refuse_stale_data(problem: dict[str, Any]) -> None:
    """
    入れたデータの読み直しが要る間の書き出しを断る関数

    読み直しが要るかを確認できないときは断らない (書き出せないままにしないた
    め. 確認できないことは, 画面の値の failed で伝える)

    Parameters
    ----------
    problem: dict[str, Any]
        問題の設定 (段に分けた問題は, 書き出す段を取り出したもの)

    Returns
    ----------
    None

    Raises
    ----------
    HTTPException
        400 (理由の文)
    """
    reason = made([], "reread", REREAD_CHECK, None, stale_message, problem)
    if reason is not None:
        raise HTTPException(400, reason)


def refuse_open_errors(
    problem: dict[str, Any], inspected: Optional[dict[str, Any]],
    accept: bool
) -> None:
    """
    直すところが残っていて「それでも書き出す」の指定が無ければ, 一覧を
    付けて断る関数

    骨組みを組めない場合は何もしない (make_project が 400 のエラーにする)

    Parameters
    ----------
    problem: dict[str, Any]
        問題の設定
    inspected: Optional[dict[str, Any]]
        キャッシュしたデータの分析 (insight_of. 組めなければ None)
    accept: bool
        「それでも書き出す」と確かめたか

    Returns
    ----------
    None

    Raises
    ----------
    HTTPException
        409 (detail に画面の文 message と一覧 open_errors. ML-Quest の
        ライブラリを使うコード向けの文は出さない)
    """
    # 組めない理由が先 (その文で 400)
    if accept or ml_quest.project_error(problem) is not None:
        return
    errors = open_errors_of(problem, inspected)
    if errors:
        raise HTTPException(409, {
            "message": open_errors_message(problem, errors),
            "open_errors": errors,
        })


def open_errors_message(
    problem: dict[str, Any], errors: list[dict[str, Any]]
) -> str:
    """
    残っている直すところの一覧を, まだ答えていない問いと直すところに
    分けて, 書き出しを断る画面の文にする関数

    Parameters
    ----------
    problem: dict[str, Any]
        問題の設定 (段に分けた問題は書き出す段だけを見る形)
    errors: list[dict[str, Any]]
        残っている直すところ (空でない)

    Returns
    ----------
    message: str
        画面の文 (まだ答えていない問いは問いの数で数える)
    """
    # 答えていないだけの問いを「直すところ」と呼ばない (画面の
    # lib/findings.ts の isTodo と同じ決まり)
    todo = todo_ids(ml_quest.questions(problem))
    unanswered = {item["id"] for item in errors if item["id"] in todo}
    rest = [item for item in errors if item["id"] not in todo]
    if not rest:
        message = (f"まだ答えていない問いが {len(unanswered)} 問あります。"
                   "答えてから書き出すか、答えないまま書き出すかを選んで"
                   "ください。")
    else:
        message = (f"直すところが {len(rest)} 件"
                   + (f"、まだ答えていない問いが {len(unanswered)} 問あり"
                      "ます。" if unanswered else "残っています。")
                   + ("直すか答えてから" if unanswered else "直してから")
                   + "書き出すか、残ったまま書き出すかを選んでください。")

    return message


def todo_ids(questions: list[dict[str, Any]]) -> set[str]:
    """
    今の答えで問う必須の問いのうち, まだ答えていない問いの識別子を返す
    関数

    Parameters
    ----------
    questions: list[dict[str, Any]]
        問いの並び (ml_quest.questions の結果)

    Returns
    ----------
    ids: set[str]
        まだ答えていない問いの識別子 (これに付いた error は直すところに
        数えない)
    """
    # 必須で, 今の答えで問い, 答えが空の問い
    ids = {item["id"] for item in questions
           if item["required"] and item["applies"] and not item["answered"]}

    return ids


@router.get("/problems/{problem_id}/download")
def download_problem(request: Request, problem_id: str) -> Response:
    """
    問題のファイルを返す関数

    Parameters
    ----------
    request: Request
        リクエスト
    problem_id: str
        識別子

    Returns
    ----------
    response: Response
        problem.yaml (添付として)
    """
    # 保存場所のファイルをそのまま (中身で表示を変えないように添付で)
    store = get_store(request)
    with EDIT_LOCK:
        exists_or_404(store, problem_id)
        data = (store.place(problem_id) / "problem.yaml").read_bytes()
    response = Response(
        data, media_type="application/x-yaml; charset=utf-8",
        headers={
            "Content-Disposition": 'attachment; filename="problem.yaml"',
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
        }
    )

    return response


def local_screen(request: Request) -> bool:
    """
    要求が手元の画面 (127.0.0.1 か ::1) から来たかを返す関数

    Parameters
    ----------
    request: Request
        リクエスト

    Returns
    ----------
    local: bool
        手元から来ていれば True
    """
    # 接続の相手のアドレス (中継のヘッダーは見ない)
    local = request.client is not None and finder.is_local(
        request.client.host)

    return local


@router.get("/finder")
def finder_info(request: Request) -> dict[str, Any]:
    """
    Finder のダイアログを使えるかを返す関数

    Parameters
    ----------
    request: Request
        リクエスト

    Returns
    ----------
    info: dict[str, Any]
        available (macOS で osascript があり, 手元の画面からの要求なら
        True)
    """
    # 画面は使えるときだけボタンを出す
    info = {"available": finder.available() and local_screen(request)}

    return info


@router.post("/finder")
def finder_choose(request: Request, body: FinderRequest) -> dict[str, Any]:
    """
    Finder のダイアログを開き, 選ばれた場所を返す関数

    Parameters
    ----------
    request: Request
        リクエスト
    body: FinderRequest
        選ぶ種類 (file か folder)

    Returns
    ----------
    result: dict[str, Any]
        path (選ばれた場所. 選ばずに閉じたか止めたら None)

    Raises
    ----------
    HTTPException
        使えない場合と手元の画面からでない場合は 501, 別のダイアログが開いて
        いれば 409, 時間内に選ばれなければ 504, 開けなければ 400
    """
    # ダイアログは 1 つずつ (待たずに断る)
    if not finder.available() or not local_screen(request):
        raise HTTPException(501, ("Finder のダイアログはこの環境では使えません。"
                                  "一覧かパスで選んでください。"))
    if not FINDER_LOCK.acquire(blocking=False):
        raise HTTPException(409, ("Finder のダイアログがもう開いています。先に"
                                  "そちらで選ぶか閉じてください。"))
    try:
        path = finder.choose(body.kind)
    except finder.FinderTimeout as error:
        raise HTTPException(
            504, "時間内に選ばれなかったので、Finder のダイアログを閉じました。"
        ) from error
    except OSError as error:
        LOGGER.warning("Finder のダイアログを開けません", exc_info=error)
        raise HTTPException(400, finder.FAILED) from error
    except ValueError as error:
        raise user_error(error) from error
    finally:
        FINDER_LOCK.release()
    result = {"path": path}

    return result


@router.delete("/finder")
def finder_stop(request: Request) -> dict[str, Any]:
    """
    開いている Finder のダイアログを閉じる関数 (待っている POST は path が
    None)

    Parameters
    ----------
    request: Request
        リクエスト

    Returns
    ----------
    result: dict[str, Any]
        stopped (閉じたダイアログがあれば True)

    Raises
    ----------
    HTTPException
        手元の画面からでない場合は 501
    """
    # 手元の画面からでなければ断る. 開いていなければ何もしない
    if not local_screen(request):
        raise HTTPException(501, ("Finder のダイアログはこの環境では使えません。"
                                  "一覧かパスで選んでください。"))
    result = {"stopped": finder.stop()}

    return result


def recorded_projects(
    problem: dict[str, Any]
) -> list[tuple[Optional[str], Path]]:
    """
    問題と各段が記録した学習のプロジェクトの場所を返す関数 (ML-Quest の
    record_project の記録)

    Parameters
    ----------
    problem: dict[str, Any]
        問題の設定

    Returns
    ----------
    places: list[tuple[Optional[str], Path]]
        段の名前 (段に分けていない問題の記録は None) と場所の組. 場所の
        重複は除き, 絶対パスでない記録は出さない
    """
    # 段に分けていない問題は上の project, 段に分けた問題は段の中の project
    records: list[tuple[Optional[str], Any]] = [(None, problem.get("project"))]
    ml = problem.get("ml")
    parts = ml.get("parts") if isinstance(ml, dict) else None
    if isinstance(parts, list):
        chained = ml_quest.is_chained(problem)
        for index, entry in enumerate(parts):
            if isinstance(entry, dict):
                name = part_name(problem, index) if chained else None
                records.append((name, entry.get("project")))
    places: list[tuple[Optional[str], Path]] = []
    seen: set[Path] = set()
    for name, record in records:
        path = record.get("path") if isinstance(record, dict) else None
        if not isinstance(path, str) or not Path(path).is_absolute():
            continue
        place = Path(path)
        if place not in seen:
            seen.add(place)
            places.append((name, place))

    return places


def overlaps(first: Path, second: Path) -> bool:
    """
    2 つの場所が同じか, 一方が他方の中にあるかを返す関数

    Parameters
    ----------
    first: Path
        場所
    second: Path
        場所

    Returns
    ----------
    overlapped: bool
        同じか, 入れ子のとき True
    """
    # 片方を消すと他方も消える関係
    overlapped = (first == second or first in second.parents
                  or second in first.parents)

    return overlapped


def shared_places(
    store: Store, problem_id: str, places: list[Path]
) -> set[Path]:
    """
    ほかの問題 (段を含む) も記録している学習のプロジェクトの場所を返す関数

    Parameters
    ----------
    store: Store
        保存場所
    problem_id: str
        この問題の識別子
    places: list[Path]
        この問題が記録した場所

    Returns
    ----------
    shared: set[Path]
        ほかの問題が同じ場所か, この場所の中の場所か, この場所を含む場所を
        記録している場所
    """
    # 読めない問題の設定は, ファイルにこの場所のパスの文字列があれば共有と
    # みなす
    # (消してよいと言い切れないため)
    shared: set[Path] = set()
    for other_id, other in store.list_all():
        if other_id == problem_id:
            continue
        if isinstance(other, dict):
            others = [place for _, place in recorded_projects(other)]
            shared |= {place for place in places
                       if any(overlaps(place, item) for item in others)}
            continue
        try:
            text = (store.problems_dir / other_id / "problem.yaml").read_text(
                encoding="utf-8", errors="replace"
            )
        except OSError:
            shared |= set(places)
            continue
        shared |= {place for place in places if str(place) in text}

    return shared


def project_exists(place: Path) -> bool:
    """
    学習のプロジェクトのフォルダが今もあるかを返す関数

    Parameters
    ----------
    place: Path
        記録した場所

    Returns
    ----------
    exists: bool
        リンクでないフォルダで, 骨組みの目印のファイルがあるとき True
        (使う人が別の物に置き換えたフォルダは消さないように)
    """
    # 調べられなければ無いとみなす
    try:
        exists = (place.is_dir() and not place.is_symlink()
                  and is_project(place))
    except OSError:
        exists = False

    return exists


def owned_projects(
    store: Store, problem_id: str
) -> list[dict[str, Any]]:
    """
    問題につながる学習のプロジェクトのフォルダを返す関数

    Parameters
    ----------
    store: Store
        保存場所
    problem_id: str
        識別子

    Returns
    ----------
    projects: list[dict[str, Any]]
        path, part (段の名前か None), exists, shared, reason (印を付けても
        消さない理由の画面の文. 無いフォルダは None). 問題の設定が壊れて
        読めなければ空

    Raises
    ----------
    KeyError
        無い問題の場合
    """
    # 壊れた問題の設定も消せるように, 読めなければ記録は無いとみなす
    try:
        problem = store.load(problem_id)
    except READ_ERRORS:
        return []
    places = recorded_projects(problem)
    shared = shared_places(store, problem_id,
                           [place for _, place in places])
    originals = original_data(problem)
    projects = []
    for name, place in places:
        exists = project_exists(place)
        projects.append({
            "path": str(place), "part": name, "exists": exists,
            "shared": place in shared,
            "reason": (kept_reason(store, place, place in shared, originals)
                       if exists else None),
        })

    return projects


def original_data(problem: dict[str, Any]) -> list[Path]:
    """
    問題と全ての段の手元のデータの場所 (data.source, data.origin と,
    代わりに渡したデータの元の data.taken_from) を返す関数

    Parameters
    ----------
    problem: dict[str, Any]
        問題の設定

    Returns
    ----------
    places: list[Path]
        絶対パスの場所 (実パスにする)
    """
    # 段に分けていない問題は上の data, 段に分けた問題は段の中の data
    entries: list[Any] = [problem]
    ml = problem.get("ml")
    parts = ml.get("parts") if isinstance(ml, dict) else None
    if isinstance(parts, list):
        entries += parts
    places: list[Path] = []
    for entry in entries:
        data = entry.get("data") if isinstance(entry, dict) else None
        if not isinstance(data, dict):
            continue
        places += [Path(value).resolve() for value in original_places(data)
                   if Path(value).is_absolute()]

    return places


def kept_reason(
    store: Store, place: Path, shared: bool, originals: list[Path]
) -> Optional[str]:
    """
    フォルダを消す欄に印を付けても, 学習のプロジェクトのフォルダを消さない
    理由を返す関数

    Parameters
    ----------
    store: Store
        保存場所
    place: Path
        学習のプロジェクトのフォルダ
    shared: bool
        ほかの問題と共有しているか
    originals: list[Path]
        この問題の手元のデータの場所 (original_data)

    Returns
    ----------
    reason: Optional[str]
        画面の文 (消してよければ None)
    """
    # 大事な場所, 手元のデータ, 共有の順に見る
    resolved = place.resolve()
    if protected_place(store, place):
        return "ホームや保存場所を含むので残ります。"
    if any(item == resolved or resolved in item.parents
           for item in originals):
        return "手元のデータが入っているので残ります。"
    if shared:
        return "ほかの問題でも使っているので残ります。"

    return None


def protected_place(store: Store, place: Path) -> bool:
    """
    学習のプロジェクトとして消してはいけない場所かを返す関数

    Parameters
    ----------
    store: Store
        保存場所
    place: Path
        場所

    Returns
    ----------
    protected: bool
        ルート, ホーム, このアプリの保存場所か, それらを中に含む場所なら
        True
    """
    # 書き換えた記録で大事な場所を消さないように
    keep = [Path.home().resolve(), store.problems_dir.resolve()]
    resolved = place.resolve()
    protected = (len(resolved.parts) <= 2
                 or any(item == resolved or resolved in item.parents
                        for item in keep))

    return protected


@router.get("/problems/{problem_id}/owned")
def problem_owned(request: Request, problem_id: str) -> dict[str, Any]:
    """
    問題と一緒に消える物と, 問題につながる学習のプロジェクトのフォルダを
    返す関数 (ML-Studio が消す前の確認に使う. 何も変えない)

    Parameters
    ----------
    request: Request
        リクエスト
    problem_id: str
        識別子

    Returns
    ----------
    result: dict[str, Any]
        problem_file (problem.yaml の絶対パス), projects (path, part,
        exists, shared, reason), remove, keep, busy (ほかの段階と同じ形)

    Raises
    ----------
    HTTPException
        無い問題は 404
    """
    # 共有の判定がほかの保存と食い違わないように, 鍵の中で読む
    store = get_store(request)
    with EDIT_LOCK:
        exists_or_404(store, problem_id)
        place = store.place(problem_id)
        projects = owned_projects(store, problem_id)
    result = {
        "problem_file": str((place / "problem.yaml").resolve()),
        "projects": projects,
        "remove": [{"label": "問題", "count": 1}],
        "keep": [],
        "busy": None,
    }

    return result


@router.delete("/problems/{problem_id}", status_code=204)
def delete_problem(
    request: Request, problem_id: str, projects: bool = False
) -> Response:
    """
    問題の設定を消す関数

    Parameters
    ----------
    request: Request
        リクエスト
    problem_id: str
        識別子
    projects: bool = False
        True なら, 問題につながる学習のプロジェクトのフォルダのうち, 今も
        あって消さない理由 (owned の reason) の無いフォルダも消す

    Returns
    ----------
    response: Response
        204

    Raises
    ----------
    HTTPException
        無い問題は 404. 消してはいけない場所を指すフォルダは 400 (何も
        消さない). フォルダを消せなければ 500 (問題は消さずに残す)
    """
    # 無ければ 404 (壊れたファイルも消せるように中身は読まない)
    # (大きなコピーを消す間も他の保存を止めないように, 問題のフォルダを
    # 消すのは鍵の外. 学習のプロジェクトのフォルダは共有の判定と同じ鍵の中で
    # 消す)
    store = get_store(request)
    with EDIT_LOCK:
        exists_or_404(store, problem_id)
        targets = (
            [Path(item["path"]) for item in owned_projects(store, problem_id)
             if item["exists"] and item["reason"] is None]
            if projects else []
        )
        # owned の理由で外れるので, ここで当たるのは判定が変わったときだけ
        for target in targets:
            if protected_place(store, target):
                raise HTTPException(
                    400, f"学習のプロジェクトのフォルダ {target} はホームや"
                    "保存場所を含むので消せません。フォルダを消す欄の印を"
                    "外して消してください。"
                )
        # フォルダを先に消し, 消せなければ問題を残す (もう一度消せるように)
        for target in targets:
            try:
                shutil.rmtree(target)
            except OSError as error:
                LOGGER.warning("フォルダを消せません: %s", target,
                               exc_info=error)
                raise HTTPException(
                    500, f"学習のプロジェクトのフォルダ {target} を消せません"
                    f"でした ({error.strerror or error})。問題は消していない"
                    "ので、フォルダを確認してからもう一度消してください。"
                ) from error
        removing = store.delete(problem_id)
    shutil.rmtree(removing, ignore_errors=True)
    response = Response(status_code=204)

    return response
