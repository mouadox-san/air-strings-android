# Air Strings for Android

Draw strings of light in the air and play them with your fingers, using only the phone's front camera.

This is an Android version of [Air Strings](https://github.com/AlapanMondal/air-strings) by Alapan Mondal.
Everything is bundled, so it works offline, and the camera picture never leaves the phone.

## Install

Build `air-strings.apk` as described below, open it on the phone and allow the install.
It needs Android 10 or later and an up-to-date Android System WebView.

## Play

1. Tap **Start camera**, with your free hand in view.
2. Pinch thumb and index finger, hold for a moment, then drag. Longer strings sound lower.
3. Open your fingers to let go, then move your hand across the string to play it.

You can also draw and strum by touch. **More > Tracking info** shows the tracking speed.

## What differs from the original

- Hand tracking runs as a small native program (C++ with ncnn), because it was too slow inside a WebView
- It tunes itself to the phone's processor, and strums still count at about 4 frames a second
- One hand is enough to draw a string
- Touch controls, a landscape phone layout, and no network access

## Build

On Ubuntu or Debian, without Gradle or Android Studio:

```
apt install aapt apksigner zipalign dalvik-exchange libandroid-23-java default-jdk
./build.sh
```

The first build creates `signing.jks`. Keep it private: an update only installs over an app signed with the same key.

| Path | What it is |
|---|---|
| `web/` | The instrument. Gesture settings are in `TUNING` in `web/src/instrument.js`, songs in `web/src/songs.js` |
| `java/` | The Android shell: full screen, camera permission, saving pictures, blocking the network |
| `native/` | The hand tracker, its models, and `build.sh` to rebuild it |
| `test/` | Gesture tests: `node --test test/*.js` |

## Credits

- Air Strings by Alapan Mondal, inspired by @yurii17k: MIT, see `LICENSE`
- Hand tracking models and web runtime: MediaPipe by Google, Apache 2.0
- Native inference: ncnn by Tencent, BSD 3-Clause
- Piano: Salamander Grand Piano by Alexander Holm, CC BY 3.0
- Font: Fraunces, SIL Open Font License

The licence texts are in `licenses/`.
