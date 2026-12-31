import threading
from pathlib import Path
from typing import Any, Optional

import pytest
from fastapi.testclient import TestClient
from ml_advisor import LlmMissingError
from ml_quest.examples import example_problem

from ml_pathfinder import advisor
from ml_pathfinder.advisor import (
    HOW_TO_INSTALL,
    UNSUPPORTED,
    Advisor,
    AdvisorMissingError,
)
from ml_pathfinder.app import create_api
from ml_pathfinder.store import Store

# 答えの埋まった問題の指標の問い
QUESTION = "ml.parts.0.evaluation.metric"


@pytest.fixture
def client(tmp_path: Path) -> TestClient:
    """
    一時ディレクトリを保存場所にした API のユーザーを作る fixture

    Parameters
    ----------
    tmp_path: Path
        一時ディレクトリ

    Returns
    ----------
    client: TestClient
        ユーザー
    """
    client = TestClient(create_api(problems_dir=tmp_path))

    return client


@pytest.fixture
def url(client: TestClient, tmp_path: Path) -> str:
    """
    答えの埋まった問題を保存し, その API の場所を返す fixture

    Parameters
    ----------
    client: TestClient
        ユーザー (保存場所を先に作る)
    tmp_path: Path
        一時ディレクトリ

    Returns
    ----------
    url: str
        問題の API の場所
    """
    problem_id = Store(tmp_path).create(example_problem("総菜を作る量"))
    url = f"/problems/{problem_id}"

    return url


def test_question_is_answered(
    client: TestClient, url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """
    迷っている問いと質問が ML-Advisor に渡り, 返事がそのまま返り, 問題の設定
    は変わらないことを確かめる関数

    Parameters
    ----------
    client: TestClient
        ユーザー
    url: str
        問題の API の場所
    monkeypatch: pytest.MonkeyPatch
        LLM の差し替え

    Returns
    ----------
    None
    """
    asked: list[Any] = []

    def advise(
        problem: dict[str, Any], message: str, question_id: str
    ) -> dict[str, Any]:
        asked.append((problem["name"], message, question_id))

        return {"text": "「RMSE」を選びましょう。", "kind": "recommend",
                "values": ["rmse"], "question_id": question_id}

    monkeypatch.setattr(advisor, "advise", advise)
    before = client.get(f"{url}/version").json()
    response = client.post(
        f"{url}/advice", json={"id": QUESTION, "message": " どれがいい？ "}
    )

    assert response.status_code == 200
    assert response.json()["text"] == "「RMSE」を選びましょう。"
    assert asked == [("総菜を作る量", "どれがいい？", QUESTION)]
    assert client.get(f"{url}/version").json() == before


@pytest.mark.parametrize("runs, text", [
    (True, HOW_TO_INSTALL), (False, UNSUPPORTED)
], ids=["runs", "unsupported"])
def test_missing_llm_tells_what_to_do(
    runs: bool, text: str, client: TestClient, url: str,
    monkeypatch: pytest.MonkeyPatch
) -> None:
    """
    LLM が入っていない PC では入れ方を, 動かない PC では使えないことを伝える
    のを確かめる関数

    Parameters
    ----------
    runs: bool
        LLM を動かせる種類の PC か
    text: str
        画面に出す文
    client: TestClient
        ユーザー
    url: str
        問題の API の場所
    monkeypatch: pytest.MonkeyPatch
        LLM の差し替え

    Returns
    ----------
    None
    """
    def missing(*args: Any) -> None:
        raise LlmMissingError("mlx-lm がありません")

    monkeypatch.setattr(advisor, "advise", missing)
    monkeypatch.setattr(advisor, "can_run", lambda: runs)
    response = client.post(
        f"{url}/advice", json={"id": QUESTION, "message": "どれがいい？"}
    )

    assert response.status_code == 503
    assert response.json()["detail"] == text


def test_wrong_requests_are_refused(client: TestClient, url: str) -> None:
    """
    無い問題, 今の問題に無い問い, 空の質問, 長すぎる質問を, LLM を読み込まず
    に断ることを確かめる関数

    Parameters
    ----------
    client: TestClient
        ユーザー
    url: str
        問題の API の場所

    Returns
    ----------
    None
    """
    codes = [
        client.post(f"{place}/advice", json={
            "id": question_id, "message": message
        }).status_code for place, question_id, message in [
            ("/problems/none", QUESTION, "どれ？"),
            (url, "ml.parts.9.role", "どれ？"),
            (url, QUESTION, "  "), (url, QUESTION, "あ" * 501)
        ]
    ]

    assert codes == [404, 400, 422, 422]


def test_model_is_released_after_a_while(
    monkeypatch: pytest.MonkeyPatch
) -> None:
    """
    しばらく相談が無ければ LLM を手放し, 相談の途中では手放さないことを確か
    める関数

    Parameters
    ----------
    monkeypatch: pytest.MonkeyPatch
        LLM の差し替え

    Returns
    ----------
    None
    """
    events: list[str] = []
    released = threading.Event()
    waiting = threading.Event()

    def advise(*args: Any) -> dict[str, Any]:
        # 片付けるまでの時間より長くかかる返事
        waiting.wait(0.3)
        events.append("返事")

        return {}

    def release() -> None:
        events.append("片付け")
        released.set()

    monkeypatch.setattr(advisor, "advise", advise)
    monkeypatch.setattr(advisor, "release_model", release)
    window = Advisor(idle_seconds=0.1)
    window.ask({}, "質問", QUESTION)
    window.ask({}, "質問", QUESTION)

    assert released.wait(5)
    assert events == ["返事", "返事", "片付け"]


def test_failed_question_does_not_stop_the_next(
    monkeypatch: pytest.MonkeyPatch
) -> None:
    """
    相談が失敗しても, 次の相談に答えられることを確かめる関数

    Parameters
    ----------
    monkeypatch: pytest.MonkeyPatch
        LLM の差し替え

    Returns
    ----------
    None
    """
    errors: list[Optional[Exception]] = [LlmMissingError("無い"), None]

    def advise(*args: Any) -> dict[str, Any]:
        error = errors.pop(0)
        if error is not None:
            raise error

        return {"text": "返事"}

    monkeypatch.setattr(advisor, "advise", advise)
    window = Advisor()
    with pytest.raises(AdvisorMissingError):
        window.ask({}, "質問", QUESTION)

    assert window.ask({}, "質問", QUESTION) == {"text": "返事"}
