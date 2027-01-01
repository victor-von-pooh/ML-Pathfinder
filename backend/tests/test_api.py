import json
import os
import shutil
import subprocess
import sys
import threading
import time
import types
import wave
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from functools import partial
from pathlib import Path
from typing import Any, Optional

import ml_eda
import ml_quest
import numpy as np
import pandas as pd
import pytest
import yaml
from fastapi import FastAPI
from fastapi.testclient import TestClient
from ml_eda import synthetic
from ml_quest import sensitivity
from ml_quest.examples import EXAMPLES
from ml_quest.handoff import (
    BASED_COLUMN_MODEL_EXAMPLES,
    COLUMN_MODEL_EXAMPLES,
)
from ml_quest.problem import data_location
from samples import (
    CLASSIFICATION_SAMPLE,
    EFFECT_SAMPLE,
    FORECAST_SAMPLE,
    NO_ML_SAMPLE,
)

from ml_pathfinder import api, finder
from ml_pathfinder.app import cookie_name, create_api, create_app
from ml_pathfinder.store import Store, used_copies
from ml_pathfinder.unexpected import UNEXPECTED_REASON

# テストのトークン
TOKEN = "test-token"

# 機械学習を使わないと決めて終えた問題の, 問題の設定の段階の短い文
# (データで確かめていないことを伝える)
DECLINED_SUMMARY = "機械学習を使わないと決めました (データでは確かめていません)。"


def decline_asked(client: TestClient, url: str) -> list[str]:
    """
    流れで問う任意の問いのうち, 今答えていない問いを全て「答えない」にする関数

    必須の問いと書き出しの順を見るテストで, 流れで問う問いを飛ばすため

    Parameters
    ----------
    client: TestClient
        ユーザー
    url: str
        問題の API の場所

    Returns
    ----------
    ids: list[str]
        「答えない」にした問いの識別子
    """
    # 答えていない流れで問う問いを 1 つずつ
    ids = [item["id"] for item in client.get(url).json()["questions"]
           if item["applies"] and item["ask"] and not item["answered"]]
    for question_id in ids:
        assert client.post(f"{url}/declined",
                           json={"id": question_id}).status_code == 200

    return ids


def retire_method(
    tmp_path: Path, problem_id: str, part: int, method: str
) -> None:
    """
    保存した問題の設定の作り方の答えを, 選べなくなった作り方にする関数

    選べなくなった作り方は API では答えられないので, 前に保存した古い問題
    の設定と同じ形をファイルに直接書く

    Parameters
    ----------
    tmp_path: Path
        一時ディレクトリ (保存場所)
    problem_id: str
        識別子
    part: int
        段の番号
    method: str
        作り方 (rule か pretrained. 知らない値も書ける)

    Returns
    ----------
    None
    """
    # 段の作り方の答えだけを書き換える
    file = tmp_path / "home" / "problems" / problem_id / "problem.yaml"
    problem = yaml.safe_load(file.read_text(encoding="utf-8"))
    problem["ml"]["parts"][part]["method"] = method
    file.write_text(yaml.safe_dump(problem, allow_unicode=True),
                    encoding="utf-8")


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
    # トークンをヘッダーで渡す
    app = create_app(data_dir=tmp_path / "home", token=TOKEN,
                     allowed_hosts=["testserver"])
    client = TestClient(app, headers={"x-pathfinder-token": TOKEN})

    return client


def test_names_are_read_from_ml_eda(client: TestClient) -> None:
    """
    /api/names が ML-EDA と ML-Quest の名前の表をそのまま返すことを確認する
    関数

    Parameters
    ----------
    client: TestClient
        API を呼ぶクライアント

    Returns
    ----------
    None
    """
    names = client.get("/api/names").json()
    assert names == {
        "steps": ml_eda.STEP_NAMES,
        "kinds": ml_eda.KIND_NAMES,
        "options": ml_eda.OPTION_NAMES,
        "params": ml_eda.PARAM_NAMES,
        "decision_fields": ml_quest.DECISION_FIELD_NAMES,
        "decision_type_fields": ml_quest.DECISION_TYPE_FIELD_NAMES,
        "effect_units": ml_quest.EFFECT_UNIT_NAMES,
        "decision_types": ml_quest.DECISION_TYPE_NAMES,
        "metrics": ml_quest.METRIC_NAMES,
        "formula_functions": ml_quest.formula_functions(),
    }
    # 画面のテストが使う写しも同じ中身
    copy = Path(__file__).parents[2] / "frontend/src/test/names.json"
    assert json.loads(copy.read_text(encoding="utf-8")) == names
    assert names["steps"]["one_hot"] == "ワンホットエンコード"
    # 列の予測のテンプレートの候補を出す入力の種類は, 全て名前がある
    assert {"table", "image", "text", "pointcloud"} <= set(names["kinds"])


