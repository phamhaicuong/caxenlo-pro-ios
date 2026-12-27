#!/usr/bin/env bash
# Zero-Queue Ubuntu-Latest Cross-Compiler for Caxenlo PRO ULTRA MAX iOS ARM64 (.ipa)
# Uses LLVM clang/clang++ + ld64.lld + theos/sdks iPhoneOS16.5.sdk -> compiles in ~90s with ZERO macOS queue!
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SDK_PATH="${IOS_SDK_PATH:-/tmp/sdks/iPhoneOS16.5.sdk}"
WORK_DIR="$ROOT_DIR/_build_ubuntu"
APP_BUNDLE="$WORK_DIR/Payload/CaxenloPRO.app"
FW_OUT="$APP_BUNDLE/Frameworks"
NET_OUT="$APP_BUNDLE/BundledEngines"
BRIDGES="$ROOT_DIR/engine_bridges"
OUT_IPA="$ROOT_DIR/CaxenloPRO-ULTRA-MAX-unsigned.ipa"

JOBS="$(nproc)"
echo "=== Ubuntu Cross-Build | SDK: $SDK_PATH | JOBS: $JOBS ==="
clang++ --version | head -n 2

rm -rf "$WORK_DIR" "$OUT_IPA"
mkdir -p "$WORK_DIR" "$FW_OUT" "$NET_OUT/pikafish" "$NET_OUT/maskfish" "$NET_OUT/abjchess" "$NET_OUT/rapfi"

# Common iOS ARM64 cross-compile flags (Apple A16 NEON + DotProd, Apple libc++ ABI from SDK)
IOS_CXX_COMMON=(
  -target arm64-apple-ios15.6
  -arch arm64
  -isysroot "$SDK_PATH"
  -miphoneos-version-min=15.6
  -mcpu=apple-a16
  -nostdinc++
  -isystem "$SDK_PATH/usr/include/c++/v1"
  -O3
  -DNDEBUG
  -fPIC
  -fvisibility=hidden
  -fvisibility-inlines-hidden
)

IOS_LINK_COMMON=(
  -target arm64-apple-ios15.6
  -arch arm64
  -isysroot "$SDK_PATH"
  -miphoneos-version-min=15.6
  -fuse-ld=lld
  -dynamiclib
  -Wl,-exported_symbol,_cx_engine_start
  -Wl,-exported_symbol,_cx_engine_send
  -Wl,-exported_symbol,_cx_engine_stop_and_join
)

make_framework() {
  local NAME="$1"
  local DYLIB="$2"
  local FW="$FW_OUT/${NAME}.framework"
  rm -rf "$FW"
  mkdir -p "$FW"
  cp "$DYLIB" "$FW/$NAME"
  cat > "$FW/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key><string>en</string>
  <key>CFBundleExecutable</key><string>${NAME}</string>
  <key>CFBundleIdentifier</key><string>com.caxenlo.pro.${NAME}</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleName</key><string>${NAME}</string>
  <key>CFBundlePackageType</key><string>FMWK</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>MinimumOSVersion</key><string>15.6</string>
  <key>CFBundleSupportedPlatforms</key><array><string>iPhoneOS</string></array>
</dict>
</plist>
EOF
  echo ">>> Built framework: $FW ($(du -sh "$FW/$NAME" | awk '{print $1}'))"
  file "$FW/$NAME"
  llvm-nm -gU "$FW/$NAME" | grep -E "cx_engine_(start|send|stop_and_join)"
}

# ==============================================================================
# 1. OFFICIAL PIKAFISH (Co Tuong / Co The) — 50.3MB Master NNUE + ARM64 DotProd
# ==============================================================================
echo "=== [1/5] Building PikafishEngine.framework ==="
PF_DIR="$WORK_DIR/Pikafish"
git clone --depth 1 https://github.com/official-pikafish/Pikafish.git "$PF_DIR"
PF_OBJ="$WORK_DIR/obj_pikafish"
mkdir -p "$PF_OBJ"

PF_FLAGS=(
  "${IOS_CXX_COMMON[@]}"
  -std=c++17
  -funroll-loops
  -fno-stack-protector
  -DIS_64BIT
  -DUSE_POPCNT
  -DUSE_NEON=8
  -DUSE_NEON_DOTPROD
  -DUSE_PTHREADS
  -DNNUE_EMBEDDING_OFF
  -I"$PF_DIR/src"
  -I"$BRIDGES"
)

