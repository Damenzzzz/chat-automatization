FROM alpine:3.22

RUN apk add --no-cache postgresql17-client aws-cli
COPY backup.sh /usr/local/bin/backup
ENV HOME=/tmp
USER nobody
ENTRYPOINT ["backup"]
