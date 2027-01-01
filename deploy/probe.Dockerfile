ARG BASE=ubuntu:24.04
ARG NODE_IMAGE=public.ecr.aws/docker/library/node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e
FROM ${BASE} AS platform
ARG APT_MIRROR=
ENV DEBIAN_FRONTEND=noninteractive LANG=C.UTF-8
RUN set -eu; test "$(dpkg --print-architecture)" = amd64; \
    if [ -n "$APT_MIRROR" ]; then \
      sed -i "s|^URIs: .*|URIs: $APT_MIRROR|;s/^Components: .*/Components: main universe/;s/ noble-backports//" /etc/apt/sources.list.d/ubuntu.sources; \
    fi; \
    apt-get -o Acquire::Retries=2 -o Acquire::Languages=none update --error-on=any && \
    apt-get install -y --no-install-recommends ca-certificates libstdc++6

FROM platform AS sdk
RUN apt-get install -y --no-install-recommends \
    cmake g++ ninja-build git curl pkg-config zip unzip tar libboost-dev \
    nlohmann-json3-dev libgtest-dev nodejs node-ws openssl \
    libboost-url-dev libssl-dev libsqlite3-dev libpng-dev libjpeg-dev
WORKDIR /work

FROM platform AS desktop
RUN apt-get install -y --no-install-recommends \
    dbus-x11 xvfb xauth fonts-noto-cjk x11-utils libgtk-3-0t64 libnotify4 \
    libnss3 libxss1 libxtst6 libatspi2.0-0t64 libuuid1 libsecret-1-0 \
    libasound2t64 libgbm1 libxkbcommon0 libxcomposite1 libxdamage1 \
    libxrandr2 libdrm2 libgl1 libxshmfence1 libcups2t64 xdg-utils && \
    useradd -m -u 11001 -s /bin/sh probe && \
    install -d -m 0700 -o probe -g probe /run/napsakuraneko /home/probe/.config/QQ
ENV HOME=/home/probe XDG_RUNTIME_DIR=/run/napsakuraneko

FROM desktop AS qq
RUN --mount=type=bind,from=package,source=linuxqq.deb,target=/tmp/qq.deb \
    echo '68da7d61a0798f79e65788fb8c07497e1800954c3b7110e510a576d21312f48c  /tmp/qq.deb' | sha256sum -c - && \
    dpkg-deb -x /tmp/qq.deb /tmp/client && mv /tmp/client/opt/QQ /opt/QQ && \
    test -x /opt/QQ/qq
WORKDIR /opt/QQ
USER probe

FROM sdk AS build
COPY CMakeLists.txt CMakePresets.json vcpkg.json ./
COPY include include
COPY src src
COPY tests tests
COPY bridge bridge
RUN cmake --preset linux-release -DPROBE_SYSTEM_DEPS=ON && \
    cmake --build --preset linux-release && ctest --preset linux-release --output-on-failure

FROM ${NODE_IMAGE} AS webui-build
WORKDIR /ui
COPY webui/package.json webui/package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY webui/index.html webui/tsconfig*.json webui/vite.config.ts webui/vitest.config.ts ./
COPY webui/public/ public/
COPY webui/src/ src/
RUN npm test && npm run build

# Isolated browser tests use a synthetic IPC peer. No QQ client or real profile.
FROM build AS webui-test
COPY --from=webui-build /ui/dist/ /usr/share/napsakuraneko/webui/
USER 11001:11001
ENTRYPOINT ["node", "tests/webui_browser.cjs", "/work/build/linux-release/napsakuraneko"]

FROM platform AS service
RUN apt-get install -y --no-install-recommends libboost-url1.83.0 libssl3t64 libsqlite3-0 libpng16-16t64 libjpeg-turbo8 && \
    useradd -M -u 11001 -s /usr/sbin/nologin core && \
    install -d -m 0700 -o core -g core /run/napsakuraneko /var/lib/napsakuraneko
COPY --from=build /work/build/linux-release/napsakuraneko /usr/local/bin/
USER core
ENTRYPOINT ["/usr/local/bin/napsakuraneko"]
CMD ["serve", "--config", "/etc/napsakuraneko/config.json"]

FROM qq AS client
USER root
RUN chown probe:probe /home/probe/.config && \
    grep -Fq '"main": "./application.asar/app_launcher/index.js"' resources/app/package.json && \
    sed -i 's|"main": "./application.asar/app_launcher/index.js"|"main": "./probe/entry.cjs"|' resources/app/package.json
COPY bridge/ resources/app/probe/
COPY --chmod=755 deploy/start.sh /usr/local/bin/start-probe
USER probe
ENTRYPOINT ["/usr/local/bin/start-probe"]

FROM client AS desktop-core
USER root
RUN apt-get install -y --no-install-recommends libboost-url1.83.0 libssl3t64 libsqlite3-0 libpng16-16t64 libjpeg-turbo8 && \
    install -d -m 0700 -o probe -g probe /var/lib/napsakuraneko
COPY --from=build /work/build/linux-release/napsakuraneko /usr/local/bin/
USER probe

FROM desktop-core AS live
COPY --from=webui-build /ui/dist/ /usr/share/napsakuraneko/webui/
COPY config/standalone.example.json /usr/share/napsakuraneko/default.json
COPY deploy/compose.quick.yaml /usr/share/napsakuraneko/bundle/compose.yaml
COPY deploy/seccomp-qq.json deploy/NOTICE.txt /usr/share/napsakuraneko/bundle/
ENV NS_QQ_CLIENT=1

FROM desktop-core AS trial
ENV NS_QQ_TRIAL=1

FROM client AS probe
COPY --from=build /work/build/linux-release/qq-probe /usr/local/bin/
