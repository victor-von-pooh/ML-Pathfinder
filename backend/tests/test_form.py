from pathlib import Path
from typing import Any, Optional

import pytest
from fastapi.testclient import TestClient
from ml_quest import OWN
from samples import FORECAST_SAMPLE

from ml_pathfinder.api import own_state, restart_text
from ml_pathfinder.app import create_app

# テストのトークン
TOKEN = "test-token"

# 数枚の撮影から 3D を 1 回で出すモデルの課題. 近いテンプレートはあるが, 答えの
# 全てを使うテンプレートは無い
SCENE = {"keeps": ["scene", "model"], "materials": ["capture"],
         "shapes": ["three_d"], "clues": ["formula"]}

# 音声の潜在空間の課題. 近いテンプレートも無い
LATENT = {"keeps": ["representation"], "materials": ["wave"],
          "shapes": ["latent"], "clues": ["self"]}

# 決まった手順で図面を作る, 学ばない課題. 近いテンプレートも無い
RULED = {"keeps": ["answers"], "materials": ["drawing"],
         "shapes": ["drawing"], "clues": ["unlearned"]}

# 表のクラス分類の課題. 答えの全てを使うテンプレートが 1 つある
CLASSIFY = {"keeps": ["answers"], "materials": ["table"],
            "shapes": ["class"], "clues": ["labels"]}

# 写真から種類と場所の両方を出す課題. 役割は 1 つに決まるが, 1 つの学習の
# コードでは片方しか学べないので, 段に分ける
BOTH = {"keeps": ["answers"], "materials": ["image"],
        "shapes": ["class", "located"], "clues": ["labels"]}

# 書き終えた問題の, 問題の設定の段階の短い文
WRITTEN_SUMMARY = (
    "課題の形を書き終えました。5 の節で「式で組み立てる」に選び直すと、学習のコー"
    "ドを書き出せます。今のままなら、書き出しません。"
)


@pytest.fixture
def client(tmp_path: Path) -> TestClient:
    """
    一時ディレクトリを保存場所にしたアプリのユーザーを作る関数

    Parameters
    ----------
    tmp_path: Path
        一時ディレクトリ

    Returns
    ----------
    client: TestClient
        トークン付きのユーザー
    """
    # トークンをヘッダーで渡す
    app = create_app(data_dir=tmp_path / "home", token=TOKEN,
                     allowed_hosts=["testserver"])
    client = TestClient(app, headers={"x-pathfinder-token": TOKEN})

    return client


def started(client: TestClient) -> str:
    """
    機械学習でものを作る課題の問題を作り, 5 の節の部品の問いの手前まで
    答える関数

    Parameters
    ----------
    client: TestClient
        ユーザー

    Returns
    ----------
    url: str
        問題の API の場所
    """
    view = client.post("/api/problems", json={"name": "課題の形"}).json()
    url = f"/api/problems/{view['id']}"
    reply(client, url, {"issue.kind": "build", "issue.pain": "作りたいもの",
                        "ml.use": True})

    return url


def reply(
    client: TestClient, url: str, answers: dict[str, Any]
) -> dict[str, Any]:
    """
    問いに順に答えて, 最後の問題の画面の値を返す関数

    Parameters
    ----------
    client: TestClient
        ユーザー
    url: str
        問題の API の場所
    answers: dict[str, Any]
        問いの識別子から答え

    Returns
    ----------
    view: dict[str, Any]
        最後の問いに答えた後の値
    """
    view: dict[str, Any] = {}
    for key, value in answers.items():
        response = client.put(f"{url}/answers",
                              json={"id": key, "value": value})
        assert response.status_code == 200, response.text
        view = response.json()

    return view


def shaped(
    client: TestClient, url: str, form: dict[str, list[str]], part: int = 0,
    **others: Any
) -> dict[str, Any]:
    """
    段の課題の形の問いに答える関数

    Parameters
    ----------
    client: TestClient
        ユーザー
    url: str
        問題の API の場所
    form: dict[str, list[str]]
        部品の名前から答え
    part: int = 0
        段の番号
    **others: Any
        段の他の問いの答え (名前から値)

    Returns
    ----------
    view: dict[str, Any]
        最後の問いに答えた後の値
    """
    view = reply(client, url, {
        f"ml.parts.{part}.{name}": value
        for name, value in {**form, **others}.items()})

    return view


