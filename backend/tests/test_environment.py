import json
import shutil
from pathlib import Path
from typing import Any, Optional

import ml_quest
import pytest
from fastapi.testclient import TestClient
from samples import CLASSIFICATION_SAMPLE

from ml_pathfinder.app import create_app

# 方策をシミュレータで学ぶ問題の答え (段の中の場所と値)
ANSWERS: list[tuple[str, Any]] = [
    ("role", "effect"), ("collect", "simulator"), ("simulator", "mujoco"),
    ("unit", "row"), ("output", "effect"),
    ("target.source", "intervention"), ("method", "scratch"),
    ("what", "試しの出力"), ("baseline", "今のやり方"),
    ("evaluation.metric", "reward"), ("autonomous", True),
    ("policy.action_limits", "行動の下限: -0.5\n行動の上限: 0.5"),
    ("policy.stop", "観測の上限: 0.3"), ("policy.fallback", "handover"),
    ("policy.approver", "設備の責任者"),
]

# 学習に使った環境 (env.py が読むファイルを含む)
TRAINED = {
    "env.py": "REWARD = 'A'\n", "floor.py": "HEIGHT = 0\n",
    "maps/a.json": "[1]", "model.py": "前の方策のモデル\n",
}


@pytest.fixture
def client(tmp_path: Path) -> TestClient:
    """
    一時ディレクトリを保存場所にしたアプリのユーザーを作る関数

    Parameters
    ----------
    tmp_path: Path
        一時ディレクトリ

    Returns
    ----------
    client: TestClient
        トークン付きのユーザー
    """
    app = create_app(data_dir=tmp_path / "home", token="t",
                     allowed_hosts=["testserver"])
    client = TestClient(app, headers={"x-pathfinder-token": "t"})

    return client


def make_problem(client: TestClient) -> str:
    """
    自作の環境で方策を学ぶ問題を作る関数

    Parameters
    ----------
    client: TestClient
        ユーザー

    Returns
    ----------
    problem_id: str
        識別子
    """
    problem_id: str = client.post(
        "/api/problems", json={"example": CLASSIFICATION_SAMPLE}
    ).json()["id"]
    for key, value in ANSWERS:
        answered = client.put(f"/api/problems/{problem_id}/answers", json={
            "id": f"{ml_quest.PART}.{key}", "value": value})
        assert answered.status_code == 200, answered.text

    return problem_id


def write_project(
    client: TestClient, problem_id: str, place: Path, overwrite: bool = False
) -> dict[str, Any]:
    """
    学習のプロジェクトを書き出す関数

    Parameters
    ----------
    client: TestClient
        ユーザー
    problem_id: str
        識別子
    place: Path
        書き出す場所
    overwrite: bool = False
        上書きするか

    Returns
    ----------
    result: dict[str, Any]
        書き出しの結果
    """
    written = client.post(f"/api/problems/{problem_id}/project", json={
        "path": str(place), "overwrite": overwrite, "accept_errors": True})
    assert written.status_code == 200, written.text
    result: dict[str, Any] = written.json()

    return result


def add_experiment(
    project: Path, time: str, files: dict[str, str],
    left: Optional[list[dict[str, Any]]] = None, finished: bool = True
) -> Path:
    """
    環境のコピーを残した実験を作る関数

    Parameters
    ----------
    project: Path
        学習のプロジェクト
    time: str
        実験の時刻
    files: dict[str, str]
        コピーしたファイルと中身
    left: Optional[list[dict[str, Any]]] = None
        コピーしなかったファイルの一覧
    finished: bool = True
        方策パッケージを作り終えたか

    Returns
    ----------
    folder: Path
        環境のコピーを置いたディレクトリ
    """
    experiment = project / "outputs" / "policy" / "2026-12-27" / time
    folder = experiment / "environment"
    for name, text in files.items():
        target = folder / "files" / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text, encoding="utf-8")
    (folder / "environment.json").write_text(json.dumps({
        "format_version": 1, "env_id": None,
        "files": [{"path": name, "read": True} for name in files],
        "left_out": left or [],
    }), encoding="utf-8")
    if finished:
        (experiment / "policy").mkdir()

    return folder


def contents(place: Path) -> dict[str, bytes]:
    """
    ディレクトリの中の全てのファイルの中身を返す関数

    Parameters
    ----------
    place: Path
        ディレクトリ

    Returns
    ----------
    files: dict[str, bytes]
        場所ごとの中身
    """
    return {str(path.relative_to(place)): path.read_bytes()
            for path in sorted(place.rglob("*")) if path.is_file()}


