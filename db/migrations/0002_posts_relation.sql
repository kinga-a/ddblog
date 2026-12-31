-- ddblog PostgreSQL 文章关系投影表（第一阶段）
--
-- 设计边界：
--   1. public.kv 仍是权威文档存储，db.js、备份 JSON、SQLite/Edge KV 契约不变；
--   2. public.posts 是从 kv 同步出来的关系表，供后续列表筛选、分页、统计关联逐步切读；
--   3. 不删除、不清空 public.kv，也不要求旧备份转换格式；
--   4. 本文件会被 EdgeOne 在每次生产部署时重复执行，因此 DDL/函数/触发器必须幂等，
--      历史数据回填通过 kv 中的 migration:0002 标记只执行一次。

-- 宽容解析历史脏 JSON / 非数字 ID，避免一条异常数据阻断整张表迁移。
CREATE OR REPLACE FUNCTION public.ddblog_jsonb_or_null(p_text text)
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
AS $$
BEGIN
  IF p_text IS NULL THEN
    RETURN NULL;
  END IF;

  BEGIN
    RETURN p_text::jsonb;
  EXCEPTION WHEN OTHERS THEN
    RETURN NULL;
  END;
END;
$$;

CREATE OR REPLACE FUNCTION public.ddblog_bigint_or_null(p_text text)
RETURNS bigint
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN $1 ~ '^-?[0-9]+$' THEN $1::bigint
    ELSE NULL
  END;
$$;

