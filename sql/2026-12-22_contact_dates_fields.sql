-- 联系人重要日期、车辆到期日、通用自定义字段（幂等，可重复执行）
USE zhu_crm;

-- 车牌条目JSON新增到期日：inspection_due / insurance_due（YYYY-MM-DD 或空）
-- 原 plates 列继续存 JSON 数组，无需改列类型，历史数据完全兼容。

-- 重要日期：结婚纪念日 / 合同到期 / 保修截止 等可复用条目
ALTER TABLE contact_meta
  ADD COLUMN IF NOT EXISTS important_dates TEXT DEFAULT NULL AFTER plates;

-- 通用自定义字段：以后加字段只改前端，不再 ALTER contact_meta
CREATE TABLE IF NOT EXISTS contact_fields (
  uid       VARCHAR(64)  NOT NULL,
  owner_id  INT          NOT NULL,
  field_key VARCHAR(64)  NOT NULL,
  value     TEXT         DEFAULT NULL,
  scope     ENUM('private','shared') NOT NULL DEFAULT 'private',
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (uid, field_key),
  INDEX idx_owner (owner_id),
  INDEX idx_key (field_key),
  FOREIGN KEY (owner_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 镜像表也带一份重要日期，供首页提醒栏 / 日历格标记快速读取
ALTER TABLE contacts_index
  ADD COLUMN IF NOT EXISTS important_dates TEXT DEFAULT NULL AFTER note_meta;
