#!/bin/bash
# Install WordPress into the database once it answers, then serve SSH.
set -e
cd /var/www/html
for i in $(seq 1 60); do
  mariadb -h db -u wp -pwp -e 'select 1' wordpress > /dev/null 2>&1 && break
  sleep 2
done
if [ ! -f wp-config.php ]; then
  su tester -c "wp config create --dbname=wordpress --dbuser=wp --dbpass=wp --dbhost=db --skip-check"
  su tester -c "wp core install --url=http://localhost --title=FilePilot-E2E --admin_user=admin --admin_password=admin --admin_email=e2e@example.com --skip-email"
fi
exec /usr/sbin/sshd -D -e