PF_SRCS=()
while IFS= read -r f; do
  [ "$(basename "$f")" = "main.cpp" ] && continue
  PF_SRCS+=("$f")
done < <(find "$PF_DIR/src" \( -path "$PF_DIR/src/universal" -o -path "$PF_DIR/src/temp_builds" \) -prune -o -name '*.cpp' -print)
PF_SRCS+=("$BRIDGES/pikafish_bridge.cpp")

PF_OBJS=()
PIDS=()
i=0
for src in "${PF_SRCS[@]}"; do
  obj="$PF_OBJ/pf_${i}.o"
  PF_OBJS+=("$obj")
  clang++ "${PF_FLAGS[@]}" -c "$src" -o "$obj" &
  PIDS+=($!)
  i=$((i + 1))
  if [ $((i % JOBS)) -eq 0 ]; then
    for pid in "${PIDS[@]}"; do wait "$pid"; done
    PIDS=()
  fi
done
for pid in "${PIDS[@]}"; do wait "$pid"; done

clang++ "${IOS_LINK_COMMON[@]}" \
  -Wl,-install_name,@rpath/PikafishEngine.framework/PikafishEngine \
  "${PF_OBJS[@]}" -lc++ -lpthread -o "$WORK_DIR/libPikafishEngine.dylib"
make_framework "PikafishEngine" "$WORK_DIR/libPikafishEngine.dylib"

curl -fL --retry 3 "https://github.com/official-pikafish/Networks/releases/download/master-net/pikafish.nnue" \
  -o "$NET_OUT/pikafish/pikafish.nnue"

# ==============================================================================
# 2. MASKFISH PRO (Co Up Jieqi HNN + Threat Features)
# ==============================================================================
echo "=== [2/5] Building MaskfishEngine.framework ==="
MF_DIR="$WORK_DIR/maskfish"
git clone --depth 1 -b pro https://github.com/nguyenhungitc/maskfish.git "$MF_DIR"
(cd "$MF_DIR" && sh scripts/net.sh --require)
cp "$MF_DIR/nets/maskfish.nnue" "$NET_OUT/maskfish/maskfish.nnue"

python3 - "$MF_DIR/src/mem.h" <<'PYEOF'
import sys
p = sys.argv[1]
s = open(p, "r", encoding="utf-8").read()
if "#undef HUGE" not in s:
    s = s.replace("constexpr std::size_t HUGE", "#ifdef HUGE\n#undef HUGE\n#endif\n    constexpr std::size_t HUGE")
    open(p, "w", encoding="utf-8").write(s)
PYEOF

MF_OBJ="$WORK_DIR/obj_maskfish"
mkdir -p "$MF_OBJ"
MF_FLAGS=(
  "${IOS_CXX_COMMON[@]}"
  -std=c++20
  -ffp-contract=off
  -I"$MF_DIR/src"
  -I"$BRIDGES"
)
MF_SRCS=(
  "$MF_DIR/src/tables.cpp"
  "$MF_DIR/src/bitboard.cpp"
  "$MF_DIR/src/position.cpp"
  "$MF_DIR/src/eval.cpp"
  "$MF_DIR/src/nnue.cpp"
  "$MF_DIR/src/hnn/hnnue.cpp"
  "$MF_DIR/src/hnn/threats.cpp"
  "$MF_DIR/src/search.cpp"
  "$MF_DIR/src/uci.cpp"
  "$MF_DIR/src/selfplay.cpp"
  "$BRIDGES/maskfish_bridge.cpp"
)

MF_OBJS=()
PIDS=()
i=0
for src in "${MF_SRCS[@]}"; do
  obj="$MF_OBJ/mf_${i}.o"
  MF_OBJS+=("$obj")
  clang++ "${MF_FLAGS[@]}" -c "$src" -o "$obj" &
  PIDS+=($!)
  i=$((i + 1))
  if [ $((i % JOBS)) -eq 0 ]; then
    for pid in "${PIDS[@]}"; do wait "$pid"; done
    PIDS=()
  fi
done
for pid in "${PIDS[@]}"; do wait "$pid"; done

clang++ "${IOS_LINK_COMMON[@]}" \
  -Wl,-install_name,@rpath/MaskfishEngine.framework/MaskfishEngine \
  "${MF_OBJS[@]}" -lc++ -lpthread -o "$WORK_DIR/libMaskfishEngine.dylib"
