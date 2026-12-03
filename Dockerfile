FROM node:22-alpine
WORKDIR /app
COPY web ./web
COPY mcp ./mcp
ENV PORT=8787
EXPOSE 8787
CMD ["node", "mcp/server.js"]
