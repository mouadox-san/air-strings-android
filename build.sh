#!/bin/bash
# Builds air-strings.apk without Gradle. On Ubuntu/Debian:
#   apt install aapt apksigner zipalign dalvik-exchange libandroid-23-java default-jdk
set -euo pipefail
cd "$(dirname "$0")"
JAR=${ANDROID_JAR:-/usr/lib/android-sdk/platforms/android-23/android.jar}
rm -rf build && mkdir -p build/classes build/gen build/assets
cp -r web build/assets/web && mkdir build/assets/models && cp native/models/* build/assets/models && cp -r LICENSE licenses build/assets/web/
aapt package -f -m -J build/gen -M AndroidManifest.xml -S res -I "$JAR"
javac -nowarn -source 8 -target 8 -bootclasspath "$JAR" -d build/classes $(find java build/gen -name '*.java')
dalvik-exchange --dex --min-sdk-version=26 --output=build/classes.dex build/classes
aapt package -f -M AndroidManifest.xml -S res -A build/assets -I "$JAR" -0 arsc -F build/raw.apk
cp -r native/lib build/lib
(cd build && aapt add raw.apk classes.dex lib/*/libtracker.so >/dev/null)
zipalign -f -p 4 build/raw.apk build/aligned.apk
# Updates only install over an app signed with the same key: keep signing.jks.
[ -f signing.jks ] || keytool -genkeypair -keystore signing.jks -storepass airstrings -alias key \
  -keyalg RSA -keysize 2048 -validity 20000 -dname "CN=Air Strings"
apksigner sign --ks signing.jks --ks-pass pass:airstrings --min-sdk-version 29 --v2-signing-enabled true --out air-strings.apk build/aligned.apk
apksigner verify --verbose --min-sdk-version 29 air-strings.apk | grep -E 'Verifies|v[23] scheme'
ls -lh air-strings.apk
