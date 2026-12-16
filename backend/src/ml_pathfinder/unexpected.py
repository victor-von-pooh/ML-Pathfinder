"""
想定外の例外を, 画面に出す固定の日本語の文に替える関数とミドルウェア

決まりは ML-Studio の docs/DESIGN.md の 9 の節の「想定外のエラー」. 5 つの
アプリが同じ文と形を持つ
"""
import logging
from typing import Any, Optional

from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

LOGGER = logging.getLogger(__name__)

# 想定外の理由と直し方, どこでも受けずに上がってきた例外の文
UNEXPECTED_REASON = (
    "アプリが想定していないエラーです。入力を見直して再実行し、直らないとき"
    "はアプリを起動した端末のログを確認してください。"
)
UNEXPECTED_MESSAGE = "処理を最後まで進められませんでした。" + UNEXPECTED_REASON

# 不具合を示す組み込みの例外 (文が理由にならない)
BUG_ERRORS = (
    LookupError, TypeError, AttributeError, NameError, AssertionError,
    ArithmeticError, RecursionError
)


def is_unexpected(error: BaseException) -> bool:
    """
    例外が想定外 (不具合を示す組み込みの例外) かを返す関数

    Parameters
    ----------
    error: BaseException
        起きた例外

    Returns
    ----------
    unexpected: bool
        組み込みのクラスそのもので不具合を示す例外なら True. ライブラリが
        作った子のクラスは, ユーザーの設定などを指すので False. 文が「。」で
        終わる例外も, ライブラリが日本語で理由を書いたものなので False
    """
    unexpected = (
        type(error).__module__ == "builtins"
        and isinstance(error, BUG_ERRORS)
        and not str(error).rstrip().endswith("。")
    )

    return unexpected


def message_of(
    error: BaseException, failed: str, text: Optional[str] = None
) -> str:
    """
    例外を画面に出す文にする関数 (想定外ならログに残して固定の文)

    Parameters
    ----------
    error: BaseException
        起きた例外
    failed: str
        起きたことの文 (「前処理を試せませんでした」. 「。」は付けない)
    text: Optional[str] = None
        想定どおりの例外のときの文, None の場合は例外の文

    Returns
    ----------
    message: str
        想定外なら「<failed>。<理由と直し方>」, それ以外は text か例外の文
    """
    if is_unexpected(error):
        LOGGER.warning("%s (想定外のエラー)", failed, exc_info=error)
        message = f"{failed}。{UNEXPECTED_REASON}"
    elif text is not None:
        message = text
    else:
        message = str(error)

    return message


class UnexpectedErrors:
    """
    どこでも受けずに上がってきた例外を, 500 と固定の文の JSON にする
    ミドルウェア

    create_api の一番外に置く. 中身はログに残す. 応答を送り始めた後の
    例外は, そのまま外へ投げる
    """

    def __init__(self, app: ASGIApp) -> None:
        """
        包むアプリを持つ関数

        Parameters
        ----------
        app: ASGIApp
            包むアプリ

        Returns
        ----------
        None
        """
        self.app = app

    async def __call__(
        self, scope: Scope, receive: Receive, send: Send
    ) -> None:
        """
        リクエストを流し, 上がってきた例外を固定の文の応答にする関数

        Parameters
        ----------
        scope: Scope
            リクエストの scope
        receive: Receive
            受け取る関数
        send: Send
            送る関数

        Returns
        ----------
        None
        """
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        started = False

        async def sending(message: Message) -> None:
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
            await send(message)

        try:
            await self.app(scope, receive, sending)
        except Exception as error:
            if started:
                raise
            LOGGER.warning(
                "%s %s で想定外のエラー", scope.get("method"),
                scope.get("path"), exc_info=error
            )
            content: dict[str, Any] = {"detail": UNEXPECTED_MESSAGE}
            response = JSONResponse(content, status_code=500)
            await response(scope, receive, send)
