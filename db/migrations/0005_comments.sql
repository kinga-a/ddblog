-- ddblog PostgreSQL 评论关系投影（阶段 5）
--
-- 设计边界：
--   1. public.kv 仍是权威文档存储；public.comments 由触发器从 cmt:<coid> 同步；
--   2. 读路径（文章评论、后台评论管理、侧栏最新回复）优先走 ddblog_comment_list RPC，
--      RPC 异常时 JS 回退 idx:cmts + 批量读，写入与备份格式不变；
--   3. 排序口径与 JS 一致：
--      - cid 模式：created 升序（同秒按 coid 升序，对应索引插入顺序）；
--      - all 模式：created 倒序（同秒按 coid 升序，稳定排序保留先插入者在前）；
--      - recent 模式：先取最新 N 条，再在其中过滤 approved（与 JS 先 slice 后 filter 一致）；
--   4. 幂等：DDL/函数/触发器可重复执行；回填由 kv 标记 migration:0005 保证只跑一次。

CREATE TABLE IF NOT EXISTS public.comments (
  coid             BIGINT PRIMARY KEY,
  kv_key           TEXT NOT NULL UNIQUE,
  data             JSONB NOT NULL,
  cid              BIGINT NOT NULL,
  status           TEXT NOT NULL DEFAULT 'approved',
  created_sec      BIGINT NOT NULL DEFAULT 0,
  parent_id        BIGINT NOT NULL DEFAULT 0,
  author           TEXT NOT NULL DEFAULT '',
  kv_updated_ms    BIGINT NOT NULL DEFAULT 0,
  projected_at_ms  BIGINT NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_comments_cid_status_created
  ON public.comments (cid, status, created_sec);

CREATE INDEX IF NOT EXISTS idx_comments_status_created
  ON public.comments (status, created_sec DESC);

CREATE INDEX IF NOT EXISTS idx_comments_created
  ON public.comments (created_sec DESC);

ALTER TABLE public.comments ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.ddblog_comment_upsert(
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
  v_coid bigint;
  v_cid bigint;
  v_now bigint;
BEGIN
  IF p_key IS NULL OR p_key !~ '^cmt:[^:]+$' THEN
    RETURN FALSE;
  END IF;

  v_doc := public.ddblog_jsonb_or_null(p_value);
  IF v_doc IS NULL OR jsonb_typeof(v_doc) <> 'object' THEN
    RETURN FALSE;
  END IF;

  v_coid := COALESCE(
    public.ddblog_bigint_or_null(v_doc->>'coid'),
    public.ddblog_bigint_or_null(substring(p_key from 5))
  );
  v_cid := public.ddblog_bigint_or_null(v_doc->>'cid');
  IF v_coid IS NULL OR v_cid IS NULL THEN
    RETURN FALSE;
  END IF;

  v_now := CAST(EXTRACT(EPOCH FROM clock_timestamp()) * 1000 AS BIGINT);

  INSERT INTO public.comments (
    coid, kv_key, data, cid, status, created_sec, parent_id, author,
    kv_updated_ms, projected_at_ms
  ) VALUES (
    v_coid,
    p_key,
    v_doc,
    v_cid,
    COALESCE(NULLIF(v_doc->>'status', ''), 'approved'),
    COALESCE(public.ddblog_bigint_or_null(v_doc->>'created'), 0),
    COALESCE(public.ddblog_bigint_or_null(v_doc->>'parent'), 0),
    COALESCE(v_doc->>'author', ''),
    COALESCE(p_updated_ms, v_now),
    v_now
  )
  ON CONFLICT (coid) DO UPDATE SET
    kv_key = EXCLUDED.kv_key,
    data = EXCLUDED.data,
    cid = EXCLUDED.cid,
    status = EXCLUDED.status,
    created_sec = EXCLUDED.created_sec,
    parent_id = EXCLUDED.parent_id,
    author = EXCLUDED.author,
    kv_updated_ms = EXCLUDED.kv_updated_ms,
    projected_at_ms = EXCLUDED.projected_at_ms;

  RETURN TRUE;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'ddblog comments projection upsert failed for %: %', p_key, SQLERRM;
  RETURN FALSE;
END;
$$;

CREATE OR REPLACE FUNCTION public.ddblog_kv_comments_sync()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.key ~ '^cmt:[^:]+$' THEN
      DELETE FROM public.comments WHERE kv_key = OLD.key;
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE'
     AND OLD.key IS DISTINCT FROM NEW.key
     AND OLD.key ~ '^cmt:[^:]+$' THEN
    DELETE FROM public.comments WHERE kv_key = OLD.key;
  END IF;

  IF NEW.key ~ '^cmt:[^:]+$' THEN
    PERFORM public.ddblog_comment_upsert(NEW.key, NEW.value, NEW.updated_at);
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_kv_comments_sync ON public.kv;
CREATE TRIGGER trg_kv_comments_sync
AFTER INSERT OR UPDATE OR DELETE ON public.kv
FOR EACH ROW
EXECUTE FUNCTION public.ddblog_kv_comments_sync();

-- 只读列表 RPC：mode = cid | all | recent
CREATE OR REPLACE FUNCTION public.ddblog_comment_list(p_query jsonb)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_mode      text    := COALESCE(NULLIF(p_query->>'mode', ''), 'all');
  v_cid       bigint  := public.ddblog_bigint_or_null(p_query->>'cid');
  v_status    text    := NULLIF(p_query->>'status', '');
  v_page      integer := GREATEST(1, COALESCE((p_query->>'page')::integer, 1));
  v_page_size integer := LEAST(100, GREATEST(1, COALESCE((p_query->>'pageSize')::integer, 20)));
  v_limit     integer := LEAST(50, GREATEST(1, COALESCE((p_query->>'limit')::integer, 5)));
  v_total     bigint;
  v_rows      jsonb;
BEGIN
  IF v_mode = 'cid' THEN
    IF v_cid IS NULL THEN
      RETURN jsonb_build_object('total', 0, 'rows', '[]'::jsonb);
    END IF;
    SELECT count(*), COALESCE(jsonb_agg(c.data ORDER BY c.created_sec ASC, c.coid ASC), '[]'::jsonb)
      INTO v_total, v_rows
    FROM public.comments c
    WHERE c.cid = v_cid AND c.status = 'approved';

  ELSIF v_mode = 'recent' THEN
    -- 与 JS recentComments 一致：先按时间取最新 N 条，再过滤 approved
    SELECT count(*), COALESCE(jsonb_agg(t.data ORDER BY t.created_sec DESC, t.coid ASC), '[]'::jsonb)
      INTO v_total, v_rows
    FROM (
      SELECT c.data, c.created_sec, c.coid, c.status
      FROM public.comments c
      ORDER BY c.created_sec DESC, c.coid ASC
      LIMIT v_limit
    ) t
    WHERE t.status = 'approved';

  ELSE
    SELECT count(*) INTO v_total
    FROM public.comments c
    WHERE (v_status IS NULL OR c.status = v_status);

    SELECT COALESCE(jsonb_agg(t.data ORDER BY t.rn), '[]'::jsonb) INTO v_rows
    FROM (
      SELECT c.data, row_number() OVER (ORDER BY c.created_sec DESC, c.coid ASC) AS rn
      FROM public.comments c
      WHERE (v_status IS NULL OR c.status = v_status)
      ORDER BY c.created_sec DESC, c.coid ASC
      LIMIT v_page_size
      OFFSET (v_page - 1) * v_page_size
    ) t;
  END IF;

  RETURN jsonb_build_object('total', COALESCE(v_total, 0), 'rows', COALESCE(v_rows, '[]'::jsonb));
END;
$$;

-- 首次部署回填历史评论；之后依赖触发器增量同步
DO $$
DECLARE
  v_marker text := 'migration:0005_comments_backfilled';
  v_now bigint := CAST(EXTRACT(EPOCH FROM clock_timestamp()) * 1000 AS BIGINT);
BEGIN
  IF EXISTS (SELECT 1 FROM public.kv WHERE key = v_marker) THEN
    RETURN;
  END IF;

  PERFORM public.ddblog_comment_upsert(key, value, updated_at)
  FROM public.kv
  WHERE key ~ '^cmt:[^:]+$';

  INSERT INTO public.kv(key, value, updated_at)
  VALUES (v_marker, '1', v_now)
  ON CONFLICT (key) DO NOTHING;
END;
$$;