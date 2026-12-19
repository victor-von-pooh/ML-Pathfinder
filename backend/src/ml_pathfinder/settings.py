import os
from pathlib import Path

# アプリのデータの保存場所を変える環境変数
HOME_ENV = "ML_PATHFINDER_HOME"


def get_data_dir() -> Path:
    """
    アプリ自身のデータを置くディレクトリを取得する関数

    Parameters
    ----------
    None

    Returns
    ----------
    data_dir: Path
        問題の設定の保存場所 (書き込むときに作成)
    """
    # 環境変数があればそれを使い, 無ければホームディレクトリの下に設定
    value = os.environ.get(HOME_ENV)
    if value:
        data_dir = Path(value).expanduser().resolve()
    else:
        data_dir = Path.home() / ".ml-pathfinder"

    return data_dir


# 学習のプロジェクトの書き出し先の既定を変える環境変数
PROJECTS_ENV = "ML_PATHFINDER_PROJECTS"


def get_projects_dir() -> Path:
    """
    学習のプロジェクトを書き出す既定のディレクトリを取得する関数

    画面は, このディレクトリの下に問題の名前から作ったフォルダ名を足した
    場所を, 書き出す場所の既定にする

    Parameters
    ----------
    None

    Returns
    ----------
    projects_dir: Path
        書き出し先の既定の親 (実パス. 書き出すときに作成)
    """
    # 環境変数があればそれを使い, 無ければホームディレクトリの下に設定
    value = os.environ.get(PROJECTS_ENV)
    if value:
        projects_dir = Path(value).expanduser().resolve()
    else:
        projects_dir = Path.home().resolve() / "ml-projects"

    return projects_dir
