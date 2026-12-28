"""
データを入れた後に読み方に効く答えが変わったときの, 読み直しのテスト
"""
import json
from collections.abc import Callable
from pathlib import Path
from typing import Any

import ml_quest
import pandas as pd
import pytest
import yaml
from fastapi.testclient import TestClient

from ml_pathfinder.app import create_app

PART = "ml.parts.0"
AHEAD = f"{PART}.target.steps"

# テストのトークン
TOKEN = "test-token"

# 月ごとの値の先を当てる課題の答え
FORECAST = {"ml.use": True, f"{PART}.role": "predict",
            f"{PART}.target.kind": "column", f"{PART}.task": "forecasting",
            f"{PART}.time_column": "month"}

# ロボットの腕を, 人の実演をまねて動かす課題の形の答え
ARM = {"ml.use": True, f"{PART}.keeps": ["behavior"],
       f"{PART}.materials": ["trajectory"], f"{PART}.shapes": ["motion"],
       f"{PART}.clues": ["human"]}

# 実演の記録から決まる答えの問い
RECORDED = [f"{PART}.{name}" for name in (
    "target.column", "target.extra", "group_column", "split", "task"
)] + ["information.columns", "information.known", "information.forbidden"]


@pytest.fixture
def client(tmp_path: Path) -> TestClient:
    """
    空の保存場所のアプリを開いたクライアントを返すフィクスチャ

    Parameters
    ----------
    tmp_path: Path
        一時ディレクトリ

    Returns
    ----------
    client: TestClient
        ユーザー
    """
    app = create_app(data_dir=tmp_path / "home", token=TOKEN,
                     allowed_hosts=["testserver"])
    client = TestClient(app, headers={"x-pathfinder-token": TOKEN})

    return client


def write_table(path: Path) -> Path:
    """
    日の列 day と月の列 month のある表を書く関数

    Parameters
    ----------
    path: Path
        書くファイル

    Returns
    ----------
    path: Path
        書いたファイル
    """
    count = 36
    pd.DataFrame({
        "day": pd.date_range("2024-01-01", periods=count),
        "month": pd.date_range("2021-01-01", periods=count, freq="MS"),
        "sales": [number * 1.5 for number in range(count)],
    }).to_csv(path, index=False)

    return path


def write_records(root: Path) -> Path:
    """
    カメラの無い, 小さなロボットの実演の記録のフォルダを書く関数

    Parameters
    ----------
    root: Path
        書くフォルダ

    Returns
    ----------
    root: Path
        書いたフォルダ
    """
    rows = [{
        "observation.state": [float(episode), float(step)],
        "action": [episode + step / 100, float(-step)],
        "timestamp": step / 10, "frame_index": step,
        "episode_index": episode, "task_index": 0,
    } for episode in range(4) for step in range(8)]
    file = root / "data" / "chunk-000" / "file-000.parquet"
    file.parent.mkdir(parents=True)
    pd.DataFrame(rows).to_parquet(file, index=False)
    (root / "meta").mkdir()
    pd.DataFrame({"task_index": [0]}, index=["move the box"]).to_parquet(
        root / "meta" / "tasks.parquet"
    )
    single = {"dtype": "int64", "shape": [1], "names": None}
    (root / "meta" / "info.json").write_text(json.dumps({
        "codebase_version": "v3.0", "fps": 10, "total_episodes": 4,
        "data_path": "data/chunk-{chunk_index:03d}/file-{file_index:03d}"
                     ".parquet",
        "features": {
            "observation.state": {"dtype": "float32", "shape": [2],
                                  "names": ["x", "y"]},
            "action": {"dtype": "float32", "shape": [2],
                       "names": ["dx", "dy"]},
            "timestamp": {"dtype": "float32", "shape": [1], "names": None},
            "frame_index": single, "episode_index": single,
            "task_index": single,
        },
    }), encoding="utf-8")

    return root