def progress(
    client: TestClient, url: str, part: Optional[str] = None
) -> dict[str, Any]:
    """
    問題の設定の段階の進みを読む関数

    Parameters
    ----------
    client: TestClient
        ユーザー
    url: str
        問題の API の場所
    part: Optional[str] = None
        段の名前

    Returns
    ----------
    found: dict[str, Any]
        state, summary, back, next
    """
    params = {"problem": url.rsplit("/", 1)[1]}
    if part is not None:
        params["part"] = part
    found: dict[str, Any] = client.get("/api/progress",
                                       params=params).json()

    return found


def question(view: dict[str, Any], key: str) -> dict[str, Any]:
    """
    問題の画面の値から, 1 つの問いを取り出す関数

    Parameters
    ----------
    view: dict[str, Any]
        問題の画面の値
    key: str
        問いの識別子

    Returns
    ----------
    found: dict[str, Any]
        問い
    """
    found: dict[str, Any] = next(item for item in view["questions"]
                                 if item["id"] == key)

    return found


def test_own_problem_finishes(client: TestClient) -> None:
    """
    合うテンプレートの無い課題は, 必須の問いに答え終えると済みになり, 書き出しや
    直すところを促さないことを確かめる関数

    Parameters
    ----------
    client: TestClient
        ユーザー

    Returns
    ----------
    None
    """
    # 近いテンプレートがあるうちは役割が自動で入らず, 使わない答えを添えて聞く
    url = started(client)
    asked = shaped(client, url, SCENE, what="場面の 3D")
    role = question(asked, "ml.parts.0.role")
    assert role["value"] is None and not role["derived"]
    assert "数式や観測の仕組み" in role["choices"][0]["note"]
    assert not asked["own"]

    # 合うテンプレートは無いと答えると, 残りの必須の問いに答えるまで途中
    chosen = reply(client, url, {"ml.parts.0.role": OWN})
    assert chosen["own"] and not chosen["written"] and not chosen["ready"]
    assert chosen["part_types"][0]["types"] == []
    before = progress(client, url)
    assert before["state"] == "none"
    assert before["next"]["label"] == "問いに答える"
    assert "書き出" not in before["summary"] + before["next"]["detail"]

    # 必須の問いが無くなると済み. 次にすることは無い
    view = reply(client, url, {"ml.parts.0.baseline": "最適化した 3D",
                               "verification.success": "見分けが付かない"})
    assert view["written"] and not view["ready"] and not view["finished"]
    assert not view["exportable"]
    assert any("数式や観測の仕組み" in text for text in view["summary"])
    assert progress(client, url) == {
        "state": "done", "summary": WRITTEN_SUMMARY, "back": None,
        "next": None}

    # 一覧でも書き終えたと分かる
    row = client.get("/api/problems").json()[0]
    assert row["written"] and not row["ready"] and not row["finished"]


def test_own_summary_by_problem(client: TestClient) -> None:
    """
    書き終えた短い文が, 学ばない課題では解くためのコードと言い, 「式で組み立て
    る」を選べない問題では選び直す道に触れないことを確かめる関数

    Parameters
    ----------
    client: TestClient
        ユーザー

    Returns
    ----------
    None
    """
    # 学ばない課題では, 合うテンプレートは無いが自動で入る
    url = started(client)
    shaped(client, url, RULED, what="図面")
    view = reply(client, url, {"ml.parts.0.baseline": "今の図面",
                               "verification.success": "人の手直しが要らない"})
    assert view["written"]
    ended = progress(client, url)
    assert ended["summary"] == WRITTEN_SUMMARY.replace(
        "学習のコード", "解くためのコード"
    )

    # 「式で組み立てる」が選択肢に無い問題と, 役割を問わない問題
    role = {"id": "ml.parts.0.role", "section": 5,
            "choices": [{"value": OWN}]}
    for items in ([role], []):
        assert restart_text({}, items, 0) == ""
    assert own_state(False, "") == (
        "done", "課題の形を書き終えました。学習のコードは書き出しません。"
    )


