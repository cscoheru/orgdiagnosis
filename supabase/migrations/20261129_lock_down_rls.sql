-- 20261129_lock_down_rls.sql
-- 收回 2026-03-21 为匿名演示放开的 RLS。
--
-- 背景：20260321_fix_rls_for_anonymous.sql 对 projects 及其子表创建了
-- USING (true) 的读写删策略；Supabase anon key 是公开的（会进浏览器 bundle），
-- 这等于任何人都能通过 Supabase REST 直接读写客户项目数据。
--
-- 本迁移只处理实际存在的表（project_outlines/slides/exports 在当前库中不存在，
-- 直接 DROP POLICY 会报 relation does not exist，所以用 DO 块按表存在性跳过）。
--
-- 执行位置：Supabase Dashboard → SQL Editor。
-- 执行前建议先导出备份：Dashboard → Database → Backups，或 pg_dump。
--
-- 回滚：重新执行 20260321_fix_rls_for_anonymous.sql（不推荐，会恢复全开）。

DO $$
DECLARE
  pol record;
  child text;
  children text[] := ARRAY[
    'project_requirements',
    'project_outlines',
    'project_slides',
    'project_exports'
  ];
BEGIN
  -- ── projects：属主可见 ──────────────────────────────────
  IF to_regclass('public.projects') IS NOT NULL THEN
    EXECUTE 'ALTER TABLE public.projects ENABLE ROW LEVEL SECURITY';

    -- 先清掉所有旧策略（包括 Allow read/insert/update/delete）
    FOR pol IN
      SELECT policyname FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'projects'
    LOOP
      EXECUTE format('DROP POLICY %I ON public.projects', pol.policyname);
    END LOOP;

    EXECUTE 'CREATE POLICY projects_select_own ON public.projects
             FOR SELECT USING (auth.uid()::text = created_by)';
    EXECUTE 'CREATE POLICY projects_insert_own ON public.projects
             FOR INSERT WITH CHECK (auth.uid()::text = created_by)';
    EXECUTE 'CREATE POLICY projects_update_own ON public.projects
             FOR UPDATE USING (auth.uid()::text = created_by)
             WITH CHECK (auth.uid()::text = created_by)';
    EXECUTE 'CREATE POLICY projects_delete_own ON public.projects
             FOR DELETE USING (auth.uid()::text = created_by)';
  END IF;

  -- ── 子表：通过 project_id 归属到 projects.created_by ────
  FOREACH child IN ARRAY children LOOP
    IF to_regclass('public.' || child) IS NULL THEN
      CONTINUE;
    END IF;

    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', child);

    FOR pol IN
      SELECT policyname FROM pg_policies
      WHERE schemaname = 'public' AND tablename = child
    LOOP
      EXECUTE format('DROP POLICY %I ON public.%I', pol.policyname, child);
    END LOOP;

    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR SELECT
       USING (EXISTS (SELECT 1 FROM public.projects p
                      WHERE p.id = public.%I.project_id
                        AND p.created_by = auth.uid()::text))',
      child || '_select_own', child, child
    );
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR INSERT
       WITH CHECK (EXISTS (SELECT 1 FROM public.projects p
                           WHERE p.id = public.%I.project_id
                             AND p.created_by = auth.uid()::text))',
      child || '_insert_own', child, child
    );
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR UPDATE
       USING (EXISTS (SELECT 1 FROM public.projects p
                      WHERE p.id = public.%I.project_id
                        AND p.created_by = auth.uid()::text))
       WITH CHECK (EXISTS (SELECT 1 FROM public.projects p
                           WHERE p.id = public.%I.project_id
                             AND p.created_by = auth.uid()::text))',
      child || '_update_own', child, child, child
    );
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR DELETE
       USING (EXISTS (SELECT 1 FROM public.projects p
                      WHERE p.id = public.%I.project_id
                        AND p.created_by = auth.uid()::text))',
      child || '_delete_own', child, child
    );
  END LOOP;
END $$;

-- 执行后验证（应只看到 *_own 策略）：
-- SELECT tablename, policyname, cmd
-- FROM pg_policies
-- WHERE schemaname = 'public'
--   AND tablename IN ('projects','project_requirements',
--                     'project_outlines','project_slides','project_exports')
-- ORDER BY tablename, policyname;
--
-- 再用 anon key 验证（应返回 []）：
-- curl "$SUPABASE_URL/rest/v1/projects?select=id&limit=5" \
--      -H "apikey: $ANON_KEY" -H "Authorization: Bearer $ANON_KEY"
