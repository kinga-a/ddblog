-- ddblog PostgreSQL 文章列表查询 RPC（阶段 3）
--
-- 设计边界：
--   1. 只新增一个只读函数 ddblog_post_list(jsonb)，不改 kv / posts 表结构，不回填；
--   2. 筛选、排序、分页、计数在 PG 内完成，返回 { total, rows:[完整文档...] }；
--      摘要/封面等派生字段仍由 JS #indexEntry() 计算，保证与 KV 索引口径一致；
--   3. 年月过滤由 JS 换算成 created_from / created_to（epoch 秒，半开区间），
--      避免 SQL 与边缘运行时区不一致；
--   4. 幂等：CREATE OR REPLACE，生产部署可重复执行。

CREATE OR REPLACE FUNCTION public.ddblog_post_list(p_query jsonb)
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
  v_order       text    := COALESCE(NULLIF(p_query->>'order', ''), 'created');
  v_page        integer := GREATEST(1, COALESCE((p_query->>'page')::integer, 1));
  v_page_size   integer := LEAST(100, GREATEST(1, COALESCE((p_query->>'pageSize')::integer, 10)));
  v_from        bigint  := public.ddblog_bigint_or_null(p_query->>'createdFrom');
  v_to          bigint  := public.ddblog_bigint_or_null(p_query->>'createdTo');
  v_total       bigint;
  v_rows        jsonb;
BEGIN
  -- 关键词与 JS 口径一致：标题小写包含匹配；转义 LIKE 通配符
  IF v_keywords IS NOT NULL THEN
    v_keywords := replace(replace(replace(v_keywords, '\', '\\'), '%', '\%'), '_', '\_');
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
      ORDER BY
        CASE WHEN v_order = 'order' THEN p.menu_order END ASC,
        CASE WHEN v_order = 'commentsNum' THEN p.comment_count END DESC,
        p.created_sec DESC,
        p.cid DESC
    ) AS rn
    FROM public.posts p
    WHERE p.type = v_type
      AND (v_all_status OR p.status = v_status)
      AND (v_category IS NULL OR p.category_ids @> to_jsonb(v_category))
      AND (v_tag IS NULL OR p.tag_ids @> to_jsonb(v_tag))
      AND (v_author IS NULL OR p.author_id = v_author)
      AND (v_from IS NULL OR p.created_sec >= v_from)
      AND (v_to IS NULL OR p.created_sec < v_to)
      AND (v_keywords IS NULL OR p.title ILIKE '%' || v_keywords || '%')
    ORDER BY
      CASE WHEN v_order = 'order' THEN p.menu_order END ASC,
      CASE WHEN v_order = 'commentsNum' THEN p.comment_count END DESC,
      p.created_sec DESC,
      p.cid DESC
    LIMIT v_page_size
    OFFSET (v_page - 1) * v_page_size
  ) t;

  RETURN jsonb_build_object('total', v_total, 'rows', v_rows);
END;
$$;