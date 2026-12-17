-- 重复日程支持：events_index 增加 rrule 与 rrule_until（幂等，可重复执行）
USE zhu_crm;
ALTER TABLE events_index
  ADD COLUMN IF NOT EXISTS rrule VARCHAR(255) DEFAULT NULL AFTER etag,
  ADD COLUMN IF NOT EXISTS rrule_until DATETIME DEFAULT NULL AFTER rrule;
