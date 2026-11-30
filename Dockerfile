# FinalProxyCenter: the CPAMC panel plus the insights companion (Live, Analytics, Limits).
# Build: docker build -t finalproxycenter .
FROM oven/bun:1.4.3 AS build
WORKDIR /src
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
ARG VERSION=dev
ENV VERSION=${VERSION}
RUN bun run build \
  && bun build server/main.ts --compile --minify --define "__FPC_VERSION__=\"${VERSION#v}\"" \
    --outfile dist-server/finalproxycenter-insights \
  && mkdir -p /out/public \
  && cp dist/index.html /out/public/index.html \
  && cp dist-server/finalproxycenter-insights /out/finalproxycenter-insights

FROM debian:bookworm-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && useradd --system --uid 10001 --home-dir /data --shell /usr/sbin/nologin insights \
  && mkdir -p /data \
  && chown insights /data
COPY --from=build /out/finalproxycenter-insights /usr/local/bin/finalproxycenter-insights
COPY --from=build /out/public /app/public
ENV STATIC_DIR=/app/public \
  DATA_DIR=/data \
  PORT=8318 \
  HOST=0.0.0.0
USER insights
VOLUME ["/data"]
EXPOSE 8318
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD ["/usr/local/bin/finalproxycenter-insights", "--healthcheck"]
ENTRYPOINT ["/usr/local/bin/finalproxycenter-insights"]
