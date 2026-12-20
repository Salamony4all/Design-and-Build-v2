FROM node:22-bookworm-slim

WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev

COPY server.mjs trace-photo.mjs ./

# Pre-warm Depth Anything V2 Small (vits, Apache-2.0, q8 ~25MB) inside image for zero cold-start downloads
ENV DEPTH_CACHE_DIR=/app/.cache
ENV DEPTH_MODEL_DTYPE=q8
RUN node -e "import('@huggingface/transformers').then(async ({ env, pipeline }) => { env.cacheDir = '/app/.cache'; await pipeline('depth-estimation', 'onnx-community/depth-anything-v2-small', { dtype: 'q8' }); console.log('Model pre-warmed.'); })"

ENV NODE_ENV=production
ENV PORT=8790
ENV HOST=0.0.0.0

EXPOSE 8790

CMD ["node", "server.mjs"]