def test_own_problem_with_error(client: TestClient) -> None:
    """
    合うテンプレートの無い課題に直すところが残れば済みにせず, 直しても書き出せない
    ので「書き出せる」と言わないことを確かめる関数

    Parameters
    ----------
    client: TestClient
        ユーザー

    Returns
    ----------
    None
    """
    # 目指す値だけを数でなくして, 指標の向きと食い違わせる
    view = client.post("/api/problems",
                       json={"example": FORECAST_SAMPLE}).json()
    url = f"/api/problems/{view['id']}"
    view = shaped(client, url, LATENT, role=OWN)
    assert view["own"]
    better = question(view, "issue.kpi.better")["value"]
    current, target = (1, 5) if better == "lower" else (5, 1)
    broken = reply(client, url, {"issue.kpi.current": current,
                                 "issue.kpi.target": target})
    errors = [item for item in broken["findings"]
              if item["level"] == "error"]
    assert errors
    found = progress(client, url)
    assert found["state"] == "none" and not broken["written"]
    assert found["next"]["label"] == "直すところを直す"
    assert "書き出" not in found["next"]["detail"]


def test_support_returned(client: TestClient) -> None:
    """
    課題の形で学習のコードを書き出せるかを, 形に答えた段だけに返すことを
    確かめる関数

    Parameters
    ----------
    client: TestClient
        ユーザー

    Returns
    ----------
    None
    """
    # 形に答えるまでは無い. 答えると ML-Quest の値をそのまま返す
    url = started(client)
    view = shaped(client, url, {"keeps": ["representation"]})
    assert view["support"] is None
    view = shaped(client, url, LATENT, role=OWN)
    support = view["support"]
    assert support["status"] == "missing"
    assert set(support) >= {
        "status", "templates", "values", "needs", "stages", "text", "next"}

    # 要約の文にも同じ理由が入るので, 画面は最後の案内で繰り返さない
    assert "潜在ベクトル" in support["text"]
    assert any("潜在ベクトル" in text and "テンプレート" in text
               for text in view["summary"])

    # 段に分けると段ごとの値だけになり, 答えていない段は無い
    client.post(f"{url}/parts", json={"name": "分類"})
    view = shaped(client, url, {"keeps": ["answers"]}, part=1)
    assert view["support"] is None
    assert view["parts"][0]["support"] == support
    assert view["parts"][1]["support"] is None
    view = shaped(client, url, CLASSIFY, part=1)
    assert view["parts"][1]["support"]["status"] == "ready"


def test_support_with_derived_role(client: TestClient) -> None:
    """
    役割が自動で入る課題でも, 段に分けないと学べないなら, 段の分け方を返す
    ことを確かめる関数

    Parameters
    ----------
    client: TestClient
        ユーザー

    Returns
    ----------
    None
    """
    # 1 つのテンプレートにある形でも, 学ぶ出力は 1 つだけ
    url = started(client)
    view = shaped(client, url, BOTH)
    role = next(item for item in view["questions"]
                if item["id"] == "ml.parts.0.role")
    assert (role["value"], role["derived"]) == ("predict", True)
    support = view["support"]
    assert support["status"] == "stages"
    assert [stage["shapes"] for stage in support["stages"]] == [
        ["class"], ["located"]]


def test_role_replaced_from_form(client: TestClient) -> None:
    """
    観測から動作を決める役割を先に選び, 部品の答えでテンプレートの役割に替わると,
    成果物と役割の両方に自動の印が付くことを確かめる関数

    Parameters
    ----------
    client: TestClient
        ユーザー

    Returns
    ----------
    None
    """
    url = started(client)
    view = reply(client, url, {"ml.parts.0.role": "act"})
    assert not question(view, "ml.parts.0.role")["derived"]
    view = reply(client, url, {
        "ml.parts.0.materials": ["environment"],
        "ml.parts.0.shapes": ["motion"], "ml.parts.0.clues": ["reward"]})
    role = question(view, "ml.parts.0.role")
    assert role["value"] == "effect" and role["derived"]
    keeps = question(view, "ml.parts.0.keeps")
    assert keeps["value"] == ["behavior"] and keeps["derived"]

    # 自分で選び直した役割には付かない
    picked = question(reply(client, url, {"ml.parts.0.role": "effect"}),
                      "ml.parts.0.role")
    assert picked["value"] == "effect" and not picked["derived"]


