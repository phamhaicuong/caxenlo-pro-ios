#!/usr/bin/env bash
# Builds the unsigned CaxenloPRO.ipa (ready for ESign / Sideloadly / AltStore / developer cert signing).
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
APP_DIR="$ROOT_DIR/ios_app"
DERIVED="$ROOT_DIR/_build_ios"
OUT_IPA="$ROOT_DIR/CaxenloPRO-ULTRA-MAX-unsigned.ipa"

cd "$APP_DIR"
xcodegen generate

rm -rf "$DERIVED" "$OUT_IPA"
xcodebuild \
  -project CaxenloPRO.xcodeproj \
  -scheme CaxenloPRO \
  -configuration Release \
  -sdk iphoneos \
  -arch arm64 \
  -derivedDataPath "$DERIVED" \
  CODE_SIGN_IDENTITY="" \
  CODE_SIGNING_REQUIRED=NO \
  CODE_SIGNING_ALLOWED=NO \
  AD_HOC_CODE_SIGNING_ALLOWED=NO \
  build

APP_PATH="$DERIVED/Build/Products/Release-iphoneos/CaxenloPRO.app"
[ -d "$APP_PATH" ] || { echo "ERROR: CaxenloPRO.app not found!"; exit 1; }

# Verify all 4 frameworks and NNUE weights are present inside the .app bundle
for fw in PikafishEngine MaskfishEngine ABJChessEngine RapfiEngine; do
  [ -f "$APP_PATH/Frameworks/${fw}.framework/${fw}" ] || { echo "MISSING framework: $fw"; exit 1; }
done
[ -f "$APP_PATH/BundledEngines/pikafish/pikafish.nnue" ] || { echo "MISSING pikafish.nnue"; exit 1; }
[ -f "$APP_PATH/BundledEngines/maskfish/maskfish.nnue" ] || { echo "MISSING maskfish.nnue"; exit 1; }
[ -f "$APP_PATH/BundledEngines/abjchess/abjchess.nnue" ] || { echo "MISSING abjchess.nnue"; exit 1; }
[ -f "$APP_PATH/BundledEngines/rapfi/config.toml" ] || { echo "MISSING rapfi config.toml"; exit 1; }

STAGE="$ROOT_DIR/_ipa_stage"
rm -rf "$STAGE"
mkdir -p "$STAGE/Payload"
cp -R "$APP_PATH" "$STAGE/Payload/CaxenloPRO.app"
(cd "$STAGE" && zip -r -y -1 "$OUT_IPA" Payload >/dev/null)

echo "=== IPA BUILT SUCCESSFULLY ==="
ls -lh "$OUT_IPA"
shasum -a 256 "$OUT_IPA"
