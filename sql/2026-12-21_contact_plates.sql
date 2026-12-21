-- 联系人车牌字段：网页端结构化存储，支持多个车牌
-- 存 JSON 数组：[{"plate":"京A12345","note":" SUV"}, ...]
ALTER TABLE contact_meta ADD COLUMN plates text NULL AFTER lunar_bday;
