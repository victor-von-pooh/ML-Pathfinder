"""
一覧の行を, 変わっていない問題では計算し直さないことのテスト
"""
import shutil
import threading
from pathlib import Path
from typing import Any

import ml_quest
import pytest
from fastapi.testclient import TestClient
from samples import FORECAST_SAMPLE

from ml_pathfinder import api, rows
from ml_pathfinder.app import create_api


@pytest.fixture
def home(tmp_path: Path) -> Path:
    """
    問題の設定の保存場所を返すフィクスチャ

    Parameters
    ----------
    tmp_path: Path
        一時ディレクトリ

    Returns
    ----------
    home: Path
        保存場所 (まだ無い)
    """
    home = tmp_path / "problems"

    return home


@pytest.fixture
def client(home: Path) -> TestClient:
    """
    空の保存場所のアプリを開いたクライアントを返すフィクスチャ

    Parameters
    ----------
    home: Path
        問題の設定の保存場所

    Returns
    ----------
    client: TestClient
        ユーザー
    """
    client = TestClient(create_api(problems_dir=home))

    return client


@pytest.fixture
def made(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """
    行を計算した問題の識別子が, 計算した順にたまる並びを返すフィクスチャ

    Parameters
    ----------
    monkeypatch: pytest.MonkeyPatch
        差し替えの道具

    Returns
    ----------
    made: list[str]
        行を計算した問題の識別子
    """
    made: list[str] = []
    real = api.list_item

    def counted(problem_id: str, problem: dict[str, Any]) -> dict[str, Any]:
        made.append(problem_id)
        return real(problem_id, problem)

    monkeypatch.setattr(api, "list_item", counted)

    return made


def listed(client: TestClient) -> dict[str, dict[str, Any]]:
    """
    一覧の行を, 識別子から引ける形で返す関数

    Parameters
    ----------
    client: TestClient
        クライアント

    Returns
    ----------
    items: dict[str, dict[str, Any]]
        識別子ごとの行
    """
    response = client.get("/problems")
    assert response.status_code == 200
    items = {item["id"]: item for item in response.json()}

    return items


def add_table(client: TestClient, folder: Path) -> str:
    """
    表を入れた時系列の予測の問題を作り, 識別子を返す関数

    Parameters
    ----------
    client: TestClient
        クライアント
    folder: Path
        元の表を置くディレクトリ

    Returns
    ----------
    problem_id: str
        識別子
    """
    view = client.post("/problems", json={"example": FORECAST_SAMPLE}).json()
    path = folder / "sales.csv"
    path.write_text("date,sales\n2026-01-01,3\n2026-01-02,5\n",
                    encoding="utf-8")
    attached = client.post(f"/problems/{view['id']}/data",
                           json={"path": str(path)})
    assert attached.status_code == 200, attached.text
    problem_id: str = view["id"]

    return problem_id


def test_only_changed_problem_is_computed(
    client: TestClient, home: Path, made: list[str]
) -> None:
    """
    2 度目からは, 答えか名前を変えた問題の行だけを計算し, 初めから計算した
    一覧と同じになることのテスト

    Parameters
    ----------
    client: TestClient
        クライアント
    home: Path
        問題の設定の保存場所
    made: list[str]
        行を計算した問題の識別子

    Returns
    ----------
    None
    """
    first, second = (
        client.post("/problems", json={"name": name}).json()["id"]
        for name in ("総菜の量", "弁当の量")
    )
    before = listed(client)
    assert sorted(made) == sorted([first, second])
    made.clear()
    assert listed(client) == before
    assert made == []

    client.put(f"/problems/{first}/answers",
               json={"id": "issue.pain", "value": "廃棄が多い"})
    items = listed(client)
    assert made == [first]
    assert items[first]["progress"]["answered"] == 1
    assert items[second] == before[second]
    client.put(f"/problems/{second}/name", json={"name": "麺の量"})
    assert listed(client)[second]["name"] == "麺の量"
    assert made == [first, second]

    # 起動し直して初めから計算した一覧とも同じ
    opened = TestClient(create_api(problems_dir=home))
    assert listed(opened) == listed(client)


def test_problem_written_by_other_app_is_computed(
    client: TestClient, home: Path, made: list[str]
) -> None:
    """
    ほかのアプリが問題の設定のファイルを書き換えたら, 行を計算し直すことの
    テスト

    Parameters
    ----------
    client: TestClient
        クライアント
    home: Path
        問題の設定の保存場所
    made: list[str]
        行を計算した問題の識別子

    Returns
    ----------
    None
    """
    view = client.post("/problems", json={"name": "総菜の量"}).json()
    problem_id = view["id"]
    listed(client)
    made.clear()
    place = home / problem_id / "problem.yaml"
    problem = ml_quest.load_problem(place)
    ml_quest.save_problem({**problem, "name": "書き換えた名前"}, place)

    assert listed(client)[problem_id]["name"] == "書き換えた名前"
    assert made == [problem_id]


def test_removed_copy_is_computed(
    client: TestClient, home: Path, tmp_path: Path, made: list[str]
) -> None:
    """
    問題の設定が同じでも, 入れたデータのコピーと元の表が消えたら, 行を計算し
    直すことのテスト

    Parameters
    ----------
    client: TestClient
        クライアント
    home: Path
        問題の設定の保存場所
    tmp_path: Path
        一時ディレクトリ
    made: list[str]
        行を計算した問題の識別子

    Returns
    ----------
    None
    """
    problem_id = add_table(client, tmp_path)
    before = listed(client)
    made.clear()
    assert listed(client) == before and made == []

    shutil.rmtree(home / problem_id / "data")
    (tmp_path / "sales.csv").unlink()
    after = listed(client)
    assert made == [problem_id]
    assert after == listed(TestClient(create_api(problems_dir=home)))


def test_data_outside_problem_is_watched(
    client: TestClient, home: Path, tmp_path: Path, made: list[str]
) -> None:
    """
    コピーが無く, 問題の外のフォルダを直に読む問題では, 中の 1 つのファイルが
    変わっただけでも, 行を計算し直すことのテスト

    Parameters
    ----------
    client: TestClient
        クライアント
    home: Path
        問題の設定の保存場所
    tmp_path: Path
        一時ディレクトリ
    made: list[str]
        行を計算した問題の識別子

    Returns
    ----------
    None
    """
    problem_id = add_table(client, tmp_path)
    folder = tmp_path / "outside" / "run"
    folder.mkdir(parents=True)
    (folder / "a.csv").write_text("x\n1\n", encoding="utf-8")
    place = home / problem_id / "problem.yaml"
    problem = ml_quest.load_problem(place)
    problem["data"]["source"] = str(folder.parent)
    ml_quest.save_problem(problem, place)
    listed(client)
    made.clear()
    listed(client)
    assert made == []

    (folder / "a.csv").write_text("x\n1\n2\n", encoding="utf-8")
    listed(client)
    assert made == [problem_id]


def test_failed_row_is_computed_again(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """
    作れなかった値のある行は残さず, 次に開いたときに作り直すことのテスト

    Parameters
    ----------
    client: TestClient
        クライアント
    monkeypatch: pytest.MonkeyPatch
        差し替えの道具

    Returns
    ----------
    None
    """
    view = client.post("/problems", json={"name": "総菜の量"}).json()
    problem_id = view["id"]

    def fail(*args: Any, **options: Any) -> Any:
        raise MemoryError

    with monkeypatch.context() as patch:
        patch.setattr(ml_quest, "check", fail)
        assert listed(client)[problem_id]["failed"]

    assert listed(client)[problem_id]["failed"] == []


def test_deleted_problem_is_forgotten(client: TestClient) -> None:
    """
    消した問題の行を残さないことのテスト

    Parameters
    ----------
    client: TestClient
        クライアント

    Returns
    ----------
    None
    """
    kept: rows.ListRows = client.app.state.rows  # type: ignore[attr-defined]
    first, second = (
        client.post("/problems", json={"name": name}).json()["id"]
        for name in ("総菜の量", "弁当の量")
    )
    listed(client)
    assert set(kept.kept) == {first, second}

    assert client.delete(f"/problems/{first}").status_code == 204
    assert set(listed(client)) == {second}
    assert set(kept.kept) == {second}


def test_same_row_is_computed_once_at_a_time(tmp_path: Path) -> None:
    """
    同じ一覧を重ねて開いても, 行を 1 度だけ計算することのテスト

    Parameters
    ----------
    tmp_path: Path
        一時ディレクトリ

    Returns
    ----------
    None
    """
    kept = rows.ListRows()
    problem = ml_quest.new_problem("総菜の量")
    started, release = threading.Event(), threading.Event()
    made: list[str] = []

    def make(problem_id: str, problem: dict[str, Any]) -> dict[str, Any]:
        made.append(problem_id)
        started.set()
        assert release.wait(10)
        return {"id": problem_id, "failed": []}

    found: list[dict[str, Any]] = []
    threads = [
        threading.Thread(target=lambda: found.append(
            kept.row(tmp_path / "0123456789ab", problem, make)))
        for _ in range(3)
    ]
    for thread in threads:
        thread.start()
    assert started.wait(10)
    release.set()
    for thread in threads:
        thread.join(10)

    assert found == [{"id": "0123456789ab", "failed": []}] * 3
    assert made == ["0123456789ab"]
