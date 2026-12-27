#!/usr/bin/env bash
# Builds all 4 ULTRA MAX C++20 ARM64 iOS Engine Frameworks + fetches all 4 NNUE networks.
# Runs on GitHub Actions macos-15 (Apple Silicon Xcode ARM64 iOS SDK).
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
WORK_DIR="$ROOT_DIR/_build_engines"
FW_OUT="$ROOT_DIR/ios_app/Frameworks"
NET_OUT="$ROOT_DIR/ios_app/BundledEngines"
BRIDGES="$ROOT_DIR/engine_bridges"

mkdir -p "$WORK_DIR" "$FW_OUT" "$NET_OUT/pikafish" "$NET_OUT/maskfish" "$NET_OUT/abjchess" "$NET_OUT/rapfi"

IOS_SDK="$(xcrun --sdk iphoneos --show-sdk-path)"
CXX="$(xcrun --sdk iphoneos --find clang++)"
CC="$(xcrun --sdk iphoneos --find clang)"
JOBS="$(sysctl -n hw.ncpu)"

echo "=== iOS SDK: $IOS_SDK | CXX: $CXX | JOBS: $JOBS ==="

make_framework() {
  local NAME="$1"
  local DYLIB="$2"
  local FW="$FW_OUT/${NAME}.framework"
  rm -rf "$FW"
  mkdir -p "$FW"
  cp "$DYLIB" "$FW/$NAME"
  install_name_tool -id "@rpath/${NAME}.framework/${NAME}" "$FW/$NAME"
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
  <key>MinimumOSVersion</key><string>15.0</string>
  <key>CFBundleSupportedPlatforms</key><array><string>iPhoneOS</string></array>
</dict>
</plist>
EOF
  echo ">>> Built framework: $FW ($(du -sh "$FW/$NAME" | awk '{print $1}'))"
}

IOS_BASE_FLAGS=(
  -arch arm64
  -isysroot "$IOS_SDK"
  -miphoneos-version-min=15.0
  -mcpu=apple-a16
  -O3
  -DNDEBUG
  -fPIC
  -fvisibility=hidden
  -fvisibility-inlines-hidden
)

# ==============================================================================
# 1. OFFICIAL PIKAFISH (Co Tuong / Co The) — ARM64 NEON + DotProd + LTO + 50.3MB Master NNUE
# ==============================================================================
echo "=== [1/4] Building PikafishEngine.framework ==="
PF_DIR="$WORK_DIR/Pikafish"
if [ ! -d "$PF_DIR" ]; then
  git clone --depth 1 https://github.com/official-pikafish/Pikafish.git "$PF_DIR"
fi
PF_OBJ="$WORK_DIR/obj_pikafish"
rm -rf "$PF_OBJ" && mkdir -p "$PF_OBJ"

