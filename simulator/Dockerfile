FROM node:22-alpine

WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev

COPY simulate.js devices.config.json ./

CMD ["node", "simulate.js"]
