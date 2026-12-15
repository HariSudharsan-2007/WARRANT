# CI gate container: builds and tests run with no secrets and no network.
FROM node:22-slim
# Run as an unprivileged user; no tokens, no .npmrc with credentials, no SSH keys.
RUN useradd -m builder
USER builder
WORKDIR /work
ENV NPM_CONFIG_IGNORE_SCRIPTS=true \
    NPM_CONFIG_AUDIT=false \
    NPM_CONFIG_FUND=false
CMD ["npm", "test"]
