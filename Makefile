# よく使うコマンドをまとめる. 詳しくは README を参照

# 待ち受けるポート (make serve PORT=8800 のように変更)
PORT ?= 8770

# 開発用のサーバーは変更のたびに作り直されるので, make を実行した間は同じトークンを使用
# (:= で 1 回だけ作る. ?= では参照のたびに作り直され, 表示と起動で値が変わる)
DEV_TOKEN := $(or $(DEV_TOKEN),$(shell python3 -c 'import secrets; print(secrets.token_urlsafe(16))'))

.PHONY: setup advisor dev-backend dev-frontend build serve check

# 依存のインストール
setup:
	git submodule update --init
	cd backend && uv sync
	cd frontend && pnpm install

# 相談に答える LLM (約 3 GB) を入れる. Apple silicon の Mac でだけ動く
# (make setup をやり直すとライブラリが外れるので, もう一度実行する)
advisor:
	cd backend && uv sync --extra advisor && uv run --extra advisor python -m ml_pathfinder.advisor

# 開発用のサーバー (2 つの端末で起動)
dev-backend:
	@echo "画面を開く: http://localhost:5173/api/auth?token=$(DEV_TOKEN)"
	cd backend && ML_PATHFINDER_TOKEN=$(DEV_TOKEN) uv run uvicorn ml_pathfinder.app:create_app --factory --reload --port $(PORT)

dev-frontend:
	cd frontend && API_PORT=$(PORT) pnpm dev

# 画面をビルドしてバックエンドのパッケージに入れる
build:
	cd frontend && pnpm build

# ビルドした画面ごと起動
serve: build
	cd backend && uv run ml-pathfinder --port $(PORT)

# lint, 型検査, テスト
check:
	cd backend && uv run ruff check . && uv run mypy src && uv run pytest -q
	cd frontend && pnpm lint && pnpm format:check && pnpm typecheck && pnpm test