make_framework "MaskfishEngine" "$WORK_DIR/libMaskfishEngine.dylib"

# ==============================================================================
# 3. AB-JCHESS (Co Up Alternative NNUE)
# ==============================================================================
echo "=== [3/5] Building ABJChessEngine.framework ==="
ABJ_DIR="$WORK_DIR/AB-JChess"
git clone --depth 1 https://github.com/lxsgx23/AB-JChess.git "$ABJ_DIR"
ABJ_SRC="$ABJ_DIR/abjchess/src"
python3 - "$ABJ_SRC/mem.h" <<'PYEOF'
import sys
p = sys.argv[1]
s = open(p, "r", encoding="utf-8").read()
if "#undef HUGE" not in s and "HUGE" in s:
    s = s.replace("constexpr std::size_t HUGE", "#ifdef HUGE\n#undef HUGE\n#endif\n    constexpr std::size_t HUGE")
    open(p, "w", encoding="utf-8").write(s)
PYEOF

set +u
# shellcheck source=/dev/null
source "$ABJ_SRC/isa/tiers.sh"
set -u

ABJ_OBJ="$WORK_DIR/obj_abjchess"
mkdir -p "$ABJ_OBJ"
ABJ_FLAGS=(
  "${IOS_CXX_COMMON[@]}"
  -std=c++20
  -ffp-contract=off
  -include "$ABJ_SRC/nobmi.h"
  -DABJ_TIER_NAME=\"armv8-dotprod\"
  -I"$ABJ_SRC"
  -I"$BRIDGES"
)

ABJ_OBJS=()
PIDS=()
i=0
for f in $ENGINE_FILES; do
  obj="$ABJ_OBJ/abj_${i}.o"
  ABJ_OBJS+=("$obj")
  clang++ "${ABJ_FLAGS[@]}" -c "$ABJ_SRC/${f}.cpp" -o "$obj" &
  PIDS+=($!)
  i=$((i + 1))
  if [ $((i % JOBS)) -eq 0 ]; then
    for pid in "${PIDS[@]}"; do wait "$pid"; done
    PIDS=()
  fi
done
for pid in "${PIDS[@]}"; do wait "$pid"; done
obj="$ABJ_OBJ/abj_bridge.o"
ABJ_OBJS+=("$obj")
clang++ "${ABJ_FLAGS[@]}" -c "$BRIDGES/abjchess_bridge.cpp" -o "$obj"

clang++ "${IOS_LINK_COMMON[@]}" \
  -Wl,-install_name,@rpath/ABJChessEngine.framework/ABJChessEngine \
  "${ABJ_OBJS[@]}" -lc++ -lpthread -o "$WORK_DIR/libABJChessEngine.dylib"
make_framework "ABJChessEngine" "$WORK_DIR/libABJChessEngine.dylib"

curl -fL --retry 3 "https://github.com/lxsgx23/AB-JChess/releases/download/AB-JChess-20261031/AB-JChess-20261031.zip" \
  -o "$WORK_DIR/abj_rel.zip"
unzip -o -j "$WORK_DIR/abj_rel.zip" "*.nnue" -d "$NET_OUT/abjchess/"
ABJ_NET_FOUND="$(ls "$NET_OUT/abjchess/"*.nnue | head -n 1)"
if [ "$(basename "$ABJ_NET_FOUND")" != "abjchess.nnue" ]; then
  mv "$ABJ_NET_FOUND" "$NET_OUT/abjchess/abjchess.nnue"
fi

# ==============================================================================
# 4. RAPFI 250615 (Co Caro 15x15 Full NNUE + ARM64 DotProd + Multi-Thread)
# ==============================================================================
echo "=== [4/5] Building RapfiEngine.framework ==="
RP_DIR="$WORK_DIR/rapfi"
git clone --depth 1 --recurse-submodules https://github.com/dhbloo/rapfi.git "$RP_DIR"
python3 - "$RP_DIR/Rapfi/command/gomocup.cpp" <<'PYEOF'
import sys
p = sys.argv[1]
s = open(p, "r", encoding="utf-8").read()
needle = "Tuning::TuneMap::init();"
patch = "GomocupProtocol::exiting = false;\n    Tuning::TuneMap::init();"
if "GomocupProtocol::exiting = false;" not in s and needle in s:
    open(p, "w", encoding="utf-8").write(s.replace(needle, patch, 1))
