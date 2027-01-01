# Air Strings for Android and iPhone

Draw strings of light in the air and play them with your fingers, using only the phone's front camera.

[![Playing strings by touch](docs/demo.gif)](docs/demo.mp4)

*Playing by touch. [Watch it with sound](docs/demo.mp4).*

![The start screen](docs/start-screen.jpg)

This is a phone version of [Air Strings](https://github.com/AlapanMondal/air-strings) by Alapan Mondal.
On Android everything is bundled, so it works offline. On both, the camera picture never leaves the phone.

## Install

**Android:** download `air-strings.apk` from the [latest release](https://github.com/mouadox-san/air-strings-android/releases/latest), open it on the phone and allow the install.
It needs Android 10 or later and an up-to-date Android System WebView.

**iPhone:** open **https://mouadox-san.github.io/air-strings-android/** in Safari and allow the camera.
To keep it like an app, tap **Share > Add to Home Screen**. It is a web app, not an App Store app, and needs iOS 17 or later for hand tracking.
After you have played once with the camera, it also opens offline. It uses the web hand tracker, so its speed depends on the phone.

## Play

1. Tap **Start camera**, with your free hand in view.
2. Pinch thumb and index finger, hold for a moment, then drag. Longer strings sound lower.
3. Open your fingers to let go, then move your hand across the string to play it.

You can also draw and strum by touch. **More > Tracking info** shows the tracking speed.

## What differs from the original

- Hand tracking runs as a small native program (C++ with ncnn), because it was too slow inside a WebView
- It tunes itself to the phone's processor, and strums still count at about 4 frames a second
- One hand is enough to draw a string
- Touch controls and a landscape phone layout
- The Android app has no network access

## Build

On Ubuntu or Debian, without Gradle or Android Studio:

```
apt install aapt apksigner zipalign dalvik-exchange libandroid-23-java default-jdk
./build.sh
```

The first build creates `signing.jks`. Keep it private: an update only installs over an app signed with the same key.

| Path | What it is |
|---|---|
| `web/` | The instrument, which is also the iPhone version, published by `.github/workflows/pages.yml`. Gesture settings are in `TUNING` in `web/src/instrument.js`, songs in `web/src/songs.js` |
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
