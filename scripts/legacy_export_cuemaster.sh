#!/usr/bin/env bash
# Xuất dữ liệu khách của ứng dụng tích điểm cũ (Bi-a-Manage, MySQL "cuemaster") ra một tệp JSON
# để scripts/import_cuemaster.py nhập vào một quán SmartBilliard. Chỉ đọc MySQL.
# Không xuất cột raw_password, phiên đăng nhập, OTP hay thiết bị.
#
# Chạy trên VPS bằng root:  bash legacy_export_cuemaster.sh /var/www/Bi-a-Manage/.env /root/cuemaster-export.json
set -euo pipefail

ENV_FILE="${1:?Thiếu đường dẫn .env của Bi-a-Manage}"
OUT="${2:?Thiếu đường dẫn tệp JSON đầu ra}"

value() { grep -m1 "^$1=" "$ENV_FILE" | cut -d= -f2- | sed "s/^[\"']//; s/[\"']\$//"; }
export MYSQL_PWD="$(value DB_PASSWORD)"
sql() {
  mysql -N -B -r -h "$(value DB_HOST)" -P "$(value DB_PORT)" -u "$(value DB_USER)" "$(value DB_NAME)" -e "$1"
}

umask 077
sql "
SELECT JSON_OBJECT(
  'source', 'cuemaster',
  'exported_at', DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%sZ'),
  'customers', (SELECT COALESCE(JSON_ARRAYAGG(JSON_OBJECT(
      'id', a.id, 'phone', a.phone_e164, 'name', a.display_name, 'password_hash', a.password_hash,
      'status', a.status, 'created_at', DATE_FORMAT(a.created_at, '%Y-%m-%dT%H:%i:%s'),
      'points', COALESCE(w.points_balance, 0), 'streak', COALESCE(w.current_streak, 0),
      'best_streak', COALESCE(w.longest_streak, 0))), JSON_ARRAY())
    FROM accounts a LEFT JOIN loyalty_wallets w ON w.account_id = a.id WHERE a.role = 'CUSTOMER'),
  'checkins', (SELECT COALESCE(JSON_ARRAYAGG(JSON_OBJECT(
      'id', c.id, 'account_id', c.account_id, 'day', DATE_FORMAT(c.business_date, '%Y-%m-%d'),
      'ip', c.observed_ip, 'created_at', DATE_FORMAT(c.created_at, '%Y-%m-%dT%H:%i:%s'))), JSON_ARRAY())
    FROM check_ins c JOIN accounts a ON a.id = c.account_id WHERE a.role = 'CUSTOMER'),
  'ledger', (SELECT COALESCE(JSON_ARRAYAGG(JSON_OBJECT(
      'id', l.id, 'account_id', l.account_id, 'type', l.entry_type, 'delta', l.points_delta,
      'created_at', DATE_FORMAT(l.created_at, '%Y-%m-%dT%H:%i:%s'))), JSON_ARRAY())
    FROM wallet_ledger l JOIN accounts a ON a.id = l.account_id WHERE a.role = 'CUSTOMER' AND l.points_delta <> 0),
  'networks', (SELECT COALESCE(JSON_ARRAYAGG(JSON_OBJECT('cidr', cidr, 'label', label)), JSON_ARRAY())
    FROM venue_networks WHERE enabled = 1),
  'rewards', (SELECT COALESCE(JSON_ARRAYAGG(JSON_OBJECT('name', name, 'type', reward_type,
      'points', points_value, 'spins', spins_value, 'active', active = 1)), JSON_ARRAY())
    FROM reward_definitions WHERE deleted_at IS NULL),
  'unused_spins', (SELECT COALESCE(SUM(w.spin_balance), 0) FROM loyalty_wallets w
    JOIN accounts a ON a.id = w.account_id WHERE a.role = 'CUSTOMER'),
  'unredeemed_rewards', (SELECT COUNT(*) FROM reward_grants g JOIN accounts a ON a.id = g.account_id
    WHERE a.role = 'CUSTOMER' AND g.status <> 'REDEEMED')
)" > "$OUT"

python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print("Đã xuất:", {k: len(v) for k, v in d.items() if isinstance(v, list)})' "$OUT"
