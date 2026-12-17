# Reproducible Android builds

How to rebuild an Android release of this app from source and compare it with the
published app (issue [#169](https://github.com/DFXswiss/btc-wallet/issues/169)).

## Build environment

`scripts/reproducible/Dockerfile` pins the toolchain of the release:

| Tool                | Version                         | Source of the version                         |
| ------------------- | ------------------------------- | --------------------------------------------- |
| Base image          | `ubuntu:24.04` by digest        | -                                             |
| JDK                 | Temurin 17.0.21.1+2             | `release.yml` requests Temurin 17             |
| Node.js             | 20.20.2                         | `release.yml` requests Node 20                |
| Android platform    | `android-36`                    | `android/build.gradle` `compileSdkVersion`    |
| Build tools         | 36.0.0                          | `android/build.gradle` `buildToolsVersion`    |
| NDK                 | 28.2.13676358                   | `android/build.gradle` `ndkVersion`           |
| NDK (library default) | 27.0.12077973                 | default NDK of the Android Gradle plugin 8.12.0, used by library modules that set no `ndkVersion` (such as `realm`) |
| Platform-tools      | latest at image build           | required by the Android Gradle plugin         |
| CMake               | 3.22.1                          | default of the Android Gradle plugin          |
| bundletool          | 1.18.3                          | `release.yml` `BUNDLETOOL_VERSION`            |

Every download is checked against its SHA-256. The tools are `linux/amd64` binaries;
on another host architecture the container runs emulated, which is much slower.

The image needs about 10 GB of disk, the build (Gradle caches, `node_modules`, native
objects for four ABIs) another 15 GB. Images of older Dockerfile versions stay until
you remove them (`docker image ls btc-wallet-android-build`).

## Build a release

```bash
git clone https://github.com/DFXswiss/btc-wallet.git
cd btc-wallet
git fetch --tags
bash scripts/reproducible/build.sh vX.Y.Z
```

The clone must be complete (not shallow) and have the tags: the app bundles
`release-notes.json`, which `scripts/release-notes.sh` builds from the commit log since
the previous tag. The build:

- clones the tag into `/build/btc-wallet` inside the container;
- sets `GITHUB_REF_NAME` to the tag, as the release workflow does (it ends up in
  `current-branch.json`, shown on the About screen);
- runs `npm ci --omit=dev` like the release workflow;
- takes `versionName` / `versionCode` from the tag's `scripts/release-version.sh`;
- builds `assembleRelease` and `bundleRelease` unsigned, without the Sentry upload.

The outputs land in `reproducible-out/vX.Y.Z/`: `app-release-unsigned.apk`,
`app-release.aab`, the two generated JSON files and `SHA256SUMS`.

### BREEZ_API_KEY

The release points `ENVFILE` at a temporary copy of `.env.prd` with `BREEZ_API_KEY`
appended; the tracked `.env.prd` is not changed. react-native-config writes every
value of that file into `BuildConfig` (dex) and into the string resources
(`resources.arsc`). Without the same key these files differ, and so does
`assets/dexopt/baseline.prof`, which refers to the dex files. To compare byte for byte,
pass the key the published app carries; it is stored in plain text in the published
APK, for example:

```bash
aapt2 dump resources DFX-Btc-Wallet-vX.Y.Z.apk | grep -A1 'string/BREEZ_API_KEY'
BREEZ_API_KEY=<value> bash scripts/reproducible/build.sh vX.Y.Z
```

## Compare with the published app

### With the APK of the GitHub release

Each GitHub release carries `DFX-Btc-Wallet-vX.Y.Z.apk`, built by `assembleRelease` in
the release workflow. Compare it with `app-release-unsigned.apk`:

```bash
mkdir -p cmp/published cmp/built
unzip -q DFX-Btc-Wallet-vX.Y.Z.apk -d cmp/published
unzip -q reproducible-out/vX.Y.Z/app-release-unsigned.apk -d cmp/built
diff -r -x META-INF cmp/published cmp/built
```

Only the signature differs: `META-INF/*.SF`, `*.RSA`/`*.EC`, `MANIFEST.MF` and the
APK Signing Block (v2/v3, not a zip entry, so `unzip` does not show it).

### With the app from Google Play

Google Play does not serve the APK of `assembleRelease`. It generates split APKs from the
uploaded AAB, so compare against splits generated from `app-release.aab`, never against
the single APK:

1. Pull every split of the installed app, not only `base.apk`:

   ```bash
   adb shell pm path swiss.dfx.bitcoin          # base.apk, split_config.arm64_v8a.apk, split_config.xxhdpi.apk, ...
   adb pull <each path> play/
   ```

2. Generate the splits for the same device from the built AAB:

   ```bash
   bundletool get-device-spec --output=device.json
   bundletool build-apks --bundle=reproducible-out/vX.Y.Z/app-release.aab \
     --output=built.apks --device-spec=device.json
   unzip -q built.apks -d built
   ```

3. Unzip each pair (`base.apk` with `splits/base-master.apk`,
   `split_config.arm64_v8a.apk` with `splits/base-arm64_v8a.apk`, and so on) and
   compare them with `diff -r -x META-INF`.

Why the single APK does not match: `assembleRelease` shortens resource paths
(`res/06.png`), while the splits keep the full paths (`res/drawable-…`). The native
libraries (`lib/`) live in the ABI split, and densities and languages each get a split
of their own.

Differences that come from Google Play and that no source change can remove:

- the signatures (`META-INF/`, APK Signing Block); Google Play signs with the app signing
  key;
- `stamp-cert-sha256` and the `com.android.stamp.*` entries in `AndroidManifest.xml`
  (source stamp);
- `com.android.vending.*` entries Play adds to `AndroidManifest.xml` for splits and
  derived APKs;
- `META-INF/code_transparency_signed.jwt`, the code transparency signature.

Compare `AndroidManifest.xml` decoded (`aapt2 dump xmltree --file AndroidManifest.xml
<apk>`): apart from these entries it must match.

Code transparency confirms the dex and native code from Play independently of all of
the above; see "Code auditability" in the README.