def test_role_filled_from_form(client: TestClient) -> None:
    """
    課題の形の答えから自動で入った役割に印が付き, 選び直すと外れることを
    確かめる関数

    Parameters
    ----------
    client: TestClient
        ユーザー

    Returns
    ----------
    None
    """
    # 答えの全てを使うテンプレートが 1 つ
    url = started(client)
    view = shaped(client, url, CLASSIFY)
    role = question(view, "ml.parts.0.role")
    assert role["value"] == "predict" and role["derived"]
    assert not question(view, "ml.parts.0.keeps")["derived"]

    # 自分で選び直した役割には付かない
    other = next(item["value"] for item in role["choices"]
                 if item["value"] not in ("predict", OWN))
    picked = question(reply(client, url, {"ml.parts.0.role": other}),
                      "ml.parts.0.role")
    assert picked["value"] == other and not picked["derived"]

    # 自動で入ったものと同じ役割を, 自分で選んでも付かない
    again = question(reply(client, url, {"ml.parts.0.role": "predict"}),
                     "ml.parts.0.role")
    assert again["value"] == "predict" and not again["derived"]

    # 近いテンプレートも無い課題は, 式で組み立てるか合うテンプレートは無いかを選んでもらう
    latent = started(client)
    own = question(shaped(client, latent, LATENT), "ml.parts.0.role")
    assert own["value"] is None and not own["derived"]
    assert [item["value"] for item in own["choices"]] == ["compose", OWN]

    # 学ばない課題では, 合うテンプレートは無いが自動で入る. 理由の案内も必ず付く
    ruled = shaped(client, started(client), RULED)
    settled = question(ruled, "ml.parts.0.role")
    assert settled["value"] == OWN and settled["derived"]
    assert ruled["support"]["status"] == "untrained"


def test_type_removed(client: TestClient) -> None:
    """
    型を選ぶと成果物が自動で決まり, 型を外すと部品の問いから
    書き始められることを確かめる関数

    Parameters
    ----------
    client: TestClient
        ユーザー

    Returns
    ----------
    None
    """
    # 型を選んだ段では, 部品の問いを流れで聞かない
    url = started(client)
    chosen = client.put(f"{url}/parts/0/type",
                        json={"type": "forecasting"}).json()
    keeps = question(chosen, "ml.parts.0.keeps")
    assert keeps["answered"] and keeps["derived"]
    assert not question(chosen, "ml.parts.0.shapes")["ask"]

    # 型を外すと役割も消え, 部品の問いを順に聞く
    manual = client.put(f"{url}/parts/0/type", json={"type": None}).json()
    assert manual["part_types"][0]["state"]["manual"]
    assert question(manual, "ml.parts.0.role")["value"] is None
    assert not question(manual, "ml.parts.0.keeps")["answered"]
    assert question(manual, "ml.parts.0.shapes")["ask"]


