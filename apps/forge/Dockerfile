# Forge: LATO's compile worker. TeX Live + latexmk + a tiny Node HTTP server.
# Hardened at run time (see docker-compose.yml): no internet, read-only root,
# no capabilities, memory/CPU/process limits, non-root user.
FROM node:22-bookworm-slim AS node

FROM ubuntu:24.04

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates \
      latexmk \
      texlive-latex-base texlive-latex-recommended texlive-latex-extra \
      texlive-fonts-recommended texlive-fonts-extra \
      texlive-science texlive-pictures texlive-bibtex-extra biber \
      texlive-xetex texlive-luatex fonts-lmodern \
 && rm -rf /var/lib/apt/lists/* /usr/share/doc/*

# Type 1 versions of the EC/T1 fonts. Without them TeX draws bitmap fonts
# with Metafont on every build: slow (about 5 s) and blurry when zoomed.
# texlive-publishers: journal and conference classes (IEEEtran, ACM, Springer
# LNCS, Elsevier, and more).
RUN apt-get update \
 && apt-get install -y --no-install-recommends cm-super texlive-publishers \
 && rm -rf /var/lib/apt/lists/* /usr/share/doc/*

COPY --from=node /usr/local/bin/node /usr/local/bin/node

# Lock down TeX: no shell escape, no reading or writing outside the job dir.
COPY texmf.cnf /etc/texmf/texmf.d/99-lato-forge.cnf
RUN update-texmf >/dev/null 2>&1 || true \
 && printf '%s\n' "shell_escape = f" "openin_any = p" "openout_any = p" >> /usr/share/texlive/texmf-dist/web2c/texmf.cnf \
 && mktexlsr >/dev/null 2>&1 || true \
 && luaotfload-tool -u >/dev/null 2>&1 || true

RUN useradd --system --create-home --home-dir /home/forge --uid 10001 forge
WORKDIR /srv/forge
COPY server.mjs paths.mjs latexmkrc ./
USER forge
ENV NODE_ENV=production PORT=8080 FORGE_JOBS_DIR=/tmp/forge-jobs
EXPOSE 8080
CMD ["node", "server.mjs"]
