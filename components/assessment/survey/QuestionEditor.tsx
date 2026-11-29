'use client';

import { useMemo, useState } from 'react';
import { updateSurvey } from '@/lib/api/assessment-api';
import { updateQuestions } from '@/lib/api/survey-tools-api';
import type { QuestionType, SurveyNumbering, SurveyQuestion, SurveySection } from '@/types/survey';

interface Props {
  surveyKey: string;
  questions: SurveyQuestion[];
  sections: SurveySection[];
  numbering?: SurveyNumbering;
  /** 发布/关闭状态下只读：题目结构已锁定，要改先取消发布回草稿 */
  readOnly?: boolean;
  onSaved: (questions: SurveyQuestion[], sections: SurveySection[]) => void;
  /** 题号设置写库成功后通知父级重新拉取，否则切换页签重挂载会读回旧值 */
  onNumberingSaved?: () => void;
}

const TYPE_LABELS: Record<QuestionType, string> = {
  single: '单选',
  multi: '多选',
  matrix: '矩阵',
  rank: '排序',
  text: '主观题',
  gate: '甄别题',
  scale: '量表题',
};

const EDITABLE_TYPES: QuestionType[] = ['single', 'multi', 'matrix', 'rank', 'text', 'gate', 'scale'];
const OPTION_TYPES: QuestionType[] = ['single', 'multi', 'rank', 'gate', 'scale'];

/** 选项值一旦生成就保持稳定：量表维度和反向计分都按 value 引用，改字只改 label。 */
function nextOptionValue(prefix: string, taken: Set<string>): string {
  let i = 1;
  while (taken.has(`${prefix}${i}`)) i += 1;
  return `${prefix}${i}`;
}

