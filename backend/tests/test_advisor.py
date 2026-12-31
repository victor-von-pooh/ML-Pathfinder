import json
import sys
import threading
from functools import lru_cache
from pathlib import Path
from types import SimpleNamespace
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
from ml_pathfinder.unexpected import UNEXPECTED_REASON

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


@pytest.mark.parametrize("error", [
    json.JSONDecodeError("Unterminated string", "{", 1),
    OSError("Unable to load weights"), RuntimeError("bad file")
], ids=["json", "os", "runtime"])
def test_library_errors_are_told_in_japanese(
    error: Exception, client: TestClient, url: str,
    monkeypatch: pytest.MonkeyPatch
) -> None:
    """
    LLM のファイルが壊れているなど, LLM を動かすライブラリが出した英語の
    エラーは, 固定の日本語の文にすることを確かめる関数

    Parameters
    ----------
    error: Exception
        ライブラリのエラー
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
    def broken(*args: Any) -> None:
        raise error

    monkeypatch.setattr(advisor, "advise", broken)
    response = client.post(
        f"{url}/advice", json={"id": QUESTION, "message": "どれがいい？"}
    )

    assert response.status_code == 500
    assert response.json()["detail"] == (
        f"相談に失敗しました。{UNEXPECTED_REASON}"
    )


def test_model_is_not_released_while_answering(
    monkeypatch: pytest.MonkeyPatch
) -> None:
    """
    2 つの相談が重なっても 1 つずつ答え, 片付ける時刻が返事の途中に来ても,
    書き終えてから LLM を手放すことを確かめる関数

    Parameters
    ----------
    monkeypatch: pytest.MonkeyPatch
        LLM の差し替え

    Returns
    ----------
    None
    """
    events: list[str] = []
    started = threading.Event()
    released = threading.Event()
    waiting = threading.Event()

    def advise(problem: Any, message: str, question_id: str) -> dict[str, Any]:
        # 2 つ目の返事は, 1 つ目の後に掛けた片付けのタイマーより長くかかる
        events.append(f"始め {message}")
        started.set()
        waiting.wait(0.3 if message == "1" else 0.6)
        events.append(f"終わり {message}")

        return {}

    def release() -> None:
        events.append("片付け")
        released.set()

    monkeypatch.setattr(advisor, "advise", advise)
    monkeypatch.setattr(advisor, "release_model", release)
    window = Advisor(idle_seconds=0.1)
    asks = [
        threading.Thread(target=window.ask, args=({}, name, QUESTION))
        for name in ["1", "2"]
    ]
    asks[0].start()
    assert started.wait(5)
    asks[1].start()
    for ask in asks:
        ask.join(5)

    assert released.wait(5)
    assert events[:5] == ["始め 1", "終わり 1", "始め 2", "終わり 2", "片付け"]


def test_model_is_released_after_a_failure(
    monkeypatch: pytest.MonkeyPatch
) -> None:
    """
    相談が失敗した後も, しばらくすれば LLM を手放すことを確かめる関数

    Parameters
    ----------
    monkeypatch: pytest.MonkeyPatch
        LLM の差し替え

    Returns
    ----------
    None
    """
    released = threading.Event()

    def broken(*args: Any) -> None:
        raise RuntimeError("bad file")

    monkeypatch.setattr(advisor, "advise", broken)
    monkeypatch.setattr(advisor, "release_model", released.set)
    with pytest.raises(RuntimeError):
        Advisor(idle_seconds=0.05).ask({}, "質問", QUESTION)

    assert released.wait(5)


def test_memory_is_returned(monkeypatch: pytest.MonkeyPatch) -> None:
    """
    返事を書くたびに計算に使ったメモリを手放して LLM は残し, 片付けでは LLM も
    手放すことを確かめる関数

    Parameters
    ----------
    monkeypatch: pytest.MonkeyPatch
        LLM の差し替え

    Returns
    ----------
    None
    """
    cleared: list[int] = []
    load = lru_cache(maxsize=1)(lambda: "LLM")

    def advise(*args: Any) -> dict[str, Any]:
        return {"text": load()}

    monkeypatch.setattr(advisor, "advise", advise)
    monkeypatch.setattr(advisor.llm, "load_model", load)
    monkeypatch.setitem(sys.modules, "mlx", SimpleNamespace())
    monkeypatch.setitem(sys.modules, "mlx.core", SimpleNamespace(
        clear_cache=lambda: cleared.append(load.cache_info().currsize)
    ))
    advisor.write_advice({}, "質問", QUESTION)
    assert cleared == [1]

    advisor.release_model()
    assert cleared == [1, 0]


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