def next_problem(client: TestClient, previous: str, **body: Any) -> str:
    """
    次の問いの問題を作る関数

    Parameters
    ----------
    client: TestClient
        ユーザー
    previous: str
        前の問題の識別子
    body: Any
        名前のほかに渡すもの

    Returns
    ----------
    problem_id: str
        識別子
    """
    made = client.post(f"/api/problems/{previous}/next",
                       json={"name": "報酬を変えると良くなるか", **body})
    assert made.status_code == 201, made.text
    problem_id: str = made.json()["id"]

    return problem_id


def test_next_problem_starts_with_trained_environment(
    client: TestClient, tmp_path: Path
) -> None:
    """
    次の問題のプロジェクトが, 学習に使った env.py と, 環境が読むファイルを
    持って始まり, 書き換えても前の問題のファイルが変わらないことを確かめる
    関数

    Parameters
    ----------
    client: TestClient
        ユーザー
    tmp_path: Path
        一時ディレクトリ

    Returns
    ----------
    None
    """
    # 学習を 2 回終え, 3 回目は途中で止まった前の問題
    first, before = make_problem(client), tmp_path / "before"
    write_project(client, first, before)
    add_experiment(before, "10-00-00", {"env.py": "REWARD = '古い'\n"})
    folder = add_experiment(before, "11-00-00", TRAINED, [
        {"path": "maps/big.bin", "read": True, "reason": "large"},
        {"path": "api_token.txt", "read": True, "reason": "secret"},
        {"path": "/shared/x.json", "read": True, "reason": "outside"},
        {"path": "memo.txt", "read": False, "reason": "unknown"},
    ])
    add_experiment(before, "12-00-00", {"env.py": "途中\n"}, finished=False)

    # 一覧に無いファイルは, 後から足した鍵のこともあるのでコピーしない
    (folder / "files" / "secrets.json").write_text("{}")
    (before / "env.py").write_text("学習の後に書き換えた\n")
    (before / "api_token.txt").write_text("秘密")
    kept = contents(before)

    second, after = next_problem(client, first), tmp_path / "after"
    view = client.get(f"/api/problems/{second}").json()
    assert view["environment"] == {
        "trained": True, "others": 2, "left": ["maps/big.bin",
                                               "api_token.txt"]}
    result = write_project(client, second, after)
    assert result["kept_environment"] is False
    assert {"env.py", "floor.py", "maps/a.json"} <= set(result["files"])
    for name in ("env.py", "floor.py", "maps/a.json"):
        assert (after / name).read_text(encoding="utf-8") == TRAINED[name]

    # 方策のモデルは新しいテンプレート. 鍵は, 次の問題にもプロジェクトにも無い
    assert (after / "model.py").read_text() != TRAINED["model.py"]
    home = tmp_path / "home" / "problems" / second
    for place in (home, after):
        assert not [name for name in contents(place)
                    if "secret" in name or "token" in name]

    # 次の問題で書き換えても, 前の問題は変わらない
    (after / "env.py").write_text("REWARD = 'B'\n")
    (after / "maps/a.json").write_text("[2]")
    assert contents(before) == kept

    # 使う人がコピーしたファイルは, もう知らせない
    (after / "maps/big.bin").write_text("0")
    view = client.get(f"/api/problems/{second}").json()
    assert view["environment"]["left"] == ["api_token.txt"]


def test_own_environment_is_not_overwritten(
    client: TestClient, tmp_path: Path
) -> None:
    """
    使う人が書き換えた env.py と, 同じ場所にあるファイルを, 上書きして書き
    出しても残すことを確かめる関数

    Parameters
    ----------
    client: TestClient
        ユーザー
    tmp_path: Path
        一時ディレクトリ

    Returns
    ----------
    None
    """
    first, before = make_problem(client), tmp_path / "before"
    write_project(client, first, before)
    add_experiment(before, "10-00-00", TRAINED)
    second, after = next_problem(client, first), tmp_path / "after"

    # 書き出す前から置いてあった env.py
    after.mkdir()
    (after / "env.py").write_text("自分の環境\n")
    (after / "floor.py").write_text("自分の床\n")
    refused = client.post(f"/api/problems/{second}/project", json={
        "path": str(after), "accept_errors": True})
    assert refused.status_code == 400 and "env.py" in refused.text
    assert (after / "env.py").read_text() == "自分の環境\n"
    result = write_project(client, second, after, overwrite=True)
    assert result["kept_environment"] is True
    assert "env.py" not in result["files"]
    assert (after / "env.py").read_text() == "自分の環境\n"
    assert (after / "floor.py").read_text() == "自分の床\n"

    # 引き継いでから報酬を書き換えた env.py
    other = tmp_path / "other"
    write_project(client, second, other)
    (other / "env.py").write_text("REWARD = 'B'\n")
    write_project(client, second, other, overwrite=True)
    assert (other / "env.py").read_text() == "REWARD = 'B'\n"


