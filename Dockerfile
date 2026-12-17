FROM oven/bun:1.4.5-slim AS deps
ENV CI=1
WORKDIR /app
COPY package.json ./
RUN bun install --production --ignore-scripts \
    && rm -rf node_modules/typescript node_modules/@types node_modules/.bin/tsc node_modules/.bin/tsserver \
    && rm -rf /root/.bun/install/cache \
    && mkdir -p /app/.migration

FROM oven/bun:1.4.5-distroless
ENV NODE_ENV=production
ENV PORT=8080
# Clone of the migration repo (src/migrations, src/resources); must be writable by the runtime user.
# Mount a volume here to keep the clone across restarts.
ENV MIGRATION_DIR=/app/.migration
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps --chown=65532:65532 /app/.migration ./.migration
COPY package.json tsconfig.json ./
COPY src ./src
USER 65532:65532
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/bun"]
CMD ["src/main.ts"]
