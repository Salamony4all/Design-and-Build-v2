FROM node:22-alpine

WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev

COPY server.mjs ./

ENV NODE_ENV=production
ENV PORT=8788
ENV HOST=0.0.0.0

EXPOSE 8788

CMD ["node", "server.mjs"]