def test_own_parts_finish(client: TestClient) -> None:
    """
    合うテンプレートの無い段だけの問題は, 列のつなぎを聞かず, ほかの段から受け取る
    ものを書いて全ての段を終えると済みになることを確かめる関数

    Parameters
    ----------
    client: TestClient
        ユーザー

    Returns
    ----------
    None
    """
    # 合うテンプレートの無い段の後ろにも段を足せる
    url = started(client)
    first = shaped(client, url, LATENT, what="声の潜在空間",
                   baseline="乱数の表現", role=OWN)
    assert first["parts"] == []
    assert client.post(f"{url}/parts",
                       json={"name": "生成"}).status_code == 200
    reply(client, url, {"verification.success": "聞き分けられない",
                        "action.part": "生成"})
    assert progress(client, url)["state"] == "none"
    view = shaped(client, url, {**SCENE, "materials": ["wave"]}, part=1,
                  what="歌声", baseline="前の手法", role=OWN)

    # つなぐ列が無いので, つなぎの問いと前の段の役割のエラーは出さない
    assert "ml.parts.1.from" not in [item["id"]
                                     for item in view["questions"]]
    assert [item for item in view["findings"]
            if item["level"] == "error"] == []
    assert view["own"] and view["written"]
    assert [part["own"] for part in view["parts"]] == [True, True]
    assert all(part["handoff"] is not None for part in view["parts"])
    assert any("声の潜在空間" in text for text in view["parts"][0]["summary"])
    for part in (None, "1 段目", "生成"):
        found = progress(client, url, part)
        assert found["state"] == "done" and found["next"] is None

    # 最終の答えを決める段に最後でない段を選ぶと, 直すまで済みにしない.
    # 直すところは, その問いを出す最後の段で指す
    view = reply(client, url, {"action.part": "1 段目"})
    assert not view["written"]
    assert progress(client, url, "1 段目")["state"] == "done"
    for part in (None, "生成"):
        found = progress(client, url, part)
        assert found["state"] == "none"
        assert found["next"]["part"] == "生成"
        assert "section=7" in found["next"]["path"]
    reply(client, url, {"action.part": "生成"})
    assert progress(client, url)["state"] == "done"


def test_own_part_beside_template(
    client: TestClient, tmp_path: Path
) -> None:
    """
    合うテンプレートの無い段とテンプレートのある段が並ぶ問題は, テンプレートのある段の書き出しだけを
    促し, 書き出すと全体が済みになることを確かめる関数

    Parameters
    ----------
    client: TestClient
        ユーザー
    tmp_path: Path
        一時ディレクトリ

    Returns
    ----------
    None
    """
    # 前の段が潜在空間, 後ろの段がクラス分類
    url = started(client)
    shaped(client, url, LATENT, what="声の潜在空間", baseline="乱数の表現",
           role=OWN)
    client.post(f"{url}/parts", json={"name": "判定"})
    reply(client, url, {"verification.success": "話者が分かる",
                        "action.part": "判定"})
    view = shaped(client, url, CLASSIFY, part=1, what="話者")
    assert not view["own"] and not view["written"]
    assert "ml.parts.1.from" not in [item["id"]
                                     for item in view["questions"]]
    assert progress(client, url, "1 段目")["state"] == "done"

    # 次にすることは, テンプレートのある段の問い
    whole = progress(client, url)
    assert whole["state"] == "none"
    assert whole["next"]["part"] == "判定"

    # テンプレートのある段の答えがそろうと書き出せて, 書き出すと全体が済み
    table = tmp_path / "voice.csv"
    table.write_text("".join(
        ["pitch,power,speaker\n"]
        + [f"{index % 7},{index % 5},{'ab'[index % 2]}\n"
           for index in range(80)]), encoding="utf-8")
    assert client.post(f"{url}/data", json={
        "path": str(table), "part": 1}).status_code == 200
    view = reply(client, url, {
        "ml.parts.1.unit": "row", "ml.parts.1.method": "scratch",
        "ml.parts.1.task": "classification",
        "ml.parts.1.target.column": "speaker",
        "ml.parts.1.baseline": "多い方の話者",
        "ml.parts.1.evaluation.metric": "accuracy",
        "ml.parts.1.information.known": ["pitch", "power"]})
    assert view["ready"] and view["parts"][1]["exportable"]
    step = progress(client, url)["next"]
    assert step["label"] == "書き出す" and step["part"] == "判定"
    written = client.post(f"{url}/project", json={
        "path": str(tmp_path / "judge"), "part": 1})
    assert written.status_code == 200, written.text
    assert progress(client, url)["state"] == "done"


