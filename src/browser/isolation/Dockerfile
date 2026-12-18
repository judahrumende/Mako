FROM mcr.microsoft.com/playwright:v1.58.2-noble
LABEL org.archipelago.browser.version="1.58.2"
WORKDIR /opt/archipelago
RUN npm install --omit=dev --ignore-scripts --no-audit --no-fund playwright@1.58.2 \
    && mkdir /profile && chown pwuser:pwuser /profile
COPY launch.cjs relay.cjs ./
USER pwuser
ENTRYPOINT ["node", "/opt/archipelago/launch.cjs"]
