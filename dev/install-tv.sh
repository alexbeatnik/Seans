#!/bin/sh
# Підписує апку й ставить її на телевізор: dev/install-tv.sh <IP телевізора> [профіль підпису]
# Профілі: HomeCinema2015 (сертифікат Tizen для старих телевізорів), HomeCinemaNew (сертифікат 2022 року).
set -eu
ip="${1:?вкажіть IP-адресу телевізора}"
profile="${2:-HomeCinema2015}"
root="$(cd "$(dirname "$0")/.." && pwd)"
sdk="${TIZEN_STUDIO:-$HOME/tizen-studio}"
PATH="$sdk/tools/ide/bin:$sdk/tools:$PATH"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

cp -R "$root/app" "$tmp/app"
find "$tmp/app" -name '.*' -type f -delete
tizen package -t wgt -s "$profile" -- "$tmp/app" > "$tmp/log" 2>&1 || true
mkdir -p "$root/dist"
mv "$tmp"/app/*.wgt "$root/dist/Seans.wgt" 2>/dev/null || { cat "$tmp/log"; exit 1; }
echo "Пакет: dist/Seans.wgt ($profile)"

sdb connect "$ip:26101"
if ! sdb devices | grep -q "^$ip:26101[[:space:]]*device"; then
    echo "Телевізор $ip не відповів. Перевірте Developer mode і адресу комп'ютера в ньому, потім перезавантажте телевізор."
    exit 1
fi
tizen install -n Seans.wgt -s "$ip:26101" -- "$root/dist"
# «tizen run» на Tizen 2.3 не працює
sdb -s "$ip:26101" shell 0 was_execute hmCinema01.HomeCinema
