# Pinned build environment for the reproducible Android release (issue #169).
# Every tool version here matches the release workflow (.github/workflows/release.yml)
# and the Gradle files; change both together. See docs/reproducible-builds.md.
FROM --platform=linux/amd64 ubuntu:24.04@sha256:UBUNTU_DIGEST

ENV DEBIAN_FRONTEND=noninteractive \
    LANG=C.UTF-8 \
    LC_ALL=C.UTF-8 \
    TZ=UTC

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl git unzip xz-utils python3 make g++ file \
 && rm -rf /var/lib/apt/lists/*

# JDK: Temurin, the distribution of actions/setup-java in the release workflow.
ARG JDK_VERSION=JDK_VERSION_VALUE
ARG JDK_SHA256=JDK_SHA256_VALUE
RUN curl -fsSL -o /tmp/jdk.tar.gz "JDK_URL_VALUE" \
 && echo "${JDK_SHA256}  /tmp/jdk.tar.gz" | sha256sum -c - \
 && mkdir -p /opt/jdk && tar -xzf /tmp/jdk.tar.gz -C /opt/jdk --strip-components=1 \
 && rm /tmp/jdk.tar.gz
ENV JAVA_HOME=/opt/jdk

# Node.js: the version of .nvmrc.
ARG NODE_VERSION=NODE_VERSION_VALUE
ARG NODE_SHA256=NODE_SHA256_VALUE
RUN curl -fsSL -o /tmp/node.tar.xz "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz" \
 && echo "${NODE_SHA256}  /tmp/node.tar.xz" | sha256sum -c - \
 && mkdir -p /opt/node && tar -xJf /tmp/node.tar.xz -C /opt/node --strip-components=1 \
 && rm /tmp/node.tar.xz

# Android SDK: exactly the packages android/build.gradle names.
ARG CMDLINE_TOOLS_BUILD=CMDLINE_TOOLS_BUILD_VALUE
ARG CMDLINE_TOOLS_SHA256=CMDLINE_TOOLS_SHA256_VALUE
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
      "cmake;CMAKE_VERSION_VALUE" \
 && rm -rf /root/.android/cache

# bundletool: the version the release workflow uses (BUNDLETOOL_VERSION).
ARG BUNDLETOOL_VERSION=1.18.3
ARG BUNDLETOOL_SHA256=BUNDLETOOL_SHA256_VALUE
RUN curl -fsSL -o /opt/bundletool.jar "https://github.com/google/bundletool/releases/download/${BUNDLETOOL_VERSION}/bundletool-all-${BUNDLETOOL_VERSION}.jar" \
 && echo "${BUNDLETOOL_SHA256}  /opt/bundletool.jar" | sha256sum -c - \
 && printf '#!/bin/sh\nexec java -jar /opt/bundletool.jar "$@"\n' > /usr/local/bin/bundletool \
 && chmod +x /usr/local/bin/bundletool

WORKDIR /build
