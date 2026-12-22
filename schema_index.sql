-- contact mirror table — 2026-12-17
USE zhu_crm;

CREATE TABLE IF NOT EXISTS contacts_index (
  uid VARCHAR(64) NOT NULL PRIMARY KEY,
  card_id INT NOT NULL,
  owner_id INT NOT NULL DEFAULT 1,
  name VARCHAR(255) NOT NULL DEFAULT '',
  name_initial CHAR(1) DEFAULT '',
  org VARCHAR(255) DEFAULT '',
  title VARCHAR(255) DEFAULT '',
  first_phone VARCHAR(64) DEFAULT '',
  search_blob TEXT,
  categories TEXT,
  visibility ENUM('private','shared') NOT NULL DEFAULT 'private',
  starred TINYINT(1) NOT NULL DEFAULT 0,
  note_meta TEXT,
  important_dates TEXT DEFAULT NULL,
  full_json MEDIUMTEXT,
  card_etag VARCHAR(64) DEFAULT '',
  card_mtime INT DEFAULT 0,
  content_fp CHAR(32) DEFAULT NULL,
  synced_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_name (name),
  INDEX idx_owner (owner_id),
  INDEX idx_org (org),
  INDEX idx_phone (first_phone),
  INDEX idx_vis (visibility),
  INDEX idx_star (starred),
  FULLTEXT KEY ft_search (search_blob)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- sync run status
CREATE TABLE IF NOT EXISTS sync_status (
  id TINYINT PRIMARY KEY DEFAULT 1,
  last_run DATETIME,
  last_changed DATETIME,
  last_added INT DEFAULT 0,
  last_updated INT DEFAULT 0,
  last_removed INT DEFAULT 0,
  total INT DEFAULT 0,
  status VARCHAR(32) DEFAULT 'never',
  duration_ms INT DEFAULT 0
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
INSERT IGNORE INTO sync_status (id, status) VALUES (1, 'never');