def test_environment_without_copies(
    client: TestClient, tmp_path: Path
) -> None:
    """
    環境のコピーが無い前の問題ではプロジェクトの env.py を引き継ぎ, 書き出す
    前に作った次の問題と, 前の問題を消した後でも使えることを確かめる関数

    Parameters
    ----------
    client: TestClient
        ユーザー
    tmp_path: Path
        一時ディレクトリ

    Returns
    ----------
    None
    """
    first, before = make_problem(client), tmp_path / "before"
    assert client.get(f"/api/problems/{first}").json()["environment"] is None
    write_project(client, first, before)
    (before / "env.py").write_text("REWARD = 'A'\n")

    # 書き出していない 2 つ目の問題から, 3 つ目へ
    second = next_problem(client, first)
    third = next_problem(client, second)
    for problem_id in (first, second):
        assert client.delete(f"/api/problems/{problem_id}").is_success
    shutil.rmtree(before)
    view = client.get(f"/api/problems/{third}").json()
    assert view["environment"] == {"trained": False, "others": 0, "left": []}
    write_project(client, third, tmp_path / "after")
    assert (tmp_path / "after/env.py").read_text() == "REWARD = 'A'\n"


def test_chosen_environment(client: TestClient, tmp_path: Path) -> None:
    """
    渡された実験の環境を引き継ぎ, 渡された場所にコピーが無ければ問題を作ら
    ないことを確かめる関数

    Parameters
    ----------
    client: TestClient
        ユーザー
    tmp_path: Path
        一時ディレクトリ

    Returns
    ----------
    None
    """
    first, before = make_problem(client), tmp_path / "before"
    write_project(client, first, before)
    chosen = add_experiment(before, "10-00-00", {"env.py": "選んだ\n"})
    add_experiment(before, "11-00-00", TRAINED)
    second = next_problem(client, first, environment=str(chosen))
    write_project(client, second, tmp_path / "after")
    assert (tmp_path / "after/env.py").read_text() == "選んだ\n"

    count = len(client.get("/api/problems").json())
    failed = client.post(f"/api/problems/{first}/next", json={
        "name": "次", "environment": str(tmp_path / "無い")})
    assert failed.status_code == 400 and "作っていません" in failed.text
    assert len(client.get("/api/problems").json()) == count


def test_environment_is_not_placed(
    client: TestClient, tmp_path: Path
) -> None:
    """
    登録名のある環境を使う問題と段に分けた問題には, 引き継いだ env.py を置か
    ず, 一覧がコピーの外を指していても外のファイルを持ち込まないことを確か
    める関数

    Parameters
    ----------
    client: TestClient
        ユーザー
    tmp_path: Path
        一時ディレクトリ

    Returns
    ----------
    None
    """
    first, before = make_problem(client), tmp_path / "before"
    write_project(client, first, before)
    folder = add_experiment(before, "10-00-00", TRAINED)
    outside = tmp_path / "outside.txt"
    outside.write_text("外")
    (folder / "files" / "link.txt").symlink_to(outside)
    names = ["env.py", "link.txt", str(outside),
             "../../../../../../../outside.txt"]
    (folder / "environment.json").write_text(json.dumps({
        "files": [{"path": name} for name in names], "left_out": []}))
    second = next_problem(client, first)
    home = tmp_path / "home" / "problems" / second / "environment"
    assert set(contents(home)) == {"environment.json", "files/env.py"}

    # 登録名を答えると, 引き継いだことも出さない
    view = client.put(f"/api/problems/{second}/answers", json={
        "id": f"{ml_quest.PART}.env_id", "value": "Hopper-v5"}).json()
    assert view["environment"] is None
    result = write_project(client, second, tmp_path / "after")
    assert "env.py" not in result["files"]
    assert not (tmp_path / "after/env.py").exists()

    # 引き継いだ後に段に分けると, どの段の環境かが決まらない
    third = next_problem(client, first)
    assert client.post(f"/api/problems/{third}/parts",
                       json={"name": "判定"}).is_success
    assert client.get(
        f"/api/problems/{third}").json()["environment"] is None
    written = client.post(f"/api/problems/{third}/project", json={
        "path": str(tmp_path / "parts"), "part": 0, "accept_errors": True})
    assert written.status_code == 200, written.text
    assert (tmp_path / "parts/env.py").read_text() != TRAINED["env.py"]