CREATE TABLE IF NOT EXISTS public.posts (
  cid              BIGINT PRIMARY KEY,
  kv_key           TEXT NOT NULL UNIQUE,
  data             JSONB NOT NULL,
  type             TEXT NOT NULL DEFAULT 'post',
  status           TEXT NOT NULL DEFAULT 'publish',
  slug             TEXT NOT NULL,
  title            TEXT NOT NULL DEFAULT '',
  author_id        BIGINT NOT NULL DEFAULT 0,
  parent_id        BIGINT NOT NULL DEFAULT 0,
  menu_order       BIGINT NOT NULL DEFAULT 0,
  created_sec      BIGINT NOT NULL DEFAULT 0,
  modified_sec     BIGINT NOT NULL DEFAULT 0,
  comment_count    INTEGER NOT NULL DEFAULT 0,
  category_ids     JSONB NOT NULL DEFAULT '[]'::jsonb,
  tag_ids          JSONB NOT NULL DEFAULT '[]'::jsonb,
  has_password     BOOLEAN NOT NULL DEFAULT FALSE,
  kv_updated_ms    BIGINT NOT NULL DEFAULT 0,
  projected_at_ms  BIGINT NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_posts_type_status_created
  ON public.posts (type, status, created_sec DESC);

CREATE INDEX IF NOT EXISTS idx_posts_slug_type
  ON public.posts (slug, type);

CREATE INDEX IF NOT EXISTS idx_posts_author
  ON public.posts (author_id);

CREATE INDEX IF NOT EXISTS idx_posts_parent
  ON public.posts (parent_id);

CREATE INDEX IF NOT EXISTS idx_posts_categories_gin
  ON public.posts USING GIN (category_ids);

CREATE INDEX IF NOT EXISTS idx_posts_tags_gin
  ON public.posts USING GIN (tag_ids);

ALTER TABLE public.posts ENABLE ROW LEVEL SECURITY;

-- 从一条 post:<cid> KV 文档 upsert 到关系投影表。
-- SECURITY DEFINER 让触发器函数以迁移属主身份写投影表，避免 Data API 业务角色
-- 因新表权限/RLS 配置差异而影响主 kv 写入。异常只告警，不阻断权威 kv 事务。
CREATE OR REPLACE FUNCTION public.ddblog_post_upsert(
  p_key text,
  p_value text,
  p_updated_ms bigint
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_doc jsonb;
  v_cid bigint;
  v_now bigint;
BEGIN
  IF p_key IS NULL OR p_key !~ '^post:[^:]+$' THEN
    RETURN FALSE;
  END IF;

  v_doc := public.ddblog_jsonb_or_null(p_value);
  IF v_doc IS NULL OR jsonb_typeof(v_doc) <> 'object' THEN
    RETURN FALSE;
  END IF;

  v_cid := COALESCE(
    public.ddblog_bigint_or_null(v_doc->>'cid'),
    public.ddblog_bigint_or_null(substring(p_key from 6))
  );
  IF v_cid IS NULL THEN
    RETURN FALSE;
  END IF;

  v_now := CAST(EXTRACT(EPOCH FROM clock_timestamp()) * 1000 AS BIGINT);

  INSERT INTO public.posts (
    cid,
    kv_key,
    data,
    type,
    status,
    slug,
    title,
    author_id,
    parent_id,
    menu_order,
    created_sec,
    modified_sec,
    comment_count,
    category_ids,
    tag_ids,
    has_password,
    kv_updated_ms,
    projected_at_ms
  ) VALUES (
    v_cid,
    p_key,
    v_doc,
    COALESCE(NULLIF(v_doc->>'type', ''), 'post'),
    COALESCE(NULLIF(v_doc->>'status', ''), 'publish'),
    COALESCE(NULLIF(v_doc->>'slug', ''), v_cid::text),
    COALESCE(v_doc->>'title', ''),
    COALESCE(public.ddblog_bigint_or_null(v_doc->>'authorId'), 0),
    COALESCE(public.ddblog_bigint_or_null(v_doc->>'parent'), 0),
    COALESCE(public.ddblog_bigint_or_null(v_doc->>'order'), 0),
    COALESCE(public.ddblog_bigint_or_null(v_doc->>'created'), 0),
    COALESCE(public.ddblog_bigint_or_null(v_doc->>'modified'), 0),
    COALESCE(public.ddblog_bigint_or_null(v_doc->>'commentsNum'), 0)::integer,
    CASE WHEN jsonb_typeof(v_doc->'categories') = 'array'
      THEN v_doc->'categories' ELSE '[]'::jsonb END,
    CASE WHEN jsonb_typeof(v_doc->'tags') = 'array'
      THEN v_doc->'tags' ELSE '[]'::jsonb END,
    NULLIF(v_doc->>'password', '') IS NOT NULL,
    COALESCE(p_updated_ms, v_now),
    v_now
  )
  ON CONFLICT (cid) DO UPDATE SET
    kv_key = EXCLUDED.kv_key,
    data = EXCLUDED.data,
    type = EXCLUDED.type,
    status = EXCLUDED.status,
    slug = EXCLUDED.slug,
    title = EXCLUDED.title,
    author_id = EXCLUDED.author_id,
    parent_id = EXCLUDED.parent_id,
    menu_order = EXCLUDED.menu_order,
    created_sec = EXCLUDED.created_sec,
    modified_sec = EXCLUDED.modified_sec,
    comment_count = EXCLUDED.comment_count,
    category_ids = EXCLUDED.category_ids,
    tag_ids = EXCLUDED.tag_ids,
    has_password = EXCLUDED.has_password,
    kv_updated_ms = EXCLUDED.kv_updated_ms,
    projected_at_ms = EXCLUDED.projected_at_ms;

  RETURN TRUE;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'ddblog posts projection upsert failed for %: %', p_key, SQLERRM;
  RETURN FALSE;
END;
$$;

CREATE OR REPLACE FUNCTION public.ddblog_kv_posts_sync()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.key ~ '^post:[^:]+$' THEN
      DELETE FROM public.posts WHERE kv_key = OLD.key;
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE'
     AND OLD.key IS DISTINCT FROM NEW.key
     AND OLD.key ~ '^post:[^:]+$' THEN
    DELETE FROM public.posts WHERE kv_key = OLD.key;
  END IF;

  IF NEW.key ~ '^post:[^:]+$' THEN
    PERFORM public.ddblog_post_upsert(NEW.key, NEW.value, NEW.updated_at);
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_kv_posts_sync ON public.kv;
CREATE TRIGGER trg_kv_posts_sync
AFTER INSERT OR UPDATE OR DELETE ON public.kv
FOR EACH ROW
EXECUTE FUNCTION public.ddblog_kv_posts_sync();

-- 首次部署时回填历史 post 文档；之后依赖触发器增量同步，避免每次发布全量重放。
DO $$
DECLARE
  v_marker text := 'migration:0002_posts_backfilled';
  v_now bigint := CAST(EXTRACT(EPOCH FROM clock_timestamp()) * 1000 AS BIGINT);
BEGIN
  IF EXISTS (SELECT 1 FROM public.kv WHERE key = v_marker) THEN
    RETURN;
  END IF;

  PERFORM public.ddblog_post_upsert(key, value, updated_at)
  FROM public.kv
  WHERE key ~ '^post:[^:]+$';

  INSERT INTO public.kv(key, value, updated_at)
  VALUES (v_marker, '1', v_now)
  ON CONFLICT (key) DO NOTHING;
END;
$$;
