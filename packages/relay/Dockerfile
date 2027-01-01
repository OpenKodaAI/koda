# The relay of Koda (L24 §5.8). Build it in the folder of the packed program: `docker build -t koda-relay .`
# It runs without root, reads files and writes none: Node itself refuses a write.
# The digest is of the list for every processor, so every build starts from the same bytes.
FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
WORKDIR /app
COPY package.json koda-relay.js LICENSE THIRD_PARTY_NOTICES.txt ./
COPY shell ./shell
USER node
EXPOSE 8443
ENTRYPOINT ["node", "--permission", "--allow-fs-read=*", "/app/koda-relay.js"]
