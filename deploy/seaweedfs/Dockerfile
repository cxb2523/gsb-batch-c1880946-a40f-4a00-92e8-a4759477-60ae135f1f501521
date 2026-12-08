FROM node:22-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends curl \
  && rm -rf /var/lib/apt/lists/*

COPY linux_amd64.tar.gz /tmp/seaweedfs.tar.gz
RUN printf '%s  %s\n' a8e88eddf8d3d11bcc1ed9da13f005a62f30d2c960d0f33e1ad1c34642223a77 /tmp/seaweedfs.tar.gz \
  | sha256sum -c - \
  && tar -xzf /tmp/seaweedfs.tar.gz -C /usr/local/bin weed \
  && rm /tmp/seaweedfs.tar.gz

ENTRYPOINT ["/usr/local/bin/weed"]
CMD ["mini", "-dir=/data"]
