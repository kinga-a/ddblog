-- ddblog PostgreSQL 分类/标签与用户关系投影（阶段 6）
--
-- 设计边界：
--   1. public.kv 仍是权威文档存储；public.metas / public.users 由触发器同步；
--   2. 读路径：listMetas / getMetaBySlug / getMetasBatch / listUsers 优先走投影表
--      （PostgREST 表查询，无需新增 RPC），异常或空结果时 JS 回退 KV 索引；
--   3. 登录链路（getUser / getUserByName / getUserByMail）保持 KV 点查不变，
--      users 投影只服务后台用户列表，避免给认证路径引入新的依赖；
--   4. 幂等：DDL/函数/触发器可重复执行；回填由 kv 标记 migration:0006 保证只跑一次。

CREATE TABLE IF NOT EXISTS public.metas (
  mid              BIGINT PRIMARY KEY,
  kv_key           TEXT NOT NULL UNIQUE,
  data             JSONB NOT NULL,
  type             TEXT NOT NULL DEFAULT 'category',
  slug             TEXT NOT NULL,
  name             TEXT NOT NULL DEFAULT '',
  menu_order       BIGINT NOT NULL DEFAULT 0,
  count            INTEGER NOT NULL DEFAULT 0,
  kv_updated_ms    BIGINT NOT NULL DEFAULT 0,
  projected_at_ms  BIGINT NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_metas_type_order
  ON public.metas (type, menu_order, mid);

CREATE INDEX IF NOT EXISTS idx_metas_slug_type
  ON public.metas (slug, type);

ALTER TABLE public.metas ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.users (
  uid              BIGINT PRIMARY KEY,
  kv_key           TEXT NOT NULL UNIQUE,
  data             JSONB NOT NULL,
  name             TEXT NOT NULL DEFAULT '',
  mail             TEXT NOT NULL DEFAULT '',
  group_name       TEXT NOT NULL DEFAULT '',
  created_sec      BIGINT NOT NULL DEFAULT 0,
  kv_updated_ms    BIGINT NOT NULL DEFAULT 0,
  projected_at_ms  BIGINT NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_users_name ON public.users (name);
CREATE INDEX IF NOT EXISTS idx_users_mail ON public.users (mail);

ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.ddblog_meta_upsert(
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
  v_mid bigint;
  v_now bigint;
BEGIN
  IF p_key IS NULL OR p_key !~ '^meta:[^:]+$' THEN
    RETURN FALSE;
  END IF;

  v_doc := public.ddblog_jsonb_or_null(p_value);
  IF v_doc IS NULL OR jsonb_typeof(v_doc) <> 'object' THEN
    RETURN FALSE;
  END IF;

  v_mid := COALESCE(
    public.ddblog_bigint_or_null(v_doc->>'mid'),
    public.ddblog_bigint_or_null(substring(p_key from 6))
  );
  IF v_mid IS NULL THEN
    RETURN FALSE;
  END IF;

  v_now := CAST(EXTRACT(EPOCH FROM clock_timestamp()) * 1000 AS BIGINT);

  INSERT INTO public.metas (
    mid, kv_key, data, type, slug, name, menu_order, count,
    kv_updated_ms, projected_at_ms
  ) VALUES (
    v_mid,
    p_key,
    v_doc,
    COALESCE(NULLIF(v_doc->>'type', ''), 'category'),
    COALESCE(NULLIF(v_doc->>'slug', ''), v_mid::text),
    COALESCE(v_doc->>'name', ''),
    COALESCE(public.ddblog_bigint_or_null(v_doc->>'order'), 0),
    COALESCE(public.ddblog_bigint_or_null(v_doc->>'count'), 0)::integer,
    COALESCE(p_updated_ms, v_now),
    v_now
  )
  ON CONFLICT (mid) DO UPDATE SET
    kv_key = EXCLUDED.kv_key,
    data = EXCLUDED.data,
    type = EXCLUDED.type,
    slug = EXCLUDED.slug,
    name = EXCLUDED.name,
    menu_order = EXCLUDED.menu_order,
    count = EXCLUDED.count,
    kv_updated_ms = EXCLUDED.kv_updated_ms,
    projected_at_ms = EXCLUDED.projected_at_ms;

  RETURN TRUE;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'ddblog metas projection upsert failed for %: %', p_key, SQLERRM;
  RETURN FALSE;
END;
$$;

CREATE OR REPLACE FUNCTION public.ddblog_user_upsert(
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
  v_uid bigint;
  v_now bigint;
BEGIN
  IF p_key IS NULL OR p_key !~ '^user:[^:]+$' THEN
    RETURN FALSE;
  END IF;

  v_doc := public.ddblog_jsonb_or_null(p_value);
  IF v_doc IS NULL OR jsonb_typeof(v_doc) <> 'object' THEN
    RETURN FALSE;
  END IF;

  v_uid := COALESCE(
    public.ddblog_bigint_or_null(v_doc->>'uid'),
    public.ddblog_bigint_or_null(substring(p_key from 6))
  );
  IF v_uid IS NULL THEN
    RETURN FALSE;
  END IF;

  v_now := CAST(EXTRACT(EPOCH FROM clock_timestamp()) * 1000 AS BIGINT);

  INSERT INTO public.users (
    uid, kv_key, data, name, mail, group_name, created_sec,
    kv_updated_ms, projected_at_ms
  ) VALUES (
    v_uid,
    p_key,
    v_doc,
    COALESCE(v_doc->>'name', ''),
    COALESCE(v_doc->>'mail', ''),
    COALESCE(v_doc->>'group', ''),
    COALESCE(public.ddblog_bigint_or_null(v_doc->>'created'), 0),
    COALESCE(p_updated_ms, v_now),
    v_now
  )
  ON CONFLICT (uid) DO UPDATE SET
    kv_key = EXCLUDED.kv_key,
    data = EXCLUDED.data,
    name = EXCLUDED.name,
    mail = EXCLUDED.mail,
    group_name = EXCLUDED.group_name,
    created_sec = EXCLUDED.created_sec,
    kv_updated_ms = EXCLUDED.kv_updated_ms,
    projected_at_ms = EXCLUDED.projected_at_ms;

  RETURN TRUE;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'ddblog users projection upsert failed for %: %', p_key, SQLERRM;
  RETURN FALSE;
END;
$$;

CREATE OR REPLACE FUNCTION public.ddblog_kv_metas_users_sync()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.key ~ '^meta:[^:]+$' THEN
      DELETE FROM public.metas WHERE kv_key = OLD.key;
    ELSIF OLD.key ~ '^user:[^:]+$' THEN
      DELETE FROM public.users WHERE kv_key = OLD.key;
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' AND OLD.key IS DISTINCT FROM NEW.key THEN
    IF OLD.key ~ '^meta:[^:]+$' THEN
      DELETE FROM public.metas WHERE kv_key = OLD.key;
    ELSIF OLD.key ~ '^user:[^:]+$' THEN
      DELETE FROM public.users WHERE kv_key = OLD.key;
    END IF;
  END IF;

  IF NEW.key ~ '^meta:[^:]+$' THEN
    PERFORM public.ddblog_meta_upsert(NEW.key, NEW.value, NEW.updated_at);
  ELSIF NEW.key ~ '^user:[^:]+$' THEN
    PERFORM public.ddblog_user_upsert(NEW.key, NEW.value, NEW.updated_at);
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_kv_metas_users_sync ON public.kv;
CREATE TRIGGER trg_kv_metas_users_sync
AFTER INSERT OR UPDATE OR DELETE ON public.kv
FOR EACH ROW
EXECUTE FUNCTION public.ddblog_kv_metas_users_sync();

-- 首次部署回填历史分类/标签与用户；之后依赖触发器增量同步
DO $$
DECLARE
  v_marker text := 'migration:0006_metas_users_backfilled';
  v_now bigint := CAST(EXTRACT(EPOCH FROM clock_timestamp()) * 1000 AS BIGINT);
BEGIN
  IF EXISTS (SELECT 1 FROM public.kv WHERE key = v_marker) THEN
    RETURN;
  END IF;

  PERFORM public.ddblog_meta_upsert(key, value, updated_at)
  FROM public.kv
  WHERE key ~ '^meta:[^:]+$';

  PERFORM public.ddblog_user_upsert(key, value, updated_at)
  FROM public.kv
  WHERE key ~ '^user:[^:]+$';

  INSERT INTO public.kv(key, value, updated_at)
  VALUES (v_marker, '1', v_now)
  ON CONFLICT (key) DO NOTHING;
END;
$$;