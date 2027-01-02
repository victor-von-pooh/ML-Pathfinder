"""
帰着の 6 項目を保存する API と, 画面に返す値のテスト
"""
from pathlib import Path
from typing import Any

import pandas as pd
import pytest
import yaml
from fastapi.testclient import TestClient
from samples import CLASSIFICATION_SAMPLE

from ml_pathfinder.app import create_app

PART = "ml.parts.0"

# テストのトークン
TOKEN = "test-token"

# 表の分類に帰着させた 6 項目
REDUCTION = {
    "solved": {"text": "解約が今より減る",
               "conditions": [{"text": "連絡は月 300 件まで", "fixed": False}]},
    "problems": [{"kind": "クラス分類", "text": "来月に解約するか"}],
    "data": {"text": "会員の表を使う"},
    "use": {"text": "担当が毎月 1 日に連絡する会員を選ぶ"},
    "check": {"text": "全員に連絡するより当たりが多い"},
}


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


def problem_file(tmp_path: Path, view: dict[str, Any]) -> Path:
    """
    保存した問題の設定のファイルの場所を返す関数

    Parameters
    ----------
    tmp_path: Path
        一時ディレクトリ
    view: dict[str, Any]
        画面に返した値

    Returns
    ----------
    file: Path
        problem.yaml の場所
    """
    file = tmp_path / "home" / "problems" / view["id"] / "problem.yaml"

    return file


def test_reduction_leads_to_export(
    client: TestClient, tmp_path: Path
) -> None:
    """
    6 項目を保存し, データを入れて列を選ぶだけで, 学習のプロジェクトを書き出せ
    る所まで進むことを確かめる関数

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
    # まだ何も決めていない問題
    view = client.post("/api/problems", json={"name": "解約"}).json()
    url = f"/api/problems/{view['id']}"
    empty = view["reduction"]
    assert [item["title"] for item in empty["items"]] == [
        "解決した状態", "何の問題か", "データと前処理", "結果の使い方",
        "確かめ方", "仮に決めたこと"
    ]
    assert empty["content"] is None and not empty["saved"]
    assert [gap["item"] for gap in empty["gaps"]] == [
        "solved", "problems", "data", "use", "check"]

    # 6 項目を書くと, 仮に決めた値も文で返る
    saved = client.put(f"{url}/reduction", json={"reduction": REDUCTION})
    assert saved.status_code == 200, saved.text
    found = saved.json()["reduction"]
    assert found["saved"] and found["gaps"] == []
    assumed = found["content"].pop("assumed")
    assert found["content"] == REDUCTION
    assert [item["key"] for item in assumed] == [
        f"{PART}.method", "action.decision.type",
        f"{PART}.evaluation.metric"]
    assert saved.json()["left"] < view["left"]

    # 残りはデータから選ぶ答えだけ
    table = tmp_path / "members.csv"
    pd.DataFrame({
        "age": range(40), "visits": [index % 7 for index in range(40)],
        "left": ["はい" if index % 3 else "いいえ" for index in range(40)]
    }).to_csv(table, index=False)
    assert client.post(f"{url}/data", json={"path": str(table)}).is_success
    for key, value in ((f"{PART}.target.column", "left"),
                       ("information.known", ["age", "visits"])):
        view = client.put(f"{url}/answers",
                          json={"id": key, "value": value}).json()
    assert view["left"] == 0 and view["ready"] and view["exportable"]
    assert view["handoff"] is not None


def test_answered_problem_shows_draft(
    client: TestClient, tmp_path: Path
) -> None:
    """
    前に問いに答えた問題は, 答えから作った下書きを返し, 開いただけではファイル
    を変えないことを確かめる関数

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
    view = client.post("/api/problems",
                       json={"example": CLASSIFICATION_SAMPLE}).json()
    url = f"/api/problems/{view['id']}"
    before = problem_file(tmp_path, view).read_text(encoding="utf-8")
    view = client.get(url).json()
    assert problem_file(tmp_path, view).read_text(encoding="utf-8") == before
    draft = view["reduction"]
    assert draft["content"]["problems"][0]["kind"] and not draft["saved"]

    # 下書きをそのまま保存しても, 後の段階に渡す値は変わらない
    saved = client.put(f"{url}/reduction",
                       json={"reduction": draft["content"]}).json()
    assert saved["reduction"] == {**draft, "saved": True}
    assert saved["handoff"] == view["handoff"]

    # null で消すと, また下書きに戻る
    cleared = client.put(f"{url}/reduction", json={"reduction": None}).json()
    assert cleared["reduction"] == draft


def test_broken_reduction_is_refused(
    client: TestClient, tmp_path: Path
) -> None:
    """
    形の違う 6 項目と欠けた本文は断ってファイルを変えず, 手で壊した 6 項目が
    あっても問題は開けることを確かめる関数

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
    view = client.post("/api/problems",
                       json={"example": CLASSIFICATION_SAMPLE}).json()
    url = f"/api/problems/{view['id']}/reduction"
    file = problem_file(tmp_path, view)
    before = file.read_text(encoding="utf-8")
    refused = client.put(url, json={"reduction": {"solved": "文"}})
    assert refused.status_code == 400
    assert client.put(url, json={}).status_code == 422
    assert client.put("/api/problems/ffffffffffff/reduction",
                      json={"reduction": None}).status_code == 404
    assert file.read_text(encoding="utf-8") == before

    # 手で壊したファイル
    problem = {**yaml.safe_load(before), "reduction": {"solved": "文"}}
    file.write_text(yaml.safe_dump(problem, allow_unicode=True),
                    encoding="utf-8")
    opened = client.get(f"/api/problems/{view['id']}").json()
    assert opened["reduction"]["content"] is None
    assert opened["failed"] == [] and opened["ready"] == view["ready"]
    assert any(item["id"].startswith("reduction")
               for item in opened["findings"])


def test_next_problem_asks_check_again(client: TestClient) -> None:
    """
    次の問いの問題は, 6 項目のうち確かめ方だけを引き継がずに聞き直し, 前の問題
    を変えないことを確かめる関数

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
    url = f"/api/problems/{view['id']}"
    saved = client.put(f"{url}/reduction", json={
        "reduction": view["reduction"]["content"]}).json()
    made = client.post(f"{url}/next", json={"name": "次の問い"}).json()
    content = dict(saved["reduction"]["content"])
    del content["check"]
    assert made["reduction"]["content"] == content
    added = [gap["item"] for gap in made["reduction"]["gaps"]
             if gap not in saved["reduction"]["gaps"]]
    assert added == ["check"]
    assert not made["ready"]
    assert client.get(url).json()["reduction"] == saved["reduction"]

    # 今の画面の「成功の基準」に答えれば書き出せる
    answered = client.put(f"/api/problems/{made['id']}/answers", json={
        "id": "verification.success", "value": "前の問いより当たりが多い"})
    assert answered.json()["ready"]
