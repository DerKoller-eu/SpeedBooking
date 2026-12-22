FROM node:26-alpine

ARG BUILD_VERSION=dev
ARG BUILD_ARCH=amd64
LABEL io.hass.type="app" io.hass.version="${BUILD_VERSION}" io.hass.arch="${BUILD_ARCH}"

RUN apk add --no-cache bash

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

COPY backend ./backend
COPY frontend ./frontend
COPY config.yaml run.sh ./
RUN chmod a+x run.sh

EXPOSE 8099

CMD [ "./run.sh" ]
