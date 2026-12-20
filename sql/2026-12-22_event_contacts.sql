-- 日程-联系人关联表 + 一次性回填。幂等，可重复执行。
USE zhu_crm;

CREATE TABLE IF NOT EXISTS event_contacts (
  event_id INT NOT NULL,
  owner_id INT NOT NULL DEFAULT 1,
  uid VARCHAR(64) NOT NULL,
  PRIMARY KEY (event_id, uid),
  INDEX idx_uid_owner (uid, owner_id),
  INDEX idx_owner (owner_id),
  FOREIGN KEY (event_id) REFERENCES events_index(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 回填历史数据：events_index.contact_uids 是逗号分隔串，拆成逐行关联。
-- 每次执行都重建，保证与 contact_uids 完全一致（毫秒级，数据量很小）。
DELETE FROM event_contacts;
INSERT IGNORE INTO event_contacts (event_id, owner_id, uid)
SELECT e.id, e.owner_id, SUBSTRING_INDEX(SUBSTRING_INDEX(e.contact_uids, ',', n.n), ',', -1) AS uid
FROM events_index e
JOIN (
  SELECT 1 n UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 UNION ALL SELECT 5
  UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL SELECT 9 UNION ALL SELECT 10
) n ON n.n <= 1 + LENGTH(e.contact_uids) - LENGTH(REPLACE(e.contact_uids, ',', ''))
WHERE e.contact_uids IS NOT NULL AND e.contact_uids <> '';