def test_part_receives_any(client: TestClient) -> None:
    """
    合うテンプレートの無い段は, ほかの段から表現やモデルを受け取ることを書けて,
    何も受け取らなくても終えられることを確かめる関数

    Parameters
    ----------
    client: TestClient
        ユーザー

    Returns
    ----------
    None
    """
    # 2 段目からは流れで聞き, 1 段目では聞かずに答えられるようにする
    url = started(client)
    shaped(client, url, LATENT, what="声の潜在空間", baseline="乱数の表現",
           role=OWN)
    client.post(f"{url}/parts", json={"name": "読み上げ"})
    reply(client, url, {"ml.parts.0.id": "潜在空間",
                        "verification.success": "聞き分けられない",
                        "action.part": "読み上げ"})
    view = shaped(client, url, {**SCENE, "materials": ["text"]}, part=1,
                  what="読み上げの音声", baseline="前の手法", role=OWN)
    uses = question(view, "ml.parts.1.uses")
    assert uses["kind"] == "uses" and uses["parts"] == ["潜在空間"]
    assert uses["ask"] and not uses["required"] and not uses["answered"]
    assert not question(view, "ml.parts.0.uses")["ask"]

    # 答えなくても終えられるが, ほかの段の出力を使わない段として扱うことは
    # 参考として伝える (作る課題では, 使わない段があってもよいため)
    assert view["written"]
    assert [item["level"] for item in view["findings"]
            if item["id"] == "ml.parts.1.uses"] == ["info"]

    # 選択肢の値も自分の言葉も残り, 要約に言葉で出る
    given = [{"part": "潜在空間", "gives": "representation",
              "how": "固定して入力に"},
             {"part": "潜在空間", "gives": "話者の見分け方"}]
    view = reply(client, url, {"ml.parts.1.uses": given})
    assert question(view, "ml.parts.1.uses")["value"] == given
    assert not any(item["id"] == "ml.parts.1.uses"
                   for item in view["findings"])
    text = "".join(view["summary"])
    assert "表現 (固定して入力に)" in text and "話者の見分け方" in text
    assert "representation" not in text

    # 自分の段と無い段は断り, 消すと答えていない形に戻る
    for name in ("読み上げ", "無い段"):
        refused = client.put(f"{url}/answers", json={
            "id": "ml.parts.1.uses",
            "value": [{"part": name, "gives": "model"}]})
        assert refused.status_code == 400, refused.text
        assert name in refused.json()["detail"]
    view = reply(client, url, {"ml.parts.1.uses": None})
    assert not question(view, "ml.parts.1.uses")["answered"]


def test_link_asked_for_columns(client: TestClient) -> None:
    """
    テンプレートのある段が続けば列のつなぎを必ず聞き, 後ろの段に合うテンプレートが無くなれば,
    何でも書ける問いに替えることを確かめる関数

    Parameters
    ----------
    client: TestClient
        ユーザー

    Returns
    ----------
    None
    """
    # 前の段も後ろの段も, 列の予測のテンプレート
    view = client.post("/api/problems",
                       json={"example": FORECAST_SAMPLE}).json()
    url = f"/api/problems/{view['id']}"
    client.post(f"{url}/parts", json={"name": "表現"})
    view = reply(client, url, {"ml.parts.1.role": "predict"})
    assert question(view, "ml.parts.1.from")["required"]
    assert "ml.parts.1.from" in [item["id"] for item in view["findings"]
                                 if item["level"] == "error"]

    # 合うテンプレートが無い段になると, つなぎで止まらない
    view = shaped(client, url, LATENT, part=1, role=OWN)
    ids = [item["id"] for item in view["questions"]]
    assert "ml.parts.1.uses" in ids and "ml.parts.1.from" not in ids
    assert "ml.parts.1.from" not in [item["id"] for item in view["findings"]]


def test_role_asked_before_data(client: TestClient) -> None:
    """
    テンプレートを選ぶ問いが残る間は, 次にすることでデータを選ぶように言わないことを
    確かめる関数

    Parameters
    ----------
    client: TestClient
        ユーザー

    Returns
    ----------
    None
    """
    # 入力データが数式や制約だけの割り当ての課題は, データを使わないことがある
    url = started(client)
    view = shaped(client, url, {"keeps": ["solution"], "materials": ["rules"],
                                "shapes": ["assignment"],
                                "clues": ["formula"]})
    assert question(view, "ml.parts.0.role")["value"] is None
    assert progress(client, url)["next"]["label"] == "問いに答える"
