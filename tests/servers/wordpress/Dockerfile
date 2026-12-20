# WordPress with WP-CLI, reachable over SSH and SFTP, for the end-to-end tests
# of the WordPress helper plugin (scripts/e2e/run.mjs). Only for testing: the
# passwords are public.
FROM wordpress:cli-php8.3

USER root
# GNU find, tar and coreutils, as ordinary hosting servers have (busybox lacks find -printf).
RUN apk add --no-cache openssh-server openssh-sftp-server bash mariadb-client findutils tar coreutils \
 && ssh-keygen -A \
 && adduser -D -s /bin/bash -h /home/tester tester \
 && echo 'tester:password' | chpasswd \
 && printf 'PasswordAuthentication yes\nSubsystem sftp internal-sftp\n' >> /etc/ssh/sshd_config \
 && ln -sf /usr/local/bin/php /usr/bin/php \
 && ln -sf /usr/local/bin/wp /usr/bin/wp \
 && mkdir -p /var/www/html \
 && chown tester:tester /var/www/html

USER tester
RUN wp core download --path=/var/www/html --version=6.7.1

USER root
COPY start.sh /start.sh
RUN chmod +x /start.sh
ENTRYPOINT ["/start.sh"]