def opened(client: TestClient) -> str:
    """
    新しい問題を作り, API の場所を返す関数

    Parameters
    ----------
    client: TestClient
        ユーザー

    Returns
    ----------
    url: str
        問題の API の場所
    """
    view = client.post("/api/problems", json={"name": "試し"}).json()
    url = f"/api/problems/{view['id']}"

    return url


def answered(client: TestClient, url: str, answers: dict[str, Any]) -> dict:
    """
    問いに順に答える関数

    Parameters
    ----------
    client: TestClient
        ユーザー
    url: str
        問題の API の場所
    answers: dict[str, Any]
        問いの識別子から答え

    Returns
    ----------
    view: dict
        最後の答えの後の画面の値
    """
    view: dict = {}
    for key, value in answers.items():
        response = client.put(f"{url}/answers",
                              json={"id": key, "value": value})
        assert response.status_code == 200, response.text
        view = response.json()

    return view


def attached(client: TestClient, url: str, path: Path) -> dict:
    """
    手元のデータを入れる関数

    Parameters
    ----------
    client: TestClient
        ユーザー
    url: str
        問題の API の場所
    path: Path
        データの場所

    Returns
    ----------
    view: dict
        入れた後の画面の値
    """
    response = client.post(f"{url}/data", json={"path": str(path)})
    assert response.status_code == 200, response.text
    view: dict = response.json()

    return view


def exported(client: TestClient, url: str, path: Path) -> tuple[int, dict]:
    """
    直すところが残っていても, 学習のプロジェクトを書き出す関数

    Parameters
    ----------
    client: TestClient
        ユーザー
    url: str
        問題の API の場所
    path: Path
        書き出す場所

    Returns
    ----------
    result: tuple[int, dict]
        返った番号と中身
    """
    response = client.post(f"{url}/project", json={
        "path": str(path), "accept_errors": True
    })
    result = response.status_code, response.json()

    return result


def values_of(view: dict, keys: list[str]) -> dict[str, Any]:
    """
    画面の値から, 問いの答えを取り出す関数

    Parameters
    ----------
    view: dict
        画面の値
    keys: list[str]
        問いの識別子

    Returns
    ----------
    values: dict[str, Any]
        問いの識別子から答え
    """
    values = {item["id"]: item["value"] for item in view["questions"]
              if item["id"] in keys}

    return values


