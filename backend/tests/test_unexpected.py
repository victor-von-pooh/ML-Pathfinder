import logging

import pytest
from fastapi.testclient import TestClient

from ml_pathfinder.app import create_api
from ml_pathfinder.unexpected import (
    UNEXPECTED_MESSAGE,
    UNEXPECTED_REASON,
    is_unexpected,
    message_of,
)


def test_is_unexpected() -> None:
    """
    不具合を示す組み込みの例外だけを想定外にすることを確かめる関数

    Parameters
    ----------
    None

    Returns
    ----------
    None
    """
    # 組み込みの不具合の例外は想定外, 理由を言う例外は想定どおり
    for error in (KeyError("x"), IndexError(), TypeError(), AttributeError()):
        assert is_unexpected(error)
    for error in (ValueError("理由"), OSError("x"), RuntimeError("x")):
        assert not is_unexpected(error)

    # ライブラリが作った子のクラスは, ユーザーの設定などを指すので想定どおり
    class ConfigKeyError(KeyError):
        pass

    assert not is_unexpected(ConfigKeyError("x"))

    # 文が「。」で終わる例外は, ライブラリが日本語で書いた理由なので想定どおり.
    # KeyError は文が引用符で囲まれるので, 日本語の列の名前でも想定外
    assert not is_unexpected(IndexError("3 番目の件はありません。"))
    assert is_unexpected(KeyError("降水量の合計。"))


def test_message_of(caplog: pytest.LogCaptureFixture) -> None:
    """
    想定外の例外は固定の文になってログに残り, 想定どおりの例外は文のまま
    になることを確かめる関数

    Parameters
    ----------
    caplog: pytest.LogCaptureFixture
        ログを集める pytest の fixture

    Returns
    ----------
    None
    """
    with caplog.at_level(logging.WARNING):
        message = message_of(KeyError("price"), "前処理を試せませんでした")
    assert message == f"前処理を試せませんでした。{UNEXPECTED_REASON}"
    assert "price" not in message
    assert "KeyError" in caplog.text and "price" in caplog.text

    assert message_of(ValueError("列が無い。"), "x") == "列が無い。"
    assert message_of(OSError("壊れた"), "x", "読めません: 壊れた") == (
        "読めません: 壊れた"
    )


def test_uncaught_error(caplog: pytest.LogCaptureFixture) -> None:
    """
    どこでも受けずに上がってきた例外が, 500 と固定の文の JSON になる
    ことを確かめる関数

    Parameters
    ----------
    caplog: pytest.LogCaptureFixture
        ログを集める pytest の fixture

    Returns
    ----------
    None
    """
    api = create_api()

    def broken() -> None:
        raise KeyError("price")

    api.add_api_route("/broken", broken)
    client = TestClient(api)
    with caplog.at_level(logging.WARNING):
        response = client.get("/broken")
    assert response.status_code == 500
    assert response.json() == {"detail": UNEXPECTED_MESSAGE}
    assert "KeyError" in caplog.text