export default function QuestionEditor({
  surveyKey, questions, sections, numbering: initialNumbering = 'sequential',
  readOnly = false,
  onSaved, onNumberingSaved,
}: Props) {
  const [draft, setDraft] = useState<SurveyQuestion[]>(questions);
  const [sectionDraft, setSectionDraft] = useState<SurveySection[]>(sections);
  const [openId, setOpenId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [numbering, setNumbering] = useState<SurveyNumbering>(initialNumbering);
  const [numberingSaving, setNumberingSaving] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const changeNumbering = async (next: SurveyNumbering) => {
    // 连点两下时两个 PATCH 会各自绝对赋值，谁后到谁算，界面和库里就可能对不上
    if (next === numbering || numberingSaving) return;
    const previous = numbering;
    setNumbering(next);
    setNumberingSaving(true);
    setMessage(null);
    try {
      await updateSurvey(surveyKey, { numbering: next });
      setMessage({
        kind: 'ok',
        text: next === 'original'
          ? '已改为保留原题号：填写页会显示 A1、A2、F9a'
          : '已改为连续编号：填写页会显示 1、2、3…',
      });
      onNumberingSaved?.();
    } catch (e) {
      // 没写进库就不能让界面显示成已生效
      setNumbering(previous);
      setMessage({ kind: 'error', text: e instanceof Error ? e.message : '题号设置保存失败' });
    } finally {
      setNumberingSaving(false);
    }
  };

  const grouped = useMemo(() => {
    const buckets = new Map<string, SurveyQuestion[]>();
    for (const q of draft) {
      const sid = q.section_id || '';
      if (!buckets.has(sid)) buckets.set(sid, []);
      buckets.get(sid)!.push(q);
    }
    return buckets;
  }, [draft]);

  const patchQuestion = (id: string, patch: Partial<SurveyQuestion>) => {
    setDraft((prev) => prev.map((q) => (q.id === id ? { ...q, ...patch } : q)));
  };

  const patchSection = (id: string, patch: Partial<SurveySection>) => {
    setSectionDraft((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  };

  const addQuestion = (sectionId: string) => {
    const taken = new Set(draft.map((q) => q.id));
    let n = draft.length + 1;
    while (taken.has(`Q${n}`)) n += 1;
    const question: SurveyQuestion = {
      id: `Q${n}`,
      type: 'single',
      title: '新题目',
      section_id: sectionId || undefined,
      required: false,
      options: [
        { value: 'opt1', label: '选项一' },
        { value: 'opt2', label: '选项二' },
      ],
    };
    setDraft((prev) => [...prev, question]);
    setOpenId(question.id);
  };

  const removeQuestion = (id: string) => {
    setDraft((prev) => prev.filter((q) => q.id !== id));
    setDeleteTarget(null);
  };

  const handleSave = async () => {
    setSaving(true);
    setMessage(null);
    try {
      await updateQuestions(surveyKey, draft, sectionDraft);
      setMessage({ kind: 'ok', text: '已保存。若统计口径受影响，请到「量表」页重新生成。' });
      onSaved(draft, sectionDraft);
    } catch (e) {
      setMessage({ kind: 'error', text: e instanceof Error ? e.message : '保存失败' });
    } finally {
      setSaving(false);
    }
  };

  const blocks = [
    ...sectionDraft.map((section) => ({ section, items: grouped.get(section.id) || [] })),
    { section: null as SurveySection | null, items: grouped.get('') || [] },
  ].filter((block) => block.section || block.items.length > 0);

  return (
    <fieldset
      disabled={readOnly}
      aria-readonly={readOnly || undefined}
      className={`space-y-4 min-w-0 ${readOnly ? 'opacity-70' : ''}`}
    >
      <div className="flex items-center justify-between">
        <p className="text-xs text-gray-500">
          共 {draft.filter((q) => !q.is_group_heading).length} 题
          {draft.some((q) => q.is_group_heading)
            ? ` + ${draft.filter((q) => q.is_group_heading).length} 个题组标题`
            : ''} / {sectionDraft.length} 节。选项的显示文字可直接改，内部取值保持不变，避免量表引用失效。
        </p>
        <button
          onClick={handleSave}
          disabled={saving}
          className="px-4 py-2 text-sm bg-[#1C1C1C] text-white rounded-lg hover:bg-black disabled:opacity-50"
        >
          {saving ? '保存中…' : '保存题目'}
        </button>
      </div>

      {message && (
        <div className={`text-xs rounded-lg px-3 py-2 ${
          message.kind === 'ok' ? 'bg-green-50 text-green-700' : 'bg-red-50 text-red-700'
        }`}>
          {message.text}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 text-xs text-gray-500">
        <span>填写页题号</span>
        <div className="flex gap-0.5 bg-gray-100 p-0.5 rounded-md">
          {(['sequential', 'original'] as const).map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => changeNumbering(value)}
              disabled={numberingSaving}
              className={`px-2 py-1 rounded transition-colors disabled:opacity-50 ${
                numbering === value ? 'bg-white shadow text-gray-800 font-medium' : 'text-gray-500 hover:text-gray-700'
              }`}
            >
              {value === 'sequential' ? '连续编号 1、2、3' : '保留原题号 A1、A2'}
            </button>
          ))}
        </div>
        <span className="text-gray-400">
          只影响填写页显示；题目 id、分支条件和已收作答都不变
        </span>
      </div>

      {blocks.map(({ section, items }) => (
        <div key={section?.id || 'unsectioned'} className="bg-white border border-gray-200 rounded-xl p-4">
          {section ? (
            <div className="space-y-2 mb-3">
              <input
                value={section.title}
                onChange={(e) => patchSection(section.id, { title: e.target.value })}
                className="w-full text-sm font-semibold border border-transparent hover:border-gray-200 focus:border-gray-300 rounded px-1 py-0.5"
              />
              <input
                value={section.description || ''}
                onChange={(e) => patchSection(section.id, { description: e.target.value })}
                placeholder="章节说明（选填）"
                className="w-full text-xs text-gray-500 border border-transparent hover:border-gray-200 focus:border-gray-300 rounded px-1 py-0.5"
              />
            </div>
          ) : (
            <p className="text-sm font-semibold text-gray-700 mb-3">未归入章节</p>
          )}

          <div className="space-y-1">
            {items.map((q) => {
              const open = openId === q.id;
              return (
                <div key={q.id} className="border border-gray-100 rounded-lg">
                  <button
                    type="button"
                    onClick={() => setOpenId(open ? null : q.id)}
                    className="w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-gray-50"
                  >
                    <span className="font-mono text-xs text-gray-400 w-12 flex-shrink-0">{q.id}</span>
                    <span className="text-xs px-1.5 py-0.5 rounded bg-gray-100 text-gray-500 flex-shrink-0">
                      {q.is_group_heading ? '题组标题' : TYPE_LABELS[q.type] || q.type}
                    </span>
                    <span className="text-sm text-gray-800 flex-1 truncate">{q.title}</span>
                    {q.required && !q.is_group_heading && (
                      <span className="text-xs text-[#B23A2E] flex-shrink-0">必答</span>
                    )}
                  </button>

                  {open && (
                    <div className="px-3 pb-3 space-y-3 border-t border-gray-100 pt-3">
                      <textarea
                        value={q.title}
                        rows={2}
                        onChange={(e) => patchQuestion(q.id, { title: e.target.value })}
                        className="w-full text-sm border border-gray-200 rounded-lg px-3 py-2"
                      />
                      <input
                        value={q.description || ''}
                        onChange={(e) => patchQuestion(q.id, { description: e.target.value })}
                        placeholder="题目说明（选填）"
                        className="w-full text-xs border border-gray-200 rounded-lg px-3 py-1.5"
                      />

                      {q.is_group_heading && (
                        <p className="text-xs text-gray-500 bg-gray-50 border border-gray-100 rounded-lg px-3 py-2">
                          这是题组标题（下辖 {q.id}a、{q.id}b 等子题），在填写页只显示为分段标题：
                          不要求作答、不计入完成度。改文字即可；若要当成正常题目用，先删掉再加。
                        </p>
                      )}

                      {!q.is_group_heading && (
                        <>
                      <div className="flex flex-wrap items-center gap-4 text-xs text-gray-600">
                        <label className="flex items-center gap-1.5">
                          题型
                          <select
                            value={q.type}
                            onChange={(e) => patchQuestion(q.id, { type: e.target.value as QuestionType })}
                            className="border border-gray-200 rounded px-2 py-1 text-xs"
                          >
                            {EDITABLE_TYPES.map((t) => (
                              <option key={t} value={t}>{TYPE_LABELS[t]}</option>
                            ))}
                          </select>
                        </label>
                        <label className="flex items-center gap-1.5">
                          <input
                            type="checkbox"
                            checked={Boolean(q.required)}
                            onChange={(e) => patchQuestion(q.id, { required: e.target.checked })}
                            className="accent-[#1C1C1C]"
                          />
                          必答
                        </label>
                        {q.type === 'multi' && (
                          <label className="flex items-center gap-1.5">
                            最多选
                            <input
                              type="number"
                              min={1}
                              value={q.max_select || ''}
                              onChange={(e) =>
                                patchQuestion(q.id, { max_select: Number(e.target.value) || undefined })
                              }
                              className="w-16 border border-gray-200 rounded px-2 py-1 text-xs"
                            />
                          </label>
                        )}
                        {q.type === 'text' && (
                          <label className="flex items-center gap-1.5">
                            字数上限
                            <input
                              type="number"
                              min={1}
                              value={q.max_chars || ''}
                              onChange={(e) =>
                                patchQuestion(q.id, { max_chars: Number(e.target.value) || undefined })
                              }
                              className="w-20 border border-gray-200 rounded px-2 py-1 text-xs"
                            />
                          </label>
                        )}
                      </div>

                      {OPTION_TYPES.includes(q.type) && (
                        <OptionEditor
                          options={q.options || []}
                          onChange={(options) => patchQuestion(q.id, { options })}
                        />
                      )}

                      {q.type === 'matrix' && (
                        <div className="grid sm:grid-cols-2 gap-3">
                          <PairList
                            title="行"
                            valuePrefix="row"
                            items={q.rows || []}
                            onChange={(rows) => patchQuestion(q.id, { rows })}
                          />
                          <PairList
                            title="列"
                            valuePrefix="col"
                            items={q.columns || []}
                            onChange={(columns) => patchQuestion(q.id, { columns })}
                          />
                        </div>
                      )}
                        </>
                      )}

                      <div className="flex flex-wrap items-center justify-end gap-2">
                        {deleteTarget === q.id ? (
                          <>
                            <span className="text-[11px] text-[#B23A2E]">
                              {q.is_group_heading
                                ? '删除题组标题后，已收作答会标记为旧版本。'
                                : '删除后已收作答会标记为旧版本，引用它的条件和量表维度需同步调整。'}
                            </span>
                            <button
                              onClick={() => removeQuestion(q.id)}
                              className="text-xs px-2 py-1 rounded bg-[#B23A2E] text-white hover:opacity-90"
                            >
                              确认删除
                            </button>
                            <button
                              onClick={() => setDeleteTarget(null)}
                              className="text-xs px-2 py-1 rounded border border-gray-200 text-gray-600"
                            >
                              取消
                            </button>
                          </>
                        ) : (
                          <button
                            onClick={() => setDeleteTarget(q.id)}
                            className="text-xs text-[#B23A2E] hover:underline"
                          >
                            {q.is_group_heading ? '删除此标题' : '删除此题'}
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <button
            onClick={() => addQuestion(section?.id || '')}
            className="mt-2 text-xs text-gray-500 hover:text-gray-800"
          >
            + 在此章节添加题目
          </button>
        </div>
      ))}
    </fieldset>
  );
}

function OptionEditor({
  options, onChange,
}: { options: Array<{ value: string; label: string }>; onChange: (next: Array<{ value: string; label: string }>) => void }) {
  const taken = new Set(options.map((o) => o.value));

  return (
    <div>
      <p className="text-xs text-gray-400 mb-1">选项（改文字不影响内部取值）</p>
      <div className="space-y-1.5">
        {options.map((option, i) => (
          <div key={option.value} className="flex items-center gap-2">
            <span className="font-mono text-[10px] text-gray-300 w-12 flex-shrink-0">{option.value}</span>
            <input
              value={option.label}
              onChange={(e) =>
                onChange(options.map((o, idx) => (idx === i ? { ...o, label: e.target.value } : o)))
              }
              className="flex-1 text-xs border border-gray-200 rounded px-2 py-1"
            />
            <button
              onClick={() => onChange(options.filter((_, idx) => idx !== i))}
              className="text-xs text-gray-400 hover:text-[#B23A2E] flex-shrink-0"
            >
              ×
            </button>
          </div>
        ))}
      </div>
      <button
        onClick={() => onChange([...options, { value: nextOptionValue('opt', taken), label: '新选项' }])}
        className="mt-1.5 text-xs text-gray-500 hover:text-gray-800"
      >
        + 添加选项
      </button>
    </div>
  );
}

function PairList({
  title, items, onChange, valuePrefix,
}: {
  title: string;
  items: Array<{ value: string; label: string }>;
  onChange: (items: Array<{ value: string; label: string }>) => void;
  valuePrefix: string;
}) {
  const taken = new Set(items.map((item) => item.value));

  const move = (from: number, to: number) => {
    if (to < 0 || to >= items.length) return;
    const next = [...items];
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item);
    onChange(next);
  };

  return (
    <div>
      <p className="text-xs text-gray-400 mb-1">{title}（可增删、上下调整顺序）</p>
      <div className="space-y-1">
        {items.map((item, index) => (
          <div key={item.value} className="flex items-center gap-1">
            <span className="font-mono text-[10px] text-gray-300 w-10 flex-shrink-0">{item.value}</span>
            <input
              value={item.label}
              onChange={(e) =>
                onChange(items.map((x, idx) => (idx === index ? { ...x, label: e.target.value } : x)))
              }
              className="flex-1 min-w-0 text-xs border border-gray-200 rounded px-2 py-1"
            />
            <button
              onClick={() => move(index, index - 1)}
              disabled={index === 0}
              className="text-xs text-gray-400 hover:text-gray-800 disabled:opacity-20 px-1"
              aria-label={`${title}上移`}
            >
              ↑
            </button>
            <button
              onClick={() => move(index, index + 1)}
              disabled={index === items.length - 1}
              className="text-xs text-gray-400 hover:text-gray-800 disabled:opacity-20 px-1"
              aria-label={`${title}下移`}
            >
              ↓
            </button>
            <button
              onClick={() => onChange(items.filter((_, idx) => idx !== index))}
              className="text-xs text-gray-400 hover:text-[#B23A2E] px-1"
              aria-label={`删除${title}`}
            >
              ×
            </button>
          </div>
        ))}
      </div>
      <button
        onClick={() => onChange([...items, { value: nextOptionValue(valuePrefix, taken), label: `新${title}` }])}
        className="mt-1.5 text-xs text-gray-500 hover:text-gray-800"
      >
        + 添加{title}
      </button>
      <p className="text-[10px] text-gray-400 mt-1">
        删除或重排会改变题目结构，已收作答会标记为旧版本；原始答案仍保留。
      </p>
    </div>
  );
}
