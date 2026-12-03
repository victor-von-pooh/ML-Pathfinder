import atexit
import ipaddress
import logging
import shutil
import subprocess
import sys
import threading
from typing import Optional, Protocol

# 対話を開いたまま放っておかれたときに閉じるまでの秒
TIMEOUT = 300.0

# 選ばずに閉じたときの osascript の誤りの番号
CANCELED = "-128"

# 対話の種類ごとの AppleScript の命令と, 出す文
COMMANDS = {
    "file": ("choose file", "ファイルを選んでください"),
    "folder": ("choose folder", "フォルダを選んでください"),
}

# 開けなかったときに画面に出す文 (osascript の文はログだけに残す)
FAILED = "Finder のダイアログを開けません. 一覧かパスで選んでください"


# 開けなかった理由を残す記録
LOGGER = logging.getLogger(__name__)


class Process(Protocol):
    """
    対話を開いた子プロセス (subprocess.Popen の使う分だけ)
    """

    returncode: Optional[int]

    def communicate(
        self, *, timeout: Optional[float] = None
    ) -> tuple[str, str]: ...

    def poll(self) -> Optional[int]: ...

    def kill(self) -> None: ...


# 今開いている対話の子プロセスと, その出し入れの鍵 (止めるため). 子プロセス
# を始めるのも鍵の中 (始めて覚えるまでの間の止める知らせを落とさないため)
CURRENT: list[Process] = []
CURRENT_LOCK = threading.Lock()

# 止める知らせを受けた子プロセス (始めた直後でも止める)
STOPPED: list[Process] = []


class FinderTimeout(Exception):
    """
    時間内に選ばれず, 対話を閉じたときの例外
    """


def is_local(host: Optional[str]) -> bool:
    """
    接続の相手が手元 (ループバック) かを返す関数

    Parameters
    ----------
    host: Optional[str]
        接続の相手のアドレス

    Returns
    ----------
    local: bool
        ループバックのアドレス (IPv4-mapped の ::ffff:127.0.0.1 も) なら
        True. アドレスでない名前は False
    """
    # IPv4-mapped の IPv6 は IPv4 に戻してから見る
    try:
        address = ipaddress.ip_address(host or "")
    except ValueError:
        return False
    if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped:
        local = address.ipv4_mapped.is_loopback
    else:
        local = address.is_loopback

    return local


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


def start_script(lines: list[str]) -> Process:
    """
    AppleScript の行を osascript で走らせ始める関数 (テストで差し替える)

    Parameters
    ----------
    lines: list[str]
        AppleScript の行

    Returns
    ----------
    process: Process
        走っている子プロセス (標準出力と標準エラーは UTF-8 の文字)
    """
    # 行ごとに -e で渡す (文字列をシェルに通さない)
    command = ["osascript"]
    for line in lines:
        command += ["-e", line]
    process: Process = subprocess.Popen(
        command, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        text=True, encoding="utf-8"
    )

    return process


def stop() -> bool:
    """
    開いている Finder の対話の子プロセスを止める関数

    Parameters
    ----------
    None

    Returns
    ----------
    stopped: bool
        止めた対話があれば True
    """
    # 止めた対話は, 待っている choose が閉じたとして None を返す
    with CURRENT_LOCK:
        running = [p for p in CURRENT if p.poll() is None]
        for process in running:
            process.kill()
            STOPPED.append(process)
    stopped = bool(running)

    return stopped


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
        選ばれた場所 (絶対パス. 選ばずに閉じたか止めたら None)

    Raises
    ----------
    ValueError
        知らない種類と, 対話を開けなかった場合 (画面に出す文)
    FinderTimeout
        時間内に選ばれなかった場合
    """
    # osascript 自身を前に出してから開く (ブラウザの後ろに隠れないように)
    if kind not in COMMANDS:
        raise ValueError(f"選ぶ種類 {kind} は使えません (file か folder)")
    command, prompt = COMMANDS[kind]
    lines = ["activate",
             f'POSIX path of ({command} with prompt "{prompt}")']
    with CURRENT_LOCK:
        process = start_script(lines)
        CURRENT.append(process)
    try:
        stdout, stderr = process.communicate(timeout=TIMEOUT)
    except subprocess.TimeoutExpired as error:
        process.kill()
        process.communicate()
        raise FinderTimeout from error
    finally:
        with CURRENT_LOCK:
            CURRENT.remove(process)
            stopped = process in STOPPED
            if stopped:
                STOPPED.remove(process)
    code = process.returncode
    # 止めた (止める知らせを受けたかシグナルで終わった) か, 選ばずに閉じたら
    # None
    if stopped or (code is not None and code < 0):
        return None
    if code != 0:
        if CANCELED in stderr:
            return None
        LOGGER.warning("Finder のダイアログを開けません (%s): %s", code,
                       stderr.strip())
        raise ValueError(FAILED)
    # 改行だけを外す (場所の末尾の空白は場所の一部). フォルダの末尾の /
    # は外す (打った場所と同じ形に)
    path = stdout.rstrip("\n")
    if len(path) > 1:
        path = path.rstrip("/")

    return path or None


# サーバーが終わるときに開いたままの対話を閉じる (殻に mount したときは
# このアプリの lifespan が走らないため, プロセスの終わりでも止める)
atexit.register(stop)
