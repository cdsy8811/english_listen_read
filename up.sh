#!/usr/bin/env bash
# 橙子英语 · 一键更新 / 构建 / 清缓存
#
# 默认（./up.sh）执行完整流程：
#   git 更新 → admin 依赖 → 后台前端构建 → Laravel 缓存重建 → 重启队列
#
# 用法：
#   ./up.sh                 完整更新（服务器部署用）
#   ./up.sh update          只更新代码
#   ./up.sh build           只装依赖并构建后台
#   ./up.sh cache           只重建 Laravel 缓存 / 重启队列
#   ./up.sh app            构建 uni-app（默认 build:app，加 --h5 构建 H5）
#
# 选项：
#   --no-pull       跳过 git 更新
#   --no-build      跳过后台构建
#   --no-cache      跳过 Laravel 缓存重建
#   --no-queue      不重启队列
#   --migrate       额外执行 php artisan migrate --force
#   --clean         先删除 public/build、dist、unpackage 与 Vite 缓存
#   --h5            ./up.sh app 时构建 H5（默认 build:app）
#   -y, --yes       有未提交改动时自动 stash（非交互环境必须）
#   -h, --help      显示帮助
#
# 可用环境变量覆盖：
#   PHP_BIN=/www/server/php/84/bin/php
#   COMPOSER_BIN=composer  NPM_BIN=npm
#   REMOTE=origin  BRANCH=main
#   ASSUME_YES=1
#
set -Eeuo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ADMIN_DIR="$ROOT_DIR/admin"
APP_DIR="$ROOT_DIR/english-listen-read"
SELF_NAME="$(basename "${BASH_SOURCE[0]}")"

REMOTE="${REMOTE:-origin}"
BRANCH="${BRANCH:-main}"
NPM_BIN="${NPM_BIN:-npm}"
COMPOSER_BIN="${COMPOSER_BIN:-composer}"
if [ -z "${PHP_BIN:-}" ]; then
  if [ -x /www/server/php/84/bin/php ]; then
    PHP_BIN=/www/server/php/84/bin/php
  else
    PHP_BIN=php
  fi
fi

MODE="all"
DO_PULL=1
DO_BUILD=1
DO_CACHE=1
DO_QUEUE=1
DO_MIGRATE=0
DO_CLEAN=0
APP_TARGET="app"
ASSUME_YES="${ASSUME_YES:-0}"

log()  { printf '[up.sh] %s\n' "$*"; }
warn() { printf '[up.sh] 注意：%s\n' "$*" >&2; }
die()  { printf '[up.sh] 错误：%s\n' "$*" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || die "找不到命令：$1"; }

usage() {
  sed -n '2,30p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

trap 'die "第 ${LINENO} 行执行失败：${BASH_COMMAND}"' ERR

# ---------------- 参数 ----------------
for arg in "$@"; do
  case "$arg" in
    all|update|build|cache|app) MODE="$arg" ;;
    --no-pull)   DO_PULL=0 ;;
    --no-build)  DO_BUILD=0 ;;
    --no-cache)  DO_CACHE=0 ;;
    --no-queue)  DO_QUEUE=0 ;;
    --migrate)   DO_MIGRATE=1 ;;
    --clean)     DO_CLEAN=1 ;;
    --h5)        APP_TARGET="h5" ;;
    -y|--yes)    ASSUME_YES=1 ;;
    -h|--help)   usage; exit 0 ;;
    *)           die "未知参数：$arg（-h 查看用法）" ;;
  esac
done

case "$MODE" in
  update) DO_BUILD=0; DO_CACHE=0 ;;
  build)  DO_PULL=0;  DO_CACHE=0 ;;
  cache)  DO_PULL=0;  DO_BUILD=0 ;;
  app)    DO_PULL=0;  DO_BUILD=0; DO_CACHE=0 ;;
  all)    ;;
esac

# ---------------- git ----------------
git_update() {
  git -C "$ROOT_DIR" rev-parse --is-inside-work-tree >/dev/null 2>&1 || die "不是 git 仓库：$ROOT_DIR"

  local status
  status="$(git -C "$ROOT_DIR" status --porcelain)"
  if [ -n "$status" ]; then
    if [ "$ASSUME_YES" = "1" ]; then
      log "检测到未提交改动，按 -y / ASSUME_YES=1 自动 stash"
    elif [ -t 0 ]; then
      local answer
      read -r -p "[up.sh] 本地有未提交改动，是否 stash 后继续？[y/N]: " answer
      case "$answer" in
        y|Y|yes|YES|继续) ;;
        *) die "已取消" ;;
      esac
    else
      die "非交互终端检测到未提交改动，已退出（可设 ASSUME_YES=1）"
    fi
    git -C "$ROOT_DIR" stash push -u -m "autostash from ${SELF_NAME} $(date +%Y%m%dT%H%M%S)" \
      || die "git stash 失败"
  else
    log "工作区干净"
  fi

  log "从 ${REMOTE}/${BRANCH} 更新代码"
  git -C "$ROOT_DIR" fetch --prune "$REMOTE" "$BRANCH"
  git -C "$ROOT_DIR" checkout "$BRANCH"
  git -C "$ROOT_DIR" reset --hard "${REMOTE}/${BRANCH}"
  # -e：万一脚本还没提交，别把自己清掉
  git -C "$ROOT_DIR" clean -fd -e "$SELF_NAME"
  log "代码已更新到 $(git -C "$ROOT_DIR" rev-parse --short HEAD)"
}