PF_FLAGS=(
  "${IOS_BASE_FLAGS[@]}"
  -std=c++17
  -flto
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
i=0
for src in "${PF_SRCS[@]}"; do
  obj="$PF_OBJ/pf_${i}.o"
  PF_OBJS+=("$obj")
  "$CXX" "${PF_FLAGS[@]}" -c "$src" -o "$obj" &
  i=$((i + 1))
  if [ $((i % JOBS)) -eq 0 ]; then wait; fi
done
wait

"$CXX" -arch arm64 -isysroot "$IOS_SDK" -miphoneos-version-min=15.0 -flto -dynamiclib \
  -Wl,-exported_symbol,_cx_engine_start \
  -Wl,-exported_symbol,_cx_engine_send \
  -Wl,-exported_symbol,_cx_engine_stop_and_join \
  "${PF_OBJS[@]}" -lc++ -lpthread -o "$WORK_DIR/libPikafishEngine.dylib"
make_framework "PikafishEngine" "$WORK_DIR/libPikafishEngine.dylib"

echo ">>> Downloading Pikafish Master NNUE (50.3MB)..."
curl -fL --retry 3 "https://github.com/official-pikafish/Networks/releases/download/master-net/pikafish.nnue" \
  -o "$NET_OUT/pikafish/pikafish.nnue"

# ==============================================================================
# 2. MASKFISH PRO (Co Up Jieqi HNN + Threat Features) — C++20 ARM64 DotProd
# ==============================================================================
echo "=== [2/4] Building MaskfishEngine.framework ==="
MF_DIR="$WORK_DIR/maskfish"
if [ ! -d "$MF_DIR" ]; then
  git clone --depth 1 -b pro https://github.com/nguyenhungitc/maskfish.git "$MF_DIR"
fi
(cd "$MF_DIR" && sh scripts/net.sh --require)
cp "$MF_DIR/nets/maskfish.nnue" "$NET_OUT/maskfish/maskfish.nnue"
# Avoid Darwin <math.h> `#define HUGE MAXFLOAT` colliding with `constexpr std::size_t HUGE` in mem.h
python3 - "$MF_DIR/src/mem.h" <<'PYEOF'
import sys
p = sys.argv[1]
s = open(p, "r", encoding="utf-8").read()
if "#undef HUGE" not in s:
    s = s.replace("constexpr std::size_t HUGE", "#ifdef HUGE\n#undef HUGE\n#endif\n    constexpr std::size_t HUGE")
    open(p, "w", encoding="utf-8").write(s)
PYEOF

MF_OBJ="$WORK_DIR/obj_maskfish"
rm -rf "$MF_OBJ" && mkdir -p "$MF_OBJ"

MF_FLAGS=(
  "${IOS_BASE_FLAGS[@]}"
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
i=0
for src in "${MF_SRCS[@]}"; do
  obj="$MF_OBJ/mf_${i}.o"
  MF_OBJS+=("$obj")
  "$CXX" "${MF_FLAGS[@]}" -c "$src" -o "$obj" &
  i=$((i + 1))
  if [ $((i % JOBS)) -eq 0 ]; then wait; fi
done
wait

"$CXX" -arch arm64 -isysroot "$IOS_SDK" -miphoneos-version-min=15.0 -dynamiclib \
  -Wl,-exported_symbol,_cx_engine_start \
  -Wl,-exported_symbol,_cx_engine_send \
  -Wl,-exported_symbol,_cx_engine_stop_and_join \
  "${MF_OBJS[@]}" -lc++ -lpthread -o "$WORK_DIR/libMaskfishEngine.dylib"
make_framework "MaskfishEngine" "$WORK_DIR/libMaskfishEngine.dylib"

# ==============================================================================
# 3. AB-JCHESS (Co Up Alternative NNUE) — C++20 ARM64 DotProd
# ==============================================================================
echo "=== [3/4] Building ABJChessEngine.framework ==="
ABJ_DIR="$WORK_DIR/AB-JChess"
if [ ! -d "$ABJ_DIR" ]; then
  git clone --depth 1 https://github.com/lxsgx23/AB-JChess.git "$ABJ_DIR"
fi
ABJ_SRC="$ABJ_DIR/abjchess/src"
python3 - "$ABJ_SRC/mem.h" <<'PYEOF'
import sys
p = sys.argv[1]
s = open(p, "r", encoding="utf-8").read()
if "#undef HUGE" not in s and "HUGE" in s:
    s = s.replace("constexpr std::size_t HUGE", "#ifdef HUGE\n#undef HUGE\n#endif\n    constexpr std::size_t HUGE")
    open(p, "w", encoding="utf-8").write(s)
PYEOF
ABJ_OBJ="$WORK_DIR/obj_abjchess"
rm -rf "$ABJ_OBJ" && mkdir -p "$ABJ_OBJ"

# Source upstream ENGINE_FILES list directly from tiers.sh
set +u
# shellcheck source=/dev/null
source "$ABJ_SRC/isa/tiers.sh"
set -u

ABJ_FLAGS=(
  "${IOS_BASE_FLAGS[@]}"
  -std=c++20
  -ffp-contract=off
  -include "$ABJ_SRC/nobmi.h"
  -DABJ_TIER_NAME=\"armv8-dotprod\"
  -I"$ABJ_SRC"
  -I"$BRIDGES"
)

ABJ_OBJS=()
i=0
for f in $ENGINE_FILES; do
  obj="$ABJ_OBJ/abj_${i}.o"
  ABJ_OBJS+=("$obj")
  "$CXX" "${ABJ_FLAGS[@]}" -c "$ABJ_SRC/${f}.cpp" -o "$obj" &
  i=$((i + 1))
  if [ $((i % JOBS)) -eq 0 ]; then wait; fi
done
obj="$ABJ_OBJ/abj_bridge.o"
ABJ_OBJS+=("$obj")
"$CXX" "${ABJ_FLAGS[@]}" -c "$BRIDGES/abjchess_bridge.cpp" -o "$obj"
wait

"$CXX" -arch arm64 -isysroot "$IOS_SDK" -miphoneos-version-min=15.0 -dynamiclib \
  -Wl,-exported_symbol,_cx_engine_start \
  -Wl,-exported_symbol,_cx_engine_send \
  -Wl,-exported_symbol,_cx_engine_stop_and_join \
  "${ABJ_OBJS[@]}" -lc++ -lpthread -o "$WORK_DIR/libABJChessEngine.dylib"
make_framework "ABJChessEngine" "$WORK_DIR/libABJChessEngine.dylib"

echo ">>> Downloading AB-JChess NNUE (abjchess-20261030.nnue)..."
curl -fL --retry 3 "https://github.com/lxsgx23/AB-JChess/releases/download/AB-JChess-20261031/AB-JChess-20261031.zip" \
  -o "$WORK_DIR/abj_rel.zip"
unzip -o -j "$WORK_DIR/abj_rel.zip" "*.nnue" -d "$NET_OUT/abjchess/"
# Ensure canonical filename abjchess.nnue exists
ABJ_NET_FOUND="$(ls "$NET_OUT/abjchess/"*.nnue | head -n 1)"
if [ "$(basename "$ABJ_NET_FOUND")" != "abjchess.nnue" ]; then
  mv "$ABJ_NET_FOUND" "$NET_OUT/abjchess/abjchess.nnue"
fi

# ==============================================================================
# 4. RAPFI 250615 (Co Caro 15x15) — C++17 ARM64 NEON + DotProd + Multi-Thread + Full NNUE
# ==============================================================================
echo "=== [4/4] Building RapfiEngine.framework ==="
RP_DIR="$WORK_DIR/rapfi"
if [ ! -d "$RP_DIR" ]; then
  git clone --depth 1 --recurse-submodules https://github.com/dhbloo/rapfi.git "$RP_DIR"
fi
RP_BUILD="$WORK_DIR/build_rapfi"
rm -rf "$RP_BUILD"

# Create minimal iOS CMake wrapper that links Rapfi core + external libs into a SHARED framework dylib
cat > "$RP_DIR/Rapfi/ios_lib.cmake" <<'EOF'
list(FILTER CORE_SOURCES EXCLUDE REGEX "main\\.cpp$")
add_library(RapfiEngine SHARED ${CORE_SOURCES} ${HEADERS} "${CAXENLO_BRIDGES}/rapfi_bridge.cpp")
target_include_directories(RapfiEngine PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}" "${CAXENLO_BRIDGES}")
target_link_libraries(RapfiEngine PRIVATE rapfi_options)
target_compile_options(RapfiEngine PRIVATE -O3 -DNDEBUG -mcpu=apple-a16 -fvisibility=hidden -fvisibility-inlines-hidden)
target_link_options(RapfiEngine PRIVATE
  -Wl,-exported_symbol,_cx_engine_start
  -Wl,-exported_symbol,_cx_engine_send
  -Wl,-exported_symbol,_cx_engine_stop_and_join
)
EOF

if ! grep -q "ios_lib.cmake" "$RP_DIR/Rapfi/CMakeLists.txt"; then
  echo 'include("${CMAKE_CURRENT_SOURCE_DIR}/ios_lib.cmake")' >> "$RP_DIR/Rapfi/CMakeLists.txt"
fi
# Reset GomocupProtocol::exiting at gomocupLoop() start so Rapfi can cleanly restart across game mode switches
python3 - "$RP_DIR/Rapfi/command/gomocup.cpp" <<'PYEOF'
import sys
p = sys.argv[1]
s = open(p, "r", encoding="utf-8").read()
needle = "Tuning::TuneMap::init();"
patch = "GomocupProtocol::exiting = false;\n    Tuning::TuneMap::init();"
if "GomocupProtocol::exiting = false;" not in s and needle in s:
    open(p, "w", encoding="utf-8").write(s.replace(needle, patch, 1))
PYEOF

cmake -S "$RP_DIR/Rapfi" -B "$RP_BUILD" -G Ninja \
  -DCMAKE_SYSTEM_NAME=iOS \
  -DCMAKE_OSX_SYSROOT="$IOS_SDK" \
  -DCMAKE_OSX_ARCHITECTURES=arm64 \
  -DCMAKE_OSX_DEPLOYMENT_TARGET=15.0 \
  -DCMAKE_BUILD_TYPE=Release \
  -DNO_COMMAND_MODULES=ON \
  -DNO_MULTI_THREADING=OFF \
  -DUSE_NEON=ON \
  -DUSE_NEON_DOTPROD=ON \
  -DCAXENLO_BRIDGES="$BRIDGES"
cmake --build "$RP_BUILD" --target RapfiEngine -j "$JOBS"

RP_DYLIB="$(find "$RP_BUILD" -name 'libRapfiEngine.dylib' | head -n 1)"
make_framework "RapfiEngine" "$RP_DYLIB"

echo ">>> Downloading Rapfi 250615 full NNUE weights..."
if command -v 7z >/dev/null 2>&1 && curl -fL --retry 2 "https://github.com/dhbloo/rapfi/releases/download/250615/Rapfi-engine.7z" -o "$WORK_DIR/rapfi_rel.7z"; then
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
  echo ">>> Fallback: downloading Rapfi PRO mix9svq NNUE from jsDelivr..."
  BASE="https://cdn.jsdelivr.net/npm/xiaokuihua-engine-gomoku-pro@1.0.0"
  curl -fL "$BASE/config.data" -o "$NET_OUT/rapfi/config.toml"
  curl -fL "$BASE/model210901.data" -o "$NET_OUT/rapfi/model210901.bin"
  curl -fL "$BASE/mix9svqfreestyle_bsmix.bin.lz4.part001" -o "$WORK_DIR/rp.p1"
  curl -fL "$BASE/mix9svqfreestyle_bsmix.bin.lz4.part002" -o "$WORK_DIR/rp.p2"
  cat "$WORK_DIR/rp.p1" "$WORK_DIR/rp.p2" > "$NET_OUT/rapfi/mix9svqfreestyle_bsmix.bin.lz4"
fi

echo "=== ALL 4 ARM64 iOS ENGINE FRAMEWORKS & NNUE WEIGHTS READY ==="
ls -lh "$FW_OUT"
du -sh "$NET_OUT"/*
