import shutil
import subprocess
import sys
from typing import Optional

# 対話を開いたまま放っておかれたときに閉じるまでの秒
TIMEOUT = 300.0

# 選ばずに閉じたときの osascript の誤りの番号
CANCELED = "-128"

# 対話の種類ごとの AppleScript の命令と, 出す文
COMMANDS = {
    "file": ("choose file", "ファイルを選んでください"),
    "folder": ("choose folder", "フォルダを選んでください"),
}


class FinderTimeout(Exception):
    """
    時間内に選ばれず, 対話を閉じたときの例外
    """


def available() -> bool:
    """
    Finder の対話 (osascript) を使えるかを返す関数

    Parameters
    ----------
    None

    Returns
    ----------
    usable: bool
        macOS で osascript があれば True
    """
    # macOS 以外では osascript が無い
    usable = sys.platform == "darwin" and shutil.which("osascript") is not None

    return usable


def run_script(
    lines: list[str], timeout: float
) -> subprocess.CompletedProcess[str]:
    """
    AppleScript の行を osascript で走らせる関数 (テストで差し替える)

    Parameters
    ----------
    lines: list[str]
        AppleScript の行
    timeout: float
        待つ秒 (過ぎれば子プロセスを止めて subprocess.TimeoutExpired)

    Returns
    ----------
    result: subprocess.CompletedProcess[str]
        終わりの番号と, 標準出力と標準エラー
    """
    # 行ごとに -e で渡す (文字列をシェルに通さない)
    command = ["osascript"]
    for line in lines:
        command += ["-e", line]
    result = subprocess.run(command, capture_output=True, text=True,
                            timeout=timeout, check=False)

    return result


def choose(kind: str) -> Optional[str]:
    """
    Finder の対話を開き, 選ばれたファイルかフォルダの場所を返す関数

    Parameters
    ----------
    kind: str
        file か folder

    Returns
    ----------
    path: Optional[str]
        選ばれた場所 (絶対パス. 選ばずに閉じたら None)

    Raises
    ----------
    ValueError
        知らない種類と, 対話を開けなかった場合 (理由の文)
    FinderTimeout
        時間内に選ばれなかった場合
    """
    # osascript 自身を前に出してから開く (ブラウザの後ろに隠れないように)
    if kind not in COMMANDS:
        raise ValueError(f"選ぶ種類 {kind} は使えません (file か folder)")
    command, prompt = COMMANDS[kind]
    lines = ["activate",
             f'POSIX path of ({command} with prompt "{prompt}")']
    try:
        result = run_script(lines, TIMEOUT)
    except subprocess.TimeoutExpired as error:
        raise FinderTimeout from error
    if result.returncode != 0:
        if CANCELED in result.stderr:
            return None
        reason = result.stderr.strip() or f"終わりの番号 {result.returncode}"
        raise ValueError(f"Finder の対話を開けません ({reason})")
    path = result.stdout.strip()
    # フォルダの場所の末尾の / は外す (打った場所と同じ形に)
    if len(path) > 1:
        path = path.rstrip("/")

    return path or None