PYEOF

RP_OBJ="$WORK_DIR/obj_rapfi"
mkdir -p "$RP_OBJ"

# Extract exact CORE_SOURCES list from Rapfi/CMakeLists.txt (excluding main.cpp) + lz4.c
python3 - "$RP_DIR/Rapfi/CMakeLists.txt" "$WORK_DIR/rapfi_srcs.txt" <<'PYEOF'
import re, sys
txt = open(sys.argv[1], "r", encoding="utf-8").read()
m = re.search(r"set\s*\(\s*CORE_SOURCES\s+([^)]+)\)", txt, re.S)
assert m, "CORE_SOURCES not found in Rapfi/CMakeLists.txt"
files = [tok.strip() for tok in m.group(1).split() if tok.strip().endswith((".cpp", ".c")) and not tok.strip().endswith("main.cpp")]
open(sys.argv[2], "w", encoding="utf-8").write("\n".join(files) + "\n")
print(f"Extracted {len(files)} Rapfi CORE_SOURCES")
PYEOF

RP_INC=(
  -I"$RP_DIR/Rapfi"
  -I"$RP_DIR/Rapfi/external/cpptoml/include"
  -I"$RP_DIR/Rapfi/external/cxxopts/include"
  -I"$RP_DIR/Rapfi/external/lz4/lib"
  -I"$RP_DIR/Rapfi/external/simde"
  -I"$BRIDGES"
)
RP_FLAGS=(
  "${IOS_CXX_COMMON[@]}"
  -std=c++17
  -DMULTI_THREADING
  -DUSE_NEON
  -DUSE_NEON_DOTPROD
  -DNO_COMMAND_MODULES
  "${RP_INC[@]}"
)
RP_C_FLAGS=(
  -target arm64-apple-ios15.6
  -arch arm64
  -isysroot "$SDK_PATH"
  -miphoneos-version-min=15.6
  -mcpu=apple-a16
  -O3 -DNDEBUG -fPIC -fvisibility=hidden
  -I"$RP_DIR/Rapfi/external/lz4/lib"
)

RP_OBJS=()
PIDS=()
i=0
# Compile bundled lz4.c + lz4hc.c if present
for cf in "$RP_DIR/Rapfi/external/lz4/lib/lz4.c" "$RP_DIR/Rapfi/external/lz4/lib/lz4frame.c" "$RP_DIR/Rapfi/external/lz4/lib/lz4hc.c" "$RP_DIR/Rapfi/external/lz4/lib/xxhash.c"; do
  if [ -f "$cf" ]; then
    obj="$RP_OBJ/lz4_${i}.o"
    RP_OBJS+=("$obj")
    clang "${RP_C_FLAGS[@]}" -c "$cf" -o "$obj" &
    PIDS+=($!)
    i=$((i + 1))
  fi
done
for pid in "${PIDS[@]}"; do wait "$pid"; done
PIDS=()

while IFS= read -r rel; do
  [ -z "$rel" ] && continue
  obj="$RP_OBJ/rp_${i}.o"
  RP_OBJS+=("$obj")
  clang++ "${RP_FLAGS[@]}" -c "$RP_DIR/Rapfi/$rel" -o "$obj" &
  PIDS+=($!)
  i=$((i + 1))
  if [ $((i % JOBS)) -eq 0 ]; then
    for pid in "${PIDS[@]}"; do wait "$pid"; done
    PIDS=()
  fi
done < "$WORK_DIR/rapfi_srcs.txt"
for pid in "${PIDS[@]}"; do wait "$pid"; done

obj="$RP_OBJ/rp_bridge.o"
RP_OBJS+=("$obj")
clang++ "${RP_FLAGS[@]}" -c "$BRIDGES/rapfi_bridge.cpp" -o "$obj"

clang++ "${IOS_LINK_COMMON[@]}" \
  -Wl,-install_name,@rpath/RapfiEngine.framework/RapfiEngine \
  "${RP_OBJS[@]}" -lc++ -lpthread -o "$WORK_DIR/libRapfiEngine.dylib"
make_framework "RapfiEngine" "$WORK_DIR/libRapfiEngine.dylib"

