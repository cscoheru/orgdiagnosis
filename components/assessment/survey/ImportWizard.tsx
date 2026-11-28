'use client';

import { useRef, useState } from 'react';
import { createSurvey, deleteSurvey, updateSurvey } from '@/lib/api/assessment-api';
import { applyDocxImport, previewDocxImport } from '@/lib/api/survey-tools-api';
import type { ImportPreview, SurveyIdentityField, SurveyNumbering } from '@/types/survey';

interface Props {
  projectId: string;
  /** create: 新建问卷后导入；reimport: 覆盖当前问卷的题目与量表 */
  mode?: 'create' | 'reimport';
  surveyKey?: string;
  /** 重新导入时沿用当前设置，避免用户没动它也把题号口径悄悄改掉 */
  initialNumbering?: SurveyNumbering;
  onDone: (surveyKey: string) => void;
  onCancel?: () => void;
}

const IDENTITY_PRESETS: SurveyIdentityField[] = [
  { id: 'department', label: '所在部门', required: true },
  { id: 'level', label: '职级', required: false, options: ['高层', '中层', '基层'] },
  { id: 'tenure', label: '司龄', required: false, options: ['1 年以内', '1-3 年', '3-5 年', '5-10 年', '10 年以上'] },
];

export default function ImportWizard({
  projectId, mode = 'create', surveyKey, initialNumbering, onDone, onCancel,
}: Props) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [title, setTitle] = useState('');
  const [anonymous, setAnonymous] = useState(false);
  const [deadline, setDeadline] = useState('');
  const [numbering, setNumbering] = useState<SurveyNumbering>(initialNumbering || 'sequential');
  const [identityIds, setIdentityIds] = useState<string[]>(['department']);
  const [busy, setBusy] = useState(false);
  const [parsing, setParsing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 题组抬头不是题：页面上报的题数要和填写页、统计口径一致
  const realQuestionCount = (preview?.questions || []).filter((q) => !q.is_group_heading).length;
  const headingCount = (preview?.questions || []).filter((q) => q.is_group_heading).length;

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.docx')) {
      setError('只支持 .docx；旧版 .doc 请先在 Word 中另存为 .docx');
      return;
    }
    setParsing(true);
    setError(null);
    try {
      const data = await previewDocxImport(file);
      setPreview(data);
      setTitle(data.title || file.name.replace(/\.docx$/i, ''));
    } catch (e) {
      setError(e instanceof Error ? e.message : '解析失败');
    } finally {
      setParsing(false);
    }
  };

  const handleSave = async () => {
    if (!preview) return;
    if (!title.trim()) {
      setError('请填写问卷标题');
      return;
    }
    setBusy(true);
    setError(null);
    let createdKey = '';
    try {
      const payload = { ...preview, title: title.trim(), numbering };
      let key = surveyKey || '';

      // 只在真的没有问卷 key 时才新建。空问卷（还没导入题目）也有 key，
      // 按 mode 判断会在「题目与量表」页签里反复新建问卷，用户永远走不出向导。
      if (!key) {
        const created = await createSurvey(projectId, title.trim(), 'custom', {
          description: preview.intro.join('\n'),
          anonymous,
          deadline: deadline || undefined,
        });
        key = created.survey._key;
        createdKey = key;
      }

      try {
        await applyDocxImport(key, payload);
      } catch (inner) {
        // 题目没写进去的空问卷留在列表里只会增加误点，直接清掉
        if (createdKey) await deleteSurvey(createdKey).catch(() => {});
        throw inner;
      }

      const collectIdentity = anonymous
        ? IDENTITY_PRESETS.filter((f) => identityIds.includes(f.id))
        : [];
      if (anonymous || deadline) {
        await updateSurvey(key, {
          ...(anonymous ? { anonymous: true, collect_identity: collectIdentity } : {}),
          ...(deadline ? { deadline } : {}),
        });
      }

      onDone(key);
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败');
    } finally {
      setBusy(false);
    }
  };

  // ── 第一步：选文件 ──
  if (!preview) {
    return (
      <div className="bg-white border border-gray-200 rounded-xl p-6">
        <h3 className="text-sm font-semibold text-gray-900">导入 Word 问卷</h3>
        <p className="text-xs text-gray-500 mt-1 leading-relaxed">
          上传 .docx 后会先解析成题目和量表初稿，<span className="font-medium text-gray-700">预览确认后才写入问卷</span>。
          红色字体的内部批注不会被导入。
        </p>

        <label
          className={`mt-4 flex flex-col items-center justify-center gap-2 border-2 border-dashed rounded-xl px-4 py-10 cursor-pointer transition-colors ${
            parsing ? 'border-gray-200 bg-gray-50' : 'border-gray-300 hover:border-[#1C1C1C] hover:bg-gray-50'
          }`}
        >
          <input
            ref={fileRef}
            type="file"
            accept=".docx"
            className="hidden"
            onChange={(e) => handleFile(e.target.files?.[0])}
          />
          <span className="text-sm text-gray-700">{parsing ? '正在解析…' : '点击选择 .docx 文件'}</span>
          <span className="text-xs text-gray-400">单个文件不超过 15MB</span>
        </label>

        {error && <p className="mt-3 text-xs text-[#B23A2E]">{error}</p>}

        {onCancel && (
          <div className="mt-4 flex justify-end">
            <button onClick={onCancel} className="px-4 py-2 text-sm border border-gray-200 rounded-lg">
              取消
            </button>
          </div>
        )}
      </div>
    );
  }

  // ── 第二步：预览确认 ──
  const scale = preview.scoring_model;
  const confidencePct = Math.round(preview.confidence * 100);
  const bySection = new Map<string, typeof preview.questions>();
  for (const q of preview.questions) {
    const sid = q.section_id || '';
    if (!bySection.has(sid)) bySection.set(sid, []);
    bySection.get(sid)!.push(q);
  }

  return (
    <div className="space-y-4">
      <div className="bg-white border border-gray-200 rounded-xl p-5">
        <div className="flex items-start justify-between gap-4">
          <div className="flex-1">
            <label className="block text-xs text-gray-500 mb-1">问卷标题</label>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full text-sm font-medium border border-gray-200 rounded-lg px-3 py-2"
            />
          </div>
          <button
            onClick={() => { setPreview(null); setError(null); if (fileRef.current) fileRef.current.value = ''; }}
            className="mt-5 text-xs text-gray-500 hover:text-gray-800 whitespace-nowrap"
          >
            换一个文件
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-4">
          <Stat label="题目" value={`${preview.stats.questions ?? realQuestionCount}`} />
          <Stat label="章节" value={`${preview.sections.length}`} />
          <Stat label="量表维度" value={`${scale.dimensions.length}`} />
          <Stat label="识别率" value={`${confidencePct}%`} tone={confidencePct >= 90 ? 'ok' : 'warn'} />
        </div>

        {mode === 'create' && (
          <div className="mt-5 space-y-3 border-t border-gray-100 pt-4">
            <div>
              <span className="block text-xs text-gray-500 mb-2">发放方式</span>
              <div className="grid sm:grid-cols-2 gap-2">
                <ModeCard
                  active={!anonymous}
                  onClick={() => setAnonymous(false)}
                  title="署名"
                  desc="导入名单后每人一条链接，可追踪到人"
                />
                <ModeCard
                  active={anonymous}
                  onClick={() => setAnonymous(true)}
                  title="匿名"
                  desc="一个共享链接，只做整体与分组统计"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-4">
              <label className="flex items-center gap-2 text-xs text-gray-600">
                截止日期
                <input
                  type="date"
                  value={deadline}
                  onChange={(e) => setDeadline(e.target.value)}
                  className="border border-gray-200 rounded-lg px-2 py-1.5 text-sm"
                />
              </label>
            </div>

            {anonymous && (
              <div>
                <span className="block text-xs text-gray-500 mb-1">
                  匿名模式下可收集的分组信息（仅用于分层统计，不与其他内容对应）
                </span>
                <div className="flex flex-wrap gap-3">
                  {IDENTITY_PRESETS.map((field) => (
                    <label key={field.id} className="flex items-center gap-1.5 text-xs text-gray-600">
                      <input
                        type="checkbox"
                        checked={identityIds.includes(field.id)}
                        onChange={(e) =>
                          setIdentityIds((prev) =>
                            e.target.checked ? [...prev, field.id] : prev.filter((id) => id !== field.id),
                          )
                        }
                        className="accent-[#1C1C1C]"
                      />
                      {field.label}
                    </label>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Word 里的 A1/A2 是作者分类用的，受访者未必需要看到 */}
        <div className="mt-5 space-y-2 border-t border-gray-100 pt-4">
          <span className="block text-xs text-gray-500">填写页题号</span>
          <div className="grid sm:grid-cols-2 gap-2">
            <ModeCard
              active={numbering === 'sequential'}
              onClick={() => setNumbering('sequential')}
              title="连续编号"
              desc="显示 1、2、3…，不露 A1/A2 这类内部编号"
            />
            <ModeCard
              active={numbering === 'original'}
              onClick={() => setNumbering('original')}
              title="保留原题号"
              desc="显示 Word 里的 A1、A2、F9a，方便和底稿逐条对照"
            />
          </div>
          <p className="text-xs text-gray-400 leading-relaxed">
            只影响填写页怎么编号。题目 id 不变，分支条件、量表和已收作答都不受影响，之后也能在题目编辑器里改。
          </p>
        </div>
      </div>

      {preview.warnings.length > 0 && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4">
          <p className="text-xs font-medium text-amber-800 mb-1">
            导入前请人工核对以下 {preview.warnings.length} 处
          </p>
          <ul className="space-y-1">
            {preview.warnings.map((w, i) => (
              <li key={i} className="text-xs text-amber-700 leading-relaxed">· {w}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="bg-white border border-gray-200 rounded-xl p-5">
        <div className="flex items-center justify-between mb-3">
          <h4 className="text-sm font-semibold text-gray-900">量表初稿</h4>
          <span className="text-xs text-gray-400">保存后仍可人工调整</span>
        </div>
        <div className="space-y-2">
          {scale.dimensions.map((dim) => (
            <div key={dim.key} className="flex items-center gap-3 text-xs py-1 border-b border-gray-50 last:border-0">
              <span className="text-gray-800 font-medium flex-1">{dim.name}</span>
              <span className="text-gray-400">{dim.questions.length} 题</span>
              <span className={`px-2 py-0.5 rounded-full ${
                dim.method === 'mean' ? 'bg-gray-100 text-gray-600' : 'bg-indigo-50 text-indigo-600'
              }`}>
                {dim.method === 'mean' ? `均值 / 反向 ${dim.reverse?.length || 0}` : '分布'}
              </span>
            </div>
          ))}
          {scale.dimensions.length === 0 && (
            <p className="text-xs text-amber-700">未生成任何维度，请保存后手工配置或调整题型。</p>
          )}
        </div>
        {scale.indicators.length > 0 && (
          <p className="text-xs text-gray-400 mt-3">
            另有 {scale.indicators.length} 个普及率/不清楚占比指标、{scale.segments.length} 个分组口径。
          </p>
        )}
      </div>

      <div className="bg-white border border-gray-200 rounded-xl p-5">
        <div className="flex items-center justify-between mb-3">
          <h4 className="text-sm font-semibold text-gray-900">题目结构</h4>
          <span className="text-xs text-gray-400">
            {realQuestionCount} 题
            {headingCount > 0 ? ` + ${headingCount} 个题组标题` : ''} / {preview.sections.length} 节
          </span>
        </div>
        <div className="max-h-72 overflow-y-auto space-y-3 pr-1">
          {preview.sections.map((section) => {
            const items = bySection.get(section.id) || [];
            return (
              <div key={section.id}>
                <p className="text-xs font-medium text-gray-700">
                  {section.title} <span className="text-gray-400 font-normal">({items.length})</span>
                </p>
                <ul className="mt-1 space-y-0.5">
                  {items.map((q) => (
                    <li key={q.id} className="text-xs text-gray-500 leading-relaxed">
                      <span className="font-mono text-gray-400 mr-1">{q.id}</span>
                      {q.title}
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
      </div>

      {error && <p className="text-xs text-[#B23A2E]">{error}</p>}

      <div className="flex justify-end gap-3">
        {onCancel && (
          <button onClick={onCancel} className="px-4 py-2 text-sm border border-gray-200 rounded-lg">
            取消
          </button>
        )}
        <button
          onClick={handleSave}
          disabled={busy}
          className="px-5 py-2 text-sm bg-[#1C1C1C] text-white rounded-lg hover:bg-black disabled:opacity-50"
        >
          {busy ? '保存中…' : mode === 'reimport' ? '覆盖当前问卷' : '保存并进入问卷'}
        </button>
      </div>
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: 'ok' | 'warn' }) {
  const color = tone === 'warn' ? 'text-[#B23A2E]' : 'text-gray-900';
  return (
    <div className="bg-gray-50 rounded-lg px-3 py-2">
      <div className={`text-lg font-semibold ${color}`}>{value}</div>
      <div className="text-xs text-gray-400">{label}</div>
    </div>
  );
}

function ModeCard({
  active, onClick, title, desc,
}: { active: boolean; onClick: () => void; title: string; desc: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`text-left rounded-lg border px-3 py-2 transition-colors ${
        active ? 'border-[#1C1C1C] bg-gray-50' : 'border-gray-200 hover:border-gray-300'
      }`}
    >
      <span className="block text-sm font-medium text-gray-900">{title}</span>
      <span className="block text-xs text-gray-500 mt-0.5">{desc}</span>
    </button>
  );
}
