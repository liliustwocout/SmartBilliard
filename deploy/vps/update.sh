#!/usr/bin/env bash
# VPS tự kéo bản mới của phòng quản lý khi commit trên main đã qua CI. Không cần khoá hay secret nào.
# Cài thủ công vào /usr/local/sbin/smartbilliard-update (root sở hữu). Script KHÔNG tự cập nhật từ repo,
# nên một commit trên main không đổi được phần chạy bằng root.
set -euo pipefail

REPO="${REPO:-liliustwocout/SmartBilliard}"
BASE="${BASE:-/opt/smartbilliard}"
SERVICE="${SERVICE:-smartbilliard}"
RUN_USER="${RUN_USER:-smartbilliard}"
API_URL="${API_URL:-https://api.github.com/repos/$REPO}"
ARCHIVE_URL="${ARCHIVE_URL:-https://github.com/$REPO/archive}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:8100/api/health}"
HEALTH_RETRIES="${HEALTH_RETRIES:-10}"
HEALTH_DELAY="${HEALTH_DELAY:-3}"
KEEP_RELEASES="${KEEP_RELEASES:-4}"
# Tên các job trong .github/workflows/ci.yml phải đạt thì mới được deploy.
REQUIRED_CHECKS="${REQUIRED_CHECKS:-Tests (ubuntu-latest),Tests (windows-latest),Manage API runtime}"

log() { echo "$*"; }
fetch() { curl -fsSL --max-time 60 -H 'User-Agent: smartbilliard-update' "$@"; }

exec 9>"$BASE/.update.lock"
flock -n 9 || { log "Đang có phiên cập nhật khác."; exit 0; }

# Chạy lệnh Python của một bản bằng user dịch vụ, với biến môi trường của dịch vụ.
as_service() {
  local release="$1" venv="$2"; shift 2
  (
    set -a; . "$BASE/env"; set +a
    cd "$release"
    runuser -u "$RUN_USER" -- env PYTHONPATH="$release" PYTHONDONTWRITEBYTECODE=1 "$venv/bin/python" "$@"
  )
}

healthy() {
  local i
  for ((i = 1; i <= HEALTH_RETRIES; i++)); do
    if curl -fsS --max-time 5 "$HEALTH_URL" 2>/dev/null | grep -q '"app":"manage"'; then return 0; fi
    sleep "$HEALTH_DELAY"
  done
  return 1
}

# Đổi symlink một cách nguyên tử.
point() { ln -sfn "$2" "$1.new" && mv -Tf "$1.new" "$1"; }

SHA="${1:-}"
if [[ -z "$SHA" ]]; then
  SHA="$(fetch -H 'Accept: application/vnd.github.sha' "$API_URL/commits/main")"
fi
[[ "$SHA" =~ ^[0-9a-f]{40}$ ]] || { log "Lỗi: SHA không hợp lệ."; exit 1; }
[[ "$SHA" == "$(cat "$BASE/deployed_sha" 2>/dev/null || true)" ]] && exit 0
if [[ "$SHA" == "$(cat "$BASE/failed_sha" 2>/dev/null || true)" ]]; then exit 0; fi

CHECKS="$(fetch -H 'Accept: application/vnd.github+json' "$API_URL/commits/$SHA/check-runs?per_page=100")"
if ! printf '%s' "$CHECKS" | REQUIRED="$REQUIRED_CHECKS" python3 -c '
import json, os, sys
runs = [r for r in json.load(sys.stdin).get("check_runs", []) if (r.get("app") or {}).get("slug") == "github-actions"]
for name in os.environ["REQUIRED"].split(","):
    mine = [r for r in runs if r["name"] == name]
    if not mine or any(r["status"] != "completed" or r["conclusion"] != "success" for r in mine):
        sys.exit(1)
'; then
  log "Commit ${SHA:0:12} chưa đạt đủ CI, bỏ qua."
  exit 0
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
fetch -o "$WORK/src.tar.gz" "$ARCHIVE_URL/$SHA.tar.gz"
mkdir "$WORK/src"
tar -xzf "$WORK/src.tar.gz" -C "$WORK/src" --strip-components=1
SRC="$WORK/src"
# Bản không có file đánh dấu là bản cũ hơn cơ chế này: không được ghi đè bản đang chạy.
if [[ ! -f "$SRC/deploy/vps/update.sh" || ! -f "$SRC/requirements-manage.txt" ]]; then
  log "Commit ${SHA:0:12} chưa hỗ trợ tự deploy, giữ nguyên bản đang chạy."
  exit 0
fi

RELEASE="$BASE/releases/$SHA"
rm -rf "$RELEASE"
mkdir -p "$RELEASE/apps" "$RELEASE/scripts"
cp -r "$SRC/apps/manage_api" "$RELEASE/apps/"
rm -rf "$RELEASE/apps/manage_api/tests"
cp "$SRC/scripts/manage_backup.py" "$SRC/scripts/manage_create_admin.py" "$SRC/scripts/manage_schema_check.py" "$RELEASE/scripts/"
cp "$SRC/requirements-manage.txt" "$RELEASE/"
chmod -R u=rwX,go=rX "$RELEASE"

# Môi trường Python chỉ dựng lại khi danh sách thư viện đổi.
REQ_HASH="$(sha256sum "$RELEASE/requirements-manage.txt" | cut -c1-16)"
VENV="$BASE/venvs/$REQ_HASH"
if [[ ! -f "$VENV/.ready" ]]; then
  rm -rf "$VENV"
  mkdir -p "$BASE/venvs"
  python3 -m venv "$VENV"
  # Chỉ nhận gói đã build sẵn: không chạy script cài đặt tuỳ ý bằng root.
  nice -n 10 "$VENV/bin/pip" install -q --no-cache-dir --only-binary=:all: -r "$RELEASE/requirements-manage.txt"
  chmod -R go+rX "$VENV"
  touch "$VENV/.ready"
fi

fail() {
  log "Lỗi: $1. Bản đang chạy được giữ nguyên."
  echo "$SHA" > "$BASE/failed_sha"
  exit 1
}

as_service "$RELEASE" "$VENV" scripts/manage_backup.py --keep 14 || fail "sao lưu thất bại"
as_service "$RELEASE" "$VENV" scripts/manage_schema_check.py || fail "cơ sở dữ liệu không tương thích với bản mới"

OLD_APP="$(readlink -f "$BASE/app")"
OLD_VENV="$(readlink -f "$BASE/venv")"
point "$BASE/venv" "$VENV"
point "$BASE/app" "$RELEASE"
if systemctl restart "$SERVICE" && healthy; then
  echo "$SHA" > "$BASE/deployed_sha"
  rm -f "$BASE/failed_sha"
  log "Đã cập nhật lên ${SHA:0:12}."
  # Dọn bản cũ, không bao giờ xoá bản đang chạy hay bản liền trước.
  ls -1dt "$BASE"/releases/*/ 2>/dev/null | tail -n +"$((KEEP_RELEASES + 1))" | while read -r old; do
    old="${old%/}"
    [[ "$old" == "$RELEASE" || "$old" == "$OLD_APP" ]] || rm -rf "$old"
  done
  exit 0
fi

point "$BASE/venv" "$OLD_VENV"
point "$BASE/app" "$OLD_APP"
if systemctl restart "$SERVICE" && healthy; then log "Đã quay lui về bản trước."; else log "CẢNH BÁO: quay lui xong nhưng health vẫn không đạt."; fi
fail "bản ${SHA:0:12} không khởi động được"
