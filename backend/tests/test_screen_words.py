"""
画面に出る文に, 使わない語と関数の名前が入っていないことを確認するテスト

使わない語は ML-Studio の docs/DESIGN.md の「言い換える語」と ML/CLAUDE.md
の表の語. 画面に出る文は, backend の文字列 (docstring とコメントを除く) と,
README と GUIDE. frontend の文字列は frontend/src/screenWords.test.ts が見る
(語の表は同じ)
"""

import ast
import io
import re
import tokenize
from collections.abc import Iterator
from pathlib import Path

# リポジトリの根
ROOT = Path(__file__).resolve().parents[2]

# 使わない語と, 代わりに使う語. 動詞の「確かめる」「知らせる」は使ってよく,
# 名詞の形だけを見る. 「文字の誤り率」と「窓口」と「お知らせ」は普通の言い方
WORDS = [
    (r"利用者", "ユーザー"),
    (r"(?<!お)知らせ(?=[のがをはもと])", "通知"),
    (r"確かめ(?=[のがをはもと]|なし)", "確認"),
    (r"誤り(?!率)", "エラー"),
    (r"札", "バッジ"),
    (r"窓(?!口)", "ダイアログ"),
    (r"つなぐ先", "接続先"),
    (r"経路", "パス, エンドポイント"),
    (r"見回り", "定期チェック"),
    (r"起こし直|流し直", "再実行"),
    (r"待ちきれ", "タイムアウト"),
    (r"機械の負荷", "PC の負荷"),
    (r"一式", "推論パッケージ"),
    (r"殻", "ML-Studio"),
    (r"(?<!出)版", "バージョン"),
    (r"答え残し", "答えていない問い"),
    (r"段に依らな", "段に関係のない"),
]

# 画面の文に出る関数の名前 (コードを書かない人には意味が分からない)
FUNCTION = re.compile(
    r"(?<![\w.])describe_[a-z_]+|(?<![\w.])[a-z]+(?:_[a-z0-9]+)+\("
)

# 日本語を含む文字列だけを画面の文とみなす (英字だけの鍵や値を除くため)
JAPANESE = re.compile(r"[぀-ヿ一-鿿]")


def found_words(text: str) -> list[str]:
    """
    文に入っている使わない語と関数の名前を返す関数

    Parameters
    ----------
    text: str
        画面に出る文

    Returns
    ----------
    found: list[str]
        見つけた語と, 代わりに使う語
    """
    found = [
        f"{match.group(0)} (→ {instead})"
        for pattern, instead in WORDS
        for match in re.finditer(pattern, text)
    ]
    # 複数行の文字列は書き出すコードの雛形, # で始まる文字列はコードの例の
    # 中のコメントなので, 関数の名前を見ない
    code = "\n" in text.strip() or text.strip("'\"` ").startswith("#")
    if not code:
        found += [f"{match.group(0)} (関数の名前)"
                  for match in FUNCTION.finditer(text)]

    return found


def python_strings(path: Path) -> Iterator[tuple[int, str]]:
    """
    Python のファイルの文字列を, docstring を除いて返す関数

    Parameters
    ----------
    path: Path
        ファイル

    Returns
    ----------
    strings: Iterator[tuple[int, str]]
        行の番号と文字列
    """
    source = path.read_text(encoding="utf-8")
    docstrings = set()
    for node in ast.walk(ast.parse(source)):
        if isinstance(node, (ast.Module, ast.ClassDef, ast.FunctionDef,
                             ast.AsyncFunctionDef)) and node.body:
            first = node.body[0]
            if isinstance(first, ast.Expr) and isinstance(
                first.value, ast.Constant
            ) and isinstance(first.value.value, str):
                docstrings.add(first.lineno)
    kinds = {tokenize.STRING, getattr(tokenize, "FSTRING_MIDDLE", -1)}
    for token in tokenize.generate_tokens(io.StringIO(source).readline):
        if token.type in kinds and token.start[0] not in docstrings:
            yield token.start[0], token.string


def test_backend_strings() -> None:
    """
    backend の文字列に使わない語と関数の名前が無いことを確認する関数

    Returns
    ----------
    None
    """
    problems = []
    for path in sorted((ROOT / "backend" / "src").rglob("*.py")):
        for line, text in python_strings(path):
            if not JAPANESE.search(text):
                continue
            problems += [f"{path.relative_to(ROOT)}:{line}: {word}"
                         for word in found_words(text)]
    assert problems == []


def test_documents() -> None:
    """
    README と GUIDE に使わない語が無いことを確認する関数

    Returns
    ----------
    None
    """
    problems = []
    for path in (ROOT / "README.md", ROOT / "docs" / "GUIDE.md"):
        if not path.exists():
            continue
        lines = path.read_text(encoding="utf-8").splitlines()
        for number, text in enumerate(lines, 1):
            problems += [
                f"{path.relative_to(ROOT)}:{number}: {word}"
                for pattern, instead in WORDS
                for word in (f"{m.group(0)} (→ {instead})"
                             for m in re.finditer(pattern, text))
            ]
    assert problems == []


def test_found_words() -> None:
    """
    使わない語の形と, 使ってよい言い方を見分けることを確認する関数

    Returns
    ----------
    None
    """
    assert found_words("利用者が確かめの窓を開く") == [
        "利用者 (→ ユーザー)", "確かめ (→ 確認)", "窓 (→ ダイアログ)",
    ]
    assert found_words("値を確かめる。お知らせ。窓口。文字の誤り率") == []
    assert found_words("ML-EDA の describe_groups で確認します") == [
        "describe_groups (関数の名前)",
    ]
    assert found_words("x = load_items(path)\n# 雛形") == []
    assert found_words("'# 推論では read_items(path) で読む'") == []
