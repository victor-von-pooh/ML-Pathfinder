"""
画面の値の一部を作れない問題でも, 開いて直せることのテスト
"""
from typing import Any

import ml_quest
import pytest
from fastapi.testclient import TestClient
from test_api import client

__all__ = ["client"]


def fail(*args: Any, **kwargs: Any) -> Any:
    """
    作れない値の代わりに, 想定外の例外を出す関数

    Parameters
    ----------
    *args: Any
        受け取って使わない引数
    **kwargs: Any
        受け取って使わない引数

    Returns
    ----------
    None

    Raises
    ----------
    KeyError
        いつでも
    """
    raise KeyError("pi")


def pain_of(view: dict[str, Any]) -> dict[str, Any]:
    """
    困りごとの問いを返す関数

    Parameters
    ----------
    view: dict[str, Any]
        画面に出す全て

    Returns
    ----------
    question: dict[str, Any]
        困りごとの問い
    """
    question: dict[str, Any] = next(
        item for item in view["questions"] if item["id"] == "issue.pain"
    )

    return question


@pytest.mark.parametrize(("name", "key"), [
    ("stage_needs", "data_needed"), ("describe", "summary"),
    ("check", "findings"), ("handoff", "handoff"),
    ("is_own", "own"), ("skeleton_type", "skeleton_type"),
])
def test_open_with_failed_value(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, name: str, key: str
) -> None:
    """
    値を 1 つ作れなくても, 問いと名前を返し, 答えを保存できることのテスト

    Parameters
    ----------
    client: TestClient
        クライアント
    monkeypatch: pytest.MonkeyPatch
        差し替えの道具
    name: str
        例外を出すように差し替える ML-Quest の関数の名前
    key: str
        作れなかった値の名前

    Returns
    ----------
    None
    """
    created = client.post("/api/problems", json={"name": "総菜の量"}).json()
    path = f"/api/problems/{created['id']}"
    assert created["failed"] == []

    monkeypatch.setattr(ml_quest, name, fail)
    opened = client.get(path)
    assert opened.status_code == 200
    view = opened.json()
    assert view["name"] == "総菜の量"
    assert view["questions"]
    assert key in {item["key"] for item in view["failed"]}
    assert all("pi" not in item["reason"] for item in view["failed"])
    assert not view["ready"] and not view["written"]

    answered = client.put(f"{path}/answers", json={
        "id": "issue.pain", "value": "作る量を決めたい",
    })
    assert answered.status_code == 200
    assert pain_of(answered.json())["answered"]

    rows = client.get("/api/problems").json()
    assert [row["name"] for row in rows] == ["総菜の量"]


def test_list_keeps_name_without_questions(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """
    問いの一覧を作れなくても, 一覧に問題の名前を出すことのテスト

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
    client.post("/api/problems", json={"name": "総菜の量"})
    monkeypatch.setattr(ml_quest, "questions", fail)

    rows = client.get("/api/problems").json()

    assert [row["name"] for row in rows] == ["総菜の量"]
    assert rows[0]["broken"]


def test_refuse_answer_that_cannot_open(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """
    問いの一覧を作れなくなる答えは, 保存しないことのテスト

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
    created = client.post("/api/problems", json={"name": "総菜の量"}).json()
    path = f"/api/problems/{created['id']}"
    question = "issue.pain"
    original = ml_quest.section_titles

    with monkeypatch.context() as patched:
        patched.setattr(ml_quest, "section_titles", fail)
        refused = client.put(f"{path}/answers", json={
            "id": question, "value": "作る量を決めたい",
        })
    assert refused.status_code == 400
    assert "問いの一覧を作れません" in refused.json()["detail"]
    assert ml_quest.section_titles is original
    assert not pain_of(client.get(path).json())["answered"]
