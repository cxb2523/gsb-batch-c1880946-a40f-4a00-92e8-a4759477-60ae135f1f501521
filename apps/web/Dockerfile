FROM node:22-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends nginx-light \
  && rm -rf /var/lib/apt/lists/* \
  && rm -f /etc/nginx/sites-enabled/default

COPY apps/web/nginx.conf /etc/nginx/conf.d/videosystem.conf
COPY apps/web/dist/ /usr/share/nginx/html/

CMD ["nginx", "-g", "daemon off;"]
