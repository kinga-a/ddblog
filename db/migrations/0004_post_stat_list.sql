-- ddblog PostgreSQL 浏览/点赞排序 RPC（阶段 4）
--
-- 设计边界：
--   1. 只新增一个只读函数 ddblog_post_list_by_stat(jsonb)，不改 kv / posts 表结构；
--   2. 与 0003 的 ddblog_post_list 筛选口径一致，额外支持 order=views|agree：
--      计数优先取单篇 key stat:<kind>:<cid>，缺失时回落冻结旧全表 stat:<kind>，
--      与 JS getStatsBatch 的取值口径完全一致；
--   3. 排序：计数倒序 → created 倒序 → cid 倒序（与 JS 稳定排序口径一致）；
--   4. 幂等：CREATE OR REPLACE，生产部署可重复执行。

CREATE OR REPLACE FUNCTION public.ddblog_post_list_by_stat(p_query jsonb)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_type        text    := COALESCE(NULLIF(p_query->>'type', ''), 'post');
  v_status      text    := COALESCE(NULLIF(p_query->>'status', ''), 'publish');
  v_all_status  boolean := COALESCE((p_query->>'allStatus')::boolean, FALSE);
  v_category    bigint  := public.ddblog_bigint_or_null(p_query->>'categoryMid');
  v_tag         bigint  := public.ddblog_bigint_or_null(p_query->>'tagMid');
  v_author      bigint  := public.ddblog_bigint_or_null(p_query->>'authorId');
  v_keywords    text    := NULLIF(p_query->>'keywords', '');
  v_kind        text    := CASE WHEN p_query->>'order' = 'agree' THEN 'agree' ELSE 'views' END;
  v_page        integer := GREATEST(1, COALESCE((p_query->>'page')::integer, 1));
  v_page_size   integer := LEAST(100, GREATEST(1, COALESCE((p_query->>'pageSize')::integer, 10)));
  v_from        bigint  := public.ddblog_bigint_or_null(p_query->>'createdFrom');
  v_to          bigint  := public.ddblog_bigint_or_null(p_query->>'createdTo');
  v_legacy      jsonb;
  v_total       bigint;
  v_rows        jsonb;
BEGIN
  IF v_keywords IS NOT NULL THEN
    v_keywords := replace(replace(replace(v_keywords, '\', '\\'), '%', '\%'), '_', '\_');
  END IF;

  -- 旧全表只读一次；单篇 key 在排序表达式里按 kv 主键点查
  SELECT COALESCE(public.ddblog_jsonb_or_null(value), '{}'::jsonb) INTO v_legacy
  FROM public.kv WHERE key = 'stat:' || v_kind;
  v_legacy := COALESCE(v_legacy, '{}'::jsonb);
  IF jsonb_typeof(v_legacy) <> 'object' THEN
    v_legacy := '{}'::jsonb;
  END IF;

  SELECT count(*) INTO v_total
  FROM public.posts p
  WHERE p.type = v_type
    AND (v_all_status OR p.status = v_status)
    AND (v_category IS NULL OR p.category_ids @> to_jsonb(v_category))
    AND (v_tag IS NULL OR p.tag_ids @> to_jsonb(v_tag))
    AND (v_author IS NULL OR p.author_id = v_author)
    AND (v_from IS NULL OR p.created_sec >= v_from)
    AND (v_to IS NULL OR p.created_sec < v_to)
    AND (v_keywords IS NULL OR p.title ILIKE '%' || v_keywords || '%');

  SELECT COALESCE(jsonb_agg(t.data ORDER BY t.rn), '[]'::jsonb) INTO v_rows
  FROM (
    SELECT p.data, row_number() OVER (
      ORDER BY s.val DESC, p.created_sec DESC, p.cid DESC
    ) AS rn
    FROM public.posts p
    CROSS JOIN LATERAL (
      SELECT COALESCE(
        public.ddblog_bigint_or_null((
          SELECT k.value FROM public.kv k
          WHERE k.key = 'stat:' || v_kind || ':' || p.cid::text
        )),
        public.ddblog_bigint_or_null(v_legacy->>(p.cid::text)),
        0
      ) AS val
    ) s
    WHERE p.type = v_type
      AND (v_all_status OR p.status = v_status)
      AND (v_category IS NULL OR p.category_ids @> to_jsonb(v_category))
      AND (v_tag IS NULL OR p.tag_ids @> to_jsonb(v_tag))
      AND (v_author IS NULL OR p.author_id = v_author)
      AND (v_from IS NULL OR p.created_sec >= v_from)
      AND (v_to IS NULL OR p.created_sec < v_to)
      AND (v_keywords IS NULL OR p.title ILIKE '%' || v_keywords || '%')
    ORDER BY s.val DESC, p.created_sec DESC, p.cid DESC
    LIMIT v_page_size
    OFFSET (v_page - 1) * v_page_size
  ) t;

  RETURN jsonb_build_object('total', v_total, 'rows', v_rows);
END;
$$;