# ---------------- 清理构建产物 ----------------
clean_artifacts() {
  log "清理构建产物 / Vite 缓存"
  rm -rf "$ADMIN_DIR/public/build" || true
  rm -rf "$ADMIN_DIR/node_modules/.vite" || true
  rm -rf "$APP_DIR/dist" "$APP_DIR/unpackage" "$APP_DIR/node_modules/.vite" || true
}

# ---------------- admin：依赖与构建 ----------------
install_admin_deps() {
  [ -d "$ADMIN_DIR" ] || die "缺少 admin 目录：$ADMIN_DIR"
  need "$COMPOSER_BIN"
  need "$NPM_BIN"

  log "安装 PHP 依赖（composer install --no-dev）"
  ( cd "$ADMIN_DIR" && "$COMPOSER_BIN" install --no-dev --optimize-autoloader --no-interaction )

  log "安装后台前端依赖"
  if [ -f "$ADMIN_DIR/package-lock.json" ]; then
    ( cd "$ADMIN_DIR" && "$NPM_BIN" ci --no-audit --no-fund )
  else
    ( cd "$ADMIN_DIR" && "$NPM_BIN" install --no-audit --no-fund )
  fi
}

build_admin() {
  [ -d "$ADMIN_DIR" ] || die "缺少 admin 目录：$ADMIN_DIR"
  need "$NPM_BIN"
  log "构建后台前端（public/build）"
  ( cd "$ADMIN_DIR" && "$NPM_BIN" run build )
}

# ---------------- Laravel 缓存 ----------------
php_artisan() {
  ( cd "$ADMIN_DIR" && "$PHP_BIN" artisan "$@" )
}

cache_admin() {
  [ -f "$ADMIN_DIR/artisan" ] || die "找不到 admin/artisan"
  need "$PHP_BIN"

  log "清理 Laravel 缓存"
  php_artisan optimize:clear

  if [ "$DO_MIGRATE" = "1" ]; then
    log "执行数据库迁移"
    php_artisan migrate --force
  else
    log "跳过数据库迁移（需要时加 --migrate）"
  fi

  log "重建配置 / 路由 / 视图缓存"
  php_artisan config:cache
  php_artisan route:cache
  php_artisan view:cache

  if [ "$DO_QUEUE" = "1" ]; then
    log "通知队列 Worker 重启"
    php_artisan queue:restart
  fi
}

# ---------------- uni-app 本机构建 ----------------
build_app() {
  [ -d "$APP_DIR" ] || die "缺少 App 目录：$APP_DIR"
  need node
  need "$NPM_BIN"

  log "安装 App 依赖"
  if [ -f "$APP_DIR/package-lock.json" ]; then
    ( cd "$APP_DIR" && "$NPM_BIN" ci --no-audit --no-fund )
  else
    ( cd "$APP_DIR" && "$NPM_BIN" install --no-audit --no-fund )
  fi

  if [ -f "$APP_DIR/.env.local" ]; then
    log "生成构建期分片配置"
    ( cd "$APP_DIR" && "$NPM_BIN" run prepare:config )
    ( cd "$APP_DIR" && "$NPM_BIN" run verify:secrets )
  else
    warn "缺少 english-listen-read/.env.local，跳过 prepare:config；产物将没有云能力"
    warn "需要时执行：npm run prepare:env（从凭据文档生成本地文件）"
  fi

  log "类型检查 + 离线自测"
  ( cd "$APP_DIR" && "$NPM_BIN" run typecheck )
  ( cd "$APP_DIR" && "$NPM_BIN" test )

  if [ "$APP_TARGET" = "h5" ]; then
    log "构建 H5（dist/build/h5）"
    ( cd "$APP_DIR" && "$NPM_BIN" run build:h5 )
    log "H5 产物：$APP_DIR/dist/build/h5"
  else
    log "构建 App（dist/build/app，APK 仍需 HBuilderX 云打包）"
    ( cd "$APP_DIR" && "$NPM_BIN" run build:app )
    log "App 产物：$APP_DIR/dist/build/app"
  fi
}

# ---------------- 主流程 ----------------
chmod +x "${BASH_SOURCE[0]}" 2>/dev/null || true
log "仓库：$ROOT_DIR"
log "模式：$MODE"

if [ "$MODE" = "app" ]; then
  if [ "$DO_CLEAN" = "1" ]; then clean_artifacts; fi
  build_app
else
  if [ "$DO_PULL" = "1" ]; then git_update; fi
  if [ "$DO_CLEAN" = "1" ]; then clean_artifacts; fi
  if [ "$DO_BUILD" = "1" ]; then
    install_admin_deps
    build_admin
  fi
  if [ "$DO_CACHE" = "1" ]; then cache_admin; fi
fi

if [ "$DO_MIGRATE" = "1" ] && [ "$MODE" != "app" ] && [ "$DO_CACHE" != "1" ]; then
  warn "已加 --migrate，但当前模式跳过了缓存步骤；迁移未执行"
fi

log "完成"