def test_info_home_is_the_server_home(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """
    /api/info が, アプリを動かしているユーザーのホームを返すことを確かめる関数

    Parameters
    ----------
    client: TestClient
        API を呼ぶクライアント
    monkeypatch: pytest.MonkeyPatch
        環境変数の差し替え
    tmp_path: Path
        pytest が用意する一時ディレクトリ

    Returns
    ----------
    None
    """
    # リンクを通るホームでも, 実パスで返す
    real = tmp_path / "real"
    real.mkdir()
    link = tmp_path / "link"
    link.symlink_to(real)
    monkeypatch.setenv("HOME", str(link))
    assert client.get("/api/info").json()["home"] == str(real.resolve())
    # フォルダを選ぶ API の home も同じ実パス (リンクを通る場所でも)
    listing = client.get("/api/browse", params={"path": "~"}).json()
    assert listing["home"] == str(real.resolve())
    assert listing["path"] == str(real.resolve())


def test_info_projects_dir(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """
    /api/info が, 学習のプロジェクトの書き出し先の既定の親を返すことを
    確かめる関数

    環境変数 ML_PATHFINDER_PROJECTS が無ければホームの下の ml-projects,
    あればその実パスを返す

    Parameters
    ----------
    client: TestClient
        API を呼ぶクライアント
    monkeypatch: pytest.MonkeyPatch
        環境変数の差し替え
    tmp_path: Path
        pytest が用意する一時ディレクトリ

    Returns
    ----------
    None
    """
    # 環境変数が無ければ, ホームの実パスの下
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.delenv("ML_PATHFINDER_PROJECTS", raising=False)
    info = client.get("/api/info").json()
    assert info["projects_dir"] == str(home.resolve() / "ml-projects")

    # 環境変数があれば, その実パス (リンクを通る場所と ~ も解決する)
    real = tmp_path / "real"
    real.mkdir()
    link = tmp_path / "link"
    link.symlink_to(real)
    monkeypatch.setenv("ML_PATHFINDER_PROJECTS", str(link))
    info = client.get("/api/info").json()
    assert info["projects_dir"] == str(real.resolve())
    monkeypatch.setenv("ML_PATHFINDER_PROJECTS", "~/elsewhere")
    info = client.get("/api/info").json()
    assert info["projects_dir"] == str(home.resolve() / "elsewhere")


def test_token_required(tmp_path: Path) -> None:
    """
    トークンの無い API の呼び出しを断ることを確かめる関数

    Parameters
    ----------
    tmp_path: Path
        一時ディレクトリ

    Returns
    ----------
    None
    """
    # ヘッダーも Cookie も無い
    standalone = create_app(data_dir=tmp_path, token=TOKEN,
                            allowed_hosts=["testserver"])
    assert TestClient(standalone).get("/api/problems").status_code == 401


def test_standalone_checks(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """
    単独の起動のアプリが確かめ, /api/auth, 画面の配信を持つことを
    確かめる関数

    Parameters
    ----------
    tmp_path: Path
        一時ディレクトリ
    monkeypatch: pytest.MonkeyPatch
        画面の保存場所の差し替え

    Returns
    ----------
    None
    """
    # ビルド済みの画面の代わり
    static_dir = (tmp_path / "static").resolve()
    (static_dir / "assets").mkdir(parents=True)
    (static_dir / "index.html").write_text("画面", encoding="utf-8")
    (static_dir / "assets" / "a.js").write_text("1", encoding="utf-8")
    monkeypatch.setattr("ml_pathfinder.app.STATIC_DIR", static_dir)
    standalone = create_app(data_dir=tmp_path / "home", token=TOKEN,
                            allowed_hosts=["testserver"])
    client = TestClient(standalone)

    # 違うトークンは 401, 合うトークンは Cookie を置いて画面へ
    assert client.get("/api/auth?token=x").status_code == 401
    # GET でない /api/auth はトークンの確認を通らない
    assert client.post("/api/auth?token=x").status_code == 401
    assert client.get("/api/problems").status_code == 401
    moved = client.get(f"/api/auth?token={TOKEN}", follow_redirects=False)
    assert moved.status_code == 303 and moved.headers["location"] == "/"
    assert cookie_name(TOKEN) in moved.cookies
    assert client.get("/api/problems").json() == []

    # 別の Origin の書き込みは 403, 同じ Origin は受け付ける
    foreign = client.post("/api/problems", json={"name": "試し"},
                          headers={"origin": "http://evil.example"})
    assert foreign.status_code == 403
    same = client.post("/api/problems", json={"name": "試し"},
                       headers={"origin": "http://testserver"})
    assert same.status_code == 201
    assert (tmp_path / "home" / "problems" / same.json()["id"]
            / "problem.yaml").is_file()

    # 別のホスト名は断る
    other = client.get("/api/problems", headers={"host": "evil.example"})
    assert other.status_code == 400

    # 画面の配信と, 無い API と仕様の画面の 404
    assert client.get("/").text == "画面"
    assert client.get(f"/problems/{same.json()['id']}").text == "画面"
    assert client.get("/assets/a.js").text == "1"
    for path in ["/api", "/api/nothing", "/api/openapi.json", "/api/docs"]:
        assert client.get(path).status_code == 404, path
    # 頭だけの /api は配信の側の 404, 下の知らないエンドポイントは FastAPI の
    # 既定の 404 (画面の errorText がエンドポイントのエラーと出す)
    assert client.get("/api").json()["detail"] == (
        "API のエンドポイント /api が見つかりません。"
    )
    assert client.get("/api/nothing").json()["detail"] == "Not Found"

    # HEAD も GET と同じく受け付け, 本体は返さない
    for path in ["/", "/problems/x", "/assets/a.js"]:
        head = client.head(path)
        assert head.status_code == 200 and head.content == b"", path

    # NUL の字や長すぎる名前のように調べられないパスも index.html
    for path in ["/a%00b", "/" + "a" * 300, "/a/" + "b" * 300 + "/c"]:
        assert client.get(path).text == "画面", path


def test_empty_token(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str]
) -> None:
    """
    空のトークンを渡した場合にランダムに作り, 開き方を表示することを
    確かめる関数

    Parameters
    ----------
    tmp_path: Path
        一時ディレクトリ
    monkeypatch: pytest.MonkeyPatch
        環境変数の差し替え
    capsys: pytest.CaptureFixture[str]
        表示の取り込み

    Returns
    ----------
    None
    """
    monkeypatch.delenv("ML_PATHFINDER_TOKEN", raising=False)
    standalone = create_app(data_dir=tmp_path, token="",
                            allowed_hosts=["testserver"])
    token = standalone.state.token
    assert token
    assert f"/api/auth?token={token}" in capsys.readouterr().out

    # 空のトークンでは呼べず, 作ったトークンで呼べる
    client = TestClient(standalone)
    assert client.get("/api/problems",
                      headers={"x-pathfinder-token": ""}).status_code == 401
    assert client.get("/api/problems",
                      headers={"x-pathfinder-token": token}).json() == []


def test_create_api_mounted(tmp_path: Path) -> None:
    """
    API だけのアプリを別の頭の下に mount して動き, 確認を持たない
    ことを確かめる関数

    Parameters
    ----------
    tmp_path: Path
        一時ディレクトリ

    Returns
    ----------
    None
    """
    # ML-Studio の代わりのアプリ (確認は ML-Studio が持つので, ここでは
    # 付けない)
    problems_dir = tmp_path / "shared" / "problems"
    shell = FastAPI()
    shell.mount("/api/problem",
                create_api(tmp_path / "unused", problems_dir=problems_dir))
    client = TestClient(shell)

    # トークン無しで, 別の Origin からも作れる (確認は ML-Studio の役目)
    assert client.get("/api/problem/problems").json() == []
    created = client.post("/api/problem/problems", json={"name": "試し"},
                          headers={"origin": "http://other.example"})
    assert created.status_code == 201, created.text
    problem_id = created.json()["id"]
    assert (problems_dir / problem_id / "problem.yaml").is_file()
    assert not (tmp_path / "unused").exists()

    # 答え, 読み, 一覧に出る
    url = f"/api/problem/problems/{problem_id}"
    answered = client.put(f"{url}/answers",
                          json={"id": "issue.pain", "value": "廃棄が多い"})
    assert answered.json()["progress"]["answered"] == 1
    assert client.get(url).json()["name"] == "試し"
    items = client.get("/api/problem/problems").json()
    assert [item["id"] for item in items] == [problem_id]
    assert client.get(f"{url}/download").status_code == 200

    # /auth も仕様の画面も持たない
    for path in ["/auth", "/openapi.json", "/docs", "/redoc"]:
        assert client.get(f"/api/problem{path}").status_code == 404, path

    # problems_dir を渡さなければ data_dir の下の problems
    default = TestClient(create_api(tmp_path / "home"))
    created = default.post("/problems", json={"name": "試し"})
    assert (tmp_path / "home" / "problems" / created.json()["id"]
            / "problem.yaml").is_file()


def test_create_answer_and_list(client: TestClient) -> None:
    """
    空の問題の設定を作り, 答え, 一覧に出ることを確かめる関数

    Parameters
    ----------
    client: TestClient
        ユーザー

    Returns
    ----------
    None
    """
    # 名前の無い空はエラー
    assert client.post("/api/problems", json={}).status_code == 400
    view = client.post("/api/problems", json={"name": "試し"}).json()
    assert view["progress"]["answered"] == 0
    assert any(f["id"] == "issue.pain" for f in view["findings"])

    # 答えると進み, 形のエラーは 400 で中身は変わらない
    url = f"/api/problems/{view['id']}/answers"
    view = client.put(url, json={"id": "issue.pain",
                                 "value": "廃棄が多い"}).json()
    assert view["progress"]["answered"] == 1
    bad = client.put(url, json={"id": "issue.kpi.current", "value": "多い"})
    assert bad.status_code == 400 and "数で" in bad.json()["detail"]
    assert client.put(url, json={"id": "x", "value": 1}).status_code == 400
    items = client.get("/api/problems").json()
    assert [item["name"] for item in items] == ["試し"]
    assert items[0]["ready"] is False
    # まだ答えていない問いは, 一覧の直すところに数えない. 答えた内容の
    # 食い違い (目指す値が指標の向きと逆) は数える
    assert items[0]["errors"] == 0
    for key, value in (("issue.kpi.better", "lower"),
                       ("issue.kpi.current", 10), ("issue.kpi.target", 20)):
        assert client.put(url, json={"id": key, "value": value}).is_success
    items = client.get("/api/problems").json()
    assert items[0]["errors"] == 1

    # 名前の変更と消去
    renamed = client.put(f"/api/problems/{view['id']}/name",
                         json={"name": "総菜"}).json()
    assert renamed["name"] == "総菜"
    assert client.delete(f"/api/problems/{view['id']}").status_code == 204
    gone = client.get(f"/api/problems/{view['id']}")
    assert gone.status_code == 404
    assert gone.json()["detail"] == (
        f"問題 {view['id']} が見つかりません。問題の一覧から開き直してください。"
    )
    assert client.get("/api/problems/../x").status_code == 404


def test_example_copy_names(client: TestClient, tmp_path: Path) -> None:
    """
    見本のコピーの名前に, 一覧に無い最小の番号が付くことを確かめる関数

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
    # 3 回開くと, 見本の名前, (2), (3)
    example = CLASSIFICATION_SAMPLE

    def open_example(**extra: str) -> dict[str, Any]:
        response = client.post("/api/problems",
                               json={"example": example, **extra})
        assert response.status_code == 201
        view: dict[str, Any] = response.json()

        return view

    views = [open_example() for _ in range(3)]
    assert [view["name"] for view in views] == [
        example, f"{example} (2)", f"{example} (3)"
    ]

    def names() -> list[str]:
        return sorted(item["name"]
                      for item in client.get("/api/problems").json())

    assert names() == sorted([example, f"{example} (2)", f"{example} (3)"])

    # 消した番号は使い直し, 残っている番号とは重ならない
    deleted = client.delete(f"/api/problems/{views[1]['id']}")
    assert deleted.status_code == 204
    assert open_example()["name"] == f"{example} (2)"
    assert open_example()["name"] == f"{example} (4)"
    deleted = client.delete(f"/api/problems/{views[0]['id']}")
    assert deleted.status_code == 204
    assert open_example()["name"] == example
    assert len(names()) == len(set(names())) == 4

    # 指定した名前はそのまま (同じ名前でも番号を付けない). ユーザーが付けた
    # 「(5)」の形の名前も使われている名前として数える
    assert open_example(name=example)["name"] == example
    created = client.post("/api/problems",
                          json={"name": f"{example} (5)"}).json()
    assert created["name"] == f"{example} (5)"
    assert open_example()["name"] == f"{example} (6)"

    # 新しく作るときは, 同じ名前でも番号を付けない
    assert client.post("/api/problems",
                       json={"name": "試し"}).json()["name"] == "試し"
    assert client.post("/api/problems",
                       json={"name": "試し"}).json()["name"] == "試し"
    assert open_example()["name"] == f"{example} (7)"

    # 名前の変更と取り込みも, 同じ名前のまま (番号を付けない)
    renamed = client.put(f"/api/problems/{views[2]['id']}/name",
                         json={"name": example})
    assert renamed.status_code == 200 and renamed.json()["name"] == example
    copy = tmp_path / "copy.yaml"
    copy.write_bytes(
        client.get(f"/api/problems/{views[2]['id']}/download").content
    )
    imported = client.post("/api/problems/import",
                           json={"path": str(copy)})
    assert imported.status_code == 201 and imported.json()["name"] == example

    # 括弧を含む見本の名前にも, 後ろに番号を付ける
    photo = EFFECT_SAMPLE
    first = client.post("/api/problems", json={"example": photo}).json()
    second = client.post("/api/problems", json={"example": photo}).json()
    assert [first["name"], second["name"]] == [photo, f"{photo} (2)"]

    # 見本の名前が無く「(2)」だけあれば, 見本の名前のまま作る
    deleted = client.delete(f"/api/problems/{first['id']}")
    assert deleted.status_code == 204
    third = client.post("/api/problems", json={"example": photo}).json()
    assert third["name"] == photo


def test_example_copy_names_concurrent(tmp_path: Path) -> None:
    """
    同時に見本のコピーを作っても, 番号が重ならないことを確かめる関数

    Parameters
    ----------
    tmp_path: Path
        一時ディレクトリ

    Returns
    ----------
    None
    """
    # 8 つを同時に作ると, 名前は全て違う
    store = Store(tmp_path / "problems")
    problem = ml_quest.example_problem(FORECAST_SAMPLE)
    with ThreadPoolExecutor(max_workers=8) as pool:
        ids = list(pool.map(lambda _: store.create(problem, numbered=True),
                            range(8)))
    names = sorted(store.load(problem_id)["name"] for problem_id in ids)
    assert names == sorted(
        [FORECAST_SAMPLE] + [f"{FORECAST_SAMPLE} ({n})" for n in range(2, 9)]
    )
    # 渡した問題の設定は変えない
    assert problem["name"] == FORECAST_SAMPLE


def test_list_through(client: TestClient) -> None:
    """
    一覧の進み具合 (through と left) が, 答え終えた最後の節と, 書き出しに
    要る問いの残りの数を返し, 問題の応答の進み具合と同じことを確かめる関数

    Parameters
    ----------
    client: TestClient
        API を呼ぶクライアント
    """
    # 見本は必須の問いに全て答えている. 5 の節に残る流れで問う任意の問い
    # 3 問は数えない
    view = client.post("/api/problems",
                       json={"example": "総菜を作る量"}).json()
    url = f"/api/problems/{view['id']}"

    def through() -> tuple[int, int]:
        item = client.get("/api/problems").json()[0]
        # 問題の画面の要点は, 問題の応答の through と left を使う
        problem = client.get(url).json()
        assert (problem["through"], problem["left"]) == (
            item["through"], item["left"])
        return item["through"], item["left"]

    assert (view["through"], view["left"]) == through() == (10, 0)
    # 任意の問いを「答えない」にしても変わらない
    assert decline_asked(client, url)
    assert through() == (10, 0)
    # 2 の節の答えを 1 つ消すと, 1 の節まで答えて 2 の節に 1 問残る.
    # 保存の応答も同じ進み具合を返す
    saved = client.put(f"{url}/answers", json={
        "id": "issue.kpi.name", "value": None})
    assert saved.is_success
    assert (saved.json()["through"], saved.json()["left"]) == through() == (
        1, 1)


def test_decline_through(client: TestClient) -> None:
    """
    「答えない」を記録した応答に, 記録の後の進み具合 (through と left) が入り,
    一覧の行と同じで, 流れで問う任意の問いを数えないことを確かめる関数

    Parameters
    ----------
    client: TestClient
        API を呼ぶクライアント
    """
    # 見本の 5 の節に残る任意の問い 3 問と, 7 の節の今のやり方をデータで
    # 書く問い (時系列の予測なので流れで問う) を, 1 問ずつ「答えない」にする
    view = client.post("/api/problems",
                       json={"example": "総菜を作る量"}).json()
    url = f"/api/problems/{view['id']}"
    asked = [item for item in view["questions"]
             if item["applies"] and item["ask"] and not item["answered"]]
    assert [item["section"] for item in asked] == [5, 5, 5, 7]
    assert asked[-1]["id"] == "action.current"
    ids = [item["id"] for item in asked]
    for count, question_id in enumerate(ids, start=1):
        declined = client.post(f"{url}/declined", json={"id": question_id})
        assert declined.status_code == 200
        body = declined.json()
        item = client.get("/api/problems").json()[0]
        assert (body["through"], body["left"]) == (
            item["through"], item["left"])
        # 流れで問う任意の問いは数えないので, 初めから全ての節を終えている
        assert (body["through"], body["left"]) == (10, 0), count


def test_list_through_chained(client: TestClient) -> None:
    """
    段に分けた問題の一覧の進み具合が, 足した段のまだ答えていない問いで
    止まることを確かめる関数

    Parameters
    ----------
    client: TestClient
        API を呼ぶクライアント
    """
    # 答えの埋まった見本に段を足すと, 足した段の問いが残る
    view = client.post("/api/problems",
                       json={"example": FORECAST_SAMPLE}).json()
    url = f"/api/problems/{view['id']}"
    chained = client.post(f"{url}/parts", json={"name": "判定"}).json()
    item = client.get("/api/problems").json()[0]
    # 止まる節は, まだ答えていない必須の問いの最初の節
    first = min(q["section"] for q in chained["questions"]
                if q["applies"] and q["required"] and not q["answered"])
    assert item["through"] == first - 1
    assert item["left"] >= 1


@pytest.mark.parametrize("case", json.loads(
    (Path(__file__).parent / "through_cases.json").read_text(
        encoding="utf-8"))["cases"],
    ids=lambda case: case["name"])
def test_answered_through_cases(case: dict[str, Any]) -> None:
    """
    答え終えた最後の節と書き出しに要る問いの残りの数を, 固定のテストデータ
    で確かめる関数

    Parameters
    ----------
    case: dict[str, Any]
        問い, 節ごとの進み具合と, 期待する値
    """
    # 問いの無い節と, 流れで問う任意の問い (数えない) を含む
    assert api.answered_through(
        case["questions"], case["sections"]
    ) == (case["through"], case["left"])


def test_declined_file(tmp_path: Path) -> None:
    """
    「答えない」を選んだ問いの記録が問題ごとに残り, 読めないファイルは
    選んでいないものとすることを確認する関数

    Parameters
    ----------
    tmp_path: Path
        一時ディレクトリ

    Returns
    ----------
    None
    """
    # 記録は選んだ順に 1 回ずつ. 問題の設定のファイルは変えない
    store = Store(tmp_path / "problems")
    problem_id = store.create(ml_quest.example_problem(FORECAST_SAMPLE))
    version = store.version(problem_id)
    assert store.declined(problem_id) == []
    assert store.decline(problem_id, "a") == ["a"]
    assert store.decline(problem_id, "b") == ["a", "b"]
    assert store.decline(problem_id, "a") == ["a", "b"]
    assert store.version(problem_id) == version
    # 壊れたファイルと形の違うファイルは空
    path = store.place(problem_id) / "declined.json"
    path.write_text("{", encoding="utf-8")
    assert store.declined(problem_id) == []
    path.write_text('{"a": 1}', encoding="utf-8")
    assert store.declined(problem_id) == []
    path.write_text('["a", 1]', encoding="utf-8")
    assert store.declined(problem_id) == ["a"]


def test_declined_moves_with_parts(
    client: TestClient, tmp_path: Path
) -> None:
    """
    段を足すか消すと, 「答えない」の記録が同じ問いを指すように付け替わり,
    消した段の分は捨てることを確認する関数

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
    # データを入れた見本で, 流れで問う問いを全て「答えない」にする
    view = client.post("/api/problems",
                       json={"example": FORECAST_SAMPLE}).json()
    url = f"/api/problems/{view['id']}"
    sales = tmp_path / "sales.csv"
    pd.DataFrame({
        "date": pd.date_range("2025-01-01", periods=60).strftime("%Y-%m-%d"),
        "store": ["a", "b"] * 30, "item": ["x", "y", "z"] * 20,
        "sales": range(60), "temperature_forecast": [20.0] * 60,
        "promo": [0, 1] * 30, "customers": range(60),
    }).to_csv(sales, index=False)
    assert client.post(f"{url}/data",
                       json={"path": str(sales)}).status_code == 200
    client.put(f"{url}/answers",
               json={"id": "information.unknown", "value": None})
    single = decline_asked(client, url)
    assert "information.unknown" in single

    # 段を足すと, 段の問いは 1 段目の場所へ移り, 同じ問いをまた問わない
    assert client.post(f"{url}/parts",
                       json={"name": "傘"}).status_code == 200
    moved = client.get(url).json()["declined"]
    assert "ml.parts.0.information.unknown" in moved
    assert "information.unknown" not in moved
    assert not any(item.startswith("ml.parts.1.") for item in moved)
    asked = [item["id"] for item in client.get(url).json()["questions"]
             if item["applies"] and item["ask"] and not item["answered"]
             and item.get("part") == 0]
    assert not set(asked) - set(moved)

    # 2 段目の問いを「答えない」にしてから 1 段目を消すと, 2 段目の分だけが
    # 段が 1 つの場所で残る (1 段目の分を残った段に当てない)
    second = "ml.parts.1.information.unknown"
    assert client.post(f"{url}/declined",
                       json={"id": second}).status_code == 200
    assert client.delete(f"{url}/parts/0").status_code == 200
    assert client.get(url).json()["declined"] == ["information.unknown"]


def test_version(client: TestClient, tmp_path: Path) -> None:
    """
    他のアプリが問題のファイルを書き換えると, 中身のハッシュ値が変わる
    ことを確かめる関数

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
    # 画面の全てと目印だけの応答は同じ目印. 自分で答えても変わる
    view = client.post("/api/problems", json={"name": "試し"}).json()
    url = f"/api/problems/{view['id']}"
    first = client.get(f"{url}/version").json()["version"]
    assert client.get(url).json()["version"] == first
    answered = client.put(f"{url}/answers", json={
        "id": "issue.pain", "value": "廃棄が多い"
    }).json()
    second = client.get(f"{url}/version").json()["version"]
    assert answered["version"] == second != first

    # 他のアプリ (同じ秒の反映も) で書き換えると変わる
    path = tmp_path / "home" / "problems" / view["id"] / "problem.yaml"
    problem = ml_quest.answer(ml_quest.load_problem(path), "issue.pain",
                              "欠品が多い")
    ml_quest.save_problem(problem, path)
    assert client.get(f"{url}/version").json()["version"] != second

    # 無い問題の設定は 404
    missing = client.get("/api/problems/0123456789ab/version")
    assert missing.status_code == 404
    assert missing.json()["detail"] == (
        "問題 0123456789ab が見つかりません。問題の一覧から開き直してください。"
    )


def test_progress(client: TestClient, tmp_path: Path) -> None:
    """
    GET /progress が書き出す前, 書き出した後, 答えを変えた後, 名前だけを
    変えた後, コピーが使えないとき, 問題が無いときの状態を返すことを確かめる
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
    # 書き出す前は none (back は常に null)
    example = next(iter(ml_quest.EXAMPLES))
    view = client.post("/api/problems", json={"example": example}).json()
    problem_id = view["id"]
    url = f"/api/problems/{problem_id}"

    def progress() -> dict[str, Any]:
        response = client.get("/api/progress", params={"problem": problem_id})
        assert response.status_code == 200
        return dict(response.json())

    before = progress()
    assert before["state"] == "none" and before["back"] is None
    assert "まだ書き出していません" in before["summary"]

    # 書き出した後は done. 名前だけを変えても done
    target = tmp_path / "project"
    assert client.post(f"{url}/project",
                       json={"path": str(target)}).status_code == 200
    done = progress()
    assert done["state"] == "done" and done["back"] is None
    assert done["summary"] == "学習のプロジェクトを書き出し済みです。"
    client.put(f"{url}/name", json={"name": "別の名前"})
    assert progress()["state"] == "done"

    # 答えを変えると stale (戻る段階は無い)
    client.put(f"{url}/answers",
               json={"id": "issue.pain", "value": "別の悩み"})
    stale = progress()
    assert stale["state"] == "stale" and stale["back"] is None
    assert "答えが変わりました" in stale["summary"]

    # コピーの元がこの問題でない (同じ場所に別の問題を書き出した) なら,
    # この問題からは書き出していないので none で書き出す文
    copy_path = target / "problem.yaml"
    copy = yaml.safe_load(copy_path.read_text())
    copy["origin"] = str(tmp_path / "other" / "problem.yaml")
    copy_path.write_text(yaml.safe_dump(copy, allow_unicode=True))
    other = progress()
    assert other["state"] == "none" and "別の問題" in other["summary"]
    assert other["next"] is not None

    # 元が書いていないか, コピーが無いか読めなければ, 古いと出さずに done で
    # 分からないと書く
    del copy["origin"]
    copy_path.write_text(yaml.safe_dump(copy, allow_unicode=True))
    unwritten = progress()
    assert unwritten["state"] == "done"
    assert "分かりません" in unwritten["summary"]
    copy_path.write_text(": [壊れた")
    assert progress()["state"] == "done"
    copy_path.unlink()
    lost = progress()
    assert lost["state"] == "done" and "分かりません" in lost["summary"]
    assert lost["summary"].startswith("学習のプロジェクトを書き出し済みです。")

    # 記録の場所の学習のプロジェクトが無ければ none で書き出す文
    (target / "configs" / "default" / "train.yaml").unlink()
    gone = progress()
    assert gone["state"] == "none" and "書き出してください" in gone["summary"]

    # 無い問題と形の違う識別子は 404, 壊れたファイルは 422
    for bad in ("0123456789ab", "../x"):
        missing = client.get("/api/progress", params={"problem": bad})
        assert missing.status_code == 404
    assert client.get("/api/progress").status_code == 422
    place = tmp_path / "home" / "problems" / problem_id / "problem.yaml"
    place.write_text(": [壊れた")
    assert client.get("/api/progress",
                      params={"problem": problem_id}).status_code == 422


@pytest.mark.parametrize("refused", [False, True])
def test_progress_materials(
    client: TestClient, tmp_path: Path, refused: bool
) -> None:
    """
    書き出した後にデータの分析で入力データを足すと, 答えが同じでも stale になり, 書き
    出し直すか入力データを外すと done に戻ること, 入力データを足すと書き出しを断られる問題
    では done のままなことを確かめる関数

    Parameters
    ----------
    client: TestClient
        ユーザー
    tmp_path: Path
        一時ディレクトリ
    refused: bool
        入力データを足すと書き出しを断られる問題 (効果の見積もり) か

    Returns
    ----------
    None
    """
    view = client.post("/api/problems", json={
        "example": EFFECT_SAMPLE if refused else FORECAST_SAMPLE
    }).json()
    url = f"/api/problems/{view['id']}"
    file = tmp_path / "home" / "problems" / view["id"] / "problem.yaml"
    if not refused:
        sales = tmp_path / "sales.csv"
        pd.DataFrame({
            "date": pd.date_range("2025-01-01", periods=60).strftime(
                "%Y-%m-%d"
            ),
            "store": ["a", "b"] * 30, "item": ["x", "y", "z"] * 20,
            "sales": range(60), "temperature_forecast": [20.0] * 60,
            "promo": [0, 1] * 30, "customers": range(60),
        }).to_csv(sales, index=False)
        assert client.post(f"{url}/data",
                           json={"path": str(sales)}).status_code == 200
    decline_asked(client, url)

    def progress() -> dict[str, Any]:
        response = client.get("/api/progress", params={"problem": view["id"]})
        assert response.status_code == 200
        return dict(response.json())

    def write(overwrite: bool) -> int:
        return client.post(f"{url}/project", json={
            "path": str(tmp_path / "project"), "overwrite": overwrite,
            "accept_errors": True
        }).status_code

    assert write(False) == 200
    plain = progress()
    assert plain["state"] in ("done", "partial")

    # 入力データは問題の設定のレシピに入る. 答えのバージョンは変わらない
    saved = ml_quest.load_problem(file)
    before = ml_quest.answer_version(saved)
    data = dict(saved.get("data") or {})
    saved["data"] = {**data, "recipe": {"materials": [
        {"name": "columns", "kind": "table", "columns": ["price"]}
    ]}}
    ml_quest.save_problem(saved, file)
    assert ml_quest.answer_version(ml_quest.load_problem(file)) == before
    added = progress()
    if refused:
        # 書き出し直せないので, 書き出し直すようには伝えない
        assert ml_quest.project_error(saved) is not None
        assert write(True) == 400
        assert (added["state"], added["summary"]) == (
            plain["state"], plain["summary"]
        )
        return
    assert added["state"] == "stale" and added["back"] is None
    assert "入力データを足したか外しました" in added["summary"]
    assert added["next"]["label"] == "書き出し直す"
    assert "一緒に使う入力データ" in added["next"]["detail"]

    # 書き出し直すと戻り, 今度は外すと stale
    assert write(True) == 200
    assert progress()["state"] == plain["state"]
    saved["data"] = data
    ml_quest.save_problem(saved, file)
    assert progress()["state"] == "stale"


def test_progress_partial(client: TestClient, tmp_path: Path) -> None:
    """
    答えていない必須の問いを残したまま書き出すと, GET /progress が done で
    なく partial を返し, 次にすることがその問いを指すことを確かめる関数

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
    # 見本から必須の問いを 2 つ空にして, 残したまま書き出す
    example = next(iter(ml_quest.EXAMPLES))
    view = client.post("/api/problems", json={"example": example}).json()
    problem_id = view["id"]
    url = f"/api/problems/{problem_id}"
    required = [item for item in view["questions"]
                if item["applies"] and item["required"]
                and item["answered"] and item["section"] <= 2]
    for item in required[:2]:
        client.put(f"{url}/answers", json={"id": item["id"], "value": None})
    left = [item for item in client.get(url).json()["questions"]
            if item["applies"] and item["required"]
            and not item["answered"]]
    assert left
    written = client.post(f"{url}/project", json={
        "path": str(tmp_path / "project"), "accept_errors": True
    })
    assert written.status_code == 200, written.text

    # 答えは書き出したときと同じでも, 必須の問いが残るので partial
    progress = client.get("/api/progress",
                          params={"problem": problem_id}).json()
    assert progress["state"] == "partial" and progress["back"] is None
    assert progress["summary"] == (
        "学習のプロジェクトは書き出しましたが、答えていない必須の問いが "
        f"{len(left)} 件残っています。データの分析には進めます。")
    assert progress["next"]["label"] == "問いに答える"
    assert progress["next"]["path"] == (
        f"/problems/{problem_id}?section={left[0]['section']}")

    # 答えると答えが変わるので stale (書き出し直す)
    for item in required[:2]:
        client.put(f"{url}/answers",
                   json={"id": item["id"], "value": item["value"]})
    after = client.get("/api/progress",
                       params={"problem": problem_id}).json()
    assert after["state"] == "stale"


def test_progress_partial_chained(
    client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """
    段に分けた問題で, 必須の問いを残して書き出した段が partial になり,
    段を選ばないときは none, stale, partial の順に段を選ぶことを確かめる関数

    Parameters
    ----------
    client: TestClient
        ユーザー
    tmp_path: Path
        一時ディレクトリ
    monkeypatch: pytest.MonkeyPatch
        書き出しの状態の差し替え

    Returns
    ----------
    None
    """
    # データを入れた見本に 2 段目「傘」を足す (今までの答えは 1 段目)
    view = client.post("/api/problems",
                       json={"example": FORECAST_SAMPLE}).json()
    url = f"/api/problems/{view['id']}"
    sales = tmp_path / "sales.csv"
    pd.DataFrame({
        "date": pd.date_range("2025-01-01", periods=60).strftime("%Y-%m-%d"),
        "store": ["a", "b"] * 30, "item": ["x", "y", "z"] * 20,
        "sales": range(60), "temperature_forecast": [20.0] * 60,
        "promo": [0, 1] * 30, "customers": range(60),
    }).to_csv(sales, index=False)
    assert client.post(f"{url}/data",
                       json={"path": str(sales)}).status_code == 200
    client.post(f"{url}/parts", json={"name": "傘"})
    client.put(f"{url}/answers", json={
        "id": "ml.parts.0.current", "value": {"type": "lag", "periods": 3}
    })
    decline_asked(client, url)

    def progress(part: Optional[str]) -> dict[str, Any]:
        params = {"problem": view["id"]}
        if part is not None:
            params["part"] = part
        response = client.get("/api/progress", params=params)
        assert response.status_code == 200
        return dict(response.json())

    # (a) 1 段目の必須の問い (課題の悩み) を空にして, 残したまま 1 段目を
    # 書き出すと, 1 段目を選んだ進捗は partial で, 次にすることはその問い
    pain = next(item for item in client.get(url).json()["questions"]
                if item["id"] == "issue.pain")
    client.put(f"{url}/answers", json={"id": "issue.pain", "value": None})
    written = client.post(f"{url}/project", json={
        "path": str(tmp_path / "weather"), "part": 0, "accept_errors": True
    })
    assert written.status_code == 200, written.text
    first = progress("1 段目")
    assert first["state"] == "partial"
    assert "答えていない必須の問いが" in first["summary"]
    assert first["next"]["label"] == "問いに答える"
    assert first["next"]["path"] == (
        f"/problems/{view['id']}?section={pain['section']}&handoff=0")

    # (b) 段を選ばなければ, まだ書き出していない 2 段目の none を先に採る
    whole = progress(None)
    assert whole["state"] == "none" and "「傘」の段" in whole["summary"]

    # (c) 1 段目に答え直し, どちらの段も書き出しは新しいとみなすと, 必須の
    # 問いが残る 2 段目の partial を採り, 文の頭に段の名前を付ける
    client.put(f"{url}/answers",
               json={"id": "issue.pain", "value": pain["value"]})
    with monkeypatch.context() as patch:
        patch.setattr(api, "progress_state", lambda *_: (
            "done", "学習のプロジェクトを書き出し済みです。"))
        assert progress("1 段目")["state"] == "done"
        both = progress(None)
    assert both["state"] == "partial"
    assert both["summary"].startswith("「傘」の段: 学習のプロジェクトは書き出しました")
    assert both["next"]["label"] == "問いに答える"


def test_pair_reason_everywhere(client: TestClient) -> None:
    """
    答えの組で書き出せないと決まった時点で, 確認の欄, 次にすることのバー,
    書き出すボタンの下の文が, 同じ理由と同じ問いを指すことを確かめる関数

    Parameters
    ----------
    client: TestClient
        ユーザー

    Returns
    ----------
    None
    """
    # 効果の見積もりの見本の答えを, 作り方だけ「頭だけ学習」にして順に入れる
    name = "クーポンを配る相手 (効果の見積もり)"
    method = "ml.parts.0.method"
    problem_id = client.post("/api/problems", json={"name": name}).json()["id"]
    url = f"/api/problems/{problem_id}"

    def answer_until(last: str) -> dict[str, Any]:
        view: dict[str, Any] = {}
        for key, value in EXAMPLES[name]:
            view = client.put(f"{url}/answers", json={
                "id": key, "value": "head" if key == method else value,
            }).json()
            if key == last:
                break
        return view

    def next_of() -> dict[str, Any]:
        response = client.get("/api/progress", params={"problem": problem_id})
        assert response.status_code == 200
        return dict(response.json()["next"])

    # 集め方まで答えても, 変えるもの (効果か値段か) が残るうちは型が決まら
    # ず, 催促だけなので出さない
    view = answer_until("ml.parts.0.collect")
    assert not any(f["id"] == method for f in view["findings"])
    assert next_of()["label"] != "直すところを直す"

    # 変えるものに答えると型が決まり, 3 か所が同じ理由で作り方の問いを指す
    view = answer_until("ml.parts.0.varied")
    found = [f for f in view["findings"] if f["id"] == method]
    assert len(found) == 1 and found[0]["level"] == "error"
    assert found[0]["message"].startswith("作り方が「")
    assert view["exportable"] is False
    assert view["export_error"] == found[0]["message"]
    section = next(q["section"] for q in view["questions"]
                   if q["id"] == method)
    assert next_of() == {"label": "直すところを直す",
                         "detail": found[0]["message"],
                         "path": f"/problems/{problem_id}?section={section}"}

    # 作り方を一から学習に戻すと, 理由は消え, バーも直すところを指さない
    view = client.put(f"{url}/answers",
                      json={"id": method, "value": "scratch"}).json()
    assert not any(f["id"] == method and f["level"] == "error"
                   for f in view["findings"])
    assert next_of()["label"] != "直すところを直す"


def test_pair_reason_in_chained(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """
    段に分けた問題で, 2 段目を答えの組で書き出せないとき, 確認の欄, 次に
    することのバー, 段の欄の書き出せない理由が, 同じ理由と同じ段の問いを
    指すことを確かめる関数

    Parameters
    ----------
    client: TestClient
        ユーザー
    monkeypatch: pytest.MonkeyPatch
        書き出しの状態の差し替え

    Returns
    ----------
    None
    """
    # 見本に 2 段目「傘」を足し, 1 段目と同じ答えを入れてから, 正解の
    # 出どころだけを「無い」にする (予測するモデルを学習できないので書き
    # 出せない)
    view = client.post("/api/problems",
                       json={"example": FORECAST_SAMPLE}).json()
    problem_id = view["id"]
    url = f"/api/problems/{problem_id}"
    client.post(f"{url}/parts", json={"name": "傘"})
    for key, value in EXAMPLES[FORECAST_SAMPLE]:
        if key.startswith("ml.parts.0."):
            moved = "ml.parts.1." + key[len("ml.parts.0."):]
            client.put(f"{url}/answers", json={"id": moved, "value": value})
    view = client.put(f"{url}/answers", json={
        "id": "ml.parts.1.target.source", "value": "none"
    }).json()

    # 確認の欄に 2 段目の問いを指す理由が 1 件出て, 段の欄の文と同じ
    target = "ml.parts.1.target.source"
    found = [f for f in view["findings"] if f["id"] == target
             and f["level"] == "error"]
    assert len(found) == 1
    reason = str(view["parts"][1]["export_error"]).rstrip("。")
    assert found[0]["message"] == f"「傘」の段: {reason}。"
    assert not any(f["id"].startswith("ml.parts.0.")
                   and f["message"] == found[0]["message"]
                   for f in view["findings"])

    # バーは段を選んでも選ばなくても, その理由で 2 段目の問いの節を指す
    section = next(q["section"] for q in view["questions"]
                   if q["id"] == target)
    expected = {"label": "直すところを直す", "detail": found[0]["message"],
                "path": f"/problems/{problem_id}?section={section}&handoff=1",
                "part": "傘"}
    for params in ({"problem": problem_id},
                   {"problem": problem_id, "part": "傘"}):
        response = client.get("/api/progress", params=params)
        assert response.status_code == 200
        assert response.json()["next"] == expected

    # 2 段目は書き出した後に作り方を変えて古く, 1 段目はまだ書き出して
    # いないとき, 状態と要約は書き出していない 1 段目から決め, 次にする
    # ことだけ書き出せない 2 段目を指す
    def written(_store: Any, _id: str,
                single: dict[str, Any]) -> tuple[str, str]:
        if single["ml"]["parts"][0].get("id") == "傘":
            return ("stale", "学習のプロジェクトを書き出した後に問題の答えが"
                    "変わりました。")
        return "none", "学習のプロジェクトをまだ書き出していません。"

    with monkeypatch.context() as patch:
        patch.setattr(api, "progress_state", written)
        whole = client.get("/api/progress",
                           params={"problem": problem_id}).json()
    assert whole["state"] == "none"
    assert whole["summary"].startswith("「1 段目」の段: ")
    assert whole["next"] == expected

    # 正解の出どころを見本の答えに戻すと理由は消える
    source = dict(EXAMPLES[FORECAST_SAMPLE])["ml.parts.0.target.source"]
    view = client.put(f"{url}/answers", json={
        "id": "ml.parts.1.target.source", "value": source
    }).json()
    assert not any(f["id"] == target and f["level"] == "error"
                   for f in view["findings"])


def test_progress_next(
    client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """
    GET /progress の次にすること (next) が, 答えていない問い, データ, 書き出し, 古さ
    の順に決まり, 状態を変えないことを確かめる関数

    Parameters
    ----------
    client: TestClient
        ユーザー
    tmp_path: Path
        一時ディレクトリ
    monkeypatch: pytest.MonkeyPatch
        骨組みを組めない場合の差し替え

    Returns
    ----------
    None
    """
    # 見本を開いた直後: 要る問いは全て答え済みだが, データが無い
    def progress(identifier: str) -> dict[str, Any]:
        response = client.get("/api/progress", params={"problem": identifier})
        assert response.status_code == 200
        return dict(response.json())

    view = client.post("/api/problems",
                       json={"example": CLASSIFICATION_SAMPLE}).json()
    problem_id = view["id"]
    url = f"/api/problems/{problem_id}"
    assert view["progress"]["answered"] == view["progress"]["required"]
    # 流れで問う任意の問いは飛ばす (残ると, その問いを指すため)
    decline_asked(client, url)
    first = progress(problem_id)
    assert first["state"] == "none"
    assert first["next"] == {
        "label": "データを選ぶ",
        "detail": "課題は答え済みです。足りないのはデータだけです。",
        "path": f"/problems/{problem_id}?section=5",
    }

    # データより後の節に答えていない問いがあっても, 先にデータを選ぶ (候補が出る
    # ため). データを入れるとその節の問いへ
    later = next(item for item in view["questions"]
                 if item["applies"] and item["required"]
                 and item["section"] > 5)
    client.put(f"{url}/answers", json={"id": later["id"], "value": None})
    data_first = progress(problem_id)["next"]
    assert data_first["label"] == "データを選ぶ"
    assert "残りの問い" in data_first["detail"]
    rows = 120
    pd.DataFrame({
        "member_id": range(rows), "plan": ["a", "b"] * (rows // 2),
        "months": [i % 30 for i in range(rows)],
        "inquiries": [i % 5 for i in range(rows)],
        "monthly_fee": [2000] * rows,
        "churned": ["yes", "no"] * (rows // 2),
    }).to_csv(tmp_path / "churn.csv", index=False)
    attached = client.post(f"{url}/data",
                           json={"path": str(tmp_path / "churn.csv")})
    assert attached.status_code == 200, attached.text
    answer = progress(problem_id)["next"]
    assert answer["label"] == "問いに答える"
    assert answer["path"] == f"/problems/{problem_id}?section={later['section']}"
    client.put(f"{url}/answers",
               json={"id": later["id"], "value": later["value"]})

    # 答えとデータがそろえば書き出す. 骨組みを組めなければ直す
    ready = progress(problem_id)
    assert ready["state"] == "none"
    assert ready["next"]["label"] == "書き出す"
    # 行き先は書き出すダイアログを開く問題の画面 (段が 1 つの問題は段の番号 0)
    assert ready["next"]["path"] == f"/problems/{problem_id}?export=0"
    with monkeypatch.context() as patch:
        patch.setattr(ml_quest, "project_error", lambda problem: "組めない")
        fix = progress(problem_id)["next"]
        assert fix["label"] == "直すところを直す"
        assert fix["path"] == f"/problems/{problem_id}"
        # 最初の直すところの問いの節へ (手元のデータの確認は 5 の節)
        patch.setattr(ml_quest, "check", lambda problem: [
            {"level": "warning", "id": "issue.pain", "message": "注意"},
            {"level": "error", "id": "data", "message": "エラー"},
            {"level": "error", "id": "issue.pain", "message": "エラー"},
        ])
        assert progress(problem_id)["next"]["path"] == (
            f"/problems/{problem_id}?section=5")

    # 書き出すと次にすることは無く, 答えを変えると書き出し直す
    target = tmp_path / "project"
    assert client.post(f"{url}/project",
                       json={"path": str(target)}).status_code == 200
    done = progress(problem_id)
    assert done["state"] == "done" and done["next"] is None
    client.put(f"{url}/answers",
               json={"id": "issue.pain", "value": "別の悩み"})
    stale = progress(problem_id)
    assert stale["state"] == "stale"
    assert stale["next"]["label"] == "書き出し直す"
    assert stale["next"]["path"] == f"/problems/{problem_id}?export=0"

    # 書き出した後でもデータが無ければデータを選ぶ (状態は進みのまま)
    client.delete(f"{url}/data")
    detached = progress(problem_id)
    assert detached["state"] == "stale"
    assert detached["next"]["label"] == "データを選ぶ"

    # 記録の場所に学習のプロジェクトが無ければ, 書き出す
    # (画面は記録の場所に書き出す)
    client.post(f"{url}/data", json={"path": str(tmp_path / "churn.csv")})
    (target / "configs" / "default" / "train.yaml").unlink()
    gone = progress(problem_id)
    assert gone["state"] == "none"
    assert gone["next"]["label"] == "書き出す"

    # 記録の場所が壊れていれば, summary と合う文で書き出す.
    # 場所が文字でない記録は, 書き出していないと同じ
    place = tmp_path / "home" / "problems" / problem_id / "problem.yaml"
    saved = yaml.safe_load(place.read_text())
    for value, label, words in [
        ("", "書き出す", "壊れています"),
        ("relative/place", "書き出す", "壊れています"),
        (5, "書き出す", "書き出した後に次の段階へ進めます"),
    ]:
        saved["project"]["path"] = value
        place.write_text(yaml.safe_dump(saved, allow_unicode=True))
        broken = progress(problem_id)
        assert broken["state"] == "none"
        assert broken["next"]["label"] == label
        assert words in broken["next"]["detail"]

    # 新しい問題は 1 の節の問いへ. 機械学習を使わないで終えた問題は無し
    fresh = client.post("/api/problems", json={"name": "新しい"}).json()
    fresh_next = progress(fresh["id"])["next"]
    assert fresh_next["label"] == "問いに答える"
    assert fresh_next["path"] == f"/problems/{fresh['id']}?section=1"
    assert "1. 課題" in fresh_next["detail"]
    plain = client.post("/api/problems", json={
        "example": NO_ML_SAMPLE}).json()
    assert progress(plain["id"])["next"] is None


@pytest.mark.parametrize(("example", "title"), [
    (CLASSIFICATION_SAMPLE, "比べる相手と制約"), (EFFECT_SAMPLE, "制約"),
])
def test_section_title_follows_kind(
    client: TestClient, example: str, title: str
) -> None:
    """
    課題の種類を変えると 7 の節の名前が変わり, 決める課題に戻すと元に戻る
    ことと, 前に答えた損得をファイルから消さないことを確かめる関数

    Parameters
    ----------
    client: TestClient
        クライアント
    example: str
        ML-Quest の見本の名前
    title: str
        損得を聞かない課題での 7 の節の名前

    Returns
    ----------
    None
    """
    view = client.post("/api/problems", json={"example": example}).json()
    url = f"/api/problems/{view['id']}"
    decision = next(item["value"] for item in view["questions"]
                    if item["id"] == "action.decision")
    assert decision

    # 決める, 作る, 知る, 決めるの順に種類を変える
    for kind, expected in (("decide", "損得と制約"), ("build", title),
                           ("learn", title), ("decide", "損得と制約")):
        changed = client.put(f"{url}/answers", json={
            "id": "issue.kind", "value": kind
        })
        assert changed.status_code == 200
        found = changed.json()
        assert [item["title"] for item in found["progress"]["sections"]
                if item["number"] == 7] == [expected]
        question = next(item for item in found["questions"]
                        if item["id"] == "action.decision")
        assert question["applies"] is (kind == "decide")
        assert question["value"] == decision


def test_progress_declined(client: TestClient) -> None:
    """
    機械学習を使わないと決めた問題の GET /progress が, 書き出しを求めず,
    答え終えたら済み (done) を返すことを確かめる関数

    Parameters
    ----------
    client: TestClient
        クライアント

    Returns
    ----------
    None
    """
    # 答え終えた問題は済み. 次にすることは無い (後ろの段階は全て不要)
    def progress(identifier: str) -> dict[str, Any]:
        response = client.get("/api/progress", params={"problem": identifier})
        assert response.status_code == 200
        return dict(response.json())

    plain = client.post("/api/problems", json={
        "example": NO_ML_SAMPLE}).json()
    assert plain["finished"] is True
    assert progress(plain["id"]) == {
        "state": "done", "summary": DECLINED_SUMMARY,
        "back": None, "next": None,
    }

    # 理由が空なら, 書き出すのでなく問いに答える
    url = f"/api/problems/{plain['id']}"
    client.put(f"{url}/answers", json={"id": "ml.reason", "value": None})
    left = progress(plain["id"])
    assert left["state"] == "none"
    assert "終えられます" in left["summary"]
    assert left["next"]["label"] == "問いに答える"
    assert left["next"]["path"] == f"/problems/{plain['id']}?section=5"

    # 答えていない問いの無い直すところは, 直すところを直す
    client.put(f"{url}/answers", json={"id": "ml.reason", "value": "規則で足りる"})
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(ml_quest, "check", lambda problem: [
            {"level": "error", "id": "issue.pain", "message": "エラー"},
        ])
        fix = progress(plain["id"])
        assert fix["state"] == "none"
        assert fix["next"]["label"] == "直すところを直す"
        assert fix["next"]["path"] == f"/problems/{plain['id']}?section=1"
    assert progress(plain["id"])["state"] == "done"


def test_progress_declined_chained(client: TestClient) -> None:
    """
    段に分けた問題で機械学習を使わないと答えると, 段 (part) を選んでも
    選ばなくても, 書き出しを求めずに済み (done) を返すことを確かめる関数

    Parameters
    ----------
    client: TestClient
        クライアント

    Returns
    ----------
    None
    """
    # 段を足してから, 機械学習を使わないと答えて理由を書く (使うと答えた
    # 問題の理由は読むときに捨てられるので, 使わないと答えてから書く)
    view = client.post("/api/problems",
                       json={"example": CLASSIFICATION_SAMPLE}).json()
    url = f"/api/problems/{view['id']}"
    added = client.post(f"{url}/parts", json={"name": "傘"})
    assert added.status_code == 200, added.text
    assert client.put(f"{url}/answers", json={
        "id": "ml.use", "value": False
    }).status_code == 200
    answered = client.put(f"{url}/answers",
                          json={"id": "ml.reason", "value": "規則で足りる"})
    assert answered.status_code == 200, answered.text
    assert len(answered.json()["parts"]) == 2
    assert answered.json()["finished"] is True
    for params in [{}, {"part": "傘"}]:
        response = client.get("/api/progress",
                              params={"problem": view["id"], **params})
        assert response.status_code == 200
        assert response.json() == {
            "state": "done",
            "summary": DECLINED_SUMMARY,
            "back": None, "next": None,
        }

    # 理由が空なら, 段を選んでも問いに答える (書き出すではない)
    client.put(f"{url}/answers", json={"id": "ml.reason", "value": None})
    left = client.get("/api/progress",
                      params={"problem": view["id"], "part": "傘"}).json()
    assert left["state"] == "none"
    assert left["summary"].endswith("直すところを直すと、問題の設定を終えられます。")
    assert left["next"]["label"] == "問いに答える"


class FakeProcess:
    """
    osascript の代わりの子プロセス (止めるまで待つこともできる)
    """

    def __init__(self, code: int = 0, out: str = "", err: str = "",
                 wait: bool = False, timeout: bool = False) -> None:
        self.returncode: Optional[int] = None
        self.result = (code, out, err)
        self.timeout = timeout
        self.killed = threading.Event()
        if not wait:
            self.killed.set()

    def communicate(
        self, *, timeout: Optional[float] = None
    ) -> tuple[str, str]:
        if self.timeout and timeout is not None:
            self.timeout = False
            raise subprocess.TimeoutExpired("osascript", timeout)
        self.killed.wait(5)
        if self.returncode is None:
            self.returncode = self.result[0]
        return self.result[1], self.result[2]

    def poll(self) -> Optional[int]:
        return self.returncode

    def kill(self) -> None:
        self.returncode = -9
        self.killed.set()


@pytest.fixture
def local_client(tmp_path: Path) -> TestClient:
    """
    手元の画面 (127.0.0.1) から呼ぶユーザーを作る関数

    Parameters
    ----------
    tmp_path: Path
        一時ディレクトリ

    Returns
    ----------
    client: TestClient
        トークン付きの, 127.0.0.1 からのユーザー
    """
    # 接続の相手を 127.0.0.1 にする
    app = create_app(data_dir=tmp_path / "home", token=TOKEN,
                     allowed_hosts=["testserver"])
    client = TestClient(app, headers={"x-pathfinder-token": TOKEN},
                        client=("127.0.0.1", 50000))

    return client


def test_finder(
    client: TestClient, local_client: TestClient,
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """
    Finder のダイアログのエンドポイントが, 使えるか, 手元の画面だけか, 選んだ場所, 選ばず
    に閉じた, 失敗, 時間切れ, 開いている途中, 別の Origin を扱うことを
    確かめる関数 (osascript は差し替える)

    Parameters
    ----------
    client: TestClient
        手元でないユーザー
    local_client: TestClient
        手元の画面のユーザー
    monkeypatch: pytest.MonkeyPatch
        使えるかと osascript の差し替え
    caplog: pytest.LogCaptureFixture
        開けなかった理由の記録

    Returns
    ----------
    None
    """
    # 使えない環境では available が偽で, 開くと 501
    monkeypatch.setattr(finder, "available", lambda: False)
    assert local_client.get("/api/finder").json() == {"available": False}
    assert local_client.post("/api/finder",
                             json={"kind": "file"}).status_code == 501

    # 使える環境でも, 手元の画面からでなければ使えない
    monkeypatch.setattr(finder, "available", lambda: True)
    assert client.get("/api/finder").json() == {"available": False}
    assert client.post("/api/finder",
                       json={"kind": "file"}).status_code == 501
    assert local_client.get("/api/finder").json() == {"available": True}

    # 種類ごとの命令で開き, 改行とフォルダの末尾の / だけを外す
    calls: list[list[str]] = []
    made: list[FakeProcess] = []
    plan: dict[str, Any] = {"out": "/Users/someone/data/\n"}

    def fake(lines: list[str]) -> FakeProcess:
        calls.append(lines)
        process = FakeProcess(
            plan.get("code", 0), plan.get("out", ""), plan.get("err", ""),
            wait=plan.get("wait", False), timeout=plan.get("timeout", False))
        made.append(process)
        return process

    monkeypatch.setattr(finder, "start_script", fake)
    folder = local_client.post("/api/finder", json={"kind": "folder"})
    assert folder.json() == {"path": "/Users/someone/data"}
    assert calls[-1][0] == "activate" and "choose folder" in calls[-1][1]
    plan["out"] = "/Users/someone/a.csv \n"
    assert local_client.post("/api/finder", json={"kind": "file"}).json() == {
        "path": "/Users/someone/a.csv "}
    assert "choose file" in calls[-1][1]

    # 選ばずに閉じたら null, 他の失敗は 400 (osascript の文はログだけ),
    # 時間切れは子プロセスを止めて 504
    plan.update(code=1, out="", err="execution error: User canceled. (-128)")
    assert local_client.post("/api/finder", json={"kind": "file"}).json() == {
        "path": None}
    plan["err"] = "execution error: 内部の文 (-1700)"
    failed = local_client.post("/api/finder", json={"kind": "file"})
    assert failed.status_code == 400
    assert failed.json()["detail"] == finder.FAILED
    assert "内部の文" in caplog.text
    plan["timeout"] = True
    assert local_client.post("/api/finder",
                             json={"kind": "file"}).status_code == 504
    assert made[-1].returncode == -9 and not finder.CURRENT

    # 開いているダイアログは DELETE で止め, 待っている POST は null を返す.
    # 開いている途中の 2 つ目は 409
    plan.update(timeout=False, code=0, out="/x\n", wait=True)
    with ThreadPoolExecutor(1) as pool:
        waiting = pool.submit(local_client.post, "/api/finder",
                              json={"kind": "file"})
        for _ in range(500):
            if finder.CURRENT:
                break
            threading.Event().wait(0.01)
        assert finder.CURRENT
        assert local_client.post("/api/finder",
                                 json={"kind": "file"}).status_code == 409
        assert local_client.delete("/api/finder").json() == {"stopped": True}
        assert waiting.result(5).json() == {"path": None}
    assert local_client.delete("/api/finder").json() == {"stopped": False}

    # 知らない種類は 422. 別の Origin からは開けない
    assert local_client.post("/api/finder",
                             json={"kind": "app"}).status_code == 422
    count = len(calls)
    refused = local_client.post("/api/finder", json={"kind": "file"},
                                headers={"origin": "http://evil.example"})
    assert refused.status_code == 403 and len(calls) == count


def test_finder_local_hosts(
    tmp_path: Path, client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """
    手元の確認がループバックのアドレス (IPv4-mapped も) だけを手元とし,
    手元でない相手には DELETE も断ることを確かめる関数

    Parameters
    ----------
    tmp_path: Path
        一時ディレクトリ
    client: TestClient
        手元でないユーザー
    monkeypatch: pytest.MonkeyPatch
        使えるかの差し替え

    Returns
    ----------
    None
    """
    # アドレスの形ごと
    for host in ("127.0.0.1", "127.0.0.2", "::1", "::ffff:127.0.0.1"):
        assert finder.is_local(host), host
    for host in ("10.0.0.1", "::ffff:10.0.0.1", "fe80::1", "testclient",
                 "", None):
        assert not finder.is_local(host), host

    # IPv4-mapped の手元からは使え, 手元でなければ DELETE も 501
    monkeypatch.setattr(finder, "available", lambda: True)
    app = create_app(data_dir=tmp_path / "home", token=TOKEN,
                     allowed_hosts=["testserver"])
    mapped = TestClient(app, headers={"x-pathfinder-token": TOKEN},
                        client=("::ffff:127.0.0.1", 50000))
    assert mapped.get("/api/finder").json() == {"available": True}
    assert mapped.delete("/api/finder").json() == {"stopped": False}
    assert client.delete("/api/finder").status_code == 501


def test_finder_stop_while_starting(monkeypatch: pytest.MonkeyPatch) -> None:
    """
    子プロセスを始めてから記録するまでの間に来た止める通知でも, 開いた
    直後に止めて None を返すことを確かめる関数

    Parameters
    ----------
    monkeypatch: pytest.MonkeyPatch
        osascript の差し替え

    Returns
    ----------
    None
    """
    # 始めている途中 (鍵の中) に別のスレッドが止めに来る
    stops: list[bool] = []
    made: list[FakeProcess] = []
    stopper: list[threading.Thread] = []

    def fake(lines: list[str]) -> FakeProcess:
        process = FakeProcess(0, "/x\n", "", wait=True)
        made.append(process)
        thread = threading.Thread(target=lambda: stops.append(finder.stop()))
        thread.start()
        stopper.append(thread)
        # 止める側が鍵を待つ所まで進む時間
        threading.Event().wait(0.05)
        return process

    monkeypatch.setattr(finder, "start_script", fake)
    assert finder.choose("file") is None
    stopper[0].join(5)
    assert stops == [True] and made[0].returncode == -9
    assert not finder.CURRENT and not finder.STOPPED


def test_finder_stopped_on_shutdown(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """
    単独の起動のサーバーが終わるときに, 開いたままのダイアログを止めることを
    確かめる関数

    Parameters
    ----------
    tmp_path: Path
        一時ディレクトリ
    monkeypatch: pytest.MonkeyPatch
        止める関数の差し替え

    Returns
    ----------
    None
    """
    # lifespan の終わりで 1 回呼ぶ
    stops: list[bool] = []
    monkeypatch.setattr(finder, "stop", lambda: stops.append(True) or True)
    app = create_app(data_dir=tmp_path, token=TOKEN,
                     allowed_hosts=["testserver"])
    with TestClient(app):
        assert stops == []
    assert stops == [True]


def test_progress_retired_method(client: TestClient, tmp_path: Path) -> None:
    """
    選べなくなった作り方の答えが残った古い問題は, 開けて確認に選び直す文が
    出て, 書き出したファイルがあっても問題の設定の段階を済みにせず, 選び
    直すと書き出し直す状態になることを確かめる関数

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
    # 規則と学習済みのモデルの両方で, 書き出した後に古い答えにする. 学習済みの
    # モデルは, 前に書き出した推論パッケージの骨組み (bundle.yaml) の形
    names = {"rule": "規則", "pretrained": "学習済みのモデルをそのまま"}
    for index, (method, name) in enumerate(names.items()):
        problem_id = client.post(
            "/api/problems", json={"example": FORECAST_SAMPLE}
        ).json()["id"]
        url = f"/api/problems/{problem_id}"
        target = tmp_path / f"retired{index}"
        assert client.post(f"{url}/project",
                           json={"path": str(target)}).status_code == 200
        if method == "pretrained":
            config = target / "configs" / "default"
            (config / "train.yaml").rename(config / "bundle.yaml")
        retire_method(tmp_path, problem_id, 0, method)

        # 画面は開け, 確認に作り方を選び直す文が出て, 受け渡しと書き出しは
        # 止まる
        response = client.get(url)
        assert response.status_code == 200
        view = response.json()
        found = [item for item in view["findings"]
                 if item["id"] == f"{ml_quest.PART}.method"
                 and item["level"] == "error"]
        assert len(found) == 1
        assert f"作り方の「{name}」は選べなくなりました" in found[0]["message"]
        assert view["handoff"] is None and view["exportable"] is False

        # 書き出したファイルがあっても済みにせず, 作り方の問いの節を指す
        progress = client.get("/api/progress",
                              params={"problem": problem_id}).json()
        assert progress["state"] == "none"
        assert progress["summary"] == (
            "作り方の「規則」は選べなくなりました。規則で足りるなら「機械学習"
            "を使いますか」を「いいえ」にし、学習するなら作り方を選び直して"
            "ください。" if method == "rule" else
            f"作り方の「{name}」は選べなくなりました。作り方を選び直すと、"
            "後ろの段階へ進めます。"
        )
        section = next(q["section"] for q in view["questions"]
                       if q["id"] == f"{ml_quest.PART}.method")
        assert progress["next"] == {
            "label": "作り方を選び直す", "detail": found[0]["message"],
            "path": f"/problems/{problem_id}?section={section}"}

        # 書き出したときと違う作り方を選び直すと, 書き出した後に答えが
        # 変わった状態になる
        changed = client.put(f"{url}/answers", json={
            "id": f"{ml_quest.PART}.method", "value": "finetune"})
        assert changed.status_code == 200
        progress = client.get("/api/progress",
                              params={"problem": problem_id}).json()
        assert progress["state"] == "stale"


def test_progress_unknown_method(client: TestClient, tmp_path: Path) -> None:
    """
    作り方の答えが知らない値なら, 選べなくなった作り方の文と次にすることを
    出さないことを確かめる関数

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
    # 手で書いた知らない値 (選べなくなった作り方の組に無い)
    problem_id = client.post(
        "/api/problems", json={"example": FORECAST_SAMPLE}
    ).json()["id"]
    retire_method(tmp_path, problem_id, 0, "foo")
    assert client.get(f"/api/problems/{problem_id}").status_code == 200
    progress = client.get("/api/progress",
                          params={"problem": problem_id}).json()
    assert "選べなくなりました" not in progress["summary"]
    assert (progress["next"] or {}).get("label") != "作り方を選び直す"


def test_progress_retired_method_chained(
    client: TestClient, tmp_path: Path
) -> None:
    """
    段に分けた問題で, 1 つの段に選べなくなった作り方の答えが残っていれば,
    その段の状態を済みにしないことを確かめる関数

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
    # 2 段目に 1 段目と同じ答えを入れ, 2 段目の作り方だけを古い答えにする
    problem_id = client.post(
        "/api/problems", json={"example": FORECAST_SAMPLE}
    ).json()["id"]
    url = f"/api/problems/{problem_id}"
    client.post(f"{url}/parts", json={"name": "傘"})
    for key, value in EXAMPLES[FORECAST_SAMPLE]:
        if key.startswith("ml.parts.0."):
            moved = "ml.parts.1." + key[len("ml.parts.0."):]
            client.put(f"{url}/answers", json={"id": moved, "value": value})
    retire_method(tmp_path, problem_id, 1, "pretrained")
    assert client.get(url).status_code == 200
    progress = client.get("/api/progress",
                          params={"problem": problem_id,
                                  "part": "傘"}).json()
    assert progress["state"] == "none"
    assert "選べなくなりました" in progress["summary"]
    assert progress["next"]["label"] == "作り方を選び直す"
    assert progress["next"]["path"].endswith("&handoff=1")
    assert progress["next"]["part"] == "傘"


def test_progress_unusable_copy(client: TestClient, tmp_path: Path) -> None:
    """
    GET /progress が使えないコピーと壊れた記録で止まらず, 古いと出さずに
    返し, 調べられない学習のプロジェクトでは 422 を返すことを確かめる関数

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
    # 書き出した問題
    example = next(iter(ml_quest.EXAMPLES))
    problem_id = client.post("/api/problems",
                             json={"example": example}).json()["id"]
    target = tmp_path / "project"
    assert client.post(f"/api/problems/{problem_id}/project",
                       json={"path": str(target)}).status_code == 200
    copy_path = target / "problem.yaml"
    saved = copy_path.read_text()

    def progress() -> dict[str, Any]:
        response = client.get("/api/progress", params={"problem": problem_id})
        assert response.status_code == 200
        return dict(response.json())

    def unknown() -> None:
        result = progress()
        assert result["state"] == "done" and "分かりません" in result["summary"]

    # FIFO は開かずに新しさ不明
    copy_path.unlink()
    os.mkfifo(copy_path)
    unknown()
    copy_path.unlink()

    # 特殊ファイルへのリンクも開かない
    copy_path.symlink_to("/dev/zero")
    unknown()
    copy_path.unlink()

    # コピーの元の循環リンクで落ちない (Python のバージョンにより, 元を調べられずに
    # 新しさ不明か, 別の問題として none)
    loop = tmp_path / "loop"
    loop.symlink_to(loop)
    copy = yaml.safe_load(saved)
    copy["origin"] = str(loop / "problem.yaml")
    copy_path.write_text(yaml.safe_dump(copy, allow_unicode=True))
    assert progress()["state"] in ("done", "none")

    # 元が文字でない
    copy["origin"] = 5
    copy_path.write_text(yaml.safe_dump(copy, allow_unicode=True))
    unknown()
    copy_path.write_text(saved)
    assert progress()["state"] == "done"

    # 権限が無くて学習のプロジェクトを調べられないときは, 済みと見せずに
    # 読めないものとして 422 (root は除く)
    if os.geteuid() != 0:
        target.chmod(0)
        try:
            denied = client.get("/api/progress",
                                params={"problem": problem_id})
            assert denied.status_code == 422
            assert "調べられません" in denied.json()["detail"]
        finally:
            target.chmod(0o755)

    # 記録の場所が空か相対なら記録が壊れている
    place = tmp_path / "home" / "problems" / problem_id / "problem.yaml"
    for broken in ("", "relative/project"):
        problem = ml_quest.load_problem(place)
        problem["project"]["path"] = broken
        ml_quest.save_problem(problem, place)
        result = progress()
        assert result["state"] == "none" and "壊れて" in result["summary"]


def test_every_example_kind_is_offered(client: TestClient) -> None:
    """
    学習済みの重みを元に学ぶ分類で, 音声を含む全ての入力の種類のテンプレートが候補に出る
    ことと, テンプレートを引く種類が ML-Quest のテンプレートの表の種類を全て含み, 画面に出す
    名前もあることを確かめる関数

    Parameters
    ----------
    client: TestClient
        ユーザー

    Returns
    ----------
    None
    """
    view = client.post("/api/problems",
                       json={"example": CLASSIFICATION_SAMPLE}).json()
    view = client.put(
        f"/api/problems/{view['id']}/answers",
        json={"id": "ml.parts.0.method", "value": "partial"}
    ).json()
    # (画面は, 返した順に並べる)
    assert list(view["column_examples"].items()) == [
        ("image", "pretrained_image_classifier"), ("text", "bert_classifier"),
        ("audio", "pretrained_audio_classifier")
    ]

    # ML-Quest に種類が増えたら, 候補に足し忘れない
    kinds = {kind for kind, _ in (*COLUMN_MODEL_EXAMPLES,
                                  *BASED_COLUMN_MODEL_EXAMPLES)}
    names = client.get("/api/names").json()["kinds"]
    assert kinds == set(api.EXAMPLE_KINDS) <= set(names)


def test_example_handoff_and_project(
    client: TestClient, tmp_path: Path
) -> None:
    """
    見本から作った問題の設定が受け渡せ, 骨組みを書き出せることを確かめる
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
    # 受け渡しの分割の名前 (分けないも) は info から
    info = client.get("/api/info").json()
    examples = list(ml_quest.EXAMPLES)
    assert [item["value"] for item in info["splits"]] == [
        item["value"] for item in ml_quest.SPLITS
    ]
    # グループを使う分割の目印も ML-Quest のまま
    assert {item["value"] for item in info["splits"]
            if item["grouped"]} == {"group", "group_time",
                                    "stratified_group"}
    assert [item["grouped"] for item in info["splits"]] == [
        item["grouped"] for item in ml_quest.SPLITS
    ]
    assert "none" in [item["value"] for item in info["splits"]]
    view = client.post("/api/problems",
                       json={"example": examples[0]}).json()
    assert view["ready"] is True
    assert view["handoff"]["training"]["monitor"] == "valid/mae"
    # 列の予測には問題の設定だけで決まるテンプレートが無い. 時系列の予測は表の
    # 入力なら mlp
    assert view["handoff"]["model"]["example"] is None
    assert view["column_examples"] == {"table": "mlp"}
    # 分類は, 入力の種類ごとの候補を出す (決めるのはモデルの作成・選定の
    # 段階で, ML-Quest の column_model_example と同じ名前)
    classify = client.post("/api/problems",
                           json={"example": examples[1]}).json()
    assert classify["handoff"]["model"]["example"] is None
    assert classify["column_examples"] == {
        kind: ml_quest.column_model_example(
            ml_quest.load_problem(
                tmp_path / "home" / "problems" / classify["id"]
                / "problem.yaml"
            ), kind
        ) for kind in ("table", "image", "text", "pointcloud")
    } == {"table": "mlp", "image": "cnn_classifier",
          "text": "lstm_classifier",
          "pointcloud": "point_cloud_classifier"}
    assert view["progress"]["answered"] == view["progress"]["required"]
    assert view["summary"]

    # 骨組みの書き出しと, 上書きしない既にあるファイル
    url = f"/api/problems/{view['id']}/project"
    target = tmp_path / "project"
    result = client.post(url, json={"path": str(target)}).json()
    assert "train.py" in result["files"]
    assert (target / "configs" / "default" / "train.yaml").is_file()

    # 書き出した場所の記録は問題の設定に残り, 受け渡しと画面の値に出る
    place = target.resolve()
    record = {"path": str(place),
              "dataset": str(place / "outputs" / "dataset"),
              "model_spec": str(place / "models" / "model.yaml")}
    assert result["project"] == record
    saved = client.get(f"/api/problems/{view['id']}").json()
    assert saved["project"] == record
    assert saved["handoff"]["project"] == {"path": str(place)}
    assert saved["handoff"]["data"]["project_dataset"] == record["dataset"]
    assert view["project"] is None
    again = client.post(url, json={"path": str(target)})
    assert again.status_code == 400 and "既に" in again.json()["detail"]
    # 画面に無い引数の名前 (overwrite) は文に出さない
    assert "overwrite" not in again.json()["detail"]
    assert again.json()["detail"].endswith("が既にあります。")
    assert client.post(url, json={"path": str(target),
                                  "overwrite": True}).status_code == 200

    # コピーは保存場所の元の問題の設定を指す. コピーを取り込むと元の場所を外す
    copy = yaml.safe_load((target / "problem.yaml").read_text())
    assert copy["origin"].endswith(f"{view['id']}/problem.yaml")
    assert Path(copy["origin"]).is_file()
    imported = client.post("/api/problems/import",
                           json={"path": str(target / "problem.yaml")})
    assert imported.status_code in (200, 201), imported.text
    stored = [
        yaml.safe_load(path.read_text())
        for path in tmp_path.rglob(f"{imported.json()['id']}/problem.yaml")
    ]
    assert len(stored) == 1 and "origin" not in stored[0]
    again_target = tmp_path / "again"
    client.post(f"/api/problems/{imported.json()['id']}/project",
                json={"path": str(again_target)})
    copy = yaml.safe_load((again_target / "problem.yaml").read_text())
    assert copy["origin"].endswith(
        f"{imported.json()['id']}/problem.yaml"
    )

    # 機械学習を使わない見本は出口 (受け渡せない)
    exit_view = client.post("/api/problems",
                            json={"example": examples[-1]}).json()
    assert exit_view["finished"] is True and exit_view["handoff"] is None
    refused = client.post(f"/api/problems/{exit_view['id']}/project",
                          json={"path": str(tmp_path / "x")})
    assert refused.status_code == 400
    assert client.post("/api/problems",
                       json={"example": "無い"}).status_code == 400


def test_project_with_open_errors(
    client: TestClient, tmp_path: Path
) -> None:
    """
    直すところが残っても骨組みを組めれば書き出せ, 確認の指定が無ければ
    409 で一覧を返すことを確かめる関数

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
    # 見本の課題の答えを消すと受け渡せないが, 骨組みは組める
    examples = list(ml_quest.EXAMPLES)
    view = client.post("/api/problems",
                       json={"example": examples[0]}).json()
    assert view["open_errors"] == []
    url = f"/api/problems/{view['id']}"
    view = client.put(f"{url}/answers",
                      json={"id": "issue.owner", "value": None}).json()
    assert view["ready"] is False and view["handoff"] is None
    assert view["exportable"] is True and view["export_error"] is None
    # 骨組みの型は, 直すところが残っても ML-Quest の skeleton_type の名前
    assert view["skeleton_type"] == ml_quest.skeleton_type(
        ml_quest.example_problem(examples[0])
    )
    assert view["skeleton_type"] in ml_quest.SKELETON_TYPES
    assert [item["id"] for item in view["open_errors"]] == ["issue.owner"]
    assert view["open_errors"][0]["level"] == "error"
    listed = client.get("/api/problems").json()
    assert all("open_errors" not in item for item in listed)

    # 指定が無ければ 409 で一覧 (ライブラリを使うコード向けの文は出さない)
    target = tmp_path / "project"
    refused = client.post(f"{url}/project", json={"path": str(target)})
    assert refused.status_code == 409
    detail = refused.json()["detail"]
    assert detail["open_errors"] == view["open_errors"]
    # 答えていないだけの問いは「直すところ」と呼ばない
    assert detail["message"].startswith("まだ答えていない問いが 1 問")
    assert "直すところ" not in detail["message"]
    assert "accept_errors" not in detail["message"]
    problem = ml_quest.answer(ml_quest.example_problem(examples[0]),
                              "issue.owner", None)
    mixed = [{"id": "issue.owner", "level": "error", "message": "a"},
             {"id": "data", "level": "error", "message": "b"}]
    assert api.open_errors_message(problem, mixed) == (
        "直すところが 1 件、まだ答えていない問いが 1 問あります。直すか答えて"
        "から書き出すか、残ったまま書き出すかを選んでください。"
    )
    assert api.open_errors_message(problem, mixed[1:]).startswith(
        "直すところが 1 件残っています。"
    )
    assert not target.exists()

    # 確かめて指定すると書き出し, README に一覧が残る
    written = client.post(f"{url}/project",
                          json={"path": str(target), "accept_errors": True})
    assert written.status_code == 200, written.json()
    readme = (target / "README.md").read_text(encoding="utf-8")
    assert "issue.owner" in readme

    # 組めない問題の設定は指定しても 400 (組めない理由の文)
    view = client.put(f"{url}/answers",
                      json={"id": "ml.use", "value": None}).json()
    assert view["exportable"] is False and view["open_errors"] == []
    refused = client.post(f"{url}/project",
                          json={"path": str(tmp_path / "never"),
                                "accept_errors": True})
    assert refused.status_code == 400
    assert refused.json()["detail"] == view["export_error"]


class CountedInspect:
    def __init__(self, inspect: Callable[[dict[str, Any]], Any]):
        # 元の分析と, 呼んだ数を保存
        self.inspect = inspect
        self.calls = 0

    def __call__(self, problem: dict[str, Any]) -> Any:
        """
        呼んだ数を数えて元の分析を呼ぶ関数

        Parameters
        ----------
        problem: dict[str, Any]
            問題の設定

        Returns
        ----------
        found: Any
            元の分析の結果
        """
        # 数えてから元の分析
        self.calls += 1
        found = self.inspect(problem)

        return found


def test_project_with_data_errors(
    client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """
    入れたデータの確認の error が直すところの一覧に入り, キャッシュした分析を
    書き出しまで使い回し, 確かめて書き出しても既にあるファイルと相対
    パスは 400 にすることを確かめる関数

    Parameters
    ----------
    client: TestClient
        ユーザー
    tmp_path: Path
        一時ディレクトリ
    monkeypatch: pytest.MonkeyPatch
        分析の呼び出しの数え (キャッシュした結果を使い回すかの確認)

    Returns
    ----------
    None
    """
    # 連絡する会員を選ぶ課題に, 目的の列が 3 種類のデータ (2 クラスでない)
    rows = 120
    pd.DataFrame({
        "member_id": range(rows), "plan": ["a", "b"] * (rows // 2),
        "months": [i % 30 for i in range(rows)],
        "inquiries": [i % 5 for i in range(rows)],
        "monthly_fee": [2000] * rows,
        "churned": ["yes", "no", "maybe"] * (rows // 3),
    }).to_csv(tmp_path / "churn.csv", index=False)
    view = client.post("/api/problems",
                       json={"example": CLASSIFICATION_SAMPLE}).json()
    url = f"/api/problems/{view['id']}"
    view = client.post(f"{url}/data",
                       json={"path": str(tmp_path / "churn.csv")}).json()
    assert view["exportable"] is True and view["ready"] is True
    found = client.get(f"{url}/insight").json()
    data_errors = [item for item in found["findings"]
                   if item["level"] == "error"]
    assert data_errors
    assert all(item in view["open_errors"] for item in data_errors)

    # キャッシュした分析を, 詳しい画面, 候補, 書き出し (記録の後も) で使い回す
    counted = CountedInspect(ml_quest.inspect_data)
    monkeypatch.setattr(ml_quest, "inspect_data", counted)
    monkeypatch.setattr(ml_quest.skeleton, "inspect_data", counted)
    assert client.get(url).json()["open_errors"] == view["open_errors"]
    assert client.get(f"{url}/insight").json() == found
    target = tmp_path / "project"
    written = client.post(f"{url}/project",
                          json={"path": str(target), "accept_errors": True})
    assert written.status_code == 200, written.json()
    assert client.get(url).json()["open_errors"] == view["open_errors"]
    assert counted.calls == 0

    # 確かめても, 上書きしない既にあるファイルと相対パスは 400
    again = client.post(f"{url}/project",
                        json={"path": str(target), "accept_errors": True})
    assert again.status_code == 400
    relative = client.post(f"{url}/project",
                           json={"path": "project", "accept_errors": True})
    assert relative.status_code == 400


def test_view_unreadable_data(
    client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """
    データの場所が文字列でないか, 調べる権限が無い問題の設定でも, 詳しい
    画面を開け, エラーが確認に出ることを確かめる関数

    Parameters
    ----------
    client: TestClient
        ユーザー
    tmp_path: Path
        一時ディレクトリ
    monkeypatch: pytest.MonkeyPatch
        調べる権限が無いときの置き換え

    Returns
    ----------
    None
    """
    # 場所が数の問題の設定を取り込む
    problem = ml_quest.example_problem(FORECAST_SAMPLE)
    problem["data"] = {"source": 123, "loader": "csv"}
    path = tmp_path / "broken.yaml"
    path.write_text(yaml.safe_dump(problem, allow_unicode=True),
                    encoding="utf-8")
    imported = client.post("/api/problems/import", json={"path": str(path)})
    assert imported.status_code in (200, 201), imported.text
    url = f"/api/problems/{imported.json()['id']}"
    view = client.get(url)
    assert view.status_code == 200, view.text
    # ML-Quest の確認が形のエラーにし (骨組みを組めない), データの分析も
    # 同じエラーを返す. 書き出しは組めないエラーで断る
    # 期待の確認は ML-Quest の check から (文は ML-Quest が決める)
    expected = [item for item in ml_quest.check(problem)
                if item["id"] == "data.source"]
    assert [item["level"] for item in expected] == ["error"]
    finding = expected[0]
    message = finding["message"]
    shown = view.json()
    assert finding in shown["findings"]
    assert shown["exportable"] is False and message in shown["export_error"]
    found = client.get(f"{url}/insight")
    assert found.status_code == 200
    assert found.json()["findings"] == [finding]
    written = client.post(f"{url}/project",
                          json={"path": str(tmp_path / "never"),
                                "accept_errors": True})
    assert written.status_code == 400
    assert message in written.json()["detail"]
    assert not (tmp_path / "never").exists()

    # 入れたデータのディレクトリの中を調べる権限が無い (分析の目印を作る所
    # が例外になる. 中のディレクトリの権限は OS ごとに違うので置き換えで)
    folder = tmp_path / "images"
    folder.mkdir()
    problem = ml_quest.example_problem(FORECAST_SAMPLE)
    problem["data"] = {"source": str(folder), "loader": "csv"}
    path.write_text(yaml.safe_dump(problem, allow_unicode=True),
                    encoding="utf-8")
    imported = client.post("/api/problems/import", json={"path": str(path)})
    url = f"/api/problems/{imported.json()['id']}"
    monkeypatch.setattr(ml_quest.data, "data_stat", denied)
    view = client.get(url)
    assert view.status_code == 200, view.text
    finding = {"level": "error", "id": "data.source",
               "message": "データを読めません (images を読み書きする権限が"
                          "ありません)。"}
    assert finding in view.json()["open_errors"]
    assert client.get(f"{url}/insight").json()["findings"] == [finding]


def denied(*args: Any, **kwargs: Any) -> Any:
    """
    調べる権限が無いときの例外を投げる関数

    Parameters
    ----------
    *args: Any
        使わない
    **kwargs: Any
        使わない

    Returns
    ----------
    None
    """
    # 権限のエラー (場所はデータのディレクトリ)
    raise PermissionError(13, "Permission denied", str(args[0]))


def test_insight_key_directory(tmp_path: Path) -> None:
    """
    キャッシュした分析の鍵が, ディレクトリのデータの中のファイルの変化で変わり,
    プロジェクトの記録では変わらないことを確かめる関数

    Parameters
    ----------
    tmp_path: Path
        一時ディレクトリ

    Returns
    ----------
    None
    """
    # 中のファイルを足すと変わり, 記録と元の場所では変わらない
    folder = tmp_path / "images" / "circle"
    folder.mkdir(parents=True)
    (folder / "a.png").write_bytes(b"a")
    problem = ml_quest.example_problem(FORECAST_SAMPLE)
    problem["data"] = {"source": str(tmp_path / "images"),
                       "loader": "image_folder"}
    before = api.insight_key("p", problem)
    recorded = dict(problem, project={"path": str(tmp_path / "x")})
    assert api.insight_key("p", recorded) == before
    assert api.insight_key("q", problem) != before
    (folder / "b.png").write_bytes(b"bb")
    assert api.insight_key("p", problem) != before


def test_columns_import_and_download(
    client: TestClient, tmp_path: Path
) -> None:
    """
    データの列の読み込み, 問題の設定の取り込みと持ち出しを確かめる関数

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
    # Shift_JIS の csv から列の名前
    pd.DataFrame({"日付": ["2026-01-01"], "売上": [1]}).to_csv(
        tmp_path / "d.csv", index=False, encoding="cp932"
    )
    view = client.post("/api/problems", json={"name": "列"}).json()
    url = f"/api/problems/{view['id']}/columns"
    view = client.post(url, json={"path": str(tmp_path / "d.csv")}).json()
    columns = next(q for q in view["questions"]
                   if q["id"] == "information.columns")
    assert columns["value"] == ["日付", "売上"]
    missing = client.post(url, json={"path": str(tmp_path / "no.csv")})
    assert missing.status_code == 400

    # 持ち出したファイルを取り込むと同じ答え
    text = client.get(f"/api/problems/{view['id']}/download").text
    (tmp_path / "problem.yaml").write_text(text, encoding="utf-8")
    imported = client.post("/api/problems/import",
                           json={"path": str(tmp_path)}).json()
    assert imported["id"] != view["id"]
    assert yaml.safe_load(text)["information"]["columns"] == ["日付", "売上"]
    bad = tmp_path / "bad.yaml"
    bad.write_text("a: 1\n", encoding="utf-8")
    assert client.post("/api/problems/import",
                       json={"path": str(bad)}).status_code == 400


def test_import_drops_theme(client: TestClient, tmp_path: Path) -> None:
    """
    テーマの写しのある問題は, 答えを直しても写しが残り, 取り込むと写しが外れる
    ことを確かめる関数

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
    # 保存場所の問題に, ML-Studio がテーマの写しを書いた状態
    view = client.post("/api/problems", json={"name": "写し"}).json()
    file = tmp_path / "home" / "problems" / view["id"] / "problem.yaml"
    problem = ml_quest.with_theme(
        yaml.safe_load(file.read_text(encoding="utf-8")), "0123456789ab",
        {"text": "使ってよいか", "kind": "usable"},
        {"method": "fixed",
         "metric": {"name": "accuracy", "better": "higher"}, "guards": []}
    )
    file.write_text(yaml.safe_dump(problem, allow_unicode=True),
                    encoding="utf-8")

    # 答えを直しても写しは残る
    answered = client.put(f"/api/problems/{view['id']}/answers",
                          json={"id": "issue.pain", "value": "濡れる"})
    assert answered.status_code == 200, answered.text
    saved = yaml.safe_load(file.read_text(encoding="utf-8"))
    assert saved["theme"] == problem["theme"]

    # 取り込んだ問題には付いていないテーマの写しが無く, 元のファイルは変わらない
    imported = client.post("/api/problems/import", json={"path": str(file)})
    assert imported.status_code == 201, imported.text
    text = client.get(
        f"/api/problems/{imported.json()['id']}/download").text
    assert "theme" not in yaml.safe_load(text)
    assert yaml.safe_load(file.read_text(encoding="utf-8")) == saved


# テーマの写しに入れる問いと評価
THEME = {
    "id": "0123456789ab",
    "question": {"text": "使ってよいか", "kind": "usable"},
    "evaluation": {"method": "fixed",
                   "metric": {"name": "accuracy", "better": "higher"},
                   "guards": []},
}


def test_write_theme(client: TestClient, tmp_path: Path) -> None:
    """
    テーマの写しを書いて外せることと, 写しで答えのバージョンが変わらず, 同じ
    写しではファイルを書き直さないことを確かめる関数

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
    # 書いた写しは ML-Quest で読める
    view = client.post("/api/problems", json={"name": "写し"}).json()
    url = f"/api/problems/{view['id']}/theme"
    file = tmp_path / "home" / "problems" / view["id"] / "problem.yaml"
    before = yaml.safe_load(file.read_text(encoding="utf-8"))
    written = client.put(url, json={"theme": THEME})
    assert written.status_code == 200, written.text
    problem = yaml.safe_load(file.read_text(encoding="utf-8"))
    assert problem["theme"] == written.json()["theme"]
    found = ml_quest.theme_of(problem)
    assert found is not None and found["id"] == THEME["id"]
    assert ml_quest.answer_version(problem) == ml_quest.answer_version(before)

    # 同じ写しを書いても, ファイルは変わらない (更新の時刻は秒までなので,
    # 前の時刻にしてから比べる)
    problem["updated_at"] = "2020-01-01T00:00:00+09:00"
    text = yaml.safe_dump(problem, allow_unicode=True, sort_keys=False)
    file.write_text(text, encoding="utf-8")
    assert client.put(url, json={"theme": THEME}).status_code == 200
    assert file.read_text(encoding="utf-8") == text

    # 形の違う写しと欠けた本文は断り, 前の写しが残る
    broken = {**THEME, "question": {"text": "", "kind": "usable"}}
    assert client.put(url, json={"theme": broken}).status_code == 400
    assert client.put(url, json={}).status_code == 422
    assert file.read_text(encoding="utf-8") == text

    # 外すと写しだけが無くなる
    assert client.put(url, json={"theme": None}).json() == {"theme": None}
    after = yaml.safe_load(file.read_text(encoding="utf-8"))
    assert "theme" not in after
    assert client.put("/api/problems/ffffffffffff/theme",
                      json={"theme": None}).status_code == 404


# 元にする公開のモデルと層 (書き方は ML-Quest の with_base)
BASE = {"kind": "image", "name": "someone/seen", "revision": "abc123",
        "layer": 3}


def test_write_base(client: TestClient, tmp_path: Path) -> None:
    """
    元にする公開のモデルと層を書いて外せることと, 書いても型のカードの作り方の
    ほかは画面の値が変わらず, 同じ記録ではファイルを書き直さず, 答えを直しても
    残ることを確かめる関数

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
    # 書いた記録は ML-Quest で読める. 何を当てるかが決まるまでは, 使うテンプレートも
    # 決まらない
    view = client.post("/api/problems", json={"name": "層"}).json()
    assert view["base"] is None
    page = f"/api/problems/{view['id']}"
    file = tmp_path / "home" / "problems" / view["id"] / "problem.yaml"
    written = client.put(f"{page}/base", json={"base": BASE})
    assert written.status_code == 200, written.text
    assert written.json() == {"base": BASE}
    problem = yaml.safe_load(file.read_text(encoding="utf-8"))
    found = ml_quest.base_of(problem)
    assert found is not None and found["layer"] == 3
    after = client.get(page).json()
    assert after["base"] == {
        "text": "someone/seen の 3 番目の層の後 (層 3)", "revision": "abc123",
        "kind_name": "画像", "example": None, "drafted": False,
    }
    changed = {key for key in view if view[key] != after[key]}
    assert changed <= {"base", "version", "updated_at", "part_types"}
    # 型のカードには, 押すと入る答え (記録を使う作り方) を出す
    methods = {item["value"]: item["answers"]["method"]
               for item in after["part_types"][0]["types"]}
    assert methods["classification"] == "head"
    assert methods["forecasting"] == "scratch"

    # 答えを直しても残る
    answered = client.put(f"{page}/answers",
                          json={"id": "issue.pain", "value": "濡れる"})
    assert answered.json()["base"] == after["base"]

    # 同じ記録を書いても, ファイルは変わらない (更新の時刻は秒までなので,
    # 前の時刻にしてから比べる)
    problem = yaml.safe_load(file.read_text(encoding="utf-8"))
    problem["updated_at"] = "2020-01-01T00:00:00+09:00"
    text = yaml.safe_dump(problem, allow_unicode=True, sort_keys=False)
    file.write_text(text, encoding="utf-8")
    assert client.put(f"{page}/base", json={"base": BASE}).status_code == 200
    assert file.read_text(encoding="utf-8") == text

    # 形の違う記録と欠けた本文は断り, 前の記録が残る
    for broken in ({**BASE, "layer": -1}, {**BASE, "layer": True},
                   {**BASE, "name": " "}, {**BASE, "kind": "video"}, {}):
        refused = client.put(f"{page}/base", json={"base": broken})
        assert refused.status_code == 400, broken
        assert "元にする公開のモデル" in refused.json()["detail"]
    assert client.put(f"{page}/base", json={}).status_code == 422
    assert file.read_text(encoding="utf-8") == text

    # 外すと記録だけが無くなる
    assert client.put(f"{page}/base",
                      json={"base": None}).json() == {"base": None}
    assert "base" not in yaml.safe_load(file.read_text(encoding="utf-8"))
    cleared = client.get(page).json()
    assert cleared["base"] is None
    assert cleared["part_types"] == view["part_types"]
    assert client.put("/api/problems/ffffffffffff/base",
                      json={"base": None}).status_code == 404


def test_base_gives_template(client: TestClient, tmp_path: Path) -> None:
    """
    学習済みの重みを元に学ぶ問題では, 選んだ層から組むテンプレートを返し, 次の問いの問題
    と取り込んだ問題にも記録を引き継ぐことを確かめる関数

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
    # 写真を分類する問題
    folder = tmp_path / "photos"
    folder.mkdir()
    problem = ml_quest.answer(
        ml_quest.example_problem(list(ml_quest.EXAMPLES)[1]),
        "ml.parts.0.method", "head"
    )
    problem["data"] = {"source": str(folder), "loader": "image_folder"}
    view = client.post("/api/problems", json={"name": "写真"}).json()
    page = f"/api/problems/{view['id']}"
    file = tmp_path / "home" / "problems" / view["id"] / "problem.yaml"
    ml_quest.save_problem(problem, file)
    plain = client.get(page).json()
    assert client.put(f"{page}/base", json={"base": BASE}).is_success
    based = client.get(page).json()
    assert based["base"]["example"] == "pretrained_layer_image_classifier"
    assert plain["column_examples"]["image"] == "pretrained_image_classifier"
    assert based["column_examples"]["image"] == based["base"]["example"]
    assert based["base"]["drafted"] is True

    # レシピを反映してあれば, 手順の下書きは作らない. 選んだモデルに合わない
    # レシピなら, 直す所が確認に出る
    written = yaml.safe_load(file.read_text(encoding="utf-8"))
    written["data"]["recipe"] = {"item_steps": [
        {"op": "pretrained_image_processor", "model": "someone/seen"}
    ]}
    ml_quest.save_problem(written, file)
    applied = client.get(page).json()
    assert applied["base"] == {**based["base"], "drafted": False}
    assert any(item["message"].startswith("反映したレシピは、元にする公開")
               for item in applied["findings"])
    written["data"].pop("recipe")
    ml_quest.save_problem(written, file)
    assert client.get(page).json()["base"] == based["base"]

    # 作り方が一から学習なら使わない
    scratch = client.put(f"{page}/answers", json={
        "id": "ml.parts.0.method", "value": "scratch"
    }).json()
    assert scratch["base"]["example"] is None
    assert scratch["base"]["drafted"] is False
    assert any("一から学習" in item["message"] and "元にする公開" in (
        item["message"]
    ) for item in scratch["findings"])

    # 次の問いの問題と, 取り込んだ問題
    after = client.post(f"{page}/next", json={"name": "次"})
    assert after.json()["base"]["text"] == based["base"]["text"]
    imported = client.post("/api/problems/import", json={"path": str(file)})
    assert imported.json()["base"]["text"] == based["base"]["text"]

    # 段に分けると, 合う段だけが使う
    client.put(f"{page}/answers",
               json={"id": "ml.parts.0.method", "value": "head"})
    added = client.post(f"{page}/parts", json={"name": "判定"})
    assert added.status_code == 200, added.text
    first, second = added.json()["parts"]
    assert added.json()["base"] is None
    assert first["base"] == based["base"]
    assert second["base"] == {**based["base"], "example": None,
                              "drafted": False}


def test_next_problem(client: TestClient, tmp_path: Path) -> None:
    """
    次の問いの問題が, 前の答えとデータのコピーを引き継ぎ, 成功の基準と
    書き出しの記録とテーマの写しを引き継がないことを確かめる関数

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
    # 答えの埋まった問題に, データとテーマの写しと書き出しの記録
    first = client.post("/api/problems",
                        json={"example": FORECAST_SAMPLE}).json()
    url = f"/api/problems/{first['id']}"
    original = tmp_path / "sales.csv"
    pd.DataFrame({"date": ["2026-01-01", "2026-01-02"], "store": ["a", "a"],
                  "item": ["x", "x"], "sales": [1, 2]}).to_csv(
        original, index=False)
    assert client.post(f"{url}/data",
                       json={"path": str(original)}).status_code == 200
    assert client.put(f"{url}/theme", json={"theme": THEME}).is_success
    record_place(tmp_path, first["id"], tmp_path / "work")
    home = tmp_path / "home" / "problems"
    file = home / first["id"] / "problem.yaml"
    before = file.read_text(encoding="utf-8")
    old = yaml.safe_load(before)
    assert "project" in old and old["verification"]["success"]

    # 引き継ぐのは答えとデータ. 前の問題のファイルは変わらない
    made = client.post(f"{url}/next", json={"name": " 特徴を足すと良くなるか "})
    assert made.status_code == 201, made.text
    view = made.json()
    assert view["name"] == "特徴を足すと良くなるか"
    assert file.read_text(encoding="utf-8") == before
    new = yaml.safe_load(
        (home / view["id"] / "problem.yaml").read_text(encoding="utf-8"))
    assert "theme" not in new and "project" not in new
    assert "success" not in new.get("verification", {})
    for key in ("issue", "information", "action", "decomposition"):
        assert new[key] == old[key], key
    assert new["ml"] == old["ml"]

    # データは新しい問題の中のコピーで, 元の場所と読み方は前のまま. 前の
    # 問題を消しても残る
    copied = Path(new["data"]["source"])
    assert copied.is_relative_to((home / view["id"]).resolve())
    assert {**new["data"], "source": None} == {**old["data"], "source": None}
    assert client.delete(url).status_code == 204
    assert copied.read_text() == original.read_text()
    assert client.post(f"/api/problems/{view['id']}/next",
                       json={"name": "  "}).status_code == 400
    assert client.post("/api/problems/ffffffffffff/next",
                       json={"name": "無い"}).status_code == 404


def test_next_problem_failed_copy(
    client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """
    データを写せないと, 短い文で断り, 半分だけの問題を残さないことを確かめる
    関数

    Parameters
    ----------
    client: TestClient
        ユーザー
    tmp_path: Path
        一時ディレクトリ
    monkeypatch: pytest.MonkeyPatch
        差し替え

    Returns
    ----------
    None
    """
    # データの入った問題
    first = client.post("/api/problems",
                        json={"example": FORECAST_SAMPLE}).json()["id"]
    original = tmp_path / "sales.csv"
    original.write_text("date,sales\n2026-01-01,1\n2026-01-02,2\n")
    assert client.post(f"/api/problems/{first}/data",
                       json={"path": str(original)}).is_success
    home = tmp_path / "home" / "problems"
    before = sorted(place.name for place in home.iterdir())

    # 写している途中で, 前の問題のデータが消えた
    def vanish(location: Path, copy_to: Path) -> Path:
        copy_to.mkdir(parents=True)
        raise shutil.Error([(str(location), str(copy_to), "x" * 500)])

    monkeypatch.setattr("ml_pathfinder.store.copy_data", vanish)
    failed = client.post(f"/api/problems/{first}/next", json={"name": "次"})
    assert failed.status_code == 400
    assert "作っていません" in failed.text and "xxx" not in failed.text
    assert sorted(place.name for place in home.iterdir()) == before


@pytest.mark.parametrize("chained", [False, True])
@pytest.mark.parametrize("attached", [False, True])
def test_next_problem_keeps_original_data(
    client: TestClient, tmp_path: Path, chained: bool, attached: bool
) -> None:
    """
    次の問いの問題を, 書き出したフォルダごと消しても, 同じフォルダにある
    使う人の元のデータが残ることを確かめる関数

    Parameters
    ----------
    client: TestClient
        ユーザー
    tmp_path: Path
        一時ディレクトリ
    chained: bool
        段に分けた問題か
    attached: bool
        画面で入れたデータか (偽なら, 元のファイルを直接指す古い形の問題)

    Returns
    ----------
    None
    """
    # 元のデータのあるフォルダに書き出した, 前の問題
    first = client.post("/api/problems",
                        json={"example": FORECAST_SAMPLE}).json()["id"]
    if chained:
        assert client.post(f"/api/problems/{first}/parts",
                           json={"name": "判定"}).is_success
    part = 0 if chained else None
    place = tmp_path / "work"
    place.mkdir()
    original = place / "mydata.csv"
    original.write_text("date,sales\n2026-01-01,1\n2026-01-02,2\n")
    home = tmp_path / "home" / "problems"
    if attached:
        assert client.post(f"/api/problems/{first}/data", json={
            "path": str(original), "part": part}).is_success
    else:
        file = home / first / "problem.yaml"
        problem = yaml.safe_load(file.read_text(encoding="utf-8"))
        target = problem["ml"]["parts"][0] if chained else problem
        target["data"] = {"source": str(original), "loader": "csv",
                          "options": None}
        file.write_text(yaml.safe_dump(problem, allow_unicode=True),
                        encoding="utf-8")

    # 次の問題も同じフォルダに書き出してから, 2 つとも消す
    made = client.post(f"/api/problems/{first}/next", json={"name": "次"})
    assert made.status_code == 201, made.text
    second = made.json()["id"]
    assert first not in (home / second / "problem.yaml").read_text()
    assert client.delete(f"/api/problems/{first}").status_code == 204
    record_place(tmp_path, second, place, part=part)
    owned = client.get(f"/api/problems/{second}/owned").json()
    assert [item["reason"] for item in owned["projects"]] == [
        "手元のデータが入っているので残ります。"
    ]
    assert client.delete(
        f"/api/problems/{second}?projects=true").status_code == 204
    assert original.is_file()


def test_next_problem_keeps_settings(
    client: TestClient, tmp_path: Path
) -> None:
    """
    書き出しの設定のフォルダが新しい問題の中に替わり, 「答えない」を選んだ
    問いを引き継ぐことを確かめる関数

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
    # コピーの 1 段深いフォルダを選んだ設定と, 答えないと決めた問い
    first = client.post("/api/problems",
                        json={"example": FORECAST_SAMPLE}).json()["id"]
    folder = tmp_path / "photos"
    (folder / "train").mkdir(parents=True)
    (folder / "train" / "a.csv").write_text("date,sales\n2026-01-01,1\n")
    home = tmp_path / "home" / "problems"
    copied = home / first / "data" / "0123456789ab" / "photos"
    shutil.copytree(folder, copied)
    file = home / first / "problem.yaml"
    problem = yaml.safe_load(file.read_text(encoding="utf-8"))
    problem["data"] = {
        "source": str(copied), "origin": str(folder),
        "export": {"inputs": str(copied / "train"), "targets": None},
    }
    file.write_text(yaml.safe_dump(problem, allow_unicode=True),
                    encoding="utf-8")
    (home / first / "declined.json").write_text('["information.unknown"]')

    # 使っていないコピーは写さない
    (home / first / "data" / "ba9876543210").mkdir()
    made = client.post(f"/api/problems/{first}/next", json={"name": "次"})
    assert made.status_code == 201, made.text
    second = made.json()["id"]
    new = yaml.safe_load(
        (home / second / "problem.yaml").read_text(encoding="utf-8"))
    inputs = Path(new["data"]["export"]["inputs"])
    assert inputs == Path(new["data"]["source"]) / "train"
    assert inputs.is_relative_to(home / second) and inputs.is_dir()
    assert new["data"]["origin"] == str(folder)
    assert [place.name for place in (home / second / "data").iterdir()] == [
        "0123456789ab"]
    assert made.json()["declined"] == ["information.unknown"]


def test_next_problem_chained(client: TestClient, tmp_path: Path) -> None:
    """
    段に分けた問題でも, 段の答えを引き継ぎ, 段ごとの書き出しの記録を引き継が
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
    # 1 段目だけ書き出した, 2 段の問題
    first = client.post("/api/problems",
                        json={"example": FORECAST_SAMPLE}).json()["id"]
    assert client.post(f"/api/problems/{first}/parts",
                       json={"name": "判定"}).is_success
    record_place(tmp_path, first, tmp_path / "work", part=0)
    home = tmp_path / "home" / "problems"
    old = yaml.safe_load(
        (home / first / "problem.yaml").read_text(encoding="utf-8"))
    made = client.post(f"/api/problems/{first}/next", json={"name": "次"})
    assert made.status_code == 201, made.text
    new = yaml.safe_load((home / made.json()["id"] / "problem.yaml").read_text(
        encoding="utf-8"))
    assert len(new["ml"]["parts"]) == 2
    assert "project" in old["ml"]["parts"][0]
    assert all("project" not in part for part in new["ml"]["parts"])
    assert new["issue"] == old["issue"]
    assert "success" not in new.get("verification", {})


def problem_with_data(client: TestClient, original: Path) -> str:
    """
    答えの埋まった問題に, 使う人の表を入れる関数

    Parameters
    ----------
    client: TestClient
        ユーザー
    original: Path
        書く表の場所

    Returns
    ----------
    problem_id: str
        問題の識別子
    """
    original.parent.mkdir(parents=True, exist_ok=True)
    original.write_text("date,sales\n2026-01-01,1\n2026-01-02,2\n"
                        "2026-01-03,3\n")
    problem_id: str = client.post(
        "/api/problems", json={"example": FORECAST_SAMPLE}).json()["id"]
    assert client.post(f"/api/problems/{problem_id}/data",
                       json={"path": str(original)}).is_success

    return problem_id


def link_copies(place: Path, outside: Path) -> Path:
    """
    問題のデータのコピーを別の場所へ移し, コピーのディレクトリをそこへの
    リンクにする関数

    Parameters
    ----------
    place: Path
        問題の設定のディレクトリ
    outside: Path
        移す先

    Returns
    ----------
    source: Path
        移した後のデータの場所 (問題の設定にも書く)
    """
    outside.mkdir(parents=True, exist_ok=True)
    for copy in (place / "data").iterdir():
        copy.rename(outside / copy.name)
    (place / "data").rmdir()
    (place / "data").symlink_to(outside)
    file = place / "problem.yaml"
    problem = yaml.safe_load(file.read_text(encoding="utf-8"))
    old = Path(problem["data"]["source"])
    source = outside.resolve() / old.parent.name / old.name
    problem["data"]["source"] = str(source)
    file.write_text(yaml.safe_dump(problem, allow_unicode=True),
                    encoding="utf-8")

    return source


def test_next_problem_passed_data(
    client: TestClient, tmp_path: Path
) -> None:
    """
    代わりのデータを渡すと, 次の問いの問題がその行だけを持ち, コピーが消えても
    元のデータの全ての行を読まないことを確かめる関数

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
    # 前の問題のデータのうち, 評価に使う行を除いた残り
    original = tmp_path / "work" / "sales.csv"
    first = problem_with_data(client, original)
    assert client.put(f"/api/problems/{first}/answers", json={
        "id": "information.columns", "value": ["date"]}).is_success
    home = tmp_path / "home" / "problems"
    before = (home / first / "problem.yaml").read_text(encoding="utf-8")
    rest = tmp_path / "aside" / "sales_rest.csv"
    rest.parent.mkdir()
    rest.write_text("date;sales\n2026-01-01;1\n2026-01-03;3\n")
    body = {"name": "次", "data": {"path": str(rest),
                                  "options": {"sep": ";"}}}
    made = client.post(f"/api/problems/{first}/next", json=body)
    assert made.status_code == 201, made.text
    second = made.json()["id"]
    assert (home / first / "problem.yaml").read_text(
        encoding="utf-8") == before

    # 渡したデータだけを写す. 読み方と大きさも渡したもの
    file = home / second / "problem.yaml"
    new = yaml.safe_load(file.read_text(encoding="utf-8"))
    old = yaml.safe_load(before)
    copied = Path(new["data"]["source"])
    assert copied.is_relative_to((home / second).resolve())
    assert copied.name == "sales_rest.csv"
    assert copied.read_text() == rest.read_text()
    assert len(list((home / second / "data").iterdir())) == 1
    assert new["data"]["options"]["sep"] == ";"
    assert new["data"]["size"] == rest.stat().st_size
    assert new["information"] == old["information"]
    assert new["ml"] == old["ml"]
    assert ml_quest.inspect_data(new) is not None

    # コピーが消えても, 評価に使う行のある元のデータは読まない
    assert "origin" not in new["data"]
    assert new["data"]["taken_from"] == [str(original.resolve()),
                                         str(rest.resolve())]
    copied.unlink()
    assert data_location(new) == str(copied)


@pytest.mark.parametrize("kept", ["original", "replaced", "passed"])
@pytest.mark.parametrize("linked", [False, True])
def test_next_problem_passed_data_keeps_files(
    client: TestClient, tmp_path: Path, kept: str, linked: bool
) -> None:
    """
    代わりのデータを渡した問題を, 書き出したフォルダごと消しても, 同じ
    フォルダにある使う人のファイルが残ることを確かめる関数

    Parameters
    ----------
    client: TestClient
        ユーザー
    tmp_path: Path
        一時ディレクトリ
    kept: str
        書き出したフォルダにあるファイル (最初に入れた元のファイル, 2 つ目の
        問題に入れ直したファイル, 代わりに渡したファイルのどれか)
    linked: bool
        前の問題のデータのディレクトリが, そのフォルダへのリンクか

    Returns
    ----------
    None
    """
    # 2 つ目は代わりのデータを渡してから別のファイルを入れ直し, 3 つ目は
    # また代わりのデータを渡す
    work = tmp_path / "work"
    places = {name: (work if name == kept else tmp_path / name) / f"{name}.csv"
              for name in ("original", "replaced", "passed")}
    first = problem_with_data(client, places["original"])
    for name in ("replaced", "passed"):
        places[name].parent.mkdir(exist_ok=True)
        places[name].write_text("date,sales\n2026-01-01,1\n2026-01-03,3\n")
    home = tmp_path / "home" / "problems"
    if linked:
        link_copies(home / first, work)
    body = {"name": "次", "data": {"path": str(places["passed"])}}
    second = client.post(f"/api/problems/{first}/next", json=body)
    assert second.status_code == 201, second.text
    second_id = second.json()["id"]
    assert client.post(f"/api/problems/{second_id}/data", json={
        "path": str(places["replaced"])}).is_success
    third = client.post(f"/api/problems/{second_id}/next",
                        json={**body, "name": "その次"}).json()["id"]
    record_place(tmp_path, third, work)
    owned = client.get(f"/api/problems/{third}/owned").json()
    assert [item["reason"] for item in owned["projects"]] == [
        "手元のデータが入っているので残ります。"
    ]
    assert client.delete(
        f"/api/problems/{third}?projects=true").status_code == 204
    assert places[kept].is_file()


def test_next_problem_passed_data_resets_export(
    client: TestClient, tmp_path: Path
) -> None:
    """
    代わりのデータを渡すと, 書き出しの設定のうち前のデータのフォルダだけを
    引き継がず, 分割とグループの対応は残すことを確かめる関数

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
    # 使う人が選んだフォルダを入力と正解にした, 画像と塗り分けの組
    first = problem_with_data(client, tmp_path / "work" / "sales.csv")
    file = tmp_path / "home" / "problems" / first / "problem.yaml"
    problem = yaml.safe_load(file.read_text(encoding="utf-8"))
    problem["data"]["export"] = {
        "function": "export_masks", "inputs": str(tmp_path / "photos"),
        "targets": str(tmp_path / "answers"),
        "split": {"method": "group", "valid": 0.1, "test": 0.1, "seed": 0},
        "groups": {"a.png": "人 1", "b.png": "人 1"},
    }
    file.write_text(yaml.safe_dump(problem, allow_unicode=True),
                    encoding="utf-8")
    rest = tmp_path / "rest.csv"
    rest.write_text("date,sales\n2026-01-01,1\n")
    exports = []
    for data in (None, {"path": str(rest)}):
        made = client.post(f"/api/problems/{first}/next",
                           json={"name": "次", "data": data})
        assert made.status_code == 201, made.text
        place = file.parent.parent / made.json()["id"] / "problem.yaml"
        new = yaml.safe_load(place.read_text(encoding="utf-8"))
        exports.append(new["data"]["export"])
    before = problem["data"]["export"]
    assert exports == [before, {**before, "inputs": None, "targets": None}]


def test_next_problem_refuses_passed_data(
    client: TestClient, tmp_path: Path
) -> None:
    """
    代わりのデータを読めないか, 段に分けた問題に渡されたら, 理由を返して
    問題を作らないことを確かめる関数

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
    first = problem_with_data(client, tmp_path / "work" / "sales.csv")
    home = tmp_path / "home" / "problems"
    broken = tmp_path / "broken.csv"
    broken.write_text("")
    good = tmp_path / "good.csv"
    good.write_text("date,sales\n2026-01-01,1\n")
    before = sorted(place.name for place in home.iterdir())
    for data in ({"path": str(broken)}, {"path": str(tmp_path / "none.csv")},
                 {"path": str(good), "options": {"無い設定": 1}}):
        failed = client.post(f"/api/problems/{first}/next",
                             json={"name": "次", "data": data})
        assert failed.status_code == 400, failed.text
        assert failed.json()["detail"] == api.PASSED_UNREAD
    assert client.post(f"/api/problems/{first}/parts",
                       json={"name": "判定"}).is_success
    chained = client.post(f"/api/problems/{first}/next", json={
        "name": "次", "data": {"path": str(good)}})
    assert chained.status_code == 400
    assert "段に分けた問題" in chained.text
    assert sorted(place.name for place in home.iterdir()) == before


@pytest.mark.parametrize("removed", [False, True])
def test_next_problem_data_detached(
    client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
    removed: bool
) -> None:
    """
    写す直前に前の問題のデータが外されるか, 前の問題が消されたら, データの
    無い問題を作らずに断ることを確かめる関数

    Parameters
    ----------
    client: TestClient
        ユーザー
    tmp_path: Path
        一時ディレクトリ
    monkeypatch: pytest.MonkeyPatch
        差し替え
    removed: bool
        前の問題ごと消すか (偽ならデータだけ外す)

    Returns
    ----------
    None
    """
    original = tmp_path / "work" / "sales.csv"
    first = problem_with_data(client, original)
    home = tmp_path / "home" / "problems"

    # 前の問題を読んだ後, 写す前に外す
    def detach(problem: dict[str, Any], place: Path) -> list[str]:
        url = f"/api/problems/{first}"
        done = client.delete(url if removed else f"{url}/data")
        assert done.is_success
        original.unlink()

        return used_copies(problem, place)

    monkeypatch.setattr("ml_pathfinder.store.used_copies", detach)
    failed = client.post(f"/api/problems/{first}/next", json={"name": "次"})
    assert failed.status_code == (404 if removed else 400), failed.text
    left = [] if removed else [first]
    assert [place.name for place in home.iterdir()] == left


def test_next_problem_linked_data(client: TestClient, tmp_path: Path) -> None:
    """
    データのコピーのディレクトリがリンクでも, 次の問いの問題が自分のコピーを
    持ち, 使う人の元のファイルの場所は変えないことを確かめる関数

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
    # 別のディスクなどに移し, リンクにしたコピーの置き場. 元のファイルも同じ所
    outside = tmp_path / "disk"
    first = problem_with_data(client, outside / "sales.csv")
    home = tmp_path / "home" / "problems"
    source = link_copies(home / first, outside)
    old = yaml.safe_load(
        (home / first / "problem.yaml").read_text(encoding="utf-8"))

    made = client.post(f"/api/problems/{first}/next", json={"name": "次"})
    assert made.status_code == 201, made.text
    second = home / made.json()["id"]
    new = yaml.safe_load((second / "problem.yaml").read_text(encoding="utf-8"))
    copied = Path(new["data"]["source"])
    assert copied.is_relative_to(second.resolve()) and copied.is_file()
    assert new["data"]["origin"] == old["data"]["origin"]
    assert [place.name for place in (second / "data").iterdir()] == [
        source.parent.name]


def test_next_problem_clears_unfinished(
    client: TestClient, tmp_path: Path
) -> None:
    """
    途中でアプリが止まって残ったディレクトリを次に作るときに消し, 作っている
    途中かもしれない新しいものは残すことを確かめる関数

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
    first = problem_with_data(client, tmp_path / "work" / "sales.csv")
    home = tmp_path / "home" / "problems"
    for name, days in ((".making-old", 2), (".making-new", 0)):
        (home / name / "data").mkdir(parents=True)
        (home / name / "data" / "part.csv").write_text("a\n")
        past = time.time() - days * 24 * 60 * 60
        os.utime(home / name, (past, past))
    made = client.post(f"/api/problems/{first}/next", json={"name": "次"})
    assert made.status_code == 201, made.text
    assert sorted(place.name for place in home.iterdir()) == sorted(
        [first, made.json()["id"], ".making-new"])


def test_version_one_file(client: TestClient, tmp_path: Path) -> None:
    """
    バージョン 1 のファイルを開くとバージョン 2 の問いで描け, 答えを保存すると
    バージョン 2 で書くことを確かめる関数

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
    # 他のアプリが保存場所に書いたバージョン 1 のファイル
    part = ml_quest.PART
    assert client.get("/api/info").json()["format_version"] == ml_quest.FORMAT_VERSION
    view = client.post("/api/problems", json={"name": "古い"}).json()
    url = f"/api/problems/{view['id']}"
    assert view["file_version"] == ml_quest.FORMAT_VERSION
    path = tmp_path / "home" / "problems" / view["id"] / "problem.yaml"
    path.write_text(
        "format_version: 1\nname: 古い\n"
        "ml: {use: true, task: regression, target: sales}\n"
        "evaluation: {metric: mae}\n", encoding="utf-8"
    )

    # 開くとバージョン 2 の識別子で, ファイルはまだバージョン 1
    opened = client.get(url).json()
    assert opened["file_version"] == 1
    values = {q["id"]: q["value"] for q in opened["questions"]}
    assert values[f"{part}.role"] == "predict"
    assert values[f"{part}.target.column"] == "sales"
    assert values[f"{part}.evaluation.metric"] == "mae"
    assert "ml.target" not in values

    # 答えを保存するとバージョン 2 で書く
    saved = client.put(f"{url}/answers", json={
        "id": "issue.pain", "value": "外れが多い"
    }).json()
    assert saved["file_version"] == ml_quest.FORMAT_VERSION
    written = yaml.safe_load(path.read_text(encoding="utf-8"))
    assert written["format_version"] == ml_quest.FORMAT_VERSION
    assert written["ml"]["parts"][0]["target"]["column"] == "sales"

    # 知っているバージョンより新しいファイルは開かない (黙って読み違えない)
    path.write_text(
        f"format_version: {ml_quest.FORMAT_VERSION + 1}\nname: 新しい\n",
        encoding="utf-8"
    )
    newer = client.get(url)
    detail = newer.json()["detail"]
    assert newer.status_code == 422 and "新しいバージョン" in detail
    assert "壊れています" not in detail and "消さずに" in detail
    imported = client.post("/api/problems/import", json={"path": str(path)})
    assert imported.status_code == 400


def cloud_answers() -> dict[str, Any]:
    """
    予測で点群 (正解は今の処理の出力) の問題の設定の答えを返す関数

    Parameters
    ----------
    None

    Returns
    ----------
    answers: dict[str, Any]
        問いの場所から答え (受け渡せるまで)
    """
    # 役割の場所
    part = ml_quest.PART
    answers = {
        "issue.owner": "設計の係", "issue.pain": "計算に時間がかかる",
        "issue.current": "毎回計算する", "issue.kpi.name": "待ち時間",
        "issue.kpi.unit": "分", "issue.kpi.better": "lower",
        "action.who": "設計の係", "action.when": "計算の前",
        "action.what": "計算を省くか",
        "decomposition": [{"cause": "毎回計算する", "lever": "近似で省く",
                           "ml": True}],
        f"{part}.role": "predict", f"{part}.unit": "bundle",
        f"{part}.output": "shape", f"{part}.target.source": "process",
        f"{part}.target.process.name": "今の計算",
        f"{part}.target.process.settings": "既定の設定",
        f"{part}.method": "scratch", f"{part}.target.kind": "point_cloud",
        f"{part}.what": "形の点群",
        f"{part}.baseline": "今の計算",
        f"{part}.evaluation.metric": "chamfer",
        "verification.success": "待ち時間が半分",
    }

    return answers


def test_other_roles_and_metric(client: TestClient, tmp_path: Path) -> None:
    """
    列の予測でない役割と, 最良を選ぶ指標のその他を受け渡せ, 点群の
    骨組みは書き出せ, その他の指標でも書き出せて README に名前が残ることを
    確かめる関数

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
    # 新しい問題の設定は, 役割と正解の種類に答えるまで列の問いが出ない
    part = ml_quest.PART
    view = client.post("/api/problems", json={"name": "形"}).json()
    url = f"/api/problems/{view['id']}"
    view = client.put(f"{url}/answers",
                      json={"id": "ml.use", "value": True}).json()
    applies = {q["id"]: q["applies"] for q in view["questions"]}
    assert applies[f"{part}.role"] and not applies[f"{part}.task"]

    # 予測で点群, 正解は今の処理の出力
    answers = cloud_answers()
    for key, value in answers.items():
        response = client.put(f"{url}/answers",
                              json={"id": key, "value": value})
        assert response.status_code == 200, (key, response.json())
    view = client.get(url).json()
    errors = [f for f in view["findings"] if f["level"] == "error"]
    assert errors == [] and view["ready"] is True, errors
    handoff = view["handoff"]
    assert handoff["part"]["target_process"] == {
        "name": "今の計算", "settings": "既定の設定"
    }
    assert handoff["data"]["target"] is None
    assert handoff["training"]["monitor"] == "valid/chamfer"
    assert handoff["training"]["mode"] == "min"
    # 一から学習する点群の予測は, 役割に合うテンプレートの名前を渡す
    assert handoff["model"]["example"] == "point_cloud_predictor"
    assert handoff["model"]["example"] in ml_quest.MODEL_EXAMPLES.values()
    # データ無しでも点群の骨組みは書き出せる (README で書き出しを案内)
    assert view["exportable"] is True and view["export_error"] is None
    written = client.post(f"{url}/project",
                          json={"path": str(tmp_path / "p")})
    assert written.status_code == 200, written.json()
    assert "train.py" in written.json()["files"]
    config = yaml.safe_load((tmp_path / "p" / "configs" / "default"
                             / "train.yaml").read_text(encoding="utf-8"))
    assert config["data"]["dataset"] == "outputs/dataset"

    # 生成の役割は書き出せない (エラーメッセージは project_error のまま)
    view = client.put(f"{url}/answers", json={"id": f"{part}.role",
                                             "value": "generate"}).json()
    assert view["ready"] is True, view["handoff_error"]
    assert view["exportable"] is False
    assert view["export_error"] == ml_quest.project_error(
        ml_quest.load_problem(tmp_path / "home" / "problems" / view["id"]
                              / "problem.yaml")
    )
    assert view["export_error"]
    refused = client.post(f"{url}/project",
                          json={"path": str(tmp_path / "g")})
    assert refused.status_code == 400
    assert refused.json()["detail"] == view["export_error"]

    # その他の指標は代わりの指標で監視し, 名前と向きを残して書き出せる.
    # 確認は指標の問いの見直すところ
    examples = list(ml_quest.EXAMPLES)
    view = client.post("/api/problems",
                       json={"example": examples[0]}).json()
    assert view["exportable"] is True and view["export_error"] is None
    url = f"/api/problems/{view['id']}"
    for key, value in {f"{part}.evaluation.metric": "other",
                       f"{part}.evaluation.name": "wape",
                       f"{part}.evaluation.better": "lower"}.items():
        view = client.put(f"{url}/answers",
                          json={"id": key, "value": value}).json()
    assert view["handoff"]["training"] == {
        "metric": "mae", "monitor": "valid/mae", "mode": "min",
        "other": {"name": "wape", "better": "lower"},
        "role": "predict", "target_kind": "column",
    }
    assert view["exportable"] is True and view["export_error"] is None
    assert any(item["id"] == f"{part}.evaluation.metric"
               and item["level"] == "warning" and "wape" in item["message"]
               for item in view["findings"])
    written = client.post(f"{url}/project",
                          json={"path": str(tmp_path / "w")})
    assert written.status_code == 200, written.text
    readme = (tmp_path / "w" / "README.md").read_text(encoding="utf-8")
    assert "## その他の指標" in readme and "`wape`" in readme


def test_table_generate(client: TestClient, tmp_path: Path) -> None:
    """
    生成で正解の種類を表にし, 表を入れると, 列ごとの分布の近さを選べ,
    確認に食い違いが無く, 表の生成の骨組みを書き出せることを確かめる関数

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
    # 見本の課題から役割を生成で表に答え直す
    part = ml_quest.PART
    view = client.post("/api/problems",
                       json={"example": FORECAST_SAMPLE}).json()
    url = f"/api/problems/{view['id']}"
    for key, value in [("role", "generate"), ("unit", "row"),
                       ("output", "table"), ("target.source", "self"),
                       ("target.kind", "table"), ("method", "scratch"),
                       ("what", "顧客の表に似た行"),
                       ("baseline", "手で作る"),
                       ("evaluation.metric", "column_distance")]:
        response = client.put(f"{url}/answers",
                              json={"id": f"{part}.{key}", "value": value})
        assert response.status_code == 200, (key, response.json())

    # 指標の選択肢に列ごとの分布の近さが, 言葉と向きの付いた名前で出る
    view = client.get(url).json()
    metric = next(q for q in view["questions"]
                  if q["id"] == f"{part}.evaluation.metric")
    labels = {c["value"]: c["label"] for c in metric["choices"]}
    assert "column_distance" in labels and "fid" not in labels
    assert "列ごとの分布の近さ" in labels["column_distance"]
    assert "小さいほど良い" in labels["column_distance"]

    # 数と種類の列の表を入れても, 確認に直すところが無い
    frame = pd.DataFrame({"age": [float(20 + i % 30) for i in range(60)],
                          "city": ["a", "b", "c"] * 20})
    frame.to_csv(tmp_path / "customers.csv", index=False)
    view = client.post(f"{url}/data",
                       json={"path": str(tmp_path / "customers.csv")}).json()
    errors = [f for f in view["findings"] if f["level"] == "error"]
    assert errors == [] and view["open_errors"] == [], errors
    assert view["ready"] is True, view["handoff_error"]

    # 受け渡しはテンプレート diffusion_denoiser と, 分布の近さを小さく見る監視
    handoff = view["handoff"]
    assert handoff["model"]["example"] == "diffusion_denoiser"
    assert handoff["model"]["example"] in ml_quest.MODEL_EXAMPLES.values()
    assert handoff["training"]["monitor"] == "valid/column_distance"
    assert handoff["training"]["mode"] == "min"
    assert handoff["data"]["split"] == "random"
    assert handoff["data"]["target"] is None

    # 表の生成の骨組みを書き出し, 入れた表を data/ に写す
    assert view["exportable"] is True and view["export_error"] is None
    target = tmp_path / "table"
    written = client.post(f"{url}/project", json={"path": str(target)})
    assert written.status_code == 200, written.json()
    assert {"train.py", "README.md", "configs/default/train.yaml",
            "data/customers.csv"} <= set(written.json()["files"])
    config = yaml.safe_load((target / "configs" / "default" / "train.yaml")
                            .read_text(encoding="utf-8"))
    assert config["trainer"]["monitor"] == "valid/column_distance"
    assert config["trainer"]["mode"] == "min"

    # 表でないデータ (文の行) を入れると書き出せない (文は project_error)
    (tmp_path / "lines.txt").write_text("一\n二\n", encoding="utf-8")
    view = client.post(f"{url}/data",
                       json={"path": str(tmp_path / "lines.txt")}).json()
    assert view["exportable"] is False
    assert view["export_error"]


def test_rank(client: TestClient, tmp_path: Path) -> None:
    """
    ランキングで反応の表の列と並べる件数の問いが出て, 反応の表を入れると
    受け渡しに並べ方が渡り, ランキングの骨組みを書き出せることを確かめる関数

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
    # 見本の課題から役割をランキングで答え直す
    part = ml_quest.PART
    view = client.post("/api/problems",
                       json={"example": FORECAST_SAMPLE}).json()
    url = f"/api/problems/{view['id']}"
    for key, value in [("role", "rank"), ("unit", "query"),
                       ("output", "ranking"), ("target.source", "feedback"),
                       ("method", "scratch"), ("what", "会員ごとに勧める品"),
                       ("baseline", "人気順"),
                       ("evaluation.metric", "ndcg")]:
        response = client.put(f"{url}/answers",
                              json={"id": f"{part}.{key}", "value": value})
        assert response.status_code == 200, (key, response.json())

    # 5 の節に列の問い 5 つ (提示の列は表示だけのフラグの列を答えるまで出な
    # い) と数の問いが ML-Quest の並びのまま出て, 列の予測の問いは出ない.
    # 答えるまでは書き出せない
    view = client.get(url).json()
    shown = [q for q in view["questions"] if q["applies"]]
    ranks = [q for q in shown if q["id"].startswith(f"{part}.rank.")]
    assert [(q["id"], q["kind"], q["required"], q["section"])
            for q in ranks] == [
        (f"{part}.rank.user", "column", True, 5),
        (f"{part}.rank.item", "column", True, 5),
        (f"{part}.rank.time", "column", True, 5),
        (f"{part}.rank.reaction", "column", False, 5),
        (f"{part}.rank.shown", "column", False, 5),
        (f"{part}.rank.k", "number", True, 5),
    ]
    ids = [q["id"] for q in shown]
    assert ids.index("information.columns") < ids.index(f"{part}.rank.user")
    assert f"{part}.target.column" not in ids and f"{part}.task" not in ids
    assert view["exportable"] is False and view["handoff"] is None
    # 列の予測でなければ, 入力の種類ごとのテンプレートの候補は無い
    assert view["column_examples"] == {}

    # 反応の表を入れると列が読め, 列と件数 (画面は文で送る) に答えられる
    rows = [{"member": f"m{i % 7}", "item_id": f"i{i % 11}", "ts": i,
             "qty": i % 3} for i in range(200)]
    pd.DataFrame(rows).to_csv(tmp_path / "reactions.csv", index=False)
    view = client.post(f"{url}/data",
                       json={"path": str(tmp_path / "reactions.csv")}).json()
    columns = next(q for q in view["questions"]
                   if q["id"] == "information.columns")
    assert columns["value"] == ["member", "item_id", "ts", "qty"]
    for key, value in [("user", "member"), ("item", "member"), ("time", "ts"),
                       ("reaction", "qty"), ("k", "10")]:
        response = client.put(f"{url}/answers",
                              json={"id": f"{part}.rank.{key}",
                                    "value": value})
        assert response.status_code == 200, (key, response.json())

    # 同じ列を 2 つに答えると確認に出る (文は ML-Quest のまま)
    view = client.get(url).json()
    errors = [f for f in view["findings"] if f["level"] == "error"]
    assert [f["id"] for f in errors] == [f"{part}.rank.item"], errors
    view = client.put(f"{url}/answers", json={"id": f"{part}.rank.item",
                                             "value": "item_id"}).json()
    errors = [f for f in view["findings"] if f["level"] == "error"]
    assert errors == [] and view["ready"] is True, errors

    # 受け渡しに並べ方 (件数は数), 時刻の順の分割, 2 塔のテンプレート, NDCG の監視
    handoff = view["handoff"]
    assert handoff["rank"] == {"user": "member", "item": "item_id",
                               "time": "ts", "reaction": "qty",
                               "shown": None, "presentation": None,
                               "k": 10}
    assert handoff["data"]["split"] == "time"
    assert handoff["data"]["time_column"] == "ts"
    assert handoff["data"]["target"] is None
    assert handoff["model"]["example"] == "two_tower_retrieval"
    assert handoff["model"]["example"] in ml_quest.MODEL_EXAMPLES.values()
    assert handoff["training"]["monitor"] == "valid/ndcg"
    assert handoff["training"]["mode"] == "max"
    assert any("上位 10 件" in line for line in view["summary"])

    # ランキングの骨組みを書き出し, 入れた表を data/ に写して読む
    assert view["exportable"] is True and view["export_error"] is None
    target = tmp_path / "rank"
    written = client.post(f"{url}/project", json={"path": str(target)})
    assert written.status_code == 200, written.json()
    assert {"train.py", "README.md", "configs/default/train.yaml",
            "data/reactions.csv"} <= set(written.json()["files"])
    config = yaml.safe_load((target / "configs" / "default" / "train.yaml")
                            .read_text(encoding="utf-8"))
    assert config["rank"]["k"] == 10
    assert config["data"]["dataset"] == "data/reactions.csv"
    assert config["experiment"]["name"] == "item_id_rank"

    # 書き出せるかは ML-Quest の project_error のまま. 表でないデータを
    # 入れると, 答えた列が使えるデータの列から外れる確認より先に, データ
    # を入れ直す理由を出し, 確認の欄では手元のデータの問いに付ける
    (tmp_path / "lines.txt").write_text("一\n二\n", encoding="utf-8")
    view = client.post(f"{url}/data",
                       json={"path": str(tmp_path / "lines.txt")}).json()
    problem = ml_quest.load_problem(tmp_path / "home" / "problems"
                                    / view["id"] / "problem.yaml")
    assert view["exportable"] is False
    assert view["export_error"] == ml_quest.project_error(problem)
    assert "表として読んでいません" in view["export_error"]
    errors = [f for f in view["findings"] if f["level"] == "error"]
    assert any("使えるデータの列にありません" in f["message"]
               for f in errors)
    assert errors[-1] == {"level": "error", "id": "data.source",
                          "message": view["export_error"] + "。"}


def test_group(client: TestClient, tmp_path: Path) -> None:
    """
    クラスタリングで群を作る列, 群の数, 安定性の数え方の問いが出て, 守る指標は
    問わず, 表を入れると受け渡しに群が渡り, クラスタリングの骨組みを書き出せる
    ことを確かめる関数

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
    # 見本の課題に守る指標を書くと, 予測では守る指標の問いが出る
    part = ml_quest.PART
    view = client.post("/api/problems",
                       json={"example": FORECAST_SAMPLE}).json()
    url = f"/api/problems/{view['id']}"
    view = client.put(f"{url}/answers", json={"id": "issue.guard.name",
                                             "value": "品切れの割合"}).json()
    applies = {q["id"]: q["applies"] for q in view["questions"]}
    assert applies["issue.guard.name"] and applies["issue.guard.line"]

    # 役割をクラスタリングで答え直す
    for key, value in [("role", "group"), ("unit", "row"),
                       ("output", "cluster"), ("target.source", "none"),
                       ("method", "scratch"), ("what", "顧客の群"),
                       ("baseline", "使う額で 3 段に分ける"),
                       ("evaluation.metric", "silhouette")]:
        response = client.put(f"{url}/answers",
                              json={"id": f"{part}.{key}", "value": value})
        assert response.status_code == 200, (key, response.json())

    # 5 の節に群の問い 4 つが ML-Quest の並びのまま出て, 列の予測の問い
    # と守る指標の問い (2 の節と, 7 の数える量) は出ない
    view = client.get(url).json()
    shown = [q for q in view["questions"] if q["applies"]]
    groups = [q for q in shown if q["id"].startswith(f"{part}.group.")]
    assert [(q["id"], q["kind"], q["required"], q["section"])
            for q in groups] == [
        (f"{part}.group.columns", "columns", True, 5),
        (f"{part}.group.id", "column", False, 5),
        (f"{part}.group.k", "number", True, 5),
        (f"{part}.group.stability", "choice", True, 5),
    ]
    stability = groups[3]
    assert [c["value"] for c in stability["choices"]] == ["seed", "sample"]
    ids = [q["id"] for q in shown]
    assert ids.index("information.columns") < ids.index(
        f"{part}.group.columns")
    assert f"{part}.target.column" not in ids and f"{part}.task" not in ids
    assert not [name for name in ids if name.startswith("issue.guard.")]
    metric = next(q for q in shown
                  if q["id"] == f"{part}.evaluation.metric")
    assert "silhouette" in [c["value"] for c in metric["choices"]]
    assert view["exportable"] is False

    # 顧客の表を入れると列が読め, 列, 群の数 (画面は文で送る), 数え方に
    # 答えられる
    rows = [{"customer": f"c{i}", "spend": (i % 3) * 100 + i % 7,
             "visits": (i % 3) * 5 + i % 2,
             "region": ["east", "west", "north"][i % 3]}
            for i in range(240)]
    pd.DataFrame(rows).to_csv(tmp_path / "customers.csv", index=False)
    view = client.post(f"{url}/data",
                       json={"path": str(tmp_path / "customers.csv")}).json()
    columns = next(q for q in view["questions"]
                   if q["id"] == "information.columns")
    assert columns["value"] == ["customer", "spend", "visits", "region"]
    for key, value in [("columns", ["spend", "visits", "region", "customer"]),
                       ("id", "customer"), ("k", "3"),
                       ("stability", "sample")]:
        response = client.put(f"{url}/answers",
                              json={"id": f"{part}.group.{key}",
                                    "value": value})
        assert response.status_code == 200, (key, response.json())

    # 行を見分ける列を群を作る列にも入れると確認に出る (文は ML-Quest
    # のまま)
    view = client.get(url).json()
    errors = [f for f in view["findings"] if f["level"] == "error"]
    assert [f["id"] for f in errors] == [f"{part}.group.id"], errors
    view = client.put(f"{url}/answers",
                      json={"id": f"{part}.group.columns",
                            "value": ["spend", "visits", "region"]}).json()
    errors = [f for f in view["findings"] if f["level"] == "error"]
    assert errors == [] and view["ready"] is True, errors

    # 受け渡しに群 (群の数は数), 無作為の分割, 対照学習のテンプレート, シルエット
    # 係数の監視. 守る指標と意思決定は渡さない
    handoff = view["handoff"]
    assert handoff["group"] == {"columns": ["spend", "visits", "region"],
                                "id": "customer", "k": 3,
                                "stability": "sample"}
    assert handoff["rank"] is None
    assert handoff["data"]["split"] == "random"
    assert handoff["data"]["target"] is None
    assert handoff["model"]["example"] == "contrastive_encoder"
    assert handoff["model"]["example"] in ml_quest.MODEL_EXAMPLES.values()
    assert handoff["training"]["monitor"] == "valid/silhouette"
    assert handoff["training"]["mode"] == "max"
    assert handoff["inference"]["guard"] is None
    assert handoff["inference"]["decision"] is None
    assert any("3 つのグループ" in line for line in view["summary"])

    # クラスタリングの骨組みを書き出し, 入れた表を data/ に写して読む
    assert view["exportable"] is True and view["export_error"] is None
    target = tmp_path / "group"
    written = client.post(f"{url}/project", json={"path": str(target)})
    assert written.status_code == 200, written.json()
    assert {"train.py", "README.md", "configs/default/train.yaml",
            "data/customers.csv"} <= set(written.json()["files"])
    config = yaml.safe_load((target / "configs" / "default" / "train.yaml")
                            .read_text(encoding="utf-8"))
    assert config["group"]["k"] == 3
    assert config["group"]["stability"] == "sample"
    assert config["data"]["dataset"] == "data/customers.csv"
    assert config["experiment"]["name"] == "group_3"
    readme = (target / "README.md").read_text(encoding="utf-8")
    assert "group_stability.json" in readme
    assert "group_summary.json" in readme

    # 群の数が 2 より小さいと確認に出る
    view = client.put(f"{url}/answers", json={"id": f"{part}.group.k",
                                             "value": "1"}).json()
    assert f"{part}.group.k" in [f["id"] for f in view["findings"]
                                 if f["level"] == "error"]


def test_anomaly(client: TestClient, tmp_path: Path) -> None:
    """
    予測で正解の種類が異常のときに, 異常の検知の列と度合いの決め方と
    件数の上限の問いが出て, 表を入れると受け渡しに異常の検知の値と件数の
    上限の振り分けが渡り, 異常の検知の骨組みを書き出せることを確かめる関数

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
    # 見本の課題の役割の, 異常の検知での答え直し (正解は少し)
    part = ml_quest.PART
    view = client.post("/api/problems",
                       json={"example": CLASSIFICATION_SAMPLE}).json()
    url = f"/api/problems/{view['id']}"
    for key, value in [("role", "predict"), ("unit", "row"),
                       ("output", "value"), ("target.source", "few"),
                       ("method", "scratch"), ("target.kind", "anomaly"),
                       ("what", "機械の異常の度合い"),
                       ("baseline", "決まった値を超えたら")]:
        response = client.put(f"{url}/answers",
                              json={"id": f"{part}.{key}", "value": value})
        assert response.status_code == 200, (key, response.json())

    # ML-Quest の並びのままの 5 の節の異常の検知の問い 4 つと 7 の節の
    # 件数の上限. 出ない列の予測の問いと損得の問い
    view = client.get(url).json()
    shown = [q for q in view["questions"] if q["applies"]]
    anomaly = [(q["id"], q["kind"], q["required"], q["section"])
               for q in shown if q["id"].startswith(f"{part}.anomaly.")]
    assert anomaly == [
        (f"{part}.anomaly.label", "column", True, 5),
        (f"{part}.anomaly.id", "column", False, 5),
        (f"{part}.anomaly.columns", "columns", True, 5),
        (f"{part}.anomaly.score", "choice", True, 5),
        (f"{part}.anomaly.capacity", "number", True, 7),
    ]
    ids = [q["id"] for q in shown]
    assert f"{part}.target.column" not in ids and f"{part}.task" not in ids
    assert "action.decision" not in ids

    # センサの表の取り込みと, 列, 度合いの決め方, 件数の上限 (画面は文で
    # 送る) と指標の答え
    rows = [{"reading_id": f"r{i}", "temp": 20 + i % 5,
             "vibration": 0.1 * (i % 7), "memo": "x",
             "is_anomaly": 1 if i % 40 == 0 else None}
            for i in range(200)]
    pd.DataFrame(rows).to_csv(tmp_path / "sensors.csv", index=False)
    view = client.post(f"{url}/data",
                       json={"path": str(tmp_path / "sensors.csv")}).json()
    for key, value in [("anomaly.label", "is_anomaly"),
                       ("anomaly.id", "reading_id"),
                       ("anomaly.columns", ["temp", "vibration"]),
                       ("anomaly.score", "autoencoder"),
                       ("anomaly.capacity", "5"),
                       ("evaluation.metric", "average_precision")]:
        response = client.put(f"{url}/answers",
                              json={"id": f"{part}.{key}", "value": value})
        assert response.status_code == 200, (key, response.json())
    view = client.get(url).json()
    errors = [f for f in view["findings"] if f["level"] == "error"]
    assert errors == [], errors
    metric = next(q for q in view["questions"]
                  if q["id"] == f"{part}.evaluation.metric")
    assert {"average_precision", "precision_at_k", "loss"} <= {
        c["value"] for c in metric["choices"]}

    # 受け渡しの異常の検知の値と, 件数の上限だけの振り分け
    handoff = view["handoff"]
    assert handoff["anomaly"] == {
        "score": "autoencoder", "label": "is_anomaly", "id": "reading_id",
        "columns": ["temp", "vibration"], "capacity": 5, "k": 5,
    }
    assert handoff["data"]["task"] == "anomaly"
    assert handoff["data"]["drop"] == ["memo"]
    assert handoff["inference"]["decision"] == {"type": "triage",
                                                "capacity": 5}
    # ガードレール指標は渡すが, 推論の段階では数えない (確かめるのはユーザー)
    assert handoff["inference"]["guard"]["counted"] is None
    assert handoff["model"]["example"] == "tabular_autoencoder"
    assert handoff["training"]["monitor"] == "valid/average_precision"

    # 異常の検知の骨組みの書き出しと, data/ への入れた表のコピー
    assert view["exportable"] is True and view["export_error"] is None
    target = tmp_path / "anomaly"
    written = client.post(f"{url}/project", json={"path": str(target)})
    assert written.status_code == 200, written.json()
    assert {"train.py", "README.md", "configs/default/train.yaml",
            "data/sensors.csv"} <= set(written.json()["files"])
    config = yaml.safe_load((target / "configs" / "default" / "train.yaml")
                            .read_text(encoding="utf-8"))
    assert config["anomaly"]["capacity"] == 5
    assert config["anomaly"]["score"] == "autoencoder"
    assert config["experiment"]["name"] == "anomaly_autoencoder"
    readme = (target / "README.md").read_text(encoding="utf-8")
    assert "anomaly_scores.csv" in readme

    # 正解が無く距離の場合の, 問わない正解の列と指標と, 渡らない学習の値
    for key, value in [("target.source", "none"),
                       ("anomaly.score", "distance")]:
        view = client.put(f"{url}/answers",
                          json={"id": f"{part}.{key}", "value": value}).json()
    applies = {q["id"]: q["applies"] for q in view["questions"]}
    assert not applies[f"{part}.anomaly.label"]
    assert not applies[f"{part}.evaluation.metric"]
    handoff = view["handoff"]
    assert handoff is not None, view["handoff_error"]
    assert handoff["anomaly"]["label"] is None
    assert handoff["training"]["monitor"] is None
    assert handoff["model"]["example"] is None
    assert view["exportable"] is True, view["export_error"]


def test_uplift(client: TestClient, tmp_path: Path) -> None:
    """
    効果の見積もりで方策でなく今ある記録から集めるときに, 処置と結果の列,
    上位の割合と配る判断の問いが出て, 表を入れると受け渡しに効果の見積もり
    の値と配る数の上限の判断が渡り, 効果の見積もりの骨組みを書き出せること
    を確かめる関数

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
    # 見本の課題の役割の, 今ある記録からの効果の見積もりでの答え直し
    part = ml_quest.PART
    view = client.post("/api/problems",
                       json={"example": CLASSIFICATION_SAMPLE}).json()
    url = f"/api/problems/{view['id']}"
    for key, value in [("role", "effect"), ("unit", "row"),
                       ("output", "effect"),
                       ("target.source", "intervention"),
                       ("method", "scratch"), ("autonomous", False),
                       ("collect", "log"),
                       ("what", "クーポンで買う確率がどれだけ上がるか"),
                       ("baseline", "全員に配る")]:
        response = client.put(f"{url}/answers",
                              json={"id": f"{part}.{key}", "value": value})
        assert response.status_code == 200, (key, response.json())

    # ML-Quest の並びのままの 5 の節の効果の見積もりの問い 6 つ (効果の決め
    # 方は任意) と 8 の節の上位の割合. 出ない列の予測の問いと, 配る判断だけの意思決定の型
    view = client.get(url).json()
    shown = [q for q in view["questions"] if q["applies"]]
    uplift = [(q["id"], q["kind"], q["required"], q["section"])
              for q in shown if q["id"].startswith(f"{part}.uplift.")]
    assert uplift == [
        (f"{part}.uplift.treatment", "column", True, 5),
        (f"{part}.uplift.outcome", "column", True, 5),
        (f"{part}.uplift.outcome_kind", "choice", True, 5),
        (f"{part}.uplift.id", "column", False, 5),
        (f"{part}.uplift.columns", "columns", True, 5),
        (f"{part}.uplift.learner", "choice", False, 5),
        (f"{part}.uplift.k", "number", True, 8),
    ]
    ids = [q["id"] for q in shown]
    assert f"{part}.target.column" not in ids and f"{part}.task" not in ids
    assert "action.current" not in ids
    decision = next(q for q in shown if q["id"] == "action.decision")
    assert [c["value"] for c in decision["choices"]] == ["treat"]
    assert [f["key"] for f in decision["choices"][0]["fields"]] == ["budget"]
    metric = next(q for q in shown if q["id"] == f"{part}.evaluation.metric")
    assert "qini" in [c["value"] for c in metric["choices"]]
    assert "reward" not in [c["value"] for c in metric["choices"]]

    # 無作為に配った記録の表の取り込みと, 列, 上位の割合 (画面は文で送る),
    # 配る判断と指標の答え
    rows = [{"customer_id": f"c{i}", "age": 20 + i % 40,
             "visits": i % 9, "coupon": i % 2,
             "purchased": int((i * 7) % 10 < 3 + (i % 2) * (i % 9) // 3),
             "used": i % 2 * (i % 3 == 0)}
            for i in range(240)]
    pd.DataFrame(rows).to_csv(tmp_path / "coupons.csv", index=False)
    view = client.post(f"{url}/data",
                       json={"path": str(tmp_path / "coupons.csv")}).json()
    for key, value in [("uplift.treatment", "coupon"),
                       ("uplift.outcome", "purchased"),
                       ("uplift.outcome_kind", "binary"),
                       ("uplift.id", "customer_id"),
                       ("uplift.columns", ["age", "visits"]),
                       ("uplift.k", "0.3"),
                       ("evaluation.metric", "qini")]:
        response = client.put(f"{url}/answers",
                              json={"id": f"{part}.{key}", "value": value})
        assert response.status_code == 200, (key, response.json())
    response = client.put(f"{url}/answers",
                          json={"id": "action.decision",
                                "value": {"type": "treat", "budget": "50"}})
    assert response.status_code == 200, response.json()
    view = client.get(url).json()
    errors = [f for f in view["findings"] if f["level"] == "error"]
    assert errors == [], errors

    # 受け渡しの効果の見積もりの値と, 配る数の上限だけの判断
    handoff = view["handoff"]
    assert handoff["uplift"] == {
        "treatment": "coupon", "outcome": "purchased",
        "outcome_kind": "binary", "id": "customer_id",
        "columns": ["age", "visits"], "k": 0.3, "learner": "t_learner",
    }
    assert handoff["anomaly"] is None
    assert handoff["data"]["task"] == "uplift"
    assert handoff["data"]["split"] == "stratified"
    assert handoff["data"]["drop"] == ["used"]
    assert handoff["inference"]["decision"] == {"type": "treat",
                                                "budget": 50}
    # ガードレール指標は渡すが, 推論の段階では数えない (確かめるのはユーザー)
    assert handoff["inference"]["guard"]["counted"] is None
    assert handoff["model"]["example"] == "tabular_uplift"
    assert handoff["model"]["outputs"] == 1
    assert handoff["training"]["monitor"] == "valid/qini"

    # 効果の見積もりの骨組みの書き出しと, data/ への入れた表のコピー
    assert view["exportable"] is True and view["export_error"] is None
    target = tmp_path / "uplift"
    written = client.post(f"{url}/project", json={"path": str(target)})
    assert written.status_code == 200, written.json()
    assert {"train.py", "README.md", "configs/default/train.yaml",
            "data/coupons.csv"} <= set(written.json()["files"])
    config = yaml.safe_load((target / "configs" / "default" / "train.yaml")
                            .read_text(encoding="utf-8"))
    assert config["uplift"]["k"] == 0.3
    assert config["uplift"]["budget"] == 50
    assert config["experiment"]["name"] == "purchased_uplift"
    readme = (target / "README.md").read_text(encoding="utf-8")
    assert "uplift_estimator.json" in readme
    # README の文は ML-Quest が決めるので写さず, 同じ問題から ML-Quest が
    # 直に書き出した README と同じかを見る
    again = tmp_path / "uplift_again"
    copied = yaml.safe_load((target / "problem.yaml").read_text(encoding="utf-8"))
    ml_quest.make_project(copied, again, accept_errors=True)
    assert readme == (again / "README.md").read_text(encoding="utf-8")

    # 効果の決め方を S-learner にすると, 受け渡しの決め方とテンプレートが変わり,
    # 骨組みの学習のスクリプトの決め方も変わる. 推論パッケージは S-learner でも
    # 実験の inference/ に作る (処置の列を入力の終わりに足した 1 つの予測の
    # 推論パッケージ. ML-Inference のパッケージのバージョン 18)
    view = client.put(f"{url}/answers",
                      json={"id": f"{part}.uplift.learner",
                            "value": "s_learner"}).json()
    assert view["handoff"]["uplift"]["learner"] == "s_learner"
    assert view["handoff"]["model"]["example"] == "tabular_uplift_s"
    assert view["handoff"]["model"]["example"] in (
        ml_quest.MODEL_EXAMPLES.values())
    target = tmp_path / "uplift_s"
    written = client.post(f"{url}/project", json={"path": str(target)})
    assert written.status_code == 200, written.json()
    script = (target / "train.py").read_text(encoding="utf-8")
    assert 'LEARNER = "s_learner"' in script
    readme = (target / "README.md").read_text(encoding="utf-8")
    assert "inference/" in readme
    assert "効果の決め方が s_learner なので" not in script

    # 配る数の上限が 1 より小さいと確認に出て, 受け渡せないが書き出せる
    view = client.put(f"{url}/answers",
                      json={"id": "action.decision",
                            "value": {"type": "treat", "budget": "0"}}).json()
    assert any(f["id"].startswith("action.decision")
               for f in view["open_errors"]), view["open_errors"]
    assert view["exportable"] is True, view["export_error"]

    # 方策と答えると効果の見積もりの問いは要らなくなる
    view = client.put(f"{url}/answers", json={"id": f"{part}.autonomous",
                                             "value": True}).json()
    applies = {q["id"]: q["applies"] for q in view["questions"]}
    assert not any(applies[f"{part}.uplift.{key}"]
                   for key in ("treatment", "outcome", "columns", "k"))


def test_price(client: TestClient, tmp_path: Path) -> None:
    """
    効果の見積もりで今ある記録の値段を変えたと答えるときに, 値段, 売れた数,
    原価, 商品の id, 行の id の列と値段の判断の問いが出て, 表を入れると受け
    渡しに価格の最適化の値と値段の判断が渡り, 価格の最適化の骨組み
    を書き出せることを確かめる関数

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
    # 見本の課題の役割の, 今ある記録の価格の最適化での答え直し
    part = ml_quest.PART
    view = client.post("/api/problems",
                       json={"example": CLASSIFICATION_SAMPLE}).json()
    url = f"/api/problems/{view['id']}"
    for key, value in [("role", "effect"), ("unit", "row"),
                       ("output", "effect"),
                       ("target.source", "intervention"),
                       ("method", "scratch"), ("autonomous", False),
                       ("collect", "log"), ("varied", "price"),
                       ("what", "値段ごとの売れた数"),
                       ("baseline", "今の値段のまま")]:
        response = client.put(f"{url}/answers",
                              json={"id": f"{part}.{key}", "value": value})
        assert response.status_code == 200, (key, response.json())

    # ML-Quest の並びのままの 5 の節の価格の最適化の問い 6 つ. 出ない
    # 効果の見積もりと列の予測の問いと, 値段の判断だけの意思決定の型
    view = client.get(url).json()
    shown = [q for q in view["questions"] if q["applies"]]
    price = [(q["id"], q["kind"], q["required"], q["section"])
             for q in shown if q["id"].startswith(f"{part}.price.")]
    assert price == [
        (f"{part}.price.price", "column", True, 5),
        (f"{part}.price.units", "column", True, 5),
        (f"{part}.price.cost", "column", False, 5),
        (f"{part}.price.product", "column", False, 5),
        (f"{part}.price.id", "column", False, 5),
        (f"{part}.price.columns", "columns", True, 5),
    ]
    ids = [q["id"] for q in shown]
    assert not any(name.startswith(f"{part}.uplift.") for name in ids)
    assert f"{part}.target.column" not in ids and "action.current" not in ids
    decision = next(q for q in shown if q["id"] == "action.decision")
    assert [c["value"] for c in decision["choices"]] == ["price"]
    fields = decision["choices"][0]["fields"]
    assert [(f["key"], f.get("list", False)) for f in fields] == [
        ("candidates", True), ("max_change", False)]
    metric = next(q for q in shown if q["id"] == f"{part}.evaluation.metric")
    values = [c["value"] for c in metric["choices"]]
    assert "mae" in values and "loss" in values
    assert "qini" not in values and "reward" not in values

    # 試しに値段を変えた売れ行きの表の取り込みと, 列, 値段の判断 (画面は
    # 候補をカンマで区切った文で送る) と指標の答え
    rows = [{"record_id": f"r{i}", "product_id": f"p{i % 12}",
             "category": i % 3, "weekday": i % 7,
             "price": 100 * (1 + (i % 5 - 2) * 0.05),
             "units": 20 - (i % 5) * (1 + i % 3), "unit_cost": 60,
             "left": i % 4}
            for i in range(240)]
    pd.DataFrame(rows).to_csv(tmp_path / "sales.csv", index=False)
    view = client.post(f"{url}/data",
                       json={"path": str(tmp_path / "sales.csv")}).json()
    for key, value in [("price.price", "price"), ("price.units", "units"),
                       ("price.cost", "unit_cost"),
                       ("price.product", "product_id"),
                       ("price.id", "record_id"),
                       ("price.columns", ["category", "weekday"]),
                       ("evaluation.metric", "mae")]:
        response = client.put(f"{url}/answers",
                              json={"id": f"{part}.{key}", "value": value})
        assert response.status_code == 200, (key, response.json())
    response = client.put(f"{url}/answers", json={
        "id": "action.decision",
        "value": {"type": "price", "candidates": "-0.1, -0.05, 0, 0.05, 0.1",
                  "max_change": "0.1"}})
    assert response.status_code == 200, response.json()
    view = client.get(url).json()
    errors = [f for f in view["findings"] if f["level"] == "error"]
    assert errors == [], errors

    # 受け渡しの価格の最適化の値と, 候補と上限だけの値段の判断
    handoff = view["handoff"]
    assert handoff["price"] == {
        "price": "price", "units": "units", "cost": "unit_cost",
        "product": "product_id", "id": "record_id",
        "columns": ["category", "weekday"],
    }
    assert handoff["uplift"] is None
    assert handoff["data"]["task"] == "price"
    assert handoff["data"]["split"] == "stratified"
    assert handoff["data"]["known"] == ["category", "weekday", "price"]
    assert handoff["data"]["drop"] == ["left"]
    assert handoff["inference"]["decision"] == {
        "type": "price", "candidates": [-0.1, -0.05, 0, 0.05, 0.1],
        "max_change": 0.1}
    # ガードレール指標は渡すが, 推論の段階では数えない (確かめるのはユーザー)
    assert handoff["inference"]["guard"]["counted"] is None
    assert handoff["model"]["example"] == "tabular_price"
    assert handoff["model"]["outputs"] == 1
    assert handoff["training"]["monitor"] == "valid/mae"

    # 価格の最適化の骨組みの書き出しと, data/ への入れた表のコピー
    assert view["exportable"] is True and view["export_error"] is None
    target = tmp_path / "price"
    written = client.post(f"{url}/project", json={"path": str(target)})
    assert written.status_code == 200, written.json()
    assert {"train.py", "README.md", "configs/default/train.yaml",
            "data/sales.csv"} <= set(written.json()["files"])
    config = yaml.safe_load((target / "configs" / "default" / "train.yaml")
                            .read_text(encoding="utf-8"))
    assert config["price"]["candidates"] == [-0.1, -0.05, 0, 0.05, 0.1]
    assert config["price"]["max_change"] == 0.1
    assert config["experiment"]["name"] == "units_price"
    readme = (target / "README.md").read_text(encoding="utf-8")
    assert "price_estimator.json" in readme

    # 候補に今の値段 (0) が無いと確認に出て, 受け渡せないが書き出せる
    view = client.put(f"{url}/answers", json={
        "id": "action.decision",
        "value": {"type": "price", "candidates": "-0.1, 0.1",
                  "max_change": "0.1"}}).json()
    assert any(f["id"].startswith("action.decision")
               for f in view["open_errors"]), view["open_errors"]
    assert view["exportable"] is True, view["export_error"]

    # 配ったかと答え直すと価格の最適化の問いは要らなくなる
    view = client.put(f"{url}/answers", json={"id": f"{part}.varied",
                                             "value": "treat"}).json()
    applies = {q["id"]: q["applies"] for q in view["questions"]}
    assert not any(applies[f"{part}.price.{key}"]
                   for key in ("price", "units", "columns"))
    assert applies[f"{part}.uplift.treatment"]


def test_demand(client: TestClient, tmp_path: Path) -> None:
    """
    予測で正解の種類が先の期間の需要と答えるときに, 商品の id, 日付,
    売れた数, 在庫の数の列と学ぶ水準 (数の並び) と発注の判断の問いが出て,
    表を入れると受け渡しに需要の予測と発注の値と発注の判断が渡り, 需要の予測と
    発注の骨組みを書き出せることを確かめる関数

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
    # 見本の課題の役割の, 先の期間の需要の予測での答え直し
    part = ml_quest.PART
    view = client.post("/api/problems",
                       json={"example": CLASSIFICATION_SAMPLE}).json()
    url = f"/api/problems/{view['id']}"
    for key, value in [("role", "predict"), ("unit", "row"),
                       ("output", "distribution"), ("target.kind", "demand"),
                       ("target.source", "column"), ("method", "scratch"),
                       ("what", "先の 7 日の売れる数"),
                       ("baseline", "前の 7 日と同じ数を発注する")]:
        response = client.put(f"{url}/answers",
                              json={"id": f"{part}.{key}", "value": value})
        assert response.status_code == 200, (key, response.json())

    # ML-Quest の並びのままの 5 の節の需要の予測と発注の問い 8 つ (学ぶ
    # 水準は数の並び). 出ない列の予測の問いと, 発注の判断だけの意思決定の型
    view = client.get(url).json()
    shown = [q for q in view["questions"] if q["applies"]]
    demand = [(q["id"], q["kind"], q["required"], q["section"])
              for q in shown if q["id"].startswith(f"{part}.demand.")]
    assert demand == [
        (f"{part}.demand.product", "column", True, 5),
        (f"{part}.demand.date", "column", True, 5),
        (f"{part}.demand.units", "column", True, 5),
        (f"{part}.demand.stock", "column", False, 5),
        (f"{part}.demand.id", "column", False, 5),
        (f"{part}.demand.columns", "columns", False, 5),
        (f"{part}.demand.horizon", "number", False, 5),
        (f"{part}.demand.levels", "numbers", False, 5),
    ]
    ids = [q["id"] for q in shown]
    assert f"{part}.target.column" not in ids and "action.current" not in ids
    decision = next(q for q in shown if q["id"] == "action.decision")
    assert [c["value"] for c in decision["choices"]] == ["order"]
    fields = decision["choices"][0]["fields"]
    assert [f["key"] for f in fields] == [
        "shortage_cost", "holding_cost", "max_order"]

    # 商品ごとの日ごとの売れた数の記録の取り込みと, 列, 期間と発注の判断と
    # 指標の答え
    rows = [{"record_id": f"r{i}", "product_id": f"p{i % 4}",
             "date": f"2026-01-{1 + i // 4:02d}", "category": i % 4 % 2,
             "units": 3 + i % 5, "stock": 2, "waste": i % 3}
            for i in range(4 * 28)]
    pd.DataFrame(rows).to_csv(tmp_path / "daily.csv", index=False)
    view = client.post(f"{url}/data",
                       json={"path": str(tmp_path / "daily.csv")}).json()
    for key, value in [("demand.product", "product_id"),
                       ("demand.date", "date"), ("demand.units", "units"),
                       ("demand.stock", "stock"),
                       ("demand.id", "record_id"),
                       ("demand.columns", ["category"]),
                       ("demand.horizon", "7"),
                       ("evaluation.metric", "loss")]:
        response = client.put(f"{url}/answers",
                              json={"id": f"{part}.{key}", "value": value})
        assert response.status_code == 200, (key, response.json())
    response = client.put(f"{url}/answers", json={
        "id": "action.decision",
        "value": {"type": "order", "shortage_cost": "3",
                  "holding_cost": "1", "max_order": "60"}})
    assert response.status_code == 200, response.json()

    # 学ぶ水準は画面がカンマで区切った文で送り, 数の並びで保存する. 末尾の
    # カンマ, 続いたカンマ, 読点はエラーで, 答えは変えない. 読点のときは
    # 半角のカンマで区切るよう伝える. 空白だけなら消す
    levels = f"{part}.demand.levels"
    response = client.put(f"{url}/answers",
                          json={"id": levels, "value": "0.1, 0.9"})
    assert response.status_code == 200, response.json()
    for text, message in [("0.1, 0.9, ", "空の要素"), ("0.1, , 0.9", "空の要素"),
                          ("0.1、0.9", "半角のカンマで区切って")]:
        response = client.put(f"{url}/answers",
                              json={"id": levels, "value": text})
        assert response.status_code == 400, (text, response.json())
        assert message in response.json()["detail"], response.json()
    view = client.get(url).json()
    saved = next(q for q in view["questions"] if q["id"] == levels)
    assert saved["value"] == [0.1, 0.9]
    errors = [f for f in view["findings"] if f["level"] == "error"]
    assert errors == [], errors

    # 受け渡しの需要の予測と発注の値 (水準に 0.5 と τ = 3 / (3 + 1) を
    # 足す) と, 損と上限だけの発注の判断
    handoff = view["handoff"]
    assert handoff["demand"] == {
        "product": "product_id", "date": "date", "units": "units",
        "stock": "stock", "id": "record_id", "columns": ["category"],
        "horizon": 7, "levels": [0.1, 0.5, 0.75, 0.9],
    }
    assert handoff["price"] is None and handoff["uplift"] is None
    assert handoff["data"]["task"] == "demand"
    assert handoff["data"]["split"] == "time"
    assert handoff["data"]["known"] == ["category"]
    assert handoff["data"]["drop"] == ["waste"]
    assert handoff["inference"]["decision"] == {
        "type": "order", "shortage_cost": 3, "holding_cost": 1,
        "max_order": 60}
    # ガードレール指標は渡すが, 推論の段階では数えない (確かめるのはユーザー)
    assert handoff["inference"]["guard"]["counted"] is None
    assert handoff["model"]["example"] == "tabular_demand"
    assert handoff["model"]["outputs"] == 4
    assert handoff["training"]["monitor"] == "valid/loss"

    # 需要の予測と発注の骨組みの書き出しと, data/ への入れた表のコピー
    assert view["exportable"] is True and view["export_error"] is None
    target = tmp_path / "demand"
    written = client.post(f"{url}/project", json={"path": str(target)})
    assert written.status_code == 200, written.json()
    assert {"train.py", "README.md", "configs/default/train.yaml",
            "data/daily.csv"} <= set(written.json()["files"])
    config = yaml.safe_load((target / "configs" / "default" / "train.yaml")
                            .read_text(encoding="utf-8"))
    assert config["order"] == {"shortage_cost": 3, "holding_cost": 1,
                               "max_order": 60}
    assert config["demand"]["levels"] == [0.1, 0.5, 0.75, 0.9]
    assert config["experiment"]["name"] == "units_demand"
    readme = (target / "README.md").read_text(encoding="utf-8")
    assert "demand_estimator.json" in readme

    # 水準の答えを消すと (画面は空白だけの欄を null で送る), 既定の水準に戻る
    view = client.put(f"{url}/answers",
                      json={"id": levels, "value": None}).json()
    assert view["handoff"]["demand"]["levels"] == [0.1, 0.25, 0.5, 0.75,
                                                   0.9]

    # 損が 0 だと確認に出て, 受け渡せないが書き出せる
    view = client.put(f"{url}/answers", json={
        "id": "action.decision",
        "value": {"type": "order", "shortage_cost": "3",
                  "holding_cost": "0", "max_order": "60"}}).json()
    assert any(f["id"].startswith("action.decision")
               for f in view["open_errors"]), view["open_errors"]
    assert view["exportable"] is True, view["export_error"]

    # 表の列と答え直すと需要の予測と発注の問いは要らなくなる
    view = client.put(f"{url}/answers", json={"id": f"{part}.target.kind",
                                             "value": "column"}).json()
    applies = {q["id"]: q["applies"] for q in view["questions"]}
    assert not any(applies[f"{part}.demand.{key}"]
                   for key in ("product", "date", "units", "levels"))
    assert applies[f"{part}.target.column"]


def test_guard_counted(client: TestClient) -> None:
    """
    守る指標の数える量の問いが 7 の節に意思決定の型で絞った選択肢で出て,
    受け渡しの守る指標に counted として渡ることを確かめる関数

    Parameters
    ----------
    client: TestClient
        ユーザー

    Returns
    ----------
    None
    """
    # 選ぶ意思決定の見本は, 7 の節の ML-Quest の並びのまま問いが出る
    view = client.post("/api/problems",
                       json={"example": CLASSIFICATION_SAMPLE}).json()
    url = f"/api/problems/{view['id']}"
    shown = [q for q in view["questions"] if q["applies"]]
    seven = [q["id"] for q in shown if q["section"] == 7]
    order = [q["id"] for q in ml_quest.questions(ml_quest.example_problem(
        CLASSIFICATION_SAMPLE)) if q["applies"] and q["section"] == 7]
    assert seven == order and "issue.guard.counted" in seven
    counted = next(q for q in shown if q["id"] == "issue.guard.counted")
    values = [choice["value"] for choice in counted["choices"]]
    assert values == [*ml_quest.GUARD_COUNTS["select"], "none"]

    # 量を選ぶと受け渡しに名前で渡り, 指さないと None
    assert view["handoff"]["inference"]["guard"]["counted"] is None
    view = client.put(f"{url}/answers",
                      json={"id": "issue.guard.counted",
                            "value": "selected"}).json()
    errors = [f for f in view["findings"] if f["level"] == "error"]
    assert errors == [], errors
    guard = view["handoff"]["inference"]["guard"]
    assert guard["counted"] == "selected"

    # 割合の量では, しきい値 (2 の節の 5 件) を 0 から 1 で書くよう出る
    view = client.put(f"{url}/answers",
                      json={"id": "issue.guard.counted",
                            "value": "selected_hit_rate"}).json()
    assert "issue.guard.line" in [f["id"] for f in view["findings"]
                                  if f["level"] == "error"]

    # 型に無い量は確認に出る (文は ML-Quest のまま)
    view = client.put(f"{url}/answers", json={"id": "issue.guard.counted",
                                             "value": "shortage"}).json()
    assert "issue.guard.counted" in [f["id"] for f in view["findings"]
                                     if f["level"] == "error"]


def test_items_dataset(client: TestClient, tmp_path: Path) -> None:
    """
    ML-EDA のバージョン 2 のデータセットのディレクトリを入れ, 通知と骨組みの
    書き出しを確かめる関数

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
    # 合成の撮影と点群, 画像と領域からバージョン 2 のデータセット
    # (テスト用なし. ML-EDA と Pillow は ml-quest[data] の依存なので飛ばさない)
    split = {"method": "random", "valid": 0.25, "seed": 0}
    synthetic.write_shape_captures(tmp_path / "raw_c", count=6, views=3,
                                   size=(16, 16), points=64)
    ml_eda.export_capture_clouds(
        tmp_path / "raw_c" / "captures", tmp_path / "raw_c" / "clouds",
        tmp_path / "clouds", split=split
    )
    synthetic.write_image_masks(tmp_path / "raw_m", count=6, size=(16, 16))
    ml_eda.export_image_masks(
        tmp_path / "raw_m" / "images", tmp_path / "raw_m" / "masks",
        tmp_path / "masks", split={"method": "random", "valid": 0.0,
                                   "seed": 0},
        classes={0: "background", 1: "circle", 2: "square"}
    )

    # 点群の問題に点群のデータセット: 読み方は items, 概要は空で件数
    view = client.post("/api/problems", json={"name": "形"}).json()
    url = f"/api/problems/{view['id']}"
    client.put(f"{url}/answers", json={"id": "ml.use", "value": True})
    for key, value in cloud_answers().items():
        response = client.put(f"{url}/answers",
                              json={"id": key, "value": value})
        assert response.status_code == 200, (key, response.json())
    view = client.post(f"{url}/data",
                       json={"path": str(tmp_path / "clouds")}).json()
    saved = ml_quest.load_problem(tmp_path / "home" / "problems"
                                  / view["id"] / "problem.yaml")
    assert saved["data"]["loader"] == "items"
    assert Path(saved["data"]["source"], "dataset.yaml").is_file()
    found = client.get(f"{url}/insight").json()
    assert found["overview"] is None and found["suggestions"] == []
    assert [f["level"] for f in found["findings"]] == ["info"]
    assert "point_cloud" in found["findings"][0]["message"]

    # 書き出すとデータセットを data/ に写して読む
    assert view["exportable"] is True and view["export_error"] is None
    target = tmp_path / "project"
    result = client.post(f"{url}/project", json={"path": str(target)})
    assert result.status_code == 200, result.json()
    assert {"train.py", "README.md", "configs/default/train.yaml"} <= set(
        result.json()["files"]
    )
    assert (target / "data" / "clouds" / "dataset.yaml").is_file()
    config = yaml.safe_load((target / "configs" / "default" / "train.yaml")
                            .read_text(encoding="utf-8"))
    assert config["data"]["dataset"] == "data/clouds"

    # 種類の違うデータセット (検証用の分割も無い) はエラーと警告
    view = client.post(f"{url}/data",
                       json={"path": str(tmp_path / "masks")}).json()
    assert view["exportable"] is False
    assert view["export_error"]
    levels = [f["level"] for f in client.get(f"{url}/insight").json()[
        "findings"
    ]]
    assert levels == ["info", "error", "warning"]
    refused = client.post(f"{url}/project",
                          json={"path": str(tmp_path / "never")})
    assert refused.status_code == 400
    assert refused.json()["detail"] == view["export_error"]


def write_segment_sounds(folder: Path) -> None:
    """
    短い無音の WAV と, 区間の表 segments.csv のフォルダを書く関数

    Parameters
    ----------
    folder: Path
        書く場所 (無ければ作る)

    Returns
    ----------
    None
    """
    # 1 秒の 16 kHz の無音を 6 件. 区間は 2 種類で, 区間の無い音声もある
    folder.mkdir(parents=True)
    lines = ["file_name,start,end,label"]
    for number in range(6):
        with wave.open(str(folder / f"{number}.wav"), "wb") as sound:
            sound.setnchannels(1)
            sound.setsampwidth(2)
            sound.setframerate(16000)
            sound.writeframes(b"\x00\x00" * 16000)
        if number % 3:
            label = "talk" if number % 2 else "music"
            lines.append(f"{number}.wav,0.2,0.6,{label}")
    (folder / "segments.csv").write_text("\n".join(lines) + "\n",
                                         encoding="utf-8")


def test_segments_from_audio(client: TestClient, tmp_path: Path) -> None:
    """
    音声のフォルダを入れたときだけ出力の形「時間の区間」と指標
    segment_error を選べ, 書き出した問題からレシピの下書きと勧めるテンプレートが
    出ることを確かめる関数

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
    # 出力の形と正解の種類の選択肢 (値の並び)
    part = ml_quest.PART

    def choices(view: dict[str, Any], question: str) -> list[str]:
        found = next(q for q in view["questions"] if q["id"] == question)
        return [item["value"] for item in found["choices"]]

    # 表のデータでは, 時間の区間を出力の形にも正解の種類にも出さない
    table = tmp_path / "table.csv"
    table.write_text("a,b,y\n1,2,0\n3,4,1\n5,6,0\n7,8,1\n",
                     encoding="utf-8")
    view = client.post("/api/problems",
                       json={"example": CLASSIFICATION_SAMPLE}).json()
    url = f"/api/problems/{view['id']}"
    view = client.post(f"{url}/data", json={"path": str(table)}).json()
    assert "segments" not in choices(view, f"{part}.output")
    assert "segments" not in choices(view, f"{part}.target.kind")

    # 音声のフォルダでは出す. 名前は ML-Quest の OUTPUT_NAMES
    folder = tmp_path / "sounds"
    write_segment_sounds(folder)
    view = client.post("/api/problems",
                       json={"example": CLASSIFICATION_SAMPLE}).json()
    url = f"/api/problems/{view['id']}"
    view = client.post(f"{url}/data", json={"path": str(folder)}).json()
    assert "segments" in choices(view, f"{part}.output")
    assert "segments" in choices(view, f"{part}.target.kind")
    label = next(
        item["label"] for item in next(
            q for q in view["questions"] if q["id"] == f"{part}.output"
        )["choices"] if item["value"] == "segments"
    )
    assert label.startswith(ml_quest.OUTPUT_NAMES["segments"])

    # 区間を出す答え. 区間は読み込みが segments.csv から作る列
    columns = [str(name) for name in ml_eda.load_data(folder).frame.columns]
    assert "segments" in columns
    for key, value in [
        ("information.columns", columns),
        (f"{part}.target.kind", "segments"), (f"{part}.output", "segments"),
        (f"{part}.target.column", "segments"),
        ("information.known",
         [name for name in columns if name != "segments"]),
        ("information.forbidden", []), (f"{part}.method", "partial"),
        (f"{part}.evaluation.metric", "segment_error"),
    ]:
        response = client.put(f"{url}/answers",
                              json={"id": key, "value": value})
        assert response.status_code == 200, (key, response.json())
    view = client.get(url).json()
    assert "segment_error" in choices(view, f"{part}.evaluation.metric")
    errors = [f for f in view["findings"] if f["level"] == "error"]
    assert errors == [] and view["ready"] is True, errors

    # 勧めるテンプレートは学習済みの音声のモデルに刻みごとの頭を置いた例
    assert view["skeleton_type"] == "assembly"
    assert view["handoff"]["model"]["example"] == "pretrained_audio_segments"
    assert view["handoff"]["model"]["target_kind"] == "segments"

    # 書き出した問題のレシピの下書き (データの分析の段階が読む) は, 区間を
    # 刻みごとのクラスにする手順と, 長さをそろえる 1 件ごとの前処理
    assert view["exportable"] is True, view["export_error"]
    target = tmp_path / "project"
    written = client.post(f"{url}/project", json={"path": str(target)})
    assert written.status_code == 200, written.json()
    start = ml_quest.recipe_from(
        ml_quest.load_problem(target / "problem.yaml")
    )
    recipe = start["recipe"]
    assert recipe["target"] == "segments"
    assert recipe["target_steps"] == [{"op": "segment_frames"}]
    last = recipe["item_steps"][-1]
    assert last["op"] == "pretrained_feature_extractor"
    assert last["seconds"] > 0
    # そろえる秒を音声の長さに合わせて変えるよう, 通知に出る. 手順と引数は,
    # 英字でなく画面の名前で呼ぶ
    assert any("「学習済みのモデルの特徴の抽出」の「長さの秒数」" in note
               for note in start["notes"])


def write_denoise_sounds(folder: Path) -> None:
    """
    雑音の入った音声と雑音の無い正解の音声, 正解の表 metadata.csv の
    フォルダを書く関数

    Parameters
    ----------
    folder: Path
        書く場所 (無ければ作る)

    Returns
    ----------
    None
    """
    # 0.5 秒の 16 kHz の無音を 6 組. 雑音の入った音声は noisy/ に, 正解の
    # 音声は clean/ に置き, 列 clean に正解のフォルダからの相対パスを書く
    lines = ["file_name,clean"]
    for name in ("noisy", "clean"):
        (folder / name).mkdir(parents=True)
    for number in range(6):
        for name in ("noisy", "clean"):
            path = folder / name / f"{number}.wav"
            with wave.open(str(path), "wb") as sound:
                sound.setnchannels(1)
                sound.setsampwidth(2)
                sound.setframerate(16000)
                sound.writeframes(b"\x00\x00" * 8000)
        lines.append(f"noisy/{number}.wav,clean/{number}.wav")
    (folder / "metadata.csv").write_text("\n".join(lines) + "\n",
                                         encoding="utf-8")


def test_denoise_from_audio(client: TestClient, tmp_path: Path) -> None:
    """
    音声のフォルダを入れたときだけ出力の形と正解の種類に「音声」を選べ,
    雑音を除く答えで指標 si_sdr が既定になり, 書き出した問題から
    レシピの下書きと勧めるテンプレートが出ることを確かめる関数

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
    # 出力の形と正解の種類の選択肢 (値の並び)
    part = ml_quest.PART

    def choices(view: dict[str, Any], question: str) -> list[str]:
        found = next(q for q in view["questions"] if q["id"] == question)
        return [item["value"] for item in found["choices"]]

    # 表のデータでは, 音声を出力の形にも正解の種類にも出さない
    table = tmp_path / "table.csv"
    table.write_text("a,b,y\n1,2,0\n3,4,1\n5,6,0\n7,8,1\n",
                     encoding="utf-8")
    view = client.post("/api/problems",
                       json={"example": CLASSIFICATION_SAMPLE}).json()
    url = f"/api/problems/{view['id']}"
    view = client.post(f"{url}/data", json={"path": str(table)}).json()
    assert "audio" not in choices(view, f"{part}.output")
    assert "audio" not in choices(view, f"{part}.target.kind")

    # 音声のフォルダでは出す. 名前は ML-Quest の OUTPUT_NAMES
    folder = tmp_path / "sounds"
    write_denoise_sounds(folder)
    view = client.post("/api/problems",
                       json={"example": CLASSIFICATION_SAMPLE}).json()
    url = f"/api/problems/{view['id']}"
    view = client.post(f"{url}/data", json={"path": str(folder)}).json()
    assert "audio" in choices(view, f"{part}.output")
    assert "audio" in choices(view, f"{part}.target.kind")
    label = next(
        item["label"] for item in next(
            q for q in view["questions"] if q["id"] == f"{part}.output"
        )["choices"] if item["value"] == "audio"
    )
    assert label.startswith(ml_quest.OUTPUT_NAMES["audio"])

    # 雑音を除く答え. 正解の音声の場所は列 clean にあり, 正解に指された
    # 音声は入力の件にならない
    loaded = ml_eda.load_data(folder).frame
    columns = [str(name) for name in loaded.columns]
    assert "clean" in columns and len(loaded) == 6
    for key, value in [
        ("information.columns", columns),
        (f"{part}.target.kind", "audio"), (f"{part}.output", "audio"),
        (f"{part}.target.column", "clean"),
        ("information.known",
         [name for name in columns if name != "clean"]),
        ("information.forbidden", []), (f"{part}.method", "scratch"),
    ]:
        response = client.put(f"{url}/answers",
                              json={"id": key, "value": value})
        assert response.status_code == 200, (key, response.json())
    view = client.get(url).json()
    # 最良を選ぶ指標の選択肢の先頭 (既定) は SI-SDR で, loss も選べる
    assert choices(view, f"{part}.evaluation.metric")[:2] == ["si_sdr",
                                                              "loss"]
    response = client.put(
        f"{url}/answers",
        json={"id": f"{part}.evaluation.metric", "value": "si_sdr"},
    )
    assert response.status_code == 200, response.json()
    view = response.json()
    errors = [f for f in view["findings"] if f["level"] == "error"]
    assert errors == [] and view["ready"] is True, errors

    # 勧めるテンプレートは一から学ぶ雑音の除去の例
    assert view["skeleton_type"] == "assembly"
    assert view["handoff"]["model"]["example"] == "denoise_audio"
    assert view["handoff"]["model"]["target_kind"] == "audio"

    # 書き出した問題のレシピの下書き (データの分析の段階が読む) は, 正解の
    # 音声を入力にそろえる手順と, 正解の音声ごとの分割と, 長さを 4 秒に
    # そろえる 1 件ごとの前処理
    assert view["exportable"] is True, view["export_error"]
    target = tmp_path / "project"
    written = client.post(f"{url}/project", json={"path": str(target)})
    assert written.status_code == 200, written.json()
    start = ml_quest.recipe_from(
        ml_quest.load_problem(target / "problem.yaml")
    )
    recipe = start["recipe"]
    assert recipe["target"] == "clean"
    assert recipe["target_steps"] == [{"op": "align_audio"}]
    assert (recipe["split"]["method"], recipe["split"]["column"]) == (
        "group", "clean"
    )
    assert [step["op"] for step in recipe["item_steps"]] == [
        "resample", "mix_channels", "fix_length"
    ]
    assert recipe["item_steps"][-1]["seconds"] == 4


def fake_describe(
    names: list[str], check: bool = True
) -> list[dict[str, Any]]:
    """
    ML-Found の describe_requirements の代わりの関数

    Parameters
    ----------
    names: list[str]
        機能の名前
    check: bool = True
        入っているかを確かめるか (画面からは False のはず)

    Returns
    ----------
    entries: list[dict[str, Any]]
        機能ごとの説明 (rl は pip, それ以外は公式の手順)
    """
    # 確かめないで呼ばれること. 知らない名前は登録簿と同じくエラー
    assert check is False
    entries: list[dict[str, Any]] = []
    for name in names:
        if name == "ros2":
            raise ValueError("機能 ros2 は登録されていません")
        pip = name == "rl"
        entries.append({
            "name": name, "description": f"{name} の説明",
            "checks": [], "match": "all", "available": None,
            "install": {
                "kind": "pip" if pip else "guide",
                "command": 'pip install "gymnasium>=1.0"' if pip else None,
                "extra_command": None,
                "url": f"https://example.org/{name}",
            },
            "note": None if pip else "公式の手順で入れる",
        })

    return entries


def test_requires_and_policy(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """
    要る機能を答えの途中から返し, ML-Found があれば入れ方を添え, 方策の
    守りを受け渡すことを確かめる関数

    Parameters
    ----------
    client: TestClient
        ユーザー
    monkeypatch: pytest.MonkeyPatch
        ML-Found の有無を差し替えるツール

    Returns
    ----------
    None
    """
    # ML-Found が無い場合 (この環境の既定)
    monkeypatch.setattr(api, "FOUND", {})
    monkeypatch.setitem(sys.modules, "ml_found", None)
    part = ml_quest.PART
    examples = list(ml_quest.EXAMPLES)
    view = client.post("/api/problems",
                       json={"example": examples[0]}).json()
    assert view["requires"] == []
    url = f"/api/problems/{view['id']}"

    # 効果の見積もりでシミュレータと答えた途中 (まだ渡せない) から出る
    for key, value in [("role", "effect"), ("collect", "simulator"),
                       ("simulator", "mujoco")]:
        view = client.put(f"{url}/answers",
                          json={"id": f"{part}.{key}", "value": value}).json()
    assert view["ready"] is False
    assert [item["name"] for item in view["requires"]] == ["rl", "mujoco"]
    first = view["requires"][0]
    assert first["source"] == "ml_quest" and first["install"] is None
    assert "Gymnasium" in first["label"] and "「学習の準備」" in first["note"]

    # 残りに答えると, 受け渡しに要る機能と守りが乗る (行動の範囲と止める
    # 条件は名前と数の並び)
    limits = ("# 各関節の速さは毎秒 0.5 rad まで\n行動の下限: -0.5, -0.5\n"
              "行動の上限: 0.5, 0.5")
    stop = "# 腕の先が台の上 0 から 0.3 m を出たら\n観測の上限: , 0.3"
    answers: list[tuple[str, Any]] = [("unit", "row"), ("output", "effect"),
               ("target.source", "intervention"), ("method", "scratch"),
               ("what", "試しの出力"),
               ("baseline", "今のやり方"), ("evaluation.metric", "reward"),
               ("autonomous", True),
               ("policy.action_limits", limits),
               ("policy.stop", stop),
               ("policy.fallback", "handover"),
               ("policy.approver", "設備の責任者")]
    for key, value in answers:
        response = client.put(f"{url}/answers",
                              json={"id": f"{part}.{key}", "value": value})
        assert response.status_code == 200, (key, response.json())
    view = response.json()
    assert view["ready"] is True, view["handoff_error"]
    assert view["handoff"]["requires"] == ["rl", "mujoco"]
    assert view["handoff"]["policy"] == {
        "action_limits": limits, "stop": stop,
        "fallback": "handover", "fallback_action": None,
        "safety_key": "cost", "approver": "設備の責任者", "env_id": None,
    }

    # 環境の登録名を答えると受け渡しの方策とファイルに入り (骨組みはそこ
    # から読む), 形が違えば直すところになる. 空に戻すと None
    env_id = f"{part}.env_id"
    question = {item["id"]: item for item in view["questions"]}[env_id]
    assert question["applies"] and not question["required"]
    view = client.put(f"{url}/answers",
                      json={"id": env_id, "value": " Hopper-v5 "}).json()
    assert view["handoff"]["policy"]["env_id"] == "Hopper-v5"
    assert "Hopper-v5" in client.get(f"{url}/download").text
    view = client.put(f"{url}/answers",
                      json={"id": env_id, "value": "Hopper v5"}).json()
    assert view["ready"] is False
    assert any(item["id"] == env_id and item["level"] == "error"
               for item in view["findings"])
    view = client.put(f"{url}/answers",
                      json={"id": env_id, "value": None}).json()
    assert view["handoff"]["policy"]["env_id"] is None

    # ML-Found があれば入れ方を添える (登録簿に無い名前は補足のまま)
    module = types.ModuleType("ml_found")
    module.describe_requirements = fake_describe  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "ml_found", module)
    monkeypatch.setattr(api, "FOUND", {})
    view = client.put(f"{url}/answers",
                      json={"id": f"{part}.ros2", "value": True}).json()
    items = {item["name"]: item for item in view["requires"]}
    assert list(items) == ["rl", "mujoco", "ros2"]
    assert items["rl"]["source"] == "ml_found"
    assert items["rl"]["install"]["command"] == 'pip install "gymnasium>=1.0"'
    assert items["mujoco"]["install"]["kind"] == "guide"
    assert items["mujoco"]["note"] == "公式の手順で入れる"
    assert items["ros2"]["source"] == "ml_quest"

    # 方策でなくすると守りは渡さない. シミュレータで試して集める効果の
    # 見積もりは方策のときだけテンプレートがあるので, 方策をやめると受け渡しごと
    # 作らない
    view = client.put(f"{url}/answers",
                      json={"id": f"{part}.autonomous",
                            "value": False}).json()
    assert view["handoff"] is None
    assert [item["name"] for item in view["requires"]] == ["rl", "mujoco"]


def test_check_data(client: TestClient, tmp_path: Path) -> None:
    """
    手元のデータを入れる前の確認が, 読めない理由, 使わないもの, 時間と
    メモリの目安を返し, 何もコピーしないことを確認する関数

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
    # 圧縮ファイルは読めない. 理由と直し方が ML-EDA の文で出て, 目安は無い
    archive = tmp_path / "images.zip"
    archive.write_bytes(b"PK\x05\x06" + b"\0" * 18)
    found = client.post("/api/data/check", json={"path": str(archive)})
    assert found.status_code == 200
    body = found.json()
    assert body["readable"] is False and body["seconds"] is None
    assert body["reason"].startswith("images.zip は圧縮ファイル")

    # 表は大きさから時間とメモリの目安
    table = tmp_path / "shop.csv"
    pd.DataFrame({"a": range(1000), "b": range(1000)}).to_csv(table,
                                                              index=False)
    body = client.post("/api/data/check", json={"path": str(table)}).json()
    size = table.stat().st_size
    assert body["readable"] is True and body["bytes"] == size
    assert body["seconds"] == [size / rate for rate in api.TABLE_RATES]
    assert body["memory"] == [size * f for f in api.MEMORY_FACTORS]

    # 列の多い表 (見出しだけで 64 KB を超える) も, データの行があれば読める
    wide = tmp_path / "wide.csv"
    count = 8000
    wide.write_text(",".join(f"feature_{i:06d}" for i in range(count))
                    + "\n" + ",".join(["1"] * count) + "\n",
                    encoding="utf-8")
    body = client.post("/api/data/check", json={"path": str(wide)}).json()
    assert body["readable"] is True, body["reason"]

    # 画像のフォルダに置いた, ラベルの列を持たない表は使わないと通知し,
    # 目安はファイルの数から (ファイルとラベルの列を持つ表は, ML-EDA の
    # バージョンによってはラベルに使われるため, このテストでは置かない)
    photos = tmp_path / "photos"
    photos.mkdir()
    for index in range(3):
        (photos / f"{index}.png").write_bytes(b"\x89PNG\r\n\x1a\n")
    (photos / "memo.csv").write_text("a,b\n1,2\n", encoding="utf-8")
    body = client.post("/api/data/check", json={"path": str(photos)}).json()
    assert body["readable"] is True and body["memory"] is None
    assert body["notes"][0].startswith(
        "表のファイル 1 個 (memo.csv) は使っていません。"
    )
    assert body["seconds"] == [
        max(4 * each, body["bytes"] / rate)
        for each, rate in zip(api.ITEM_SECONDS, api.TABLE_RATES, strict=True)
    ]

    # 無い場所と相対パスは 400. 保存場所には何もコピーしない
    none = client.post("/api/data/check",
                       json={"path": str(tmp_path / "none.csv")})
    assert none.status_code == 400
    relative = client.post("/api/data/check", json={"path": "data.csv"})
    assert relative.status_code == 400
    assert not list((tmp_path / "home").rglob("*.csv"))


def test_check_data_large_files(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """
    1 件が大きいファイルの集まりでは, 時間の目安を件数でなく大きさから
    出すことを確認する関数 (4 MB の写真 300 枚で, 件数からだと 1〜3 秒)

    Parameters
    ----------
    client: TestClient
        ユーザー
    monkeypatch: pytest.MonkeyPatch
        ML-EDA の確認を, 大きな写真のフォルダの値を返すものに替える
    tmp_path: Path
        一時ディレクトリ

    Returns
    ----------
    None
    """
    # 1.2 GB を 1 秒に 10 MB, 2 MB で読むので 120 秒と 600 秒
    size = 300 * 4_000_000

    def photos(path: Any) -> dict:
        return {"readable": True, "reason": None, "notes": [], "bytes": size,
                "files": 300, "truncated": False, "loader": "image_folder"}

    monkeypatch.setattr(ml_eda, "check_place", photos)
    body = client.post("/api/data/check",
                       json={"path": str(tmp_path)}).json()
    assert body["seconds"] == [size / rate for rate in api.TABLE_RATES]
    assert body["seconds"] == [120, 600]
    assert body["memory"] is None


def test_data_check_not_blocking(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """
    大きなデータの確認に時間がかかっている間も, 他の API が返ることを
    確認する関数

    Parameters
    ----------
    client: TestClient
        ユーザー
    monkeypatch: pytest.MonkeyPatch
        ML-EDA の確認を, 合図まで待つものに替える
    tmp_path: Path
        一時ディレクトリ

    Returns
    ----------
    None
    """
    # 確認が待っている間に /api/info を呼ぶ. 確認がイベントループを止めて
    # いれば, info は確認が終わるまで返らない
    started = threading.Event()
    release = threading.Event()
    real = ml_eda.check_place

    def slow(path: Any) -> dict:
        started.set()
        release.wait(10)
        return real(path)

    monkeypatch.setattr(ml_eda, "check_place", slow)
    table = tmp_path / "shop.csv"
    table.write_text("a,b\n1,2\n", encoding="utf-8")
    # with で 1 つのイベントループを共有する (無いと要求ごとに別のループ)
    with client, ThreadPoolExecutor(1) as pool:
        waiting = pool.submit(client.post, "/api/data/check",
                              json={"path": str(table)})
        assert started.wait(5)
        assert client.get("/api/info").status_code == 200
        assert not waiting.done()
        release.set()
        assert waiting.result(10).json()["readable"] is True

def test_browse(client: TestClient, tmp_path: Path) -> None:
    """
    ディレクトリの中身を, プロジェクトとデータセットの目印付きで返すことを
    確かめる関数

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
    # ML-Found のプロジェクトの形のディレクトリ
    (tmp_path / "p" / "configs" / "default").mkdir(parents=True)
    (tmp_path / "p" / "configs" / "default" / "train.yaml").write_text(
        "{}", encoding="utf-8"
    )
    # dataset.yaml を持つディレクトリ (ML-EDA のデータセット)
    (tmp_path / "d").mkdir()
    (tmp_path / "d" / "dataset.yaml").write_text("{}", encoding="utf-8")
    listing = client.get("/api/browse", params={"path": str(tmp_path)})
    entries = {e["name"]: e for e in listing.json()["entries"]}
    assert entries["p"]["project"] is True
    assert entries["p"]["dataset"] is False
    assert entries["d"]["dataset"] is True and entries["d"]["project"] is False
    none = client.get("/api/browse", params={"path": str(tmp_path / "none")})
    assert none.status_code == 404
    assert none.json()["detail"] == (
        f"フォルダ {(tmp_path / 'none').resolve()} が見つかりません。"
        "場所を選び直してください。"
    )

    # 中を読めないフォルダは 403 で, 何をすればよいかを添える
    locked = tmp_path / "locked"
    locked.mkdir()
    locked.chmod(0o000)
    try:
        refused = client.get("/api/browse", params={"path": str(locked)})
    finally:
        locked.chmod(0o755)
    if os.geteuid() != 0:
        assert refused.status_code == 403
        assert refused.json()["detail"] == (
            "locked には、読み出しの権限がありません。権限を付けるか、"
            "別のフォルダを選んでください。"
        )


def test_broken_files(client: TestClient, tmp_path: Path) -> None:
    """
    保存場所の壊れた問題の設定が, 一覧を止めずに目印付きで出て, 消せることを
    確かめる関数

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
    # YAML として壊れたものと, 形の崩れたもの
    good = client.post("/api/problems", json={"name": "良い"}).json()
    home = tmp_path / "home" / "problems"
    (home / "aaaaaaaaaaaa").mkdir(parents=True)
    (home / "aaaaaaaaaaaa" / "problem.yaml").write_text(
        "a: [", encoding="utf-8"
    )
    (home / "bbbbbbbbbbbb").mkdir()
    (home / "bbbbbbbbbbbb" / "problem.yaml").write_text(
        "format_version: 1\nname: x\nml: {use: true, task: [1]}\n",
        encoding="utf-8",
    )
    items = {item["id"]: item for item in client.get("/api/problems").json()}
    assert items[good["id"]]["broken"] is None
    assert "YAML" in items["aaaaaaaaaaaa"]["broken"]
    assert items["bbbbbbbbbbbb"]["errors"] >= 1

    # 壊れたものは開けないが 422 で理由が出て, 消せる
    opened = client.get("/api/problems/aaaaaaaaaaaa")
    assert opened.status_code == 422 and "壊れて" in opened.json()["detail"]
    assert client.delete("/api/problems/aaaaaaaaaaaa").status_code == 204

    # 相対パスと, 無い識別子での列の読み込みはエラー
    relative = client.post(f"/api/problems/{good['id']}/columns",
                           json={"path": "data.csv"})
    assert relative.status_code == 400 and "絶対パス" in relative.json()[
        "detail"
    ]
    assert client.post("/api/problems/cccccccccccc/columns",
                       json={"path": str(tmp_path / "x.csv")}
                       ).status_code == 404
    missing = client.post(f"/api/problems/{good['id']}/columns",
                          json={"path": str(tmp_path / "none.csv")})
    assert missing.json()["detail"] == "none.csv が見つかりません。"

    # 取り込めない形と, 文字列でない名前
    broken = tmp_path / "broken.yaml"
    broken.write_text("format_version: 1\nml: {task: [1]}\n", "utf-8")
    assert client.post("/api/problems/import",
                       json={"path": str(broken)}).status_code == 201
    odd = tmp_path / "odd.yaml"
    odd.write_text("format_version: 1\nname: {a: 1}\n", "utf-8")
    imported = client.post("/api/problems/import",
                           json={"path": str(odd)}).json()
    assert imported["name"] == "odd"

    # ダウンロードの応答のヘッダー
    download = client.get(f"/api/problems/{good['id']}/download")
    assert download.headers["x-content-type-options"] == "nosniff"


def test_data_and_insight(
    client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """
    手元のデータを入れると列が入り, 答えの候補と確認が出ることを
    確かめる関数

    Parameters
    ----------
    client: TestClient
        ユーザー
    tmp_path: Path
        一時ディレクトリ
    monkeypatch: pytest.MonkeyPatch
        分析の呼び出しの置き換え (キャッシュした結果を返すかの確認)

    Returns
    ----------
    None
    """
    # 店ごとの売上と, 売上から作った客数
    days = pd.date_range("2025-01-01", periods=60).strftime("%Y-%m-%d")
    sales = [float(50 + i % 7 * 10) for i in range(120)]
    pd.DataFrame({
        "date": list(days) * 2, "shop": ["a"] * 60 + ["b"] * 60,
        "sales": sales, "customers": [v * 3 + 1 for v in sales],
    }).to_csv(tmp_path / "shop.csv", index=False)
    view = client.post("/api/problems", json={"name": "店"}).json()
    url = f"/api/problems/{view['id']}"
    client.put(f"{url}/answers", json={"id": "ml.use", "value": True})
    part = ml_quest.PART
    client.put(f"{url}/answers", json={"id": f"{part}.role",
                                       "value": "predict"})
    client.put(f"{url}/answers", json={"id": f"{part}.target.kind",
                                       "value": "column"})

    # 入れる前は空, 入れると列と読み方
    assert client.get(f"{url}/insight").json()["suggestions"] == []
    view = client.post(f"{url}/data",
                       json={"path": str(tmp_path / "shop.csv")}).json()
    columns = next(q for q in view["questions"]
                   if q["id"] == "information.columns")
    assert columns["value"] == ["date", "shop", "sales", "customers"]
    copies = tmp_path / "home" / "problems" / view["id"] / "data"
    source = next(q for q in view["questions"] if q["id"] == "data.source")
    copied = Path(source["value"])
    assert copied.name == "shop.csv" and copied.is_file()
    assert copied.parent.parent == copies.resolve()
    found = client.get(f"{url}/insight").json()
    assert found["overview"]["rows"] == 120
    ids = {item["id"] for item in found["suggestions"]}
    assert {f"{part}.target.column", f"{part}.time_column"} <= ids

    # 目的の列を答えると漏れの疑いが確認に出る. 同じ答えならキャッシュしたもの
    client.put(f"{url}/answers", json={"id": f"{part}.target.column",
                                       "value": "sales"})
    found = client.get(f"{url}/insight").json()
    unknown = next(item for item in found["findings"]
                   if item["id"] == "information.unknown")
    assert "customers" in unknown["message"]
    calls = []
    monkeypatch.setattr(ml_quest, "inspect_data",
                        lambda problem: calls.append(1) or {})
    assert client.get(f"{url}/insight").json() == found
    assert calls == []

    # 場所は答えの PUT では変えられない. 外すと読み方も消える
    direct = client.put(f"{url}/answers",
                        json={"id": "data.source", "value": "/x.csv"})
    assert direct.status_code == 400
    removed = client.delete(f"{url}/data").json()
    source = next(q for q in removed["questions"] if q["id"] == "data.source")
    assert source["value"] is None and not copied.exists()
    assert (tmp_path / "shop.csv").is_file()
    assert [p.name for p in copies.parent.iterdir()] == ["problem.yaml"]

    # 相対パスと読めないファイルはエラー
    assert client.post(f"{url}/data",
                       json={"path": "shop.csv"}).status_code == 400
    assert client.post(f"{url}/data", json={
        "path": str(tmp_path / "none.csv")
    }).status_code == 400


def test_read_columns_from_attached(
    client: TestClient, tmp_path: Path
) -> None:
    """
    入れたデータから直に列を読み, 入っていなければエラーになることを
    確かめる関数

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
    # 入っていれば, 場所を渡さずに入れたデータの列が入る (肯定)
    pd.DataFrame({"a": [1], "b": [2]}).to_csv(tmp_path / "d.csv",
                                              index=False)
    view = client.post("/api/problems", json={"name": "直"}).json()
    url = f"/api/problems/{view['id']}"
    view = client.post(f"{url}/data",
                       json={"path": str(tmp_path / "d.csv")}).json()
    client.put(f"{url}/answers",
               json={"id": "information.columns", "value": ["x"]})
    read = client.post(f"{url}/columns", json={})
    assert read.status_code == 200
    assert view["data_table"] is True
    columns = next(q for q in read.json()["questions"]
                   if q["id"] == "information.columns")
    assert columns["value"] == ["a", "b"]

    # コピーのファイルが消えていれば 400 で, 表の目印も外れる
    copied = Path(next(q for q in view["questions"]
                       if q["id"] == "data.source")["value"])
    copied.rename(copied.with_name("moved.csv"))
    gone = client.post(f"{url}/columns", json={})
    assert gone.status_code == 400
    assert client.get(url).json()["data_table"] is False
    copied.with_name("moved.csv").rename(copied)

    # ディレクトリ (画像のフォルダ) は表ではない. 列は, 入れたときと同じ
    # 読み込みが作る列の名前になる
    folder = tmp_path / "images" / "a"
    folder.mkdir(parents=True)
    (folder / "0.png").write_bytes(b"x")
    attached = client.post(f"{url}/data",
                           json={"path": str(tmp_path / "images")})
    assert attached.status_code == 200, attached.text
    assert attached.json()["data_table"] is False
    assert_same_columns(client, url)

    # 入っていなければエラーで, 場所を渡せば今まで通り読める (否定)
    detached = client.delete(f"{url}/data").json()
    assert detached["data_table"] is False
    none = client.post(f"{url}/columns", json={})
    assert none.status_code == 400
    assert "入っていません" in none.json()["detail"]
    assert client.post("/api/problems/cccccccccccc/columns",
                       json={}).status_code == 404
    other = client.post(f"{url}/columns",
                        json={"path": str(tmp_path / "d.csv")})
    assert other.status_code == 200


def assert_same_columns(client: TestClient, url: str) -> None:
    """
    「入れたデータから読む」で, 書き換えた列の答えが, データを入れたときの
    列の名前に戻ることを確かめる関数

    Parameters
    ----------
    client: TestClient
        ユーザー
    url: str
        データを入れた問題の API の場所

    Returns
    ----------
    None
    """
    def columns() -> Any:
        return next(item["value"] for item in
                    client.get(url).json()["questions"]
                    if item["id"] == "information.columns")

    # 入れたときの列を書き換えてから, 場所を渡さずに読み直す
    first = columns()
    assert first
    client.put(f"{url}/answers",
               json={"id": "information.columns", "value": ["x"]})
    assert columns() == ["x"]
    read = client.post(f"{url}/columns", json={})
    assert read.status_code == 200, read.text
    assert columns() == first


def write_array(tmp_path: Path) -> Path:
    """
    1 次元の波形と, 件ごとのクラスを 1 つの .npz に書く関数

    Parameters
    ----------
    tmp_path: Path
        書く場所

    Returns
    ----------
    path: Path
        .npz のファイル
    """
    # 32 点の波形が 6 件で, クラスは 0 と 1
    path = tmp_path / "wave.npz"
    values = np.arange(6 * 32, dtype=np.float32).reshape(6, 1, 32)
    np.savez(path, inputs=values, label=np.arange(6) % 2)

    return path


def write_json(tmp_path: Path) -> Path:
    """
    1 行目が列の名前でない表 (JSON) を書く関数

    Parameters
    ----------
    tmp_path: Path
        書く場所

    Returns
    ----------
    path: Path
        .json のファイル
    """
    path = tmp_path / "rows.json"
    pd.DataFrame({"a": [1, 2], "b": [3, 4]}).to_json(path, orient="records")

    return path


def write_semicolon(tmp_path: Path) -> Path:
    """
    「;」で区切った CSV を書く関数

    Parameters
    ----------
    tmp_path: Path
        書く場所

    Returns
    ----------
    path: Path
        .csv のファイル
    """
    path = tmp_path / "semicolon.csv"
    pd.DataFrame({"a": [1, 2], "b": [3, 4]}).to_csv(path, sep=";",
                                                    index=False)

    return path


def write_unnamed(tmp_path: Path) -> Path:
    """
    1 列目の見出しが空の CSV を書く関数

    Parameters
    ----------
    tmp_path: Path
        書く場所

    Returns
    ----------
    path: Path
        .csv のファイル
    """
    path = tmp_path / "unnamed.csv"
    pd.DataFrame({"a": [1, 2], "b": [3, 4]}).to_csv(path)

    return path


@pytest.mark.parametrize(
    "write", [write_array, write_json, write_semicolon, write_unnamed]
)
def test_columns_same_as_attached(
    client: TestClient, tmp_path: Path, write: Callable[[Path], Path]
) -> None:
    """
    1 行目をそのまま列の名前にできないデータでも, 「入れたデータから読む」で
    入れたときと同じ列になり, コピーを増やさないことを確かめる関数

    Parameters
    ----------
    client: TestClient
        ユーザー
    tmp_path: Path
        一時ディレクトリ
    write: Callable[[Path], Path]
        データのファイルを書く関数

    Returns
    ----------
    None
    """
    view = client.post("/api/problems", json={"name": "列"}).json()
    url = f"/api/problems/{view['id']}"
    path = write(tmp_path)
    attached = client.post(f"{url}/data", json={"path": str(path)})
    assert attached.status_code == 200, attached.text
    source = next(item["value"] for item in attached.json()["questions"]
                  if item["id"] == "data.source")
    assert_same_columns(client, url)
    copies = [item for item in (tmp_path / "home").rglob(path.name)]
    assert copies == [Path(source)]


def test_columns_keep_attached_loader(
    client: TestClient, tmp_path: Path
) -> None:
    """
    数値の配列として入れた後に正解の種類を変えても, 「入れたデータから読む」が
    表として読み直さないことを確かめる関数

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
    # 入力と正解がどちらも 1 次元の .npz は, 表としても配列としても読める
    view = client.post("/api/problems", json={"name": "波形"}).json()
    url = f"/api/problems/{view['id']}"
    part = "ml.parts.0"
    for key, value in (
        ("ml.use", True), (f"{part}.role", "predict"),
        (f"{part}.output", "array"), (f"{part}.target.source", "files"),
        (f"{part}.target.kind", "array")
    ):
        put = client.put(f"{url}/answers", json={"id": key, "value": value})
        assert put.status_code == 200, (key, put.text)
    path = tmp_path / "wave.npz"
    values = np.arange(12 * 8, dtype=np.float32).reshape(12, 8)
    np.savez(path, inputs=values, targets=values * 2)
    attached = client.post(f"{url}/data", json={"path": str(path)})
    assert attached.status_code == 200, attached.text
    saved = tmp_path / "home" / "problems" / view["id"] / "problem.yaml"
    assert ml_quest.load_problem(saved)["data"]["loader"] == "array_file"

    # 正解の種類を表の列に変えてから読み直す
    for key, value in ((f"{part}.output", "class"),
                       (f"{part}.target.source", "column"),
                       (f"{part}.target.kind", "column")):
        put = client.put(f"{url}/answers", json={"id": key, "value": value})
        assert put.status_code == 200, (key, put.text)
    assert_same_columns(client, url)


def test_columns_of_items_dataset(
    client: TestClient, tmp_path: Path
) -> None:
    """
    列の無いデータセットでは, 「入れたデータから読む」が列の答えを変えずに
    エラーになることを確かめる関数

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
    # 画像と領域のバージョン 2 のデータセット
    synthetic.write_image_masks(tmp_path / "raw", count=4, size=(16, 16))
    ml_eda.export_image_masks(
        tmp_path / "raw" / "images", tmp_path / "raw" / "masks",
        tmp_path / "masks", split={"method": "random", "valid": 0.25,
                                   "seed": 0},
        classes={0: "background", 1: "circle", 2: "square"}
    )
    view = client.post("/api/problems", json={"name": "領域"}).json()
    url = f"/api/problems/{view['id']}"
    attached = client.post(f"{url}/data",
                           json={"path": str(tmp_path / "masks")})
    assert attached.status_code == 200, attached.text
    client.put(f"{url}/answers",
               json={"id": "information.columns", "value": ["x"]})
    read = client.post(f"{url}/columns", json={})
    assert read.status_code == 400
    assert "列がありません" in read.json()["detail"]
    columns = next(item["value"] for item in
                   client.get(url).json()["questions"]
                   if item["id"] == "information.columns")
    assert columns == ["x"]


@pytest.mark.parametrize("same_file", [False, True])
def test_columns_while_data_changes(
    client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
    same_file: bool
) -> None:
    """
    列を読んでいる間に別のデータを入れるか読み方を変えたら, 前の列を書かずに
    エラーになることを確かめる関数

    Parameters
    ----------
    client: TestClient
        ユーザー
    tmp_path: Path
        一時ディレクトリ
    monkeypatch: pytest.MonkeyPatch
        列を読む関数の差し替え
    same_file: bool
        同じファイルの読み方だけを変えるか

    Returns
    ----------
    None
    """
    first = tmp_path / "first.csv"
    pd.DataFrame({"a": [1, 2], "b": [3, 4]}).to_csv(first, index=False)
    other = tmp_path / "other.csv"
    pd.DataFrame({"c": [1], "d": [2]}).to_csv(other, index=False)
    changes = {"path": str(other)}, {"path": str(first),
                                     "options": {"names": ["c", "d"]}}
    view = client.post("/api/problems", json={"name": "列"}).json()
    url = f"/api/problems/{view['id']}"
    client.post(f"{url}/data", json={"path": str(first)})
    read_attached = api.attached_columns

    def slow(problem: dict[str, Any], path: Path) -> list[str]:
        """
        列を読み終えた直後に, 入れたデータを変える関数
        """
        columns: list[str] = read_attached(problem, path)
        changed = client.post(f"{url}/data", json=changes[same_file])
        assert changed.status_code == 200, changed.text

        return columns

    monkeypatch.setattr(api, "attached_columns", slow)
    read = client.post(f"{url}/columns", json={})
    assert read.status_code == 409
    assert "もう一度読んでください" in read.json()["detail"]
    columns = next(item["value"] for item in
                   client.get(url).json()["questions"]
                   if item["id"] == "information.columns")
    assert columns == ["c", "d"]


def test_columns_without_loader(tmp_path: Path) -> None:
    """
    読み込みの名前が無い問題でも, 読み方の設定で列を読むことを確かめる関数

    Parameters
    ----------
    tmp_path: Path
        一時ディレクトリ

    Returns
    ----------
    None
    """
    # 手で書いて取り込んだ問題の形
    path = write_semicolon(tmp_path)
    problem = {"data": {"source": str(path), "options": {"sep": ";"}}}
    assert api.attached_columns(problem, path) == ["a", "b"]


def test_attach_again(client: TestClient, tmp_path: Path) -> None:
    """
    入れ直しで, 問題の設定と今のコピーを壊さず, 古いコピーを残さないことを
    確かめる関数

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
    # .. で終わる場所でも問題の設定は残る
    (tmp_path / "d1").mkdir()
    (tmp_path / "d2").mkdir()
    pd.DataFrame({"x": [1, 2, 3], "y": [4, 5, 6]}).to_csv(
        tmp_path / "d1" / "x.csv", index=False
    )
    pd.DataFrame({"z": [1, 2, 3]}).to_csv(tmp_path / "d2" / "y.csv",
                                         index=False)
    view = client.post("/api/problems", json={"name": "入れ直し"}).json()
    url = f"/api/problems/{view['id']}"
    client.post(f"{url}/data", json={"path": str(tmp_path / "d1" / "..")})
    assert client.get(url).status_code == 200

    # 読めない同じ名前のファイルを入れ直しても, 今のコピーは読める
    first = client.post(f"{url}/data",
                        json={"path": str(tmp_path / "d1" / "x.csv")})
    source = next(q for q in first.json()["questions"]
                  if q["id"] == "data.source")["value"]
    (tmp_path / "d3").mkdir()
    (tmp_path / "d3" / "x.csv").write_bytes(b"\x00\x01")
    assert client.post(f"{url}/data", json={
        "path": str(tmp_path / "d3" / "x.csv")
    }).status_code == 400
    assert Path(source).is_file()

    # 別のファイルに入れ直すと, 古いコピーは消える
    second = client.post(f"{url}/data",
                         json={"path": str(tmp_path / "d2" / "y.csv")})
    copies = Path(source).parent.parent
    assert [p.name for p in copies.rglob("*.csv")] == ["y.csv"]
    assert second.status_code == 200


def test_attach_races(
    client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """
    写している間に問題の設定が消されても残り物が無く, 写している途中の
    コピーは他の保存で消されないことを確かめる関数

    Parameters
    ----------
    client: TestClient
        ユーザー
    tmp_path: Path
        一時ディレクトリ
    monkeypatch: pytest.MonkeyPatch
        写している間の割り込み

    Returns
    ----------
    None
    """
    # 写している間に消す (コピーが消えたディレクトリを作り直す)
    pd.DataFrame({"x": [1, 2, 3]}).to_csv(tmp_path / "x.csv", index=False)
    problems = tmp_path / "home" / "problems"
    view = client.post("/api/problems", json={"name": "消す"}).json()
    url = f"/api/problems/{view['id']}"
    original = ml_quest.attach_data
    monkeypatch.setattr(ml_quest, "attach_data", partial(
        deleting_attach, client, url, original
    ))
    response = client.post(f"{url}/data",
                           json={"path": str(tmp_path / "x.csv")})
    assert response.status_code == 404
    assert list(problems.iterdir()) == []

    # 写している途中に別のデータを入れても, 途中のコピーは残って保存できる
    view = client.post("/api/problems", json={"name": "重ね"}).json()
    url = f"/api/problems/{view['id']}"
    pd.DataFrame({"y": [1, 2, 3]}).to_csv(tmp_path / "y.csv", index=False)
    monkeypatch.setattr(ml_quest, "attach_data", partial(
        nested_attach, client, url, tmp_path / "y.csv", original, []
    ))
    outer = client.post(f"{url}/data", json={"path": str(tmp_path / "x.csv")})
    assert outer.status_code == 200
    copies = problems / view["id"] / "data"
    assert [p.name for p in copies.rglob("*.csv")] == ["x.csv"]
    assert not list((problems / view["id"]).glob(".removing-*"))


def deleting_attach(
    client: TestClient, url: str, original: Callable[..., dict],
    problem: dict, path: Path, copy_to: Path,
    options: Optional[dict] = None
) -> dict:
    """
    写す前に問題の設定を消してから写す関数 (割り込みの再現)

    Parameters
    ----------
    client: TestClient
        ユーザー
    url: str
        問題の設定の URL
    original: Callable[..., dict]
        元の attach_data
    problem: dict
        問題の設定
    path: Path
        データの場所
    copy_to: Path
        コピー先
    options: Optional[dict] = None
        読み方の設定

    Returns
    ----------
    attached: dict
        写した後の問題の設定
    """
    # 消してから写す
    client.delete(url)
    attached = original(problem, path, copy_to=copy_to,
                        options=options)

    return attached


def nested_attach(
    client: TestClient, url: str, other: Path,
    original: Callable[..., dict], calls: list[int],
    problem: dict, path: Path, copy_to: Path,
    options: Optional[dict] = None
) -> dict:
    """
    1 回目だけ, 写す前に別のデータを入れてから写す関数 (割り込みの再現)

    Parameters
    ----------
    client: TestClient
        ユーザー
    url: str
        問題の設定の URL
    other: Path
        割り込んで入れるデータ
    original: Callable[..., dict]
        元の attach_data
    calls: list[int]
        呼ばれた回数の記録
    problem: dict
        問題の設定
    path: Path
        データの場所
    copy_to: Path
        コピー先
    options: Optional[dict] = None
        読み方の設定

    Returns
    ----------
    attached: dict
        写した後の問題の設定
    """
    # 1 回目だけの割り込み
    if not calls:
        calls.append(1)
        inner = client.post(f"{url}/data", json={"path": str(other)})
        assert inner.status_code == 200
    attached = original(problem, path, copy_to=copy_to,
                        options=options)

    return attached


def test_sensitivity(client: TestClient, tmp_path: Path) -> None:
    """
    損得の値の幅から結論の変わり方を返し, エラーを 400 にすることを
    確かめる関数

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
    # 型ごとの幅を渡せる項目は info に
    fields = client.get("/api/info").json()["sensitivity_fields"]
    assert fields == {kind: list(names) for kind, names
                      in ml_quest.SENSITIVITY_FIELDS.items()}

    # 量を決める見本に, データと今のやり方 (前の週の同じ曜日) を入れる
    view = client.post("/api/problems",
                       json={"example": FORECAST_SAMPLE}).json()
    url = f"/api/problems/{view['id']}"
    days = pd.date_range("2025-01-01", periods=60).strftime("%Y-%m-%d")
    pd.DataFrame({
        "date": days, "store": "a", "item": "x",
        "sales": [float(50 + i % 7 * 10 + i % 3) for i in range(60)],
        "temperature_forecast": 20.0, "promo": 0, "customers": 100,
    }).to_csv(tmp_path / "sozai.csv", index=False)
    client.post(f"{url}/data", json={"path": str(tmp_path / "sozai.csv")})
    client.put(f"{url}/answers", json={
        "id": "action.current", "value": {"type": "lag", "periods": 7}
    })
    found = client.post(f"{url}/sensitivity", json={
        "ranges": {"under_cost": [100, 300], "over_cost": [100, 200]},
        "points": 3,
    })
    assert found.status_code == 200
    result = found.json()
    assert result["type"] == "quantity"
    assert result["data"]["rows"] > 0
    under = result["fields"][0]
    assert under["field"] == "under_cost"
    assert [point["value"] for point in under["points"]] == [100, 200, 300]
    assert under["points"][0]["rule"] == pytest.approx(100 / 250)
    assert "current" in under["points"][0]["loss"]
    assert under["swing"]["loss"] > 0 and under["sentence"]
    assert any("予測" in note for note in result["notes"])

    # 幅を渡せない項目, 幅のエラー, 点の数のエラーは画面のエラー (ML-Quest の
    # 文)
    wrong = client.post(f"{url}/sensitivity",
                        json={"ranges": {"budget": [1, 2]}})
    assert wrong.status_code == 400
    assert "件数の上限 (budget) には幅を渡せません" in wrong.json()["detail"]
    flipped = client.post(f"{url}/sensitivity",
                          json={"ranges": {"under_cost": [300, 100]}})
    assert flipped.json()["detail"] == (
        "1 単位足りないときの損 (under_cost) の幅は下を上以下にして"
        "ください。"
    )
    # 点の数は ML-Quest の下限と上限の外 (エラーメッセージは欄の名前 points を
    # 含む)
    for points in (sensitivity.MIN_POINTS - 1, sensitivity.MAX_POINTS + 1):
        few = client.post(f"{url}/sensitivity", json={
            "ranges": {"under_cost": [100, 300]}, "points": points
        })
        assert few.status_code == 400
        assert "points" in few.json()["detail"]
    assert client.post(f"{url}/sensitivity",
                       json={"ranges": {}}).status_code == 400

    # 対象を選ぶ型は件数の上限と選ばなくなる値. 意思決定しなければエラー
    view = client.post("/api/problems",
                       json={"example": CLASSIFICATION_SAMPLE}).json()
    url = f"/api/problems/{view['id']}"
    result = client.post(f"{url}/sensitivity", json={
        "ranges": {"cost": [1000, 6000], "budget": [100, 500]}, "points": 3
    }).json()
    cost, budget = result["fields"]
    assert [point["acts"] for point in cost["points"]] == [True, True, False]
    assert [point["limit"] for point in budget["points"]] == [100, 300, 500]
    assert result["data"] is None
    client.put(f"{url}/answers", json={"id": "action.decision",
                                       "value": {"type": "none"}})
    none = client.post(f"{url}/sensitivity",
                       json={"ranges": {"cost": [1000, 6000]}})
    assert none.status_code == 400
    assert client.post("/api/problems/nothing/sensitivity", json={
        "ranges": {"cost": [1, 2]}
    }).status_code == 404


def test_parts(client: TestClient, tmp_path: Path,
               monkeypatch: pytest.MonkeyPatch) -> None:
    """
    段を足して消せ, 段ごとにデータを入れて書き出せることを確かめる関数

    Parameters
    ----------
    client: TestClient
        ユーザー
    tmp_path: Path
        一時ディレクトリ
    monkeypatch: pytest.MonkeyPatch
        次にすること (next_step) を一時的に差し替える仕組み

    Returns
    ----------
    None
    """
    # 段が 1 つの見本は今までと同じ (段の並びは空)
    view = client.post("/api/problems",
                       json={"example": FORECAST_SAMPLE}).json()
    url = f"/api/problems/{view['id']}"
    assert view["parts"] == [] and view["ready"] is True
    single = client.get(url).json()
    pd.DataFrame({"date": ["2025-01-01", "2025-01-02"], "sales": [1, 2],
                  "umbrella": ["yes", "no"]}).to_csv(
        tmp_path / "rain.csv", index=False
    )

    # 名前の無い段と重なる名前は足せない
    assert client.post(f"{url}/parts", json={"name": " "}).status_code == 400
    added = client.post(f"{url}/parts", json={"name": "判定"})
    assert added.status_code == 200
    chained = added.json()
    assert [part["name"] for part in chained["parts"]] == ["1 段目", "判定"]
    assert [part["final"] for part in chained["parts"]] == [False, True]
    assert client.post(f"{url}/parts",
                       json={"name": "判定"}).status_code == 400
    # 受け渡しと書き出しは段ごと
    assert chained["handoff"] is None and chained["exportable"] is False
    assert chained["ready"] is False
    # 最終の答えを決める段を選ぶと, 答えた 1 段目は渡せる
    chained = client.put(f"{url}/answers", json={
        "id": "action.part", "value": "判定"
    }).json()
    first, second = chained["parts"]
    assert first["handoff"] is not None and first["exportable"] is True
    assert second["handoff"] is None and second["exportable"] is False
    ids = {item["id"] for item in chained["questions"]}
    assert {"ml.parts.1.from", "action.part"} <= ids
    # 最後でない段には, 段の比べる相手の問いが段の番号付きで出る
    asked = next(item for item in chained["questions"]
                 if item["id"] == "ml.parts.0.current")
    assert asked["kind"] == "baseline" and asked["part"] == 0
    assert "ml.parts.1.current" not in ids
    today = {"type": "lag", "periods": 1}
    chained = client.put(f"{url}/answers", json={
        "id": "ml.parts.0.current", "value": today
    }).json()
    values = {q["id"]: q["value"] for q in chained["questions"]}
    assert values["ml.parts.0.current"] == today
    listed = next(item for item in client.get("/api/problems").json()
                  if item["id"] == view["id"])
    assert listed["parts"] == ["1 段目", "判定"]

    # 段を選ばずにデータは入れられない. 段に入れると候補もその段の場所
    rain = str(tmp_path / "rain.csv")
    assert client.post(f"{url}/data",
                       json={"path": rain}).status_code == 400
    client.put(f"{url}/answers", json={"id": "ml.parts.1.role",
                                       "value": "predict"})
    client.put(f"{url}/answers", json={"id": "ml.parts.1.target.kind",
                                       "value": "column"})
    attached = client.post(f"{url}/data",
                           json={"path": rain, "part": 1}).json()
    values = {q["id"]: q["value"] for q in attached["questions"]}
    assert values["ml.parts.1.information.columns"] == [
        "date", "sales", "umbrella"
    ]
    copied = Path(values["ml.parts.1.data.source"])
    assert copied.is_file()
    found = client.get(f"{url}/insight", params={"part": 1}).json()
    assert found["suggestions"] and all(
        item["id"].startswith("ml.parts.1.") for item in found["suggestions"]
    )
    assert client.post(f"{url}/data", json={
        "path": rain, "part": 5
    }).status_code == 404

    # 1 段目だけを書き出すと, 記録は段の中. 進みは段ごと
    target = tmp_path / "weather"
    result = client.post(f"{url}/project",
                         json={"path": str(target), "part": 0}).json()
    assert result["project"]["path"] == str(target.resolve())
    saved = client.get(url).json()
    assert saved["parts"][0]["project"]["path"] == str(target.resolve())
    assert saved["parts"][1]["project"] is None
    copy = ml_quest.load_problem(target / "problem.yaml")
    assert ml_quest.origin_part(copy) == "1 段目"
    done = client.get("/api/progress", params={
        "problem": view["id"], "part": "1 段目"
    }).json()
    assert done["state"] == "done"
    left = client.get("/api/progress", params={
        "problem": view["id"], "part": "判定"
    }).json()
    assert left["state"] == "none"
    # 書き出しの次にすること (next.path) は, 受け渡しの欄の段を検索の引数 handoff で持つ
    # (part は ML-Studio が段の名前に使う). 答えていない問いがあるので, next_step を
    # 書き出しの値に差し替えて行き先を見る
    with monkeypatch.context() as patch:
        patch.setattr(api, "next_step", lambda problem_id, *_, **__: {
            "label": "書き出す", "detail": "",
            "path": f"/problems/{problem_id}"
        })
        exporting = client.get("/api/progress", params={
            "problem": view["id"], "part": "判定"
        }).json()
    assert exporting["next"]["path"] == f"/problems/{view['id']}?handoff=1"
    # 答えがそろえば, 書き出しの行き先は段の欄のある 5 の節で, その段の書き出す
    # ダイアログを開く (検索の引数 export に段の番号)
    with monkeypatch.context() as patch:
        patch.setattr(ml_quest, "questions", lambda problem: [])
        patch.setattr(ml_quest, "project_error", lambda problem: None)
        patch.setattr(ml_quest, "check", lambda problem: [])
        ready = client.get("/api/progress", params={
            "problem": view["id"], "part": "判定"
        }).json()
    assert ready["next"]["label"] == "書き出す"
    assert ready["next"]["path"] == (
        f"/problems/{view['id']}?section=5&handoff=1&export=1")
    whole = client.get("/api/progress",
                       params={"problem": view["id"]}).json()
    assert whole["state"] == "none" and "「判定」の段" in whole["summary"]

    # 段のデータを外しても, 他の段のものは残る
    detached = client.delete(f"{url}/data", params={"part": 1}).json()
    values = {q["id"]: q["value"] for q in detached["questions"]}
    assert values["ml.parts.1.data.source"] is None and not copied.exists()

    # 消すと段が 1 つの元の形に戻り, 書き出しの記録も上へ戻る
    removed = client.delete(f"{url}/parts/1")
    assert removed.status_code == 200
    back = removed.json()
    assert back["parts"] == [] and back["ready"] is True
    assert back["project"]["path"] == str(target.resolve())
    assert back["questions"][0]["id"] == single["questions"][0]["id"]
    assert client.delete(f"{url}/parts/0").status_code == 400


def test_progress_next_asked_question(
    client: TestClient, tmp_path: Path
) -> None:
    """
    流れで問う任意の問いは次にすることにならず, 必須の問い, データ,
    書き出しと書き出し直しの順に見ることを確認する関数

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
    # 見本を開く (必須の問いは全て答え済みで, データは無い)
    view = client.post("/api/problems",
                       json={"example": CLASSIFICATION_SAMPLE}).json()
    problem_id = view["id"]
    url = f"/api/problems/{problem_id}"

    def next_of() -> Optional[dict[str, Any]]:
        step: Optional[dict[str, Any]] = client.get(
            "/api/progress", params={"problem": problem_id}
        ).json()["next"]
        return step

    def asked_left() -> list[dict[str, Any]]:
        declined = set(client.get(url).json()["declined"])
        return [item for item in client.get(url).json()["questions"]
                if item["applies"] and item["ask"] and not item["answered"]
                and item["id"] not in declined]

    # 流れで問う問いが残っていても, 残りの問いには数えない (必須の問いは
    # 答え済みで, データだけが足りない)
    assert asked_left()
    assert next_of() == {
        "label": "データを選ぶ",
        "detail": "課題は答え済みです。足りないのはデータだけです。",
        "path": f"/problems/{problem_id}?section=5",
    }

    # データを入れると, 流れで問う問いが残っていても書き出す
    rows = 120
    pd.DataFrame({
        "member_id": range(rows), "plan": ["a", "b"] * (rows // 2),
        "months": [i % 30 for i in range(rows)],
        "inquiries": [i % 5 for i in range(rows)],
        "monthly_fee": [2000] * rows,
        "churned": ["yes", "no"] * (rows // 2),
    }).to_csv(tmp_path / "churn.csv", index=False)
    assert client.post(f"{url}/data", json={
        "path": str(tmp_path / "churn.csv")
    }).status_code == 200
    asked = asked_left()
    assert any(item["id"] == "information.unknown" for item in asked)
    assert next_of() == {
        "label": "書き出す",
        "detail": ("答えがそろったので、学習のプロジェクトを書き出します。"
                   "書き出した後に次の段階へ進めます。"),
        "path": f"/problems/{problem_id}?export=0",
    }

    # 前の節 (5 の節) に流れで問う問いが残っていても, 後の節に残る必須の
    # 問いを指す (問題の画面の要点の進み具合と確認の欄と同じ節)
    assert any(item["id"] == "ml.parts.0.group_column" for item in asked)
    method = next(item for item in client.get(url).json()["questions"]
                  if item["id"] == "verification.success")
    client.put(f"{url}/answers",
               json={"id": "verification.success", "value": None})
    step = next_of()
    assert step is not None and step["label"] == "問いに答える"
    assert step["path"] == f"/problems/{problem_id}?section=9"
    client.put(f"{url}/answers", json={
        "id": "verification.success", "value": method["value"]
    })

    # 必須の問いが残れば, その問いを先にする
    pain = next(item for item in client.get(url).json()["questions"]
                if item["id"] == "issue.pain")
    client.put(f"{url}/answers", json={"id": "issue.pain", "value": None})
    step = next_of()
    assert step is not None and step["label"] == "問いに答える"
    assert step["path"] == f"/problems/{problem_id}?section=1"
    client.put(f"{url}/answers",
               json={"id": "issue.pain", "value": pain["value"]})

    # 書き出すと, 流れで問う問いが残っていても次にすることは無い
    assert client.post(f"{url}/project", json={
        "path": str(tmp_path / "project")
    }).status_code == 200
    assert asked_left()
    assert next_of() is None

    # 古くなると, 流れで問う問いより書き出し直すを先にする
    client.put(f"{url}/answers",
               json={"id": "issue.pain", "value": "別の悩み"})
    progress = client.get("/api/progress",
                          params={"problem": problem_id}).json()
    assert progress["state"] == "stale"
    assert progress["next"]["label"] == "書き出し直す"

    # 古くても, 必須の問いが残れば問いを先にする
    client.put(f"{url}/answers", json={"id": "issue.pain", "value": None})
    progress = client.get("/api/progress",
                          params={"problem": problem_id}).json()
    assert progress["state"] == "stale"
    assert progress["next"]["label"] == "問いに答える"

    # 流れで問う問いでない問いは「答えない」にできず, 無い問題は 404
    assert client.post(f"{url}/declined",
                       json={"id": "issue.pain"}).status_code == 400
    assert client.post("/api/problems/000000000000/declined",
                       json={"id": asked[0]["id"]}).status_code == 404

    # 「答えない」を選ぶと, 画面にも記録が返る. 同じ問いを 2 回選んでも 1 つ
    # だけ
    for _ in range(2):
        response = client.post(f"{url}/declined",
                               json={"id": asked[0]["id"]})
        assert response.status_code == 200
    assert response.json()["declined"] == [asked[0]["id"]]
    assert client.get(url).json()["declined"] == [asked[0]["id"]]


def test_progress_next_part_asked(
    client: TestClient, tmp_path: Path
) -> None:
    """
    段に分けた問題でも, その段に流れで問う任意の問いだけが残るときは,
    次にすることが書き出しになることを確認する関数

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
    # データを入れた見本に 2 段目「傘」を足す (今までの答えは 1 段目)
    view = client.post("/api/problems",
                       json={"example": FORECAST_SAMPLE}).json()
    url = f"/api/problems/{view['id']}"
    sales = tmp_path / "sales.csv"
    pd.DataFrame({
        "date": pd.date_range("2025-01-01", periods=60).strftime("%Y-%m-%d"),
        "store": ["a", "b"] * 30, "item": ["x", "y", "z"] * 20,
        "sales": range(60), "temperature_forecast": [20.0] * 60,
        "promo": [0, 1] * 30, "customers": range(60),
    }).to_csv(sales, index=False)
    assert client.post(f"{url}/data",
                       json={"path": str(sales)}).status_code == 200
    client.post(f"{url}/parts", json={"name": "傘"})
    client.put(f"{url}/answers", json={
        "id": "ml.parts.0.current", "value": {"type": "lag", "periods": 3}
    })

    # 1 段目には流れで問う任意の問いが残るが, 「答えない」を選ばなくても
    # 書き出しへ進む
    asked = [item["id"] for item in client.get(url).json()["questions"]
             if item["applies"] and item["ask"] and not item["answered"]
             and item["id"].startswith("ml.parts.0.")]
    assert asked
    step = client.get("/api/progress", params={
        "problem": view["id"], "part": "1 段目"}).json()["next"]
    assert step["label"] == "書き出す"


def test_progress_next_per_part(client: TestClient, tmp_path: Path) -> None:
    """
    段に分けた問題の次にすること (next) が, 選んだ段の問い, データ,
    直すところ, 書き出しから決まることを確かめる関数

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
    # データを入れた見本に 2 段目「傘」を足す (今までの答えは 1 段目)
    view = client.post("/api/problems",
                       json={"example": FORECAST_SAMPLE}).json()
    url = f"/api/problems/{view['id']}"
    base = f"/problems/{view['id']}"
    sales = tmp_path / "sales.csv"
    pd.DataFrame({
        "date": pd.date_range("2025-01-01", periods=60).strftime("%Y-%m-%d"),
        "store": ["a", "b"] * 30, "item": ["x", "y", "z"] * 20,
        "sales": range(60), "temperature_forecast": [20.0] * 60,
        "promo": [0, 1] * 30, "customers": range(60),
    }).to_csv(sales, index=False)
    assert client.post(f"{url}/data",
                       json={"path": str(sales)}).status_code == 200
    client.post(f"{url}/parts", json={"name": "傘"})
    client.put(f"{url}/answers", json={
        "id": "ml.parts.0.current", "value": {"type": "lag", "periods": 3}
    })

    def next_of(part: Optional[str]) -> Optional[dict[str, Any]]:
        params = {"problem": view["id"]}
        if part is not None:
            params["part"] = part
        step: Optional[dict[str, Any]] = client.get(
            "/api/progress", params=params
        ).json()["next"]
        return step

    # 最後でない段は, 最終の答えの問い (7 の節の最終の答えを決める段) が
    # 残っていても, 書き出せれば書き出す (流れで問う任意の問いは飛ばす)
    decline_asked(client, url)
    left = [item["id"] for item in client.get(url).json()["questions"]
            if item["applies"] and item["required"] and not item["answered"]]
    assert "action.part" in left
    assert next_of("1 段目") == {
        "label": "書き出す",
        "detail": ("答えがそろったので、学習のプロジェクトを書き出します。"
                   "書き出した後に次の段階へ進めます。"),
        "path": f"{base}?section=5&handoff=0&export=0",
        "part": "1 段目"
    }
    # 書き出し済みの段には次にすることが無い
    assert client.post(f"{url}/project", json={
        "path": str(tmp_path / "weather"), "part": 0
    }).status_code == 200
    assert next_of("1 段目") is None

    # その段に入力データを足すと, その段だけを書き出し直す
    file = tmp_path / "home" / "problems" / view["id"] / "problem.yaml"
    saved = ml_quest.load_problem(file)
    first, second = saved["ml"]["parts"]
    for target, state in ((second, "done"), (first, "stale")):
        data = dict(target.get("data") or {})
        target["data"] = {**data, "recipe": {"materials": [
            {"name": "columns", "kind": "table", "columns": ["promo"]}
        ]}}
        ml_quest.save_problem(saved, file)
        assert client.get("/api/progress", params={
            "problem": view["id"], "part": "1 段目"
        }).json()["state"] == state
        target["data"] = data
        ml_quest.save_problem(saved, file)
    assert next_of("1 段目") is None

    # 足したばかりの 2 段目は, 2 段目の最初の答えていない問いの節をその段で開く (他の
    # 段のデータを選ぶようには言わない. 段のデータの問いは段の問いの途中に
    # あり, 前の答えていない問いより後の問いは畳まれるので, 先に答えていない問いへ)
    assert next_of("傘") == {
        "label": "問いに答える",
        "detail": "「5. 作るもの」に答えていない問いがあります。",
        "path": f"{base}?section=5&handoff=1",
        "part": "傘"
    }
    # 段を選ばなければ, まだ書き出していない段で決める
    assert next_of(None) == next_of("傘")

    # 段のデータの問いより前に答えると, その段のデータを選ぶ
    for key, value in [
        ("from", [{"part": "1 段目", "output": "sales",
                   "column": "sales_forecast"}]),
        ("role", "predict"), ("unit", "row"), ("output", "class"),
        ("target.source", "column"), ("method", "scratch"),
        ("target.kind", "column"), ("what", "傘が要るか"),
    ]:
        assert client.put(f"{url}/answers", json={
            "id": f"ml.parts.1.{key}", "value": value
        }).status_code == 200
    assert next_of("傘") == {
        "label": "この段のデータを選ぶ",
        "detail": ("データは段ごとに入れます。「傘」の段に入れると、"
                   "残りの問いの答えの候補が出ます。"),
        "path": f"{base}?section=5&handoff=1",
        "part": "傘"
    }

    # 2 段目にデータを入れると, 2 段目の答えていない問いの節へ
    rain = tmp_path / "rain.csv"
    pd.DataFrame({"date": ["2025-01-01", "2025-01-02", "2025-01-03"],
                  "temp": [10.0, 12.5, 8.0], "rain": [0.0, 3.5, 1.0],
                  "umbrella": [0, 1, 1]}).to_csv(rain, index=False)
    assert client.post(f"{url}/data", json={
        "path": str(rain), "part": 1
    }).status_code == 200
    assert next_of("傘") == {
        "label": "問いに答える",
        "detail": "「5. 作るもの」に答えていない問いがあります。",
        "path": f"{base}?section=5&handoff=1",
        "part": "傘"
    }

    # 答えがそろっても, 書き出せる段に直すところが残れば先に直す. 前の段との
    # つなぎ (5 の節) と最終の答えの意思決定 (7 の節) のうち, 前の節へ
    for key, value in [
        ("ml.parts.1.task", "classification"),
        ("ml.parts.1.target.column", "umbrella"),
        ("ml.parts.1.baseline", "いつも傘を持っていかない"),
        ("ml.parts.1.information.known", ["temp"]),
        ("ml.parts.1.evaluation.metric", "accuracy"), ("action.part", "傘"),
    ]:
        assert client.put(f"{url}/answers", json={
            "id": key, "value": value
        }).status_code == 200
    assert client.get(url).json()["parts"][1]["exportable"] is True
    decline_asked(client, url)
    assert next_of("傘") == {
        "label": "確認で出た所を直す",
        "detail": "書き出す前に、確認で「直す」と出た所を直します。",
        "path": f"{base}?section=5&handoff=1",
        "part": "傘"
    }

    # テンプレートを組めない直すところは, 直すと書き出せると言う
    client.put(f"{url}/answers", json={"id": "action.decision", "value": {
        "type": "triage", "miss_cost": 5, "false_alarm_cost": 1
    }})
    decline_asked(client, url)
    blocked = next_of("傘")
    assert blocked is not None and blocked["label"] == "確認で出た所を直す"
    assert blocked["detail"] == "確認で「直す」と出た所を直すと、書き出せます。"

    # 直すところが無くなれば, その段の書き出すダイアログを開く
    for key, value in [
        ("positive", 1),
        ("from", [{"part": "1 段目", "output": "sales", "column": "temp"}]),
    ]:
        client.put(f"{url}/answers", json={"id": f"ml.parts.1.{key}",
                                           "value": value})
    assert next_of("傘") == {
        "label": "書き出す",
        "detail": ("答えがそろったので、学習のプロジェクトを書き出します。"
                   "書き出した後に次の段階へ進めます。"),
        "path": f"{base}?section=5&handoff=1&export=1",
        "part": "傘"
    }

    # 書き出した段の答えが変われば, その段の書き出すダイアログで書き出し直す
    client.put(f"{url}/answers", json={
        "id": "ml.parts.0.current", "value": {"type": "lag", "periods": 4}
    })
    assert next_of("1 段目") == {
        "label": "書き出し直す",
        "detail": "書き出した後に、答えか一緒に使う入力データが変わりました。",
        "path": f"{base}?section=5&handoff=0&export=0",
        "part": "1 段目"
    }


# シミュレータで集める方策の答え (段の中の場所と値. データの分析の段階が
# 要らない問題を作るため)
POLICY_ANSWERS: list[tuple[str, Any]] = [
    ("role", "effect"), ("collect", "simulator"), ("simulator", "mujoco"),
    ("unit", "row"), ("output", "effect"),
    ("target.source", "intervention"), ("method", "scratch"),
    ("what", "試しの出力"), ("baseline", "今のやり方"),
    ("evaluation.metric", "reward"), ("autonomous", True),
    ("policy.action_limits", "行動の下限: -0.5\n行動の上限: 0.5"),
    ("policy.stop", "観測の上限: 0.3"), ("policy.fallback", "handover"),
    ("policy.approver", "設備の責任者"),
]


def test_progress_next_without_data(client: TestClient) -> None:
    """
    データの分析の段階が要らない問題では, 手元のデータが空でも次にすること
    (next) がデータを選ぶことにならず, 必須の問いか書き出しを指すことを
    確かめる関数

    Parameters
    ----------
    client: TestClient
        ユーザー

    Returns
    ----------
    None
    """
    def next_of(
        identifier: str, part: Optional[str] = None
    ) -> Optional[dict[str, Any]]:
        params = {"problem": identifier}
        if part is not None:
            params["part"] = part
        step: Optional[dict[str, Any]] = client.get(
            "/api/progress", params=params
        ).json()["next"]
        return step

    # シミュレータで集める方策は, データが無くても書き出す
    view = client.post("/api/problems",
                       json={"example": CLASSIFICATION_SAMPLE}).json()
    url = f"/api/problems/{view['id']}"
    base = f"/problems/{view['id']}"
    for key, value in POLICY_ANSWERS:
        response = client.put(f"{url}/answers", json={
            "id": f"{ml_quest.PART}.{key}", "value": value})
        assert response.status_code == 200, (key, response.json())
    decline_asked(client, url)
    view = client.get(url).json()
    source = {item["id"]: item for item in view["questions"]}["data.source"]
    assert source["applies"] and not source["answered"]
    # 画面も, データの欄を次に答える問いにしないよう, この値を読む
    assert view["data_needed"] is False
    assert next_of(view["id"]) == {
        "label": "書き出す",
        "detail": ("答えがそろったので、学習のプロジェクトを書き出します。"
                   "書き出した後に次の段階へ進めます。"),
        "path": f"{base}?export=0",
    }

    # 必須の問いが残れば, データでなくその問いを指す
    approver = {item["id"]: item for item in view["questions"]}[
        f"{ml_quest.PART}.policy.approver"]
    assert client.put(f"{url}/answers", json={
        "id": approver["id"], "value": None}).status_code == 200
    left = next_of(view["id"])
    assert left is not None and left["label"] == "問いに答える"
    assert left["path"] == f"{base}?section={approver['section']}"

    # データの分析が要る問題は, 今までどおりデータを選ぶ
    plain = client.post("/api/problems",
                        json={"example": CLASSIFICATION_SAMPLE}).json()
    assert plain["data_needed"] is True
    decline_asked(client, f"/api/problems/{plain['id']}")
    plain_next = next_of(plain["id"])
    assert plain_next is not None and plain_next["label"] == "データを選ぶ"

    # 段に分けた問題では段ごとに決める. 予測の段はデータを選び, 方策の段は
    # データが無くても書き出す
    view = client.post("/api/problems",
                       json={"example": FORECAST_SAMPLE}).json()
    url = f"/api/problems/{view['id']}"
    base = f"/problems/{view['id']}"
    client.post(f"{url}/parts", json={"name": "制御"})
    for key, value in [
        *POLICY_ANSWERS,
        ("from", [{"part": "1 段目", "output": "sales",
                   "column": "sales_forecast"}]),
    ]:
        response = client.put(f"{url}/answers", json={
            "id": f"ml.parts.1.{key}", "value": value})
        assert response.status_code == 200, (key, response.json())
    client.put(f"{url}/answers", json={"id": "action.part", "value": "制御"})
    decline_asked(client, url)
    first = next_of(view["id"], "1 段目")
    assert first is not None and first["label"] == "この段のデータを選ぶ"
    assert next_of(view["id"], "制御") == {
        "label": "書き出す",
        "detail": ("答えがそろったので、学習のプロジェクトを書き出します。"
                   "書き出した後に次の段階へ進めます。"),
        "path": f"{base}?section=5&handoff=1&export=1",
        "part": "制御",
    }
    assert [item["data_needed"]
            for item in client.get(url).json()["parts"]] == [True, False]

    # 方策の段に後の節の答え残しがあれば, データを待たずに, その節より前に
    # 残る他の段の必須の問いを指す (データを数えると, 境が 5 の節になり
    # この段のデータを選ぶことになっていた)
    for key in ["ml.parts.1.policy.approver", "ml.parts.0.evaluation.metric"]:
        assert client.put(f"{url}/answers", json={
            "id": key, "value": None}).status_code == 200
    sections = {item["id"]: item["section"]
                for item in client.get(url).json()["questions"]}
    metric = sections["ml.parts.0.evaluation.metric"]
    assert 5 < metric < sections["ml.parts.1.policy.approver"]
    assert next_of(view["id"], "制御") == {
        "label": "問いに答える",
        "detail": (f"「1 段目」の段の「{metric}. "
                   f"{ml_quest.SECTIONS[metric]}」に、答えていない問いが"
                   "あります。先にこの問いに答えてください。"),
        "path": f"{base}?section={metric}&handoff=0",
        "part": "1 段目",
    }


def test_progress_next_other_part_first(
    client: TestClient, tmp_path: Path
) -> None:
    """
    段に分けた問題で, 選んだ段の答えていない問いより前の節に他の段の必須の問いが
    残っていれば, 次にすること (next) がその段の問いを指すことを確認する関数

    1 段目を 8 の節まで答え終えても, 「傘」の段の 8 の節の問いが残って
    いれば, ML-Studio のバーは 9 の節ではなく「傘」の段の 8 の節を指す

    Parameters
    ----------
    client: TestClient
        テスト用のクライアント
    tmp_path: Path
        一時ディレクトリ

    Returns
    ----------
    None
    """
    # データを入れた見本に 2 段目「傘」を足し, 傘の段を 7 の節まで答える
    view = client.post("/api/problems",
                       json={"example": FORECAST_SAMPLE}).json()
    url = f"/api/problems/{view['id']}"
    base = f"/problems/{view['id']}"
    sales = tmp_path / "sales.csv"
    pd.DataFrame({
        "date": pd.date_range("2025-01-01", periods=60).strftime("%Y-%m-%d"),
        "store": ["a", "b"] * 30, "item": ["x", "y", "z"] * 20,
        "sales": range(60), "temperature_forecast": [20.0] * 60,
        "promo": [0, 1] * 30, "customers": range(60),
    }).to_csv(sales, index=False)
    assert client.post(f"{url}/data",
                       json={"path": str(sales)}).status_code == 200
    client.post(f"{url}/parts", json={"name": "傘"})
    client.put(f"{url}/answers", json={
        "id": "ml.parts.0.current", "value": {"type": "lag", "periods": 3}
    })
    for key, value in [
        ("from", [{"part": "1 段目", "output": "sales",
                   "column": "sales_forecast"}]),
        ("role", "predict"), ("unit", "row"), ("output", "class"),
        ("target.source", "column"), ("method", "scratch"),
        ("target.kind", "column"), ("what", "傘が要るか"),
    ]:
        assert client.put(f"{url}/answers", json={
            "id": f"ml.parts.1.{key}", "value": value
        }).status_code == 200
    rain = tmp_path / "rain.csv"
    pd.DataFrame({"date": ["2025-01-01", "2025-01-02", "2025-01-03"],
                  "temp": [10.0, 12.5, 8.0], "rain": [0.0, 3.5, 1.0],
                  "umbrella": [0, 1, 1]}).to_csv(rain, index=False)
    assert client.post(f"{url}/data", json={
        "path": str(rain), "part": 1
    }).status_code == 200
    for key, value in [
        ("ml.parts.1.task", "classification"),
        ("ml.parts.1.target.column", "umbrella"),
        ("ml.parts.1.baseline", "いつも傘を持っていかない"),
        ("ml.parts.1.information.known", ["temp"]),
        ("action.part", "傘"),
    ]:
        assert client.put(f"{url}/answers", json={
            "id": key, "value": value
        }).status_code == 200
    # 1 段目は 9 の節の問いを 1 つ残す (流れで問う任意の問いは飛ばす)
    client.put(f"{url}/answers",
               json={"id": "verification.success", "value": None})
    decline_asked(client, url)
    left = {item["id"]: item["section"]
            for item in client.get(url).json()["questions"]
            if item["applies"] and item["required"] and not item["answered"]}
    assert left == {"ml.parts.1.evaluation.metric": 8,
                    "verification.success": 9}

    def next_of(part: str) -> Optional[dict[str, Any]]:
        step: Optional[dict[str, Any]] = client.get("/api/progress", params={
            "problem": view["id"], "part": part
        }).json()["next"]
        return step

    # 1 段目の次にすることも, 前の節に残る傘の段の問いを指す. 段の名前は
    # 「傘」になる
    assert next_of("1 段目") == {
        "label": "問いに答える",
        "detail": ("「傘」の段の「8. 学習で見る指標」に、答えていない問いが"
                   "あります。先にこの問いに答えてください。"),
        "path": f"{base}?section=8&handoff=1",
        "part": "傘",
    }
    # 傘の段は, 自分の段の問いなので段の名前を文に入れない
    assert next_of("傘") == {
        "label": "問いに答える",
        "detail": "「8. 学習で見る指標」に答えていない問いがあります。",
        "path": f"{base}?section=8&handoff=1",
        "part": "傘",
    }

    # 傘の段の問いに答えると, 1 段目は自分の 9 の節へ戻る
    client.put(f"{url}/answers", json={
        "id": "ml.parts.1.evaluation.metric", "value": "accuracy"
    })
    assert next_of("1 段目") == {
        "label": "問いに答える",
        "detail": "「9. 成功の基準」に答えていない問いがあります。",
        "path": f"{base}?section=9&handoff=0",
        "part": "1 段目",
    }

    # 段の番号が無い 7 の節の問い (最終の答えをどの段から決めるか) は, 最後の
    # 段でだけ見る. 1 段目の次にすることは傘の段の問いとして指し, 傘の段の
    # 次にすることも同じ問いを飛ばさずに指す
    client.put(f"{url}/answers", json={"id": "action.part", "value": None})
    assert next_of("1 段目") == {
        "label": "問いに答える",
        "detail": ("「傘」の段の「7. 損得と制約」に、答えていない問いが"
                   "あります。先にこの問いに答えてください。"),
        "path": f"{base}?section=7&handoff=1",
        "part": "傘",
    }
    assert next_of("傘") == {
        "label": "問いに答える",
        "detail": "「7. 損得と制約」に答えていない問いがあります。",
        "path": f"{base}?section=7&handoff=1",
        "part": "傘",
    }

    # 損得を聞かない種類の課題では, 7 の節の名前を画面の節の一覧と揃える
    client.put(f"{url}/answers", json={"id": "issue.kind", "value": "build"})
    sections = client.get(url).json()["progress"]["sections"]
    title = next(item["title"] for item in sections if item["number"] == 7)
    assert title == "比べる相手と制約"
    asked = next_of("傘")
    assert asked is not None
    assert asked["detail"] == f"「7. {title}」に答えていない問いがあります。"

    # 1 段目の 6 の節に流れで問う任意の問いが残っても, 傘の段の次にすることは
    # 7 の節の必須の問いを指したまま (問題の画面の要点と確認の欄と同じ節)
    client.put(f"{url}/answers", json={
        "id": "ml.parts.0.information.unknown", "value": None
    })
    assert next_of("傘")["path"] == f"{base}?section=7&handoff=1"


def test_import_broken_problem_closes_once(
    client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """
    取り込む問題の設定の形が崩れているとき, 例外の文の末尾の「。」を外して
    括弧に入れ, 「。)。」にならないことを確認する関数

    Parameters
    ----------
    client: TestClient
        API を呼ぶクライアント
    tmp_path: Path
        一時ディレクトリ
    monkeypatch: pytest.MonkeyPatch
        ML-Quest の関数を差し替える pytest の機能

    Returns
    ----------
    None
    """
    path = tmp_path / "problem.yaml"
    path.write_text("name: x\n", encoding="utf-8")

    def broken(*args: Any, **kwargs: Any) -> Any:
        raise TypeError("バージョンに使えない値です。")

    monkeypatch.setattr(ml_quest, "load_problem", broken)
    imported = client.post("/api/problems/import", json={"path": str(path)})
    assert imported.status_code == 400
    assert imported.json()["detail"] == (
        "問題の形が崩れていて取り込めません (バージョンに使えない値です)。"
    )

    # 文が理由にならない組み込みの例外は, 英語の文を出さずに固定の文にする
    def missing(*args: Any, **kwargs: Any) -> Any:
        raise KeyError("sections")

    monkeypatch.setattr(ml_quest, "load_problem", missing)
    imported = client.post("/api/problems/import", json={"path": str(path)})
    assert imported.status_code == 400
    assert imported.json()["detail"] == (
        f"問題の取り込みに失敗しました。{UNEXPECTED_REASON}"
    )


# 気象庁の CSV の形 (先頭に説明の行, 地点の行, 項目の行, 空の行, 補足の行)
JMA_TEXT = (
    "ダウンロードした時刻：2026/12/08 21:28:31\n"
    "\n"
    ",東京,東京,東京,東京,東京,東京\n"
    "年月日,平均気温(℃),平均気温(℃),降水量の合計(mm),降水量の合計(mm),"
    "降水量の合計(mm),降水量の合計(mm)\n"
    ",,,,,,\n"
    ",,品質情報,,現象なし情報,品質情報,均質番号\n"
    "2016/1/1,7.5,8,0,1,8,1\n"
    "2016/1/2,7.3,8,0.5,0,8,1\n"
    "2016/1/3,9.3,8,3.0,0,8,1\n"
    "2016/1/4,9.2,8,1,0,8,1\n"
    "2016/1/5,10.9,8,12.5,0,8,1\n"
    "2016/1/6,8.1,8,0,1,8,1\n"
)


def test_shape_and_attach_with_options(
    client: TestClient, tmp_path: Path
) -> None:
    """
    説明の行がある CSV で, 読み方の案を返し, 選んだ読み方で入れられる
    ことを確かめる関数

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
    # 設定なしでは読めず, 読み方を決める画面を案内するエラー
    raw = tmp_path / "jma.csv"
    raw.write_bytes(JMA_TEXT.encode("shift_jis"))
    view = client.post("/api/problems", json={"name": "傘"}).json()
    url = f"/api/problems/{view['id']}"
    failed = client.post(f"{url}/data", json={"path": str(raw)})
    assert failed.status_code == 400
    assert "読み方を決める" in failed.json()["detail"]

    # 案は列の名前の行と値の列を選び, 品質情報の列を外す
    result = client.post(f"{url}/shape", json={"path": str(raw)}).json()
    shape = result["shape"]
    assert result["options"] is None
    assert shape["needed"] is True
    assert shape["options"]["header_row"] == 3
    assert shape["options"]["data_start"] == 6
    assert shape["options"]["columns"] == [0, 1, 3]
    assert shape["rows"][0] == ["ダウンロードした時刻：2026/12/08 21:28:31"]

    # 名前を変え, 作る列を足して入れる
    options = {
        **shape["options"],
        "names": ["date", "temp", "rain"],
        "derive": [{"name": "umbrella", "column": "rain", "compare": ">=",
                    "value": "1"}],
    }
    attached = client.post(f"{url}/data",
                           json={"path": str(raw), "options": options})
    assert attached.status_code == 200
    columns = next(q for q in attached.json()["questions"]
                   if q["id"] == "information.columns")["value"]
    assert columns == ["date", "temp", "rain", "umbrella"]
    # 入れたデータから列を読み直しても, 1 行目でなく読み方で読んだ名前
    # (作る列を含む) になる
    client.put(f"{url}/answers",
               json={"id": "information.columns", "value": ["x"]})
    read = client.post(f"{url}/columns", json={})
    assert read.status_code == 200
    assert next(q for q in read.json()["questions"]
                if q["id"] == "information.columns")["value"] == [
        "date", "temp", "rain", "umbrella"
    ]
    # 読み方を決めずに作った問題は数えず, 読み方を決めて入れると, 画面の
    # 「調整する」の欄で変えた項目に数える
    assert view["shaped"] is False
    assert attached.json()["shaped"] is True
    # 他の問いを出すか決める問いには gate が付く (任意の問いでも決める欄に残す)
    gates = {q["id"]: q["gate"] for q in view["questions"]}
    assert gates["ml.use"] is True
    assert gates["issue.kpi.current"] is False
    stored = yaml.safe_load(
        (tmp_path / "home" / "problems" / view["id"] / "problem.yaml")
        .read_text(encoding="utf-8")
    )
    assert stored["data"]["options"]["names"] == ["date", "temp", "rain"]
    assert stored["data"]["options"]["derive"][0]["name"] == "umbrella"

    # 場所を渡さなければ, 入れたデータの案と今の読み方を返す
    again = client.post(f"{url}/shape", json={}).json()
    assert again["shape"]["options"]["header_row"] == 3
    assert again["options"]["names"] == ["date", "temp", "rain"]

    # 入れたデータの読み方を変える (コピーの場所のまま入れ直す)
    source = next(q for q in attached.json()["questions"]
                  if q["id"] == "data.source")["value"]
    changed = client.post(f"{url}/data", json={
        "path": source, "options": {**options, "derive": []}
    })
    assert changed.status_code == 200
    columns = next(q for q in changed.json()["questions"]
                   if q["id"] == "information.columns")["value"]
    assert columns == ["date", "temp", "rain"]
    origin = next(q for q in changed.json()["questions"]
                  if q["id"] == "data.source")["value"]
    assert origin == source

    # 名前の数が合わない設定は, 画面の文のエラー
    wrong = client.post(f"{url}/data", json={
        "path": str(raw), "options": {**options, "names": ["date"]}
    })
    assert wrong.status_code == 400


def test_shape_not_csv(client: TestClient, tmp_path: Path) -> None:
    """
    CSV でないファイル, 表の形の行が無い CSV, 入れていないデータで, 案を
    返さないことを確かめる関数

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
    # CSV でないファイルと空の CSV は案なし
    view = client.post("/api/problems", json={"name": "案なし"}).json()
    url = f"/api/problems/{view['id']}"
    (tmp_path / "a.json").write_text("{}", encoding="utf-8")
    (tmp_path / "empty.csv").write_text("", encoding="utf-8")
    for name in ("a.json", "empty.csv"):
        result = client.post(f"{url}/shape",
                             json={"path": str(tmp_path / name)})
        assert result.json() == {"shape": None, "options": None,
                                 "from_part": None, "tables": {}}

    # 普通の CSV は案があり, 読み方を決める必要は無い
    pd.DataFrame({"x": [1, 2, 3], "y": [4, 5, 6]}).to_csv(
        tmp_path / "plain.csv", index=False
    )
    plain = client.post(f"{url}/shape",
                        json={"path": str(tmp_path / "plain.csv")}).json()
    assert plain["shape"]["needed"] is False

    # 入れていなければ 400, 無いファイルは 404 でなく案なし
    assert client.post(f"{url}/shape", json={}).status_code == 400
    missing = client.post(f"{url}/shape",
                          json={"path": str(tmp_path / "none.csv")})
    assert missing.json()["shape"] is None
    assert client.post("/api/problems/nothing/shape",
                       json={"path": str(tmp_path / "plain.csv")}
                       ).status_code == 404


def test_shape_from_other_part(client: TestClient, tmp_path: Path) -> None:
    """
    段に分けた問題で, 同じ CSV を入れた他の段の読み方を案と一緒に返す
    ことを確かめる関数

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
    # 1 段目に読み方を決めて入れる
    raw = tmp_path / "jma.csv"
    raw.write_bytes(JMA_TEXT.encode("shift_jis"))
    view = client.post("/api/problems",
                       json={"example": FORECAST_SAMPLE}).json()
    url = f"/api/problems/{view['id']}"
    assert client.post(f"{url}/parts", json={"name": "傘"}).status_code == 200
    shape = client.post(f"{url}/shape",
                        json={"path": str(raw), "part": 1}).json()
    assert shape["options"] is None and shape["from_part"] is None
    options = {**shape["shape"]["options"],
               "names": ["date", "temp", "rain"]}
    attached = client.post(f"{url}/data", json={
        "path": str(raw), "part": 0, "options": options
    })
    assert attached.status_code == 200
    # 読み方を決めたかは段ごと (1 段目だけ). 段に分けた問題の全体には付けない
    parts = attached.json()["parts"]
    assert [part["shaped"] for part in parts] == [True, False]
    assert attached.json()["shaped"] is False

    # 2 段目に同じファイルを入れるときは, 1 段目の読み方を返す
    other = client.post(f"{url}/shape",
                        json={"path": str(raw), "part": 1}).json()
    assert other["from_part"] == 0
    assert other["options"]["names"] == ["date", "temp", "rain"]
    # 入れた段そのものと, 違うファイルには返さない
    same = client.post(f"{url}/shape",
                       json={"path": str(raw), "part": 0}).json()
    assert same["from_part"] is None
    plain = tmp_path / "plain.csv"
    plain.write_text("x,y\n1,2\n", encoding="utf-8")
    assert client.post(f"{url}/shape", json={
        "path": str(plain), "part": 1
    }).json()["options"] is None


def test_add_part_after_any_role(client: TestClient) -> None:
    """
    どのテンプレートの段の後ろにも段を足せて, 列を渡せない組み合わせでは, 前の段から
    何を受け取るかを聞くことを確かめる関数

    Parameters
    ----------
    client: TestClient
        TestClient (API を呼ぶクライアント)

    Returns
    ----------
    None
    """
    # 役割がクラスタリングの問題にも足せる
    view = client.post("/api/problems",
                       json={"example": FORECAST_SAMPLE}).json()
    url = f"/api/problems/{view['id']}"
    client.put(f"{url}/answers", json={"id": "ml.parts.0.role",
                                       "value": "group"})
    added = client.post(f"{url}/parts", json={"name": "判定"})
    assert added.status_code == 200, added.text

    # 足した段のテンプレートを決めても, 前の段のテンプレートを直すようには求めない. 出力の列の
    # 無い段なので, 列の代わりに受け取るものを聞く
    decided = client.put(f"{url}/answers", json={
        "id": "ml.parts.1.role", "value": "predict"
    }).json()
    for view in (added.json(), decided):
        assert [item for item in view["findings"]
                if item["level"] == "error"
                and item["id"] == "ml.parts.0.role"] == []
    asked = {item["id"] for item in decided["questions"] if item["applies"]}
    assert "ml.parts.1.uses" in asked and "ml.parts.1.from" not in asked


def test_part_type(client: TestClient) -> None:
    """
    段の型のカードを選ぶと答えがまとめて入り, 直した答えと型を外した形が
    問題の画面に出ることを確かめる関数

    Parameters
    ----------
    client: TestClient
        TestClient (API を呼ぶクライアント)

    Returns
    ----------
    None
    """
    # 新しい問題は 1 段目だけで, 全ての型を選べて, まだ選んでいない
    view = client.post("/api/problems", json={"name": "型"}).json()
    url = f"/api/problems/{view['id']}"
    assert len(view["part_types"]) == 1
    first = view["part_types"][0]
    assert [item["value"] for item in first["types"]] == [
        item["value"] for item in ml_quest.PART_TYPES]
    assert first["state"] == {"value": None, "chosen": False,
                              "manual": False, "keys": [], "changed": []}

    # 型を選ぶと, 役割から問題の種類までが入る
    chosen = client.put(f"{url}/parts/0/type", json={"type": "forecasting"})
    assert chosen.status_code == 200, chosen.text
    state = chosen.json()["part_types"][0]["state"]
    assert state["value"] == "forecasting" and state["chosen"]
    assert "ml.parts.0.task" in state["keys"] and state["changed"] == []
    values = {item["id"]: item["value"]
              for item in chosen.json()["questions"]}
    assert values["ml.parts.0.role"] == "predict"
    assert values["ml.parts.0.task"] == "forecasting"

    # 答えを 1 つ直すと, 型から外れた問いに出る
    edited = client.put(f"{url}/answers", json={
        "id": "ml.parts.0.method", "value": "finetune"}).json()
    assert edited["part_types"][0]["state"]["changed"] == [
        "ml.parts.0.method"]

    # 型を外すと 1 つずつ答える形になり, 答えは残る
    manual = client.put(f"{url}/parts/0/type", json={"type": None}).json()
    assert manual["part_types"][0]["state"]["manual"]
    assert manual["part_types"][0]["state"]["value"] is None
    assert client.get(url).json()["part_types"][0]["state"]["manual"]

    # 知らない型と範囲の外の段は 400 で, 問題は変えない
    before = client.get(f"{url}/version").json()
    unknown = client.put(f"{url}/parts/0/type", json={"type": "magic"})
    assert unknown.status_code == 400
    assert unknown.json()["detail"] == "「magic」という型はありません。"
    outside = client.put(f"{url}/parts/3/type",
                         json={"type": "forecasting"})
    assert outside.status_code == 400
    assert client.get(f"{url}/version").json() == before


def test_part_type_former(client: TestClient) -> None:
    """
    後ろに段がある段でも, 全ての型を選べることを確かめる関数

    Parameters
    ----------
    client: TestClient
        TestClient (API を呼ぶクライアント)

    Returns
    ----------
    None
    """
    # 段を足しても, どの段でも全ての型が並ぶ
    view = client.post("/api/problems", json={"name": "段の型"}).json()
    url = f"/api/problems/{view['id']}"
    client.put(f"{url}/parts/0/type", json={"type": "forecasting"})
    added = client.post(f"{url}/parts", json={"name": "判定"})
    assert added.status_code == 200, added.text
    pairs = added.json()["part_types"]
    assert len(pairs) == 2
    assert [len(pair["types"]) for pair in pairs] == [
        len(ml_quest.PART_TYPES)] * 2
    assert pairs[0]["state"]["value"] == "forecasting"

    # 表の列を予測しない型も, 前の段で選べる
    former = client.put(f"{url}/parts/0/type", json={"type": "uplift"})
    assert former.status_code == 200, former.text
    assert former.json()["part_types"][0]["state"]["value"] == "uplift"
    last = client.put(f"{url}/parts/1/type",
                      json={"type": "classification"})
    assert last.status_code == 200, last.text
    assert last.json()["part_types"][1]["state"]["value"] == "classification"


def test_part_type_needs_type(client: TestClient) -> None:
    """
    本文に type が無いと 422 で断り, 型を外さないことを確かめる関数

    Parameters
    ----------
    client: TestClient
        TestClient (API を呼ぶクライアント)

    Returns
    ----------
    None
    """
    # 欠けた本文と綴りの違うキーは, 保存せずに 422
    view = client.post("/api/problems", json={"name": "型の本文"}).json()
    url = f"/api/problems/{view['id']}"
    client.put(f"{url}/parts/0/type", json={"type": "classification"})
    for body in ({}, {"tpye": None}):
        refused = client.put(f"{url}/parts/0/type", json=body)
        assert refused.status_code == 422
    state = client.get(url).json()["part_types"][0]["state"]
    assert state["value"] == "classification" and not state["manual"]


def test_part_types_of_broken_part(monkeypatch: pytest.MonkeyPatch) -> None:
    """
    ML-Quest が型を求められない段は, 選べる型を空にし, 何も選んでいない
    値を返すことを確かめる関数

    Parameters
    ----------
    monkeypatch: pytest.MonkeyPatch
        ML-Quest の part_type を差し替える道具

    Returns
    ----------
    None
    """
    # 段の中身が辞書でない段は, ML-Quest が選んでいない値を返す
    problem = ml_quest.apply_type(ml_quest.new_problem("壊れた段"), 0,
                                  "forecasting")
    problem = ml_quest.add_part(problem, "判定")
    problem["ml"]["parts"][1] = "壊れた段"
    pairs = api.part_types_of(problem)
    assert pairs[0]["state"]["value"] == "forecasting"
    assert pairs[1]["state"]["value"] is None
    assert not pairs[1]["state"]["chosen"]

    # ML-Quest が ValueError を出す段は, 選べる型を空にして続ける
    original = ml_quest.part_type

    def refuse(target: dict[str, Any], part: int) -> dict[str, Any]:
        if part == 1:
            raise ValueError("段の中身が正しくありません。")
        return original(target, part)

    monkeypatch.setattr(ml_quest, "part_type", refuse)
    pairs = api.part_types_of(problem)
    assert pairs[0]["state"]["value"] == "forecasting"
    assert pairs[1] == {
        "types": [],
        "state": {"value": None, "chosen": False, "manual": False,
                  "keys": [], "changed": []},
    }


def record_place(
    tmp_path: Path, problem_id: str, place: Path,
    part: Optional[int] = None
) -> None:
    """
    問題の設定に学習のプロジェクトの場所を書き, 場所に骨組みの目印を置く
    関数 (書き出しの記録の代わり)

    Parameters
    ----------
    tmp_path: Path
        一時ディレクトリ
    problem_id: str
        識別子
    place: Path
        学習のプロジェクトのフォルダ
    part: Optional[int] = None
        段の番号 (None なら段に分けていない問題の記録)

    Returns
    ----------
    None
    """
    # 記録は ML-Quest の record_project と同じ形
    file = tmp_path / "home" / "problems" / problem_id / "problem.yaml"
    problem = yaml.safe_load(file.read_text(encoding="utf-8"))
    record = {"path": str(place), "dataset": str(place / "data"),
              "model_spec": None}
    if part is None:
        problem["project"] = record
    else:
        problem["ml"]["parts"][part]["project"] = record
    file.write_text(yaml.safe_dump(problem, allow_unicode=True),
                    encoding="utf-8")
    (place / "configs" / "default").mkdir(parents=True, exist_ok=True)
    (place / "configs" / "default" / "train.yaml").write_text(
        "data: {}\n", encoding="utf-8")


def test_owned_and_delete_projects(client: TestClient, tmp_path: Path) -> None:
    """
    問題につながる学習のプロジェクトのフォルダを返し, projects=true のとき
    だけ共有していないフォルダを消すことを確かめる関数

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
    # 段に分けていない問題 A と, 段に分けた問題 B. B の 1 段目は A と同じ
    # フォルダ, 2 段目は B だけのフォルダ
    first = client.post("/api/problems", json={"name": "A"}).json()["id"]
    second = client.post("/api/problems",
                         json={"example": FORECAST_SAMPLE}).json()["id"]
    assert client.post(f"/api/problems/{second}/parts",
                       json={"name": "判定"}).is_success
    projects = tmp_path / "projects"
    common, only_a, only_b = (projects / "common", projects / "only-a",
                              projects / "only-b")
    record_place(tmp_path, first, only_a)
    record_place(tmp_path, second, common, part=0)
    record_place(tmp_path, second, only_b, part=1)
    # 使う人のファイル (目印の無いフォルダ) は消さない
    mine = tmp_path / "mine"
    mine.mkdir()
    (mine / "note.txt").write_text("残す", encoding="utf-8")

    # 何も記録していない問題は, 空の並び
    empty = client.post("/api/problems", json={"name": "C"}).json()["id"]
    owned = client.get(f"/api/problems/{empty}/owned").json()
    assert owned["projects"] == []
    assert owned["remove"] == [{"label": "問題", "count": 1}]
    assert owned["keep"] == [] and owned["busy"] is None
    assert owned["problem_file"] == str(
        (tmp_path / "home" / "problems" / empty / "problem.yaml").resolve())

    # B の段の記録 (段の名前付き). A はまだ only-a だけなので共有は無い
    owned = client.get(f"/api/problems/{second}/owned").json()
    names = [item["part"] for item in owned["projects"]]
    assert len(names) == 2 and isinstance(names[0], str)
    assert names[1] == "判定"
    assert [(item["path"], item["exists"], item["shared"], item["reason"])
            for item in owned["projects"]] == [
        (str(common), True, False, None), (str(only_b), True, False, None)
    ]

    # A も common を記録すると, 両方の問題で共有になる (段に分けていない
    # 問題の記録は part が None)
    record_place(tmp_path, first, common)
    owned = client.get(f"/api/problems/{first}/owned").json()
    assert owned["projects"] == [
        {"path": str(common), "part": None, "exists": True, "shared": True,
         "reason": "ほかの問題でも使っているので残ります。"}
    ]
    shared = client.get(f"/api/problems/{second}/owned").json()["projects"]
    assert [item["shared"] for item in shared] == [True, False]
    assert [item["reason"] is None for item in shared] == [False, True]

    # 引数なしでは, フォルダを消さない
    assert client.delete(f"/api/problems/{empty}").status_code == 204
    assert client.get(f"/api/problems/{empty}/owned").status_code == 404

    # projects=true では, 共有していない only-b だけを消す
    deleted = client.delete(f"/api/problems/{second}?projects=true")
    assert deleted.status_code == 204
    assert not only_b.exists()
    assert (common / "configs" / "default" / "train.yaml").is_file()
    assert (only_a / "configs" / "default" / "train.yaml").is_file()
    assert (mine / "note.txt").is_file()

    # B が消えたので common は A だけの物になる. 引数なしでは残る
    owned = client.get(f"/api/problems/{first}/owned").json()
    assert owned["projects"] == [
        {"path": str(common), "part": None, "exists": True, "shared": False,
         "reason": None}
    ]
    assert client.delete(f"/api/problems/{first}").status_code == 204
    assert common.is_dir() and only_a.is_dir()


def test_delete_projects_safety(client: TestClient, tmp_path: Path) -> None:
    """
    projects=true でも, 目印の無いフォルダ, 入れ子の共有, 大事な場所を
    消さないことを確かめる関数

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
    # 目印を消したフォルダ (使う人が別の物に置き換えた) は exists が False
    replaced = client.post("/api/problems", json={"name": "置換"}).json()["id"]
    place = tmp_path / "replaced"
    record_place(tmp_path, replaced, place)
    (place / "configs" / "default" / "train.yaml").unlink()
    (place / "mine.txt").write_text("残す", encoding="utf-8")
    owned = client.get(f"/api/problems/{replaced}/owned").json()
    assert owned["projects"][0]["exists"] is False
    assert owned["projects"][0]["reason"] is None
    assert client.delete(
        f"/api/problems/{replaced}?projects=true").status_code == 204
    assert (place / "mine.txt").is_file()

    # ほかの問題の記録がこのフォルダの中にあれば共有 (消すと一緒に消える)
    outer = client.post("/api/problems", json={"name": "外"}).json()["id"]
    inner = client.post("/api/problems", json={"name": "中"}).json()["id"]
    record_place(tmp_path, outer, tmp_path / "outer")
    record_place(tmp_path, inner, tmp_path / "outer" / "inner")
    owned = client.get(f"/api/problems/{outer}/owned").json()
    assert owned["projects"][0]["shared"] is True
    assert client.delete(
        f"/api/problems/{outer}?projects=true").status_code == 204
    assert (tmp_path / "outer" / "inner").is_dir()

    # 読めない問題の設定がこの場所を含めば共有とみなす
    lonely = client.post("/api/problems", json={"name": "1つ"}).json()["id"]
    target = tmp_path / "lonely"
    record_place(tmp_path, lonely, target)
    broken = tmp_path / "home" / "problems" / inner / "problem.yaml"
    broken.write_text(f"project: [{target}\n", encoding="utf-8")
    owned = client.get(f"/api/problems/{lonely}/owned").json()
    assert owned["projects"][0]["shared"] is True

    # 壊れた問題そのものも, 記録の無い問題として消せる
    owned = client.get(f"/api/problems/{inner}/owned").json()
    assert owned["projects"] == []
    assert client.delete(
        f"/api/problems/{inner}?projects=true").status_code == 204
    assert (tmp_path / "outer" / "inner").is_dir()

    # 大事な場所 (このアプリの保存場所を含む場所) を指す記録は, 理由を付けて
    # 消さない
    risky = client.post("/api/problems", json={"name": "危険"}).json()["id"]
    record_place(tmp_path, risky, tmp_path / "home")
    owned = client.get(f"/api/problems/{risky}/owned").json()
    assert owned["projects"][0]["reason"] == "ホームや保存場所を含むので残ります。"
    assert owned["projects"][0]["shared"] is False
    assert client.delete(
        f"/api/problems/{risky}?projects=true").status_code == 204
    assert (tmp_path / "home" / "problems").is_dir()


def test_delete_projects_keeps_original_data(
    client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """
    手元のデータが中にあるフォルダは, projects=true でも消さないことと,
    消す前に判定が変わったときの 400 を確かめる関数

    Parameters
    ----------
    client: TestClient
        ユーザー
    tmp_path: Path
        一時ディレクトリ
    monkeypatch: pytest.MonkeyPatch
        差し替え

    Returns
    ----------
    None
    """
    # 段に分けた問題の 2 段目の元のデータが, 1 段目のフォルダの中にある
    problem_id = client.post("/api/problems",
                             json={"example": FORECAST_SAMPLE}).json()["id"]
    assert client.post(f"/api/problems/{problem_id}/parts",
                       json={"name": "判定"}).is_success
    place = tmp_path / "work"
    record_place(tmp_path, problem_id, place, part=0)
    original = place / "raw" / "weather.csv"
    original.parent.mkdir(parents=True)
    original.write_text("a,b\n1,2\n", encoding="utf-8")
    file = tmp_path / "home" / "problems" / problem_id / "problem.yaml"
    problem = yaml.safe_load(file.read_text(encoding="utf-8"))
    data = problem["ml"]["parts"][1].setdefault("data", {})
    data["origin"] = str(original)
    file.write_text(yaml.safe_dump(problem, allow_unicode=True),
                    encoding="utf-8")
    owned = client.get(f"/api/problems/{problem_id}/owned").json()
    assert owned["projects"][0]["reason"] == (
        "手元のデータが入っているので残ります。"
    )
    assert owned["projects"][0]["shared"] is False

    # 消す前に判定が変わり, 大事な場所が理由無しで当たると何も消さずに 400
    record_place(tmp_path, problem_id, tmp_path / "home", part=1)
    monkeypatch.setattr(api, "kept_reason", lambda *args: None)
    refused = client.delete(f"/api/problems/{problem_id}?projects=true")
    assert refused.status_code == 400
    assert "印を外して" in refused.json()["detail"]
    assert original.is_file() and place.is_dir()
    assert client.get(f"/api/problems/{problem_id}").is_success
    monkeypatch.undo()

    # 理由の付いたフォルダは, projects=true でも元のデータごと残る
    assert client.delete(
        f"/api/problems/{problem_id}?projects=true").status_code == 204
    assert original.is_file()
    assert client.get(f"/api/problems/{problem_id}").status_code == 404


# リポジトリの ml-studio に置く, 課題と型と相対パスのデータだけを書いた
# 問題のファイル (isue は issue の書き間違い)
REPOSITORY_FILE = """\
name: 傘を持っていくか
issue:
  owner: 自分
  pain: 傘を持たずに出て濡れる
isue:
  current: 毎朝の空を見て決める
ml:
  use: true
  parts:
    - type: classification
      baseline: いつも持っていかない
data:
  source: data/rain.csv
"""


def write_repository(root: Path, files: dict[str, str]) -> Path:
    """
    合成のリポジトリを作り, ml-studio に問題のファイルを, data に表を置く
    関数

    Parameters
    ----------
    root: Path
        リポジトリのディレクトリ
    files: dict[str, str]
        ml-studio に置くファイルの名前から中身

    Returns
    ----------
    root: Path
        リポジトリのディレクトリ
    """
    # 問題のファイルと, 相対パスで指す表
    (root / ml_quest.REPOSITORY_FOLDER).mkdir(parents=True)
    for name, text in files.items():
        (root / ml_quest.REPOSITORY_FOLDER / name).write_text(
            text, encoding="utf-8")
    (root / "data").mkdir()
    pd.DataFrame({"date": ["2025-01-01", "2025-01-02", "2025-01-03"],
                  "temp": [10.0, 12.5, 8.0],
                  "umbrella": [0, 1, 1]}).to_csv(root / "data" / "rain.csv",
                                                 index=False)

    return root


def test_repository_list(client: TestClient, tmp_path: Path) -> None:
    """
    リポジトリの ml-studio の問題のファイルを, 読めない理由と一緒に名前の
    順に並べ, 絶対パスのフォルダだけを受け付けることを確かめる関数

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
    # ml-studio が無ければ空の並び
    bare = tmp_path / "bare"
    bare.mkdir()
    listed = client.get("/api/repository", params={"path": str(bare)})
    assert listed.status_code == 200, listed.text
    assert listed.json() == {
        "path": str(bare), "folder": str(bare / "ml-studio"),
        "exists": False, "items": [],
    }

    # ml-studio があって空なら, あることだけを返す
    (bare / "ml-studio").mkdir()
    listed = client.get("/api/repository", params={"path": str(bare)})
    assert listed.json()["exists"] is True
    assert listed.json()["items"] == []

    # 読めるファイルと読めないファイルを名前の順に並べる (他の拡張子は除く)
    root = write_repository(tmp_path / "repo", {
        "umbrella.yaml": REPOSITORY_FILE, "broken.yml": "issue: [\n",
        "memo.txt": "メモ",
    })
    items = client.get("/api/repository",
                       params={"path": str(root)}).json()["items"]
    assert [(item["file"], item["name"]) for item in items] == [
        ("broken.yml", None), ("umbrella.yaml", "傘を持っていくか"),
    ]
    assert items[0]["error"] and "broken.yml" in items[0]["error"]
    assert items[1]["error"] is None
    assert items[1]["path"] == str(root / "ml-studio" / "umbrella.yaml")

    # 相対パス, 無い場所, ファイルは日本語の文の 400
    for path, words in [("repo", "絶対パス"),
                        (str(tmp_path / "none"), "見つかりません"),
                        (str(root / "data" / "rain.csv"), "フォルダではありません")]:
        response = client.get("/api/repository", params={"path": path})
        assert response.status_code == 400, path
        assert words in response.json()["detail"]


def test_repository_create(client: TestClient, tmp_path: Path) -> None:
    """
    リポジトリの問題のファイルから問題の設定を作ると, 書いた問いが答えた
    状態になり, 相対パスのデータを写して列まで読み, 書き間違えたキーが確認
    に出ることを確かめる関数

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
    # 作った問題は保存場所のコピーで, 元のファイルは変えない
    root = write_repository(tmp_path / "repo",
                            {"umbrella.yaml": REPOSITORY_FILE})
    created = client.post("/api/problems/repository", json={
        "path": str(root), "file": "umbrella.yaml"
    })
    assert created.status_code == 201, created.text
    view = created.json()
    assert view["data_errors"] == []
    assert view["name"] == "傘を持っていくか"
    assert (root / "ml-studio" / "umbrella.yaml").read_text(
        encoding="utf-8") == REPOSITORY_FILE
    problem = yaml.safe_load(
        client.get(f"/api/problems/{view['id']}/download").text)
    assert "origin" not in problem

    # 書いた問いと型の答えが入り, 書いていない問いはまだ答えていない
    answers = {q["id"]: q for q in view["questions"]}
    assert answers["issue.pain"]["value"] == "傘を持たずに出て濡れる"
    assert answers["ml.parts.0.task"]["value"] == "classification"
    assert answers["issue.kpi.name"]["answered"] is False

    # データは保存場所に写して読み, 列の名前も入る
    source = Path(problem["data"]["source"])
    assert source.is_relative_to(tmp_path / "home" / "problems" / view["id"])
    assert source.name == "rain.csv"
    assert answers["information.columns"]["value"] == [
        "date", "temp", "umbrella"]

    # 書き間違えたキーは見直すところに出る
    typo = [item for item in view["findings"] if item["id"] == "isue"]
    assert [item["level"] for item in typo] == ["warning"], view["findings"]

    # 一覧に並ぶ
    listed = client.get("/api/problems").json()
    assert [item["id"] for item in listed] == [view["id"]]


def test_repository_create_unread_data(
    client: TestClient, tmp_path: Path
) -> None:
    """
    データを読めなくても問題の設定は作り, 読めない理由を返してデータの
    記録を外すことと, ml-studio の外のファイルと読めないファイルは作らないことを
    確かめる関数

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
    # 無いデータの場所を書いたファイル
    text = REPOSITORY_FILE.replace("data/rain.csv", "data/none.csv")
    root = write_repository(tmp_path / "repo", {
        "none.yaml": text, "broken.yaml": "issue: [\n",
    })
    created = client.post("/api/problems/repository", json={
        "path": str(root), "file": "none.yaml"
    })
    assert created.status_code == 201, created.text
    view = created.json()
    missing = root / "data" / "none.csv"
    assert view["data_errors"] == [
        f"{missing} が見つからないので、データは入れていません。"
    ]
    source = next(q["value"] for q in view["questions"]
                  if q["id"] == "data.source")
    assert source is None

    # 名前を書いていなければファイルの名前を付ける
    nameless = REPOSITORY_FILE.replace("name: 傘を持っていくか\n", "")
    (root / "ml-studio" / "nameless.yaml").write_text(nameless,
                                                      encoding="utf-8")
    view = client.post("/api/problems/repository", json={
        "path": str(root), "file": "nameless.yaml"
    }).json()
    assert view["name"] == "nameless"

    # ml-studio の外と読めないファイルは日本語の文の 400 で, 作らない
    for name in ["../data/rain.csv", "broken.yaml", "none.yml"]:
        response = client.post("/api/problems/repository", json={
            "path": str(root), "file": name
        })
        assert response.status_code == 400, name
        assert response.json()["detail"]
    response = client.post("/api/problems/repository", json={
        "path": "repo", "file": "none.yaml"
    })
    assert response.status_code == 400
    assert len(client.get("/api/problems").json()) == 2


def test_repository_create_keeps_written(
    client: TestClient, tmp_path: Path
) -> None:
    """
    リポジトリの問題のファイルに書いた使えるデータの列は, データを読んでも
    残すことと, 有るのに読めないデータは理由を返して外すことを確かめる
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
    # 使えるデータの列を 2 つだけ書いたファイルと, 中身の壊れた parquet を
    # 指すファイル
    written = REPOSITORY_FILE.replace(
        "data:\n", "information:\n  columns: [date, umbrella]\ndata:\n")
    broken = REPOSITORY_FILE.replace("data/rain.csv", "data/broken.parquet")
    root = write_repository(tmp_path / "repo", {
        "written.yaml": written, "broken.yaml": broken,
    })
    (root / "data" / "broken.parquet").write_bytes(b"not parquet")
    view = client.post("/api/problems/repository", json={
        "path": str(root), "file": "written.yaml"
    }).json()
    assert view["data_errors"] == []
    columns = next(q["value"] for q in view["questions"]
                   if q["id"] == "information.columns")
    assert columns == ["date", "umbrella"]

    # 読めなかったデータは場所と理由を 1 文にし, データの記録は外す
    view = client.post("/api/problems/repository", json={
        "path": str(root), "file": "broken.yaml"
    }).json()
    place = root / "data" / "broken.parquet"
    assert len(view["data_errors"]) == 1
    assert view["data_errors"][0].startswith(
        f"{place} を読めなかったので、データは入れていません (")
    assert next(q["value"] for q in view["questions"]
                if q["id"] == "data.source") is None


def test_repository_broken_shapes(client: TestClient, tmp_path: Path) -> None:
    """
    問題の画面に出せない形のファイルは, 一覧の時点で読めない理由を出し,
    作ろうとしても想定外にせず崩れた項目の文で断ることを確かめる関数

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
    # 上の項目が辞書でない, 役割の並びが並びでない, 辞書の並びでない
    root = write_repository(tmp_path / "repo", {
        "a.yaml": "ml: 3\n",
        "b.yaml": "ml: {use: true, parts: 5}\n",
        "c.yaml": "ml: {use: true, parts: [1, 2]}\n",
    })
    expected = {
        "a.yaml": "問題の形が崩れていて取り込めません (ml は項目の辞書にして"
                  "ください)。",
        "b.yaml": "問題の形が崩れていて取り込めません (ml.parts は役割の辞書"
                  "の並びにしてください)。",
        "c.yaml": "問題の形が崩れていて取り込めません (ml.parts は役割の辞書"
                  "の並びにしてください)。",
    }
    items = client.get("/api/repository",
                       params={"path": str(root)}).json()["items"]
    assert {item["file"]: item["error"] for item in items} == expected
    for name, text in expected.items():
        response = client.post("/api/problems/repository", json={
            "path": str(root), "file": name
        })
        assert response.status_code == 400
        assert response.json()["detail"] == text
    assert client.get("/api/problems").json() == []


@pytest.mark.skipif(os.geteuid() == 0, reason="root は権限を無視するため")
def test_repository_without_permission(
    client: TestClient, tmp_path: Path
) -> None:
    """
    読む権限の無い場所を選ぶと, 日本語の文の 400 を返すことを確かめる関数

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
    # 中を調べる権限の無いフォルダの下
    closed = tmp_path / "closed"
    (closed / "repo").mkdir(parents=True)
    closed.chmod(0)
    try:
        response = client.get("/api/repository",
                              params={"path": str(closed / "repo")})
        created = client.post("/api/problems/repository", json={
            "path": str(closed / "repo"), "file": "a.yaml"
        })
    finally:
        closed.chmod(0o755)
    for answer in (response, created):
        assert answer.status_code == 400
        assert "権限がありません" in answer.json()["detail"]


def test_repository_data_rules(
    client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """
    リポジトリの外を指すデータと, 読み方が辞書でないデータは読まずに知らせ,
    読むときの想定外の例外でも問題の設定は作ることを確かめる関数

    Parameters
    ----------
    client: TestClient
        ユーザー
    tmp_path: Path
        一時ディレクトリ
    monkeypatch: pytest.MonkeyPatch
        読む関数を差し替える pytest の機能

    Returns
    ----------
    None
    """
    # リポジトリの外 (絶対パスと ..) と, 辞書でない読み方
    outside = tmp_path / "outside.csv"
    outside.write_text("a\n1\n", encoding="utf-8")
    root = write_repository(tmp_path / "repo", {
        "absolute.yaml": REPOSITORY_FILE.replace("data/rain.csv",
                                                 str(outside)),
        "parent.yaml": REPOSITORY_FILE.replace("data/rain.csv",
                                               "../outside.csv"),
        "options.yaml": REPOSITORY_FILE.replace(
            "data/rain.csv", "data/rain.csv\n  options: 3"),
        "plain.yaml": REPOSITORY_FILE,
    })
    copies_before = list((tmp_path / "home").rglob("outside.csv"))

    def create(name: str) -> dict[str, Any]:
        response = client.post("/api/problems/repository", json={
            "path": str(root), "file": name
        })
        assert response.status_code == 201, response.text
        view: dict[str, Any] = response.json()
        assert next(q["value"] for q in view["questions"]
                    if q["id"] == "data.source") is None
        return view

    for name in ["absolute.yaml", "parent.yaml"]:
        assert create(name)["data_errors"] == [
            f"{outside} はリポジトリの外を指しているので、データは入れて"
            "いません。画面で入れ直してください。"
        ]
    assert list((tmp_path / "home").rglob("outside.csv")) == copies_before
    rain = root / "data" / "rain.csv"
    assert create("options.yaml")["data_errors"] == [
        f"{rain} の読み方 (data.options) が項目の辞書でないので、データは"
        "入れていません。"
    ]

    # 想定外の例外は固定の文にする
    def broken(*args: Any, **kwargs: Any) -> None:
        raise RuntimeError("内部の失敗")

    monkeypatch.setattr(api, "attach_and_clean", broken)
    assert create("plain.yaml")["data_errors"] == [
        f"{rain} を読めなかったので、データは入れていません。"
    ]


def test_repository_chained_data(client: TestClient, tmp_path: Path) -> None:
    """
    段に分けた問題では段ごとにデータを読み, 読めない段だけデータの記録を
    外すことを確かめる関数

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
    # 1 段目は読める表, 2 段目は無い表
    text = """\
name: 傘
ml:
  use: true
  parts:
    - id: 天気
      data:
        source: data/rain.csv
    - id: 傘
      data:
        source: data/none.csv
"""
    root = write_repository(tmp_path / "repo", {"chained.yaml": text})
    response = client.post("/api/problems/repository", json={
        "path": str(root), "file": "chained.yaml"
    })
    assert response.status_code == 201, response.text
    view = response.json()
    assert view["data_errors"] == [
        f"{root / 'data' / 'none.csv'} が見つからないので、データは入れて"
        "いません。"
    ]
    values = {q["id"]: q["value"] for q in view["questions"]}
    weather = Path(values["ml.parts.0.data.source"])
    assert weather.is_relative_to(tmp_path / "home" / "problems" / view["id"])
    assert values["ml.parts.0.information.columns"] == [
        "date", "temp", "umbrella"]
    assert values["ml.parts.1.data.source"] is None


def write_pipes(root: Path, extra: str = "") -> Path:
    """
    区画ごとの水道管の網を, 辺の両端の列が決まった名前でない頂点と辺の表に
    書く関数

    Parameters
    ----------
    root: Path
        書く場所
    extra: str = ""
        グラフの番号の列の名前 (空なら書かず, 網は 1 枚)

    Returns
    ----------
    path: Path
        頂点と辺の表のあるフォルダ
    """
    path = root / "pipes"
    path.mkdir()
    nodes, edges = [], []
    for town in range(4 if extra else 1):
        group = {extra: f"区画{town}"} if extra else {}
        nodes += [{**group, "継ぎ目": f"P{index}", "高さ": index * 0.5}
                  for index in range(5)]
        edges += [{**group, "上流": f"P{index - 1}", "下流": f"P{index}",
                   "長さ": index * 2.0} for index in range(1, 5)]
    pd.DataFrame(nodes).to_csv(path / "points.csv", index=False)
    pd.DataFrame(edges).to_csv(path / "pipes.csv", index=False)

    return path


def test_graph_columns_chosen(client: TestClient, tmp_path: Path) -> None:
    """
    辺の両端の列が自動で見つからない頂点と辺の表は, 選べる列を返し, 列を選ぶ
    とグラフとして読めることを確かめる関数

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
    source = write_pipes(tmp_path, "区画")
    view = client.post("/api/problems", json={"name": "水道"}).json()
    url = f"/api/problems/{view['id']}"
    refused = client.post(f"{url}/data", json={"path": str(source)})
    assert refused.status_code == 400
    found = client.post(f"{url}/shape", json={"path": str(source)}).json()
    assert found["tables"] == {
        "pipes.csv": ["区画", "上流", "下流", "長さ"],
        "points.csv": ["区画", "継ぎ目", "高さ"],
    }
    chosen = client.post(f"{url}/data", json={"path": str(source), "options": {
        "from_column": "上流", "to_column": "下流"
    }})
    assert chosen.status_code == 200, chosen.text
    view = chosen.json()
    assert view["graph_count"] == 4
    # 入れた後に選び直すときは, 保存したコピーの列と今の読み方を返す
    again = client.post(f"{url}/shape", json={}).json()
    assert again["tables"] == found["tables"]
    assert again["options"]["from_column"] == "上流"


def test_graph_count_only_for_graphs(
    client: TestClient, tmp_path: Path
) -> None:
    """
    1 枚の網は枚数が 1 で, 表のデータには枚数が無いことを確かめる関数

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
    view = client.post("/api/problems", json={"name": "水道"}).json()
    url = f"/api/problems/{view['id']}"
    one = client.post(f"{url}/data", json={
        "path": str(write_pipes(tmp_path)),
        "options": {"from_column": "上流", "to_column": "下流"}
    })
    assert one.status_code == 200, one.text
    assert one.json()["graph_count"] == 1
    table = tmp_path / "plain.csv"
    table.write_text("x,y\n1,2\n3,4\n", encoding="utf-8")
    plain = client.post(f"{url}/data", json={"path": str(table)}).json()
    assert plain["graph_count"] is None
    assert client.post(f"{url}/shape", json={}).json()["tables"] == {}


def test_pairs_name_their_folders() -> None:
    """
    組として読んだ画像か音声は, 式で使う名前がどのフォルダのものかを返し, 組として
    読んでいなければ何も返さないことを確かめる関数

    Parameters
    ----------
    None

    Returns
    ----------
    None
    """
    folders = {"main": "mix", "others": ["high", "low"],
               "names": ["high", "low"], "count": 60, "alike": True,
               "paired": True}
    partner = {"shape": [1, 1024], "kind": "audio"}
    data = {
        "reading": {"arrays": False, "folders": folders},
        "shapes": {"high": {**partner, "material": "high", "column": "high"},
                   "low": {**partner, "material": "low", "column": "low"},
                   "audio": {"shape": [1, 1024], "folder": "mix"}},
    }
    assert api.pairs_of({"version": 2, "data": data}) == {
        "kind": "audio", "count": 60, "items": [
            {"name": "audio", "folder": "mix", "kind": "audio"},
            {"name": "high", "folder": "high", "kind": "audio"},
            {"name": "low", "folder": "low", "kind": "audio"},
        ]
    }

    # クラスのフォルダとして読んだときと, 読み方の記録が無いとき
    apart = {**data, "reading": {"folders": {**folders, "paired": False}}}
    for other in (apart, {**data, "reading": {"arrays": False}}, {}):
        assert api.pairs_of({"version": 2, "data": other}) is None


def test_mixed_pairs_name_their_kinds() -> None:
    """
    左右の画像と点群の組では, 式で使う名前ごとに種類を返し, 件の側の種類を組の種類に
    することを確かめる関数

    Parameters
    ----------
    None

    Returns
    ----------
    None
    """
    cloud = {"shape": [128, 3], "kind": "pointcloud", "main_kind": "image",
             "material": "cloud", "column": "cloud"}
    right = {"shape": [3, 32, 32], "kind": "image", "material": "right",
             "column": "right"}
    data = {
        "reading": {"folders": {"count": 240, "paired": True}},
        "shapes": {"image": {"shape": [3, 32, 32], "folder": "left"},
                   "cloud": cloud, "right": right},
    }
    assert api.pairs_of({"version": 2, "data": data}) == {
        "kind": "image", "count": 240, "items": [
            {"name": "image", "folder": "left", "kind": "image"},
            {"name": "cloud", "folder": "cloud", "kind": "pointcloud"},
            {"name": "right", "folder": "right", "kind": "image"},
        ]
    }


def test_arrays_name_their_shapes() -> None:
    """
    数値の配列は, 元の配列の名前と 1 件の形を返し, 一緒に置いた表の列と, 足したチャ
    ンネルの軸は除くことを確かめる関数

    Parameters
    ----------
    None

    Returns
    ----------
    None
    """
    data = {
        "loader": "array_folder",
        "shapes": {
            "array": {"shape": [1, 16, 16], "origin": "field"},
            "target": {"shape": [3, 16, 16], "origin": "flow"},
            "wall": {"shape": [8, 3], "material": "wall", "column": "wall"},
            "speed_": {"shape": [1], "column": "speed", "beside": True,
                       "packed": True},
            "note": {"shape": [1], "column": "note", "beside": True},
        },
    }
    assert api.arrays_of({"version": 2, "data": data}) == [
        {"name": "field", "shape": [16, 16]},
        {"name": "flow", "shape": [3, 16, 16]},
        {"name": "wall", "shape": [8, 3]},
        {"name": "speed", "shape": [1]},
    ]

    # 配列でないデータと, 形の記録が無いデータ
    for other in ({**data, "loader": "image_folder"},
                  {**data, "shapes": None}, {}):
        assert api.arrays_of({"version": 2, "data": other}) is None


def test_view_tells_arrays(client: TestClient, tmp_path: Path) -> None:
    """
    2 種類の場の .npz を入れると, 配列の名前と形が画面に渡ることを確かめる関数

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
    numbers = np.random.default_rng(0)
    path = tmp_path / "plate.npz"
    np.savez(path, force=numbers.normal(size=(40, 16, 16)),
             heat=numbers.normal(size=(40, 16, 16)),
             speed=numbers.normal(size=40))
    view = client.post("/api/problems", json={"name": "板の温度"}).json()
    url = f"/api/problems/{view['id']}"
    for key, value in (("ml.use", True), ("ml.parts.0.role", "compose")):
        client.put(f"{url}/answers", json={"id": key, "value": value})
    view = client.post(f"{url}/data", json={"path": str(path)}).json()
    assert view["pairs"] is None
    shapes = {item["name"]: item["shape"] for item in view["arrays"]}
    assert shapes == {"force": [16, 16], "heat": [16, 16], "speed": [1]}


def test_view_tells_paired_folders(
    client: TestClient, tmp_path: Path
) -> None:
    """
    ぼけた画像ときれいな画像のフォルダを入れると, 組として読んだことが画面に渡るこ
    とを確かめる関数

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
    pytest.importorskip("ml_quest.folder_pairs")
    from PIL import Image

    numbers = np.random.default_rng(0)
    for index in range(12):
        sharp = numbers.integers(0, 255, (4, 4, 3), dtype=np.uint8)
        clean = Image.fromarray(sharp).resize((16, 16), Image.Resampling.BOX)
        for folder, picture in (
            ("sharp", clean),
            ("blur", clean.resize((8, 8)).resize((16, 16)))
        ):
            place = tmp_path / "photos" / folder
            place.mkdir(parents=True, exist_ok=True)
            picture.save(place / f"{index:02}.png")
    view = client.post("/api/problems", json={"name": "ぼけ"}).json()
    url = f"/api/problems/{view['id']}"
    for key, value in (("ml.use", True), ("ml.parts.0.role", "compose")):
        client.put(f"{url}/answers", json={"id": key, "value": value})
    view = client.post(
        f"{url}/data", json={"path": str(tmp_path / "photos")}
    ).json()
    assert view["pairs"]["kind"] == "image" and view["pairs"]["count"] == 12
    folders = {item["folder"] for item in view["pairs"]["items"]}
    assert folders == {"blur", "sharp"}
    assert view["pairs"]["items"][0]["name"] == "image"


def test_graph_columns_of_edge_file(
    client: TestClient, tmp_path: Path
) -> None:
    """
    辺の表 1 つをグラフとして読んだ後も, 列を選び直せることを確かめる関数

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
    edges = tmp_path / "edges.csv"
    edges.write_text(
        "graph_id,source,target\n1,a,b\n1,b,c\n2,a,b\n", encoding="utf-8"
    )
    view = client.post("/api/problems", json={"name": "道"}).json()
    url = f"/api/problems/{view['id']}"
    attached = client.post(f"{url}/data", json={"path": str(edges)})
    assert attached.status_code == 200, attached.text
    assert attached.json()["graph_count"] == 2
    found = client.post(f"{url}/shape", json={}).json()
    assert found["tables"] == {"edges.csv": ["graph_id", "source", "target"]}
