FROM oven/bun:1 AS bun

FROM ubuntu:26.04
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
      cmake g++ make rsync ca-certificates \
      qt6-base-dev qt6-svg-dev liblayershellqtinterface-dev \
    && rm -rf /var/lib/apt/lists/*
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
