FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json ./
RUN npm install --omit=dev
COPY src ./src
USER node
EXPOSE 3004
CMD ["node", "src/main.js"]