def test_time_column_is_read_again(
    client: TestClient, tmp_path: Path
) -> None:
    """
    データを入れた後に時刻の列に答えると, 読み直しが要ると返し, 読み直すと
    変わった項目を文で返す. もう一度頼んでも, 要らなければ読まない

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
    url = opened(client)
    assert attached(client, url, write_table(tmp_path / "s.csv"))[
        "reread"
    ] == []
    view = answered(client, url, FORECAST)
    assert [(item["part"], item["ids"]) for item in view["reread"]] == [
        (None, [f"{PART}.time_column"])
    ]
    for changes in (["時刻の間隔: 1 日 → 31 日"], []):
        response = client.post(f"{url}/data/reread", json={})
        assert response.status_code == 200, response.text
        result = response.json()
        assert result["changes"] == changes
        assert result["view"]["reread"] == []


@pytest.mark.parametrize("first", ["form", "data"])
def test_recorded_answers_do_not_depend_on_order(
    client: TestClient, tmp_path: Path, first: str
) -> None:
    """
    課題の形とロボットの実演の記録のどちらを先に入れても, 記録から決まる答えが
    入る. 1 度に出す歩数に答えて読み直すと, 正解がその歩数になる

    Parameters
    ----------
    client: TestClient
        ユーザー
    tmp_path: Path
        一時ディレクトリ
    first: str
        先に答えるもの

    Returns
    ----------
    None
    """
    records = write_records(tmp_path / "records")
    url = opened(client)
    if first == "form":
        answered(client, url, ARM)
        view = attached(client, url, records)
    else:
        attached(client, url, records)
        view = answered(client, url, ARM)
    found = values_of(view, RECORDED)
    assert found[f"{PART}.target.column"] == "action_dx"
    assert found[f"{PART}.target.extra"] == ["action_dy"]
    assert found[f"{PART}.group_column"] == "episode"
    assert found["information.known"] == ["state_x", "state_y"]

    # 歩数の問い
    asked = next(item for item in view["questions"] if item["id"] == AHEAD)
    assert asked["applies"] and asked["ask"] and view["reread"] == []

    # 読み直すまでは, 答えと違う歩数で書き出せない. 直す所は, 読み直す問いに付く
    view = answered(client, url, {AHEAD: 2})
    unread, = view["reread"]
    assert unread["ids"] == [AHEAD] == [
        item["id"] for item in view["findings"]
        if item["level"] == "error" and "読み込んであります" in item["message"]
    ]
    result = client.post(f"{url}/data/reread", json={}).json()
    found = values_of(result["view"], RECORDED)
    assert found[f"{PART}.target.column"] == "action_0_dx"
    assert found[f"{PART}.target.extra"] == [
        "action_0_dy", "action_1_dx", "action_1_dy"
    ]
    assert result["changes"] and result["view"]["reread"] == []
    assert not any("読み込んであります" in item["message"]
                   for item in result["view"]["findings"])

    # 多すぎる歩数は読み直さず, 何歩以下にするかを伝える
    view = answered(client, url, {AHEAD: 3000})
    assert view["reread"] == []
    assert any(item["id"] == AHEAD and "1000 以下にしてください" in
               item["message"] for item in view["findings"])


def interrupted(
    interrupt: Callable[[], Any], original: Callable[[dict], dict],
    problem: dict
) -> dict:
    """
    読む前に別の操作をしてから読み直す関数 (割り込みの再現)

    Parameters
    ----------
    interrupt: Callable[[], Any]
        読んでいる間の操作
    original: Callable[[dict], dict]
        元の reread_data
    problem: dict
        問題の設定

    Returns
    ----------
    attached: dict
        読み直した問題の設定
    """
    updated = original(problem)
    interrupt()

    return updated


def test_answers_during_reread(
    client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """
    読み直している間の答えは残る. データを外していれば, 読み直した結果は
    入れない

    Parameters
    ----------
    client: TestClient
        ユーザー
    tmp_path: Path
        一時ディレクトリ
    monkeypatch: pytest.MonkeyPatch
        読んでいる間の割り込み

    Returns
    ----------
    None
    """
    url = opened(client)
    attached(client, url, write_table(tmp_path / "s.csv"))
    answered(client, url, FORECAST)
    original = ml_quest.reread_data
    target = f"{PART}.target.column"
    monkeypatch.setattr(ml_quest, "reread_data", lambda problem: interrupted(
        lambda: answered(client, url, {target: "sales"}), original, problem
    ))
    result = client.post(f"{url}/data/reread", json={}).json()
    assert values_of(result["view"], [target]) == {target: "sales"}
    assert result["changes"] == ["時刻の間隔: 1 日 → 31 日"]

    # 外したデータは戻らない
    answered(client, url, {f"{PART}.time_column": "day"})
    monkeypatch.setattr(ml_quest, "reread_data", lambda problem: interrupted(
        lambda: client.delete(f"{url}/data"), original, problem
    ))
    result = client.post(f"{url}/data/reread", json={}).json()
    assert result["changes"] == []
    assert values_of(result["view"], ["data.source"]) == {
        "data.source": None
    }


def test_reread_of_one_part(client: TestClient, tmp_path: Path) -> None:
    """
    段に分けた問題では, 読み直しが要る段の番号を返し, その段だけを読み直す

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
    url = opened(client)
    attached(client, url, write_table(tmp_path / "s.csv"))
    answered(client, url, FORECAST)
    view = client.post(f"{url}/parts", json={"name": "発注"}).json()
    assert [(item["part"], item["ids"]) for item in view["reread"]] == [
        (0, [f"{PART}.time_column"])
    ]
    assert client.post(f"{url}/data/reread", json={}).status_code == 400
    result = client.post(f"{url}/data/reread", json={"part": 0}).json()
    assert result["changes"] == ["時刻の間隔: 1 日 → 31 日"]
    assert result["view"]["reread"] == []


