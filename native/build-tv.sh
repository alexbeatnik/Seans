#!/bin/sh
# Збирає модуль для телевізора: app/nas/nas_arm.nexe. Потрібен NaCl SDK (pepper_49), шлях до нього в NACL_SDK_ROOT.
set -eu
cd "$(dirname "$0")"
: "${NACL_SDK_ROOT:?вкажіть шлях до NaCl SDK, наприклад /шлях/pepper_49}"
case "$(uname -s)" in Darwin) os=mac ;; *) os=linux ;; esac
bin="$NACL_SDK_ROOT/toolchain/${os}_pnacl/bin"
mkdir -p build
for f in hash smb avi main; do
    "$bin/arm-nacl-clang" -std=gnu99 -O2 -Wall -Wextra -Wno-missing-field-initializers -I"$NACL_SDK_ROOT/include" -I"$NACL_SDK_ROOT/include/newlib" -c $f.c -o build/$f.o
done
# nacl_io написано на C++, тому складає clang++
"$bin/arm-nacl-clang++" build/hash.o build/smb.o build/avi.o build/main.o -o build/nas_arm.nexe \
    -L"$NACL_SDK_ROOT/lib/clang-newlib_arm/Release" -lnacl_io -lppapi -lpthread
"$bin/arm-nacl-strip" -o ../app/nas/nas_arm.nexe build/nas_arm.nexe
ls -l ../app/nas/nas_arm.nexe
