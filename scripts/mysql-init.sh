#!/usr/bin/env bash
set -euo pipefail
# The application may create only radar_* workspace schemas, not arbitrary
# system databases. The main radar schema is granted by the official image.
MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql --user=root --protocol=socket <<'SQL'
GRANT ALL PRIVILEGES ON `radar\_%`.* TO 'radar'@'%';
SQL