def test_missing_data_is_told(client: TestClient, tmp_path: Path) -> None:
    """
    写したデータと元のデータが消えていれば, 読めないと伝え, 答えは残す. 画面が
    同じ読み直しを繰り返さないように, 読み方に関わる答えを変えるまで同じ key を
    返す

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
    url = opened(client)
    source = write_table(tmp_path / "s.csv")
    view = attached(client, url, source)
    answered(client, url, FORECAST)
    source.unlink()
    Path(values_of(view, ["data.source"])["data.source"]).unlink()
    assert client.post(f"{url}/data/reread", json={}).status_code == 400
    view = client.get(url).json()
    assert values_of(view, [f"{PART}.time_column"]) == {
        f"{PART}.time_column": "month"
    }
    keys = [answered(client, url, {f"{PART}.{name}": value})["reread"][0][
        "key"
    ] for name, value in (("target.column", "sales"),
                          ("time_column", "sales"))]
    assert [item["key"] for item in view["reread"]] == [keys[0]]
    assert keys[0] != keys[1]
    assert client.post("/api/problems/none/data/reread",
                       json={}).status_code == 404


def test_stale_data_is_not_exported(
    client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """
    読み方に関わる答えが変わったら, 読み直すまで書き出せない. 答えを元に戻す
    か, 読み直すと書き出せる. 画面の側で読み直しが要るかを確認できなくても, 古い
    データは書き出さない

    Parameters
    ----------
    client: TestClient
        ユーザー
    tmp_path: Path
        一時ディレクトリ
    monkeypatch: pytest.MonkeyPatch
        差し替えの道具

    Returns
    ----------
    None
    """
    url = opened(client)
    attached(client, url, write_table(tmp_path / "s.csv"))
    answered(client, url, {**FORECAST, f"{PART}.target.column": "sales",
                           f"{PART}.horizon": 1,
                           f"{PART}.method": "scratch",
                           f"{PART}.unit": "row",
                           f"{PART}.output": "value",
                           f"{PART}.target.source": "column",
                           f"{PART}.available_lag": 1,
                           "information.known": ["month"],
                           f"{PART}.evaluation.metric": "mae"})
    ready = client.post(f"{url}/data/reread", json={}).json()["view"]
    assert ready["exportable"], ready["export_error"]

    column = f"{PART}.time_column"
    view = answered(client, url, {column: "day"})
    assert not view["exportable"]
    for words in ("「時刻の列はどれですか」", "データを読み直してから",
                  "答えを元に戻すか、データを入れ直す"):
        assert words in view["export_error"]
    assert exported(client, url, tmp_path / "early") == (
        400, {"detail": view["export_error"]}
    )
    assert not (tmp_path / "early").exists()

    # 元のデータが消えていても, 答えを元に戻せば書き出せる
    assert answered(client, url, {column: "month"})["exportable"]
    answered(client, url, {column: "day"})
    with monkeypatch.context() as patch:
        patch.setattr(ml_quest, "stale_reading", lambda _: {}["key"])
        view = client.get(url).json()
        assert view["exportable"]
        assert [item["key"] for item in view["failed"]] == ["reread"]
        # 書き出しは ML-Quest 自身も確認するので, 本当に古いデータは止まる
        status, body = exported(client, url, tmp_path / "unknown")
        assert status == 400 and "データを読み直してください" in body["detail"]
    assert not (tmp_path / "unknown").exists()

    assert client.post(f"{url}/data/reread", json={}).json()["view"][
        "exportable"
    ]
    assert exported(client, url, tmp_path / "read")[0] == 200
    saved = yaml.safe_load(
        (tmp_path / "read" / "problem.yaml").read_text(encoding="utf-8")
    )
    recipe = ml_quest.recipe_from(saved)["recipe"]
    assert "86400s" in json.dumps(recipe) and "2678400s" not in json.dumps(
        recipe
    )
