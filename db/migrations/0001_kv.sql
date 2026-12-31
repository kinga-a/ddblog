-- ddblog PostgreSQL KV 兼容存储初始化
-- 第一阶段保持与 EdgeOne KV / SQLiteBinding 相同的文档键值契约。
-- 业务 JSON 仍存放在 value；后续可在不破坏旧数据的前提下增量拆关系表。

CREATE TABLE IF NOT EXISTS public.kv (
    key        TEXT PRIMARY KEY,
    value      TEXT NOT NULL,
    updated_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_kv_key_prefix
    ON public.kv (key text_pattern_ops);

-- 附件二进制的可选关系表。EdgeOne 环境优先使用 Blob，本地/自建 PG 可使用此表。
CREATE TABLE IF NOT EXISTS public.blobs (
    key          TEXT PRIMARY KEY,
    data         BYTEA NOT NULL,
    content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
    size         BIGINT NOT NULL DEFAULT 0,
    created_at   BIGINT NOT NULL
);

-- 原子序列自增：nextId('cid') 等场景使用，避免读—改—写竞争。
CREATE OR REPLACE FUNCTION public.kv_increment(
    p_key TEXT,
    p_delta BIGINT DEFAULT 1
)
RETURNS BIGINT
LANGUAGE sql
AS $$
    INSERT INTO public.kv(key, value, updated_at)
    VALUES (p_key, p_delta::TEXT, CAST(EXTRACT(EPOCH FROM clock_timestamp()) * 1000 AS BIGINT))
    ON CONFLICT (key) DO UPDATE
        SET value = (CAST(public.kv.value AS BIGINT) + p_delta)::TEXT,
            updated_at = CAST(EXTRACT(EPOCH FROM clock_timestamp()) * 1000 AS BIGINT)
    RETURNING CAST(value AS BIGINT);
$$;

-- 服务端使用 SECRET_KEY 访问；不向匿名浏览器开放。
ALTER TABLE public.kv ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.blobs ENABLE ROW LEVEL SECURITY;
