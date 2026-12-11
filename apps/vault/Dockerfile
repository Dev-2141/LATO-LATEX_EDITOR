# LATO Vault: nightly encrypted backups plus a restore drill after each one.
# Build context is the repository root (see docker-compose.yml).
FROM postgres:17-bookworm

# age (file encryption), pinned by checksum.
ARG AGE_VERSION=v1.2.1
ARG TARGETARCH=amd64
ADD https://github.com/FiloSottile/age/releases/download/${AGE_VERSION}/age-${AGE_VERSION}-linux-${TARGETARCH}.tar.gz /tmp/age.tgz
RUN set -eu; \
    case "${TARGETARCH}" in \
      amd64) sum=7df45a6cc87d4da11cc03a539a7470c15b1041ab2b396af088fe9990f7c79d50 ;; \
      arm64) sum=57fd79a7ece5fe501f351b9dd51a82fbee1ea8db65a8839db17f5c080245e99f ;; \
      *) echo "unsupported arch ${TARGETARCH}"; exit 1 ;; \
    esac; \
    echo "${sum}  /tmp/age.tgz" | sha256sum -c -; \
    tar -xzf /tmp/age.tgz -C /usr/local/bin --strip-components=1 age/age age/age-keygen; \
    rm /tmp/age.tgz; \
    age --version

COPY scripts/vault/ /opt/lato-vault/
COPY apps/vault/vault.sh /opt/lato-vault/vault.sh
RUN chmod 0755 /opt/lato-vault/*.sh

USER postgres
WORKDIR /tmp
ENTRYPOINT ["/opt/lato-vault/vault.sh"]