echo ">>> Downloading Rapfi 250615 NNUE weights..."
if curl -fL --retry 2 "https://github.com/dhbloo/rapfi/releases/download/250615/Rapfi-engine.7z" -o "$WORK_DIR/rapfi_rel.7z"; then
  mkdir -p "$WORK_DIR/rapfi_ext"
  7z x -y "$WORK_DIR/rapfi_rel.7z" -o"$WORK_DIR/rapfi_ext" >/dev/null
  CFG_FOUND="$(find "$WORK_DIR/rapfi_ext" -name 'config.toml' | head -n 1)"
  if [ -n "$CFG_FOUND" ]; then
    CFG_DIR="$(dirname "$CFG_FOUND")"
    cp "$CFG_FOUND" "$NET_OUT/rapfi/config.toml"
    find "$CFG_DIR" -maxdepth 2 \( -name '*.bin' -o -name '*.bin.lz4' \) -exec cp {} "$NET_OUT/rapfi/" \;
  fi
fi
if [ ! -f "$NET_OUT/rapfi/config.toml" ]; then
  BASE="https://cdn.jsdelivr.net/npm/xiaokuihua-engine-gomoku-pro@1.0.0"
  curl -fL "$BASE/config.data" -o "$NET_OUT/rapfi/config.toml"
  curl -fL "$BASE/model210901.data" -o "$NET_OUT/rapfi/model210901.bin"
  curl -fL "$BASE/mix9svqfreestyle_bsmix.bin.lz4.part001" -o "$WORK_DIR/rp.p1"
  curl -fL "$BASE/mix9svqfreestyle_bsmix.bin.lz4.part002" -o "$WORK_DIR/rp.p2"
  cat "$WORK_DIR/rp.p1" "$WORK_DIR/rp.p2" > "$NET_OUT/rapfi/mix9svqfreestyle_bsmix.bin.lz4"
fi

# ==============================================================================
# 5. COMPILE OBJECTIVE-C MAIN iOS APP & PACKAGE UNSIGNED .IPA
# ==============================================================================
echo "=== [5/5] Building CaxenloPRO iOS ARM64 Executable & Packaging .ipa ==="
clang \
  -target arm64-apple-ios15.6 \
  -arch arm64 \
  -isysroot "$SDK_PATH" \
  -miphoneos-version-min=15.6 \
  -fuse-ld=lld \
  -fobjc-arc \
  -O2 \
  -Wl,-rpath,@executable_path/Frameworks \
  -framework Foundation \
  -framework UIKit \
  -framework WebKit \
  -o "$APP_BUNDLE/CaxenloPRO" \
  "$ROOT_DIR/ios_app/Sources/main.m"

file "$APP_BUNDLE/CaxenloPRO"
llvm-otool -L "$APP_BUNDLE/CaxenloPRO"

# Copy Resources & Concrete Info.plist (replace Xcode build variables!)
cp "$ROOT_DIR/ios_app/Resources/caxenlo_ios_bridge.js" "$APP_BUNDLE/caxenlo_ios_bridge.js"
python3 - "$ROOT_DIR/ios_app/Info.plist" "$APP_BUNDLE/Info.plist" <<'PYEOF'
import sys
s = open(sys.argv[1], "r", encoding="utf-8").read()
s = s.replace("$(EXECUTABLE_NAME)", "CaxenloPRO")
s = s.replace("$(PRODUCT_BUNDLE_IDENTIFIER)", "com.caxenlo.pro")
s = s.replace("$(PRODUCT_NAME)", "CaxenloPRO")
open(sys.argv[2], "w", encoding="utf-8").write(s)
PYEOF

# Verify all 4 frameworks + NNUEs inside .app bundle
for fw in PikafishEngine MaskfishEngine ABJChessEngine RapfiEngine; do
  [ -f "$APP_BUNDLE/Frameworks/${fw}.framework/${fw}" ] || { echo "MISSING $fw"; exit 1; }
done
[ -f "$NET_OUT/pikafish/pikafish.nnue" ]
[ -f "$NET_OUT/maskfish/maskfish.nnue" ]
[ -f "$NET_OUT/abjchess/abjchess.nnue" ]
[ -f "$NET_OUT/rapfi/config.toml" ]

(cd "$WORK_DIR" && zip -r -y -1 "$OUT_IPA" Payload >/dev/null)
echo "=== IPA BUILT SUCCESSFULLY ON UBUNTU-LATEST ==="
ls -lh "$OUT_IPA"
sha256sum "$OUT_IPA"
du -sh "$NET_OUT"/*
