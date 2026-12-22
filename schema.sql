-- zhu CRM schema -- 2026-12-17
CREATE DATABASE IF NOT EXISTS zhu_crm CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE zhu_crm;

CREATE TABLE IF NOT EXISTS users (
  id INT AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(64) NOT NULL UNIQUE,
  displayname VARCHAR(128) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  role ENUM('owner','member','system') NOT NULL DEFAULT 'member',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 联系人扩展元数据，uid = Baikal vCard 的 UID
CREATE TABLE IF NOT EXISTS contact_meta (
  uid VARCHAR(64) NOT NULL PRIMARY KEY,
  owner_id INT NOT NULL,
  visibility ENUM('private','shared') NOT NULL DEFAULT 'private',
  starred TINYINT(1) NOT NULL DEFAULT 0,
  note TEXT,
  note_blocks TEXT,
  bday_type ENUM('solar','lunar') NOT NULL DEFAULT 'solar',
  lunar_bday VARCHAR(20) DEFAULT NULL,
  plates TEXT DEFAULT NULL,
  important_dates TEXT DEFAULT NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (owner_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 交流记录：谁、何时、以何种方式、跟哪个联系人、聊了什么
CREATE TABLE IF NOT EXISTS interactions (
  id INT AUTO_INCREMENT PRIMARY KEY,
  uid VARCHAR(64) NOT NULL,
  author_id INT NOT NULL,
  kind ENUM('call','meeting','wechat','email','visit','note') NOT NULL DEFAULT 'note',
  content TEXT NOT NULL,
  happened_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (author_id) REFERENCES users(id),
  INDEX idx_uid (uid), INDEX idx_happened (happened_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 人物关系（旁路图数据），uid_a/uid_b 为 vCard UID
CREATE TABLE IF NOT EXISTS relationships (
  id INT AUTO_INCREMENT PRIMARY KEY,
  uid_a VARCHAR(64) NOT NULL,
  uid_b VARCHAR(64) NOT NULL,
  label VARCHAR(64) NOT NULL DEFAULT '关系',
  author_id INT NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uniq_pair (uid_a, uid_b, label),
  FOREIGN KEY (author_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 共同资产：合同/订单/拜访等结构化记录
CREATE TABLE IF NOT EXISTS deals (
  id INT AUTO_INCREMENT PRIMARY KEY,
  uid VARCHAR(64),
  author_id INT NOT NULL,
  kind ENUM('contract','order','visit','asset') NOT NULL DEFAULT 'contract',
  title VARCHAR(255) NOT NULL,
  amount DECIMAL(14,2) DEFAULT NULL,
  status VARCHAR(64) DEFAULT NULL,
  detail TEXT,
  visibility ENUM('private','shared') NOT NULL DEFAULT 'shared',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  FOREIGN KEY (author_id) REFERENCES users(id),
  INDEX idx_uid (uid)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 文件附件：合同 / 报销单 / 保证书 / 相关图片（存独立文件，DB 记元数据）
CREATE TABLE IF NOT EXISTS attachments (
  id INT AUTO_INCREMENT PRIMARY KEY,
  uid VARCHAR(64) NOT NULL,
  orig_name VARCHAR(255) NOT NULL,
  stored_name VARCHAR(128) NOT NULL,
  mime VARCHAR(128) DEFAULT '',
  size INT DEFAULT 0,
  kind VARCHAR(32) DEFAULT '其他',
  note VARCHAR(255) DEFAULT '',
  uploaded_by INT,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_uid (uid)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 日程镜像：网页读这里快，权威数据在 baikal.calendarobjects（iCalendar），DAVx5 同步手机
CREATE TABLE IF NOT EXISTS events_index (
  id INT AUTO_INCREMENT PRIMARY KEY,
  obj_id INT NOT NULL,
  owner_id INT NOT NULL DEFAULT 1,
  uid VARCHAR(128) NOT NULL UNIQUE,
  title VARCHAR(255) NOT NULL,
  starts_at DATETIME NOT NULL,
  ends_at DATETIME NOT NULL,
  all_day TINYINT(1) DEFAULT 0,
  location VARCHAR(255) DEFAULT '',
  description TEXT,
  reminder_min INT DEFAULT 15,
  contact_uids TEXT,
  etag VARCHAR(64),
  rrule VARCHAR(255) DEFAULT NULL,
  rrule_until DATETIME DEFAULT NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_start (starts_at),
  INDEX idx_owner (owner_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;


-- Archived (soft-deleted) contacts —站长可恢复或彻底删除
CREATE TABLE IF NOT EXISTS archived_contacts (
  id INT AUTO_INCREMENT PRIMARY KEY,
  uid VARCHAR(128) NOT NULL,
  carddata MEDIUMBLOB NOT NULL,
  name VARCHAR(255) DEFAULT '',
  owner_id INT NOT NULL,
  deleted_by INT NOT NULL,
  deleted_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  reason VARCHAR(64) DEFAULT 'manual',
  INDEX idx_uid (uid), INDEX idx_owner (owner_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;


-- Public shared contacts (person_id + phone aliases +署名 content)
-- system account (role='system', random password, never logs in, no DAV card) is the
-- nominal owner when no real user remains linked — those are "silent" profiles.
CREATE TABLE IF NOT EXISTS shared_persons (
  id INT AUTO_INCREMENT PRIMARY KEY,
  label VARCHAR(255) NOT NULL,
  phones TEXT NOT NULL,
  status ENUM('active','silent') NOT NULL DEFAULT 'active',
  owner_id INT NOT NULL,
  created_by INT NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_status (status), INDEX idx_owner (owner_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS shared_links (
  id INT AUTO_INCREMENT PRIMARY KEY,
  person_id INT NOT NULL,
  user_id INT NOT NULL,
  role ENUM('owner','member') NOT NULL DEFAULT 'member',
  uid VARCHAR(128) DEFAULT NULL,
  status ENUM('active','removed') NOT NULL DEFAULT 'active',
  joined_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  removed_at DATETIME DEFAULT NULL,
  UNIQUE KEY uniq_person_user (person_id, user_id),
  INDEX idx_user (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE IF NOT EXISTS shared_content (
  id INT AUTO_INCREMENT PRIMARY KEY,
  person_id INT NOT NULL,
  author_id INT NOT NULL,
  kind ENUM('note','event','interaction') NOT NULL DEFAULT 'note',
  content TEXT NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_person (person_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 日程与联系人的规范化关联（取代 events_index.contact_uids 逗号串的 LIKE 查询）。
-- 一条日程可关联多个联系人；删除日程/联系人时由业务层同步清理。
CREATE TABLE IF NOT EXISTS event_contacts (
  event_id INT NOT NULL,
  owner_id INT NOT NULL DEFAULT 1,
  uid VARCHAR(64) NOT NULL,
  PRIMARY KEY (event_id, uid),
  INDEX idx_uid_owner (uid, owner_id),
  INDEX idx_owner (owner_id),
  FOREIGN KEY (event_id) REFERENCES events_index(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 通用自定义字段：新增业务字段只改前端，不再 ALTER contact_meta（键按 uid 唯一）
CREATE TABLE IF NOT EXISTS contact_fields (
  uid VARCHAR(64) NOT NULL,
  owner_id INT NOT NULL,
  field_key VARCHAR(64) NOT NULL,
  value TEXT DEFAULT NULL,
  scope ENUM('private','shared') NOT NULL DEFAULT 'private',
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (uid, field_key),
  INDEX idx_owner (owner_id),
  INDEX idx_key (field_key),
  FOREIGN KEY (owner_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
