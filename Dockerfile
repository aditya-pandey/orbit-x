# orbit experience: the production image (Fly, Render, or any container host).
# Node 24 runs the TypeScript directly, so there is no build step and no tsx.
FROM node:24-slim

WORKDIR /app
ENV NODE_ENV=production

# Only the four runtime packages (fastify, @fastify/static, pg, dotenv).
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# The server, the console, the migrations, and what go-live needs
# (the MSIL pack and scoring method).
COPY src ./src
COPY public ./public
COPY migrations ./migrations
COPY packs ./packs
COPY methods ./methods
COPY scripts ./scripts

# Never run as root.
USER node
EXPOSE 3003
# Applies pending migrations, then starts. A failed migration stops the start.
CMD ["npm", "start"]
