# 2gether's server (docs/server-setup.md).  docker build -t twogether .
# The compiler for the pages' scripts (ts/).
FROM node:24-trixie-slim AS node
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts

FROM rust:1-trixie AS build
WORKDIR /src
COPY --from=node /usr/local/bin/node /usr/local/bin/
COPY --from=node /src/node_modules node_modules
COPY . .
# The commit shown as the server's version; without it, the time of the build.
ARG COMMIT=
RUN TWOGETHER_COMMIT=$COMMIT cargo build --release -p twogether && cp target/release/twogether /twogether

FROM debian:trixie-slim
# The server's own user; its files are in /var/lib/twogether (data/ and groups/, as volumes).
RUN groupadd --system --gid 10001 twogether \
 && useradd --system --uid 10001 --gid twogether --home-dir /var/lib/twogether twogether \
 && install -d -o twogether -g twogether /var/lib/twogether/data /var/lib/twogether/groups
COPY --from=build /twogether /usr/local/bin/twogether
USER twogether
WORKDIR /var/lib/twogether
VOLUME ["/var/lib/twogether/data", "/var/lib/twogether/groups"]
# HTTPS (or plain http behind a proxy); the TURN relay, UDP and TCP.
EXPOSE 8443/tcp 1194/udp 1194/tcp
ENTRYPOINT ["twogether", "-data", "/var/lib/twogether/data", "-groups", "/var/lib/twogether/groups"]
CMD ["-http", ":8443"]
