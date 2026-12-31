"""
問題の設定で迷った問いを, ML-Advisor の LLM に相談する

python -m ml_pathfinder.advisor で, LLM のモデルをダウンロードする
(make advisor が使う)
"""
import gc
import platform
import sys
import threading
from concurrent.futures import ThreadPoolExecutor
from importlib import import_module
from typing import Any, Optional

from ml_advisor import LlmMissingError, advise, llm

# 最後の相談からこの秒数だけ待って, LLM のメモリ (約 2.4 GB) を手放す. メモリが
# 8 GB の Mac では, 残したままだと次の学習が遅くなるため. 続けて相談する間は
# 読み込み直さずに済む長さにする
IDLE_SECONDS = 300.0

# LLM の入れ方. ML-Studio の中で動くときも同じ名前のコマンドなので, アプリの
# 名前は書かない
HOW_TO_INSTALL = (
    "相談に答える LLM が、この PC に入っていません。アプリを起動したフォルダで"
    "「make advisor」を実行すると入ります (約 3 GB)。入れた後は、アプリを起動し"
    "直してください。"
)
UNSUPPORTED = (
    "この PC では相談を使えません。相談に答える LLM は、Apple silicon の Mac で"
    "だけ動きます。"
)


# 相談に答える LLM を, この PC で動かせないことを示す例外 (文は画面にそのまま
# 出す形)
class AdvisorMissingError(RuntimeError):
    pass


def can_run() -> bool:
    """
    LLM を動かせる種類の PC かを返す関数

    Parameters
    ----------
    None

    Returns
    ----------
    runs: bool
        Apple silicon の Mac なら True
    """
    runs = sys.platform == "darwin" and platform.machine() == "arm64"

    return runs


def free_cache() -> None:
    """
    LLM が計算に使ったメモリを手放す関数 (読み込んだ LLM は残す)

    Parameters
    ----------
    None

    Returns
    ----------
    None
    """
    if llm.load_model.cache_info().currsize:
        import_module("mlx.core").clear_cache()


def write_advice(
    problem: dict[str, Any], message: str, question_id: str
) -> dict[str, Any]:
    """
    相談への返事を書き, 計算に使ったメモリを手放す関数

    Parameters
    ----------
    problem: dict[str, Any]
        問題の設定 (読むだけ)
    message: str
        ユーザーの質問
    question_id: str
        迷っている問いの識別子

    Returns
    ----------
    advice: dict[str, Any]
        ML-Advisor の返事
    """
    # 計算に使ったメモリは LLM そのものと同じくらい大きいので, 次の相談を待つ
    # 間は残さない
    try:
        advice: dict[str, Any] = advise(problem, message, question_id)
    finally:
        free_cache()

    return advice


def release_model() -> None:
    """
    読み込んだ LLM のメモリを手放す関数

    Parameters
    ----------
    None

    Returns
    ----------
    None
    """
    if not llm.load_model.cache_info().currsize:
        return
    llm.load_model.cache_clear()
    gc.collect()
    import_module("mlx.core").clear_cache()


# LLM への相談を 1 つずつ受ける窓口
class Advisor:
    def __init__(self, idle_seconds: float = IDLE_SECONDS):
        # 相談と片付けを順に行う 1 つのスレッド (返事を書いている途中の LLM を
        # 片付けないため)
        self._worker = ThreadPoolExecutor(1, thread_name_prefix="advisor")

        # 最後の相談から待って片付けるタイマー
        self._idle_seconds = idle_seconds
        self._timer: Optional[threading.Timer] = None
        self._lock = threading.Lock()

    def ask(
        self, problem: dict[str, Any], message: str, question_id: str
    ) -> dict[str, Any]:
        """
        迷っている問いを相談し, 返事を待つ関数

        Parameters
        ----------
        problem: dict[str, Any]
            問題の設定 (読むだけ)
        message: str
            ユーザーの質問
        question_id: str
            迷っている問いの識別子

        Returns
        ----------
        advice: dict[str, Any]
            ML-Advisor の返事

        Raises
        ----------
        AdvisorMissingError
            LLM がこの PC に入っていないか, 動かない場合
        ValueError
            その問いが今の問題に無い場合
        """
        self._wait_again(None)
        try:
            advice = self._worker.submit(
                write_advice, problem, message, question_id
            ).result()
        except LlmMissingError as error:
            raise AdvisorMissingError(
                HOW_TO_INSTALL if can_run() else UNSUPPORTED
            ) from error
        finally:
            self._wait_again(self._idle_seconds)

        return advice

    def _wait_again(self, seconds: Optional[float]) -> None:
        """
        片付けるタイマーを止め, 秒数があれば掛け直す関数

        Parameters
        ----------
        seconds: Optional[float]
            片付けるまでの秒数. None なら止めるだけ

        Returns
        ----------
        None
        """
        with self._lock:
            if self._timer is not None:
                self._timer.cancel()
            self._timer = None
            if seconds is not None:
                self._timer = threading.Timer(
                    seconds, self._worker.submit, [release_model]
                )

                # 待っている間も, アプリを終えられるように
                self._timer.daemon = True
                self._timer.start()


def main() -> int:
    """
    LLM のモデルをダウンロードする関数

    Parameters
    ----------
    None

    Returns
    ----------
    code: int
        終了コード (この PC で動かなければ 1)
    """
    if not can_run():
        print(UNSUPPORTED, file=sys.stderr)

        return 1
    print(f"{llm.MODEL} をダウンロードします (約 3 GB)。")
    import_module("huggingface_hub").snapshot_download(
        llm.MODEL, allow_patterns=llm.MODEL_FILES
    )
    print("相談に答える LLM が入りました。アプリを起動し直してください。")

    return 0


if __name__ == "__main__":
    sys.exit(main())
