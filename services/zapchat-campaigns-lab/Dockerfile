FROM node:24-alpine

WORKDIR /app
COPY package.json ./
COPY src ./src
COPY public ./public
RUN mkdir /app/data && chown node:node /app/data

USER node
EXPOSE 4310
CMD ["node", "src/server.js"]
