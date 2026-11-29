-- 20261129_lock_down_rls.sql
-- 收回 2026-03-21 为匿名演示放开的 RLS。
--
-- 背景：20260321_fix_rls_for_anonymous.sql 对 projects 及其子表创建了
-- USING (true) 的读写删策略；Supabase anon key 是公开的（会进浏览器 bundle），
-- 这等于任何人都能通过 Supabase REST 直接读写客户项目数据。
--
-- 本迁移恢复“只有项目属主可见”的策略。执行前请确认：
--   1. 后端不再用 anon key 直接访问这些表（当前项目数据在 SQLite，满足）；
--   2. 如仍有匿名 localStorage 项目依赖这些表，先迁移数据，否则会看不到旧行；
--   3. 执行后轮换 anon key（Supabase Dashboard → Settings → API）。
--
-- 回滚：见文件末尾注释。

-- ── projects ─────────────────────────────────────────────
DROP POLICY IF EXISTS "Allow read access" ON projects;
DROP POLICY IF EXISTS "Allow insert access" ON projects;
DROP POLICY IF EXISTS "Allow update access" ON projects;
DROP POLICY IF EXISTS "Allow delete access" ON projects;

CREATE POLICY "projects_select_own" ON projects
    FOR SELECT USING (auth.uid() = created_by);
CREATE POLICY "projects_insert_own" ON projects
    FOR INSERT WITH CHECK (auth.uid() = created_by);
CREATE POLICY "projects_update_own" ON projects
    FOR UPDATE USING (auth.uid() = created_by)
    WITH CHECK (auth.uid() = created_by);
CREATE POLICY "projects_delete_own" ON projects
    FOR DELETE USING (auth.uid() = created_by);

-- ── child tables ─────────────────────────────────────────
-- 子表通过 project_id 归属到 projects.created_by。
DROP POLICY IF EXISTS "Allow requirements read" ON project_requirements;
DROP POLICY IF EXISTS "Allow requirements insert" ON project_requirements;
DROP POLICY IF EXISTS "Allow requirements update" ON project_requirements;
DROP POLICY IF EXISTS "Allow requirements delete" ON project_requirements;
DROP POLICY IF EXISTS "Allow outlines read" ON project_outlines;
DROP POLICY IF EXISTS "Allow outlines insert" ON project_outlines;
DROP POLICY IF EXISTS "Allow outlines update" ON project_outlines;
DROP POLICY IF EXISTS "Allow outlines delete" ON project_outlines;
DROP POLICY IF EXISTS "Allow slides read" ON project_slides;
DROP POLICY IF EXISTS "Allow slides insert" ON project_slides;
DROP POLICY IF EXISTS "Allow slides update" ON project_slides;
DROP POLICY IF EXISTS "Allow slides delete" ON project_slides;
DROP POLICY IF EXISTS "Allow exports read" ON project_exports;
DROP POLICY IF EXISTS "Allow exports insert" ON project_exports;
DROP POLICY IF EXISTS "Allow exports update" ON project_exports;
DROP POLICY IF EXISTS "Allow exports delete" ON project_exports;

CREATE POLICY "requirements_select_own" ON project_requirements FOR SELECT
    USING (EXISTS (SELECT 1 FROM projects p
                   WHERE p.id = project_requirements.project_id
                     AND p.created_by = auth.uid()));
CREATE POLICY "requirements_insert_own" ON project_requirements FOR INSERT
    WITH CHECK (EXISTS (SELECT 1 FROM projects p
                        WHERE p.id = project_requirements.project_id
                          AND p.created_by = auth.uid()));
CREATE POLICY "requirements_update_own" ON project_requirements FOR UPDATE
    USING (EXISTS (SELECT 1 FROM projects p
                   WHERE p.id = project_requirements.project_id
                     AND p.created_by = auth.uid()))
    WITH CHECK (EXISTS (SELECT 1 FROM projects p
                        WHERE p.id = project_requirements.project_id
                          AND p.created_by = auth.uid()));
CREATE POLICY "requirements_delete_own" ON project_requirements FOR DELETE
    USING (EXISTS (SELECT 1 FROM projects p
                   WHERE p.id = project_requirements.project_id
                     AND p.created_by = auth.uid()));

CREATE POLICY "outlines_select_own" ON project_outlines FOR SELECT
    USING (EXISTS (SELECT 1 FROM projects p
                   WHERE p.id = project_outlines.project_id
                     AND p.created_by = auth.uid()));
CREATE POLICY "outlines_insert_own" ON project_outlines FOR INSERT
    WITH CHECK (EXISTS (SELECT 1 FROM projects p
                        WHERE p.id = project_outlines.project_id
                          AND p.created_by = auth.uid()));
CREATE POLICY "outlines_update_own" ON project_outlines FOR UPDATE
    USING (EXISTS (SELECT 1 FROM projects p
                   WHERE p.id = project_outlines.project_id
                     AND p.created_by = auth.uid()))
    WITH CHECK (EXISTS (SELECT 1 FROM projects p
                        WHERE p.id = project_outlines.project_id
                          AND p.created_by = auth.uid()));
CREATE POLICY "outlines_delete_own" ON project_outlines FOR DELETE
    USING (EXISTS (SELECT 1 FROM projects p
                   WHERE p.id = project_outlines.project_id
                     AND p.created_by = auth.uid()));

CREATE POLICY "slides_select_own" ON project_slides FOR SELECT
    USING (EXISTS (SELECT 1 FROM projects p
                   WHERE p.id = project_slides.project_id
                     AND p.created_by = auth.uid()));
CREATE POLICY "slides_insert_own" ON project_slides FOR INSERT
    WITH CHECK (EXISTS (SELECT 1 FROM projects p
                        WHERE p.id = project_slides.project_id
                          AND p.created_by = auth.uid()));
CREATE POLICY "slides_update_own" ON project_slides FOR UPDATE
    USING (EXISTS (SELECT 1 FROM projects p
                   WHERE p.id = project_slides.project_id
                     AND p.created_by = auth.uid()))
    WITH CHECK (EXISTS (SELECT 1 FROM projects p
                        WHERE p.id = project_slides.project_id
                          AND p.created_by = auth.uid()));
CREATE POLICY "slides_delete_own" ON project_slides FOR DELETE
    USING (EXISTS (SELECT 1 FROM projects p
                   WHERE p.id = project_slides.project_id
                     AND p.created_by = auth.uid()));

CREATE POLICY "exports_select_own" ON project_exports FOR SELECT
    USING (EXISTS (SELECT 1 FROM projects p
                   WHERE p.id = project_exports.project_id
                     AND p.created_by = auth.uid()));
CREATE POLICY "exports_insert_own" ON project_exports FOR INSERT
    WITH CHECK (EXISTS (SELECT 1 FROM projects p
                        WHERE p.id = project_exports.project_id
                          AND p.created_by = auth.uid()));
CREATE POLICY "exports_update_own" ON project_exports FOR UPDATE
    USING (EXISTS (SELECT 1 FROM projects p
                   WHERE p.id = project_exports.project_id
                     AND p.created_by = auth.uid()))
    WITH CHECK (EXISTS (SELECT 1 FROM projects p
                        WHERE p.id = project_exports.project_id
                          AND p.created_by = auth.uid()));
CREATE POLICY "exports_delete_own" ON project_exports FOR DELETE
    USING (EXISTS (SELECT 1 FROM projects p
                   WHERE p.id = project_exports.project_id
                     AND p.created_by = auth.uid()));

-- 回滚：重新执行 20260321_fix_rls_for_anonymous.sql（不推荐，会恢复全开）。
