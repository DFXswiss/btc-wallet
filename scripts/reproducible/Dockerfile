# Pinned build environment for the reproducible Android release (issue #169).
# The release workflow (.github/workflows/release.yml) requests Node 20, Temurin 17 and
# bundletool 1.18.3; this image pins the exact patch release of each. The SDK packages
# are the ones android/build.gradle names. See docs/reproducible-builds.md.
FROM --platform=linux/amd64 ubuntu:24.04@sha256:b70dd3c4c01054b2d52f59986b17a9b070612a0a8eee1bc8a8dde885bd120e18

ENV DEBIAN_FRONTEND=noninteractive \
    LANG=C.UTF-8 \
    LC_ALL=C.UTF-8 \
    TZ=UTC

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl git unzip xz-utils python3 make g++ file patch \
 && rm -rf /var/lib/apt/lists/*

# JDK: Temurin, the distribution of actions/setup-java in the release workflow.
ARG JDK_VERSION=17.0.21.1_2
ARG JDK_SHA256=0b0ac5eab6db6abaec68c9913bcddb31321e5da411c45073d520d9c125e6f7b4
RUN curl -fsSL -o /tmp/jdk.tar.gz "https://github.com/adoptium/temurin17-binaries/releases/download/jdk-17.0.21.1%2B2/OpenJDK17U-jdk_x64_linux_hotspot_${JDK_VERSION}.tar.gz" \
 && echo "${JDK_SHA256}  /tmp/jdk.tar.gz" | sha256sum -c - \
 && mkdir -p /opt/jdk && tar -xzf /tmp/jdk.tar.gz -C /opt/jdk --strip-components=1 \
 && rm /tmp/jdk.tar.gz
ENV JAVA_HOME=/opt/jdk

# Node.js: a pinned release of Node 20, the major the release workflow requests.
ARG NODE_VERSION=20.20.2
ARG NODE_SHA256=df770b2a6f130ed8627c9782c988fda9669fa23898329a61a871e32f965e007d
RUN curl -fsSL -o /tmp/node.tar.xz "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz" \
 && echo "${NODE_SHA256}  /tmp/node.tar.xz" | sha256sum -c - \
 && mkdir -p /opt/node && tar -xJf /tmp/node.tar.xz -C /opt/node --strip-components=1 \
 && rm /tmp/node.tar.xz

# Android SDK: the platform, build-tools and NDK android/build.gradle names, plus
# CMake 3.22.1, the default of the Android Gradle plugin (the app sets no version),
# NDK 27.0.12077973, the default NDK of the Android Gradle plugin 8.12.0, which library
# modules without their own ndkVersion (such as realm) use, and platform-tools; the
# plugin would otherwise download both during the build.
ARG CMDLINE_TOOLS_BUILD=17093898
ARG CMDLINE_TOOLS_SHA256=c71a5ad028f8cd0ed744b0876beb0007f93d082a7ba3e215685bb2b6420da9d3
ENV ANDROID_HOME=/opt/android-sdk
RUN curl -fsSL -o /tmp/cmdline-tools.zip "https://dl.google.com/android/repository/commandlinetools-linux-${CMDLINE_TOOLS_BUILD}_latest.zip" \
 && echo "${CMDLINE_TOOLS_SHA256}  /tmp/cmdline-tools.zip" | sha256sum -c - \
 && mkdir -p "$ANDROID_HOME/cmdline-tools" \
 && unzip -q /tmp/cmdline-tools.zip -d "$ANDROID_HOME/cmdline-tools" \
 && mv "$ANDROID_HOME/cmdline-tools/cmdline-tools" "$ANDROID_HOME/cmdline-tools/latest" \
 && rm /tmp/cmdline-tools.zip
ENV PATH=/opt/jdk/bin:/opt/node/bin:/opt/android-sdk/cmdline-tools/latest/bin:/opt/android-sdk/platform-tools:$PATH
RUN yes | sdkmanager --licenses >/dev/null \
 && sdkmanager --install \
      "platforms;android-36" \
      "build-tools;36.0.0" \
      "ndk;28.2.13676358" \
      "ndk;27.0.12077973" \
      "cmake;3.22.1" \
      "platform-tools" \
 && rm -rf /root/.android/cache

# bundletool: the version the release workflow uses (BUNDLETOOL_VERSION).
ARG BUNDLETOOL_VERSION=1.18.3
ARG BUNDLETOOL_SHA256=a099cfa1543f55593bc2ed16a70a7c67fe54b1747bb7301f37fdfd6d91028e29
RUN curl -fsSL -o /opt/bundletool.jar "https://github.com/google/bundletool/releases/download/${BUNDLETOOL_VERSION}/bundletool-all-${BUNDLETOOL_VERSION}.jar" \
 && echo "${BUNDLETOOL_SHA256}  /opt/bundletool.jar" | sha256sum -c - \
 && printf '#!/bin/sh\nexec java -jar /opt/bundletool.jar "$@"\n' > /usr/local/bin/bundletool \
 && chmod +x /usr/local/bin/bundletool

WORKDIR /build
