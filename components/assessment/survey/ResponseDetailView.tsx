'use client';

import { formatServerTime } from '@/lib/utils/datetime';
import { visibleQuestions } from './conditions';
import type { Survey, SurveyResponse } from '@/types/assessment';
import type {
  AnswerValue,
  SurveyQuestion,
  SurveySection,
} from '@/types/survey';

interface Props {
  survey: Survey;
  response: SurveyResponse;
  onBack: () => void;
}

/**
 * 通用问卷的单份作答详情。
 *
 * 与 OPI 报告查看器完全分开：OPI 的分数有 32 个维度、TANH 转化和一致性校验，
 * 只有 `template === 'opi'` 才有；自定义问卷展示的是「题目 → 他选了什么」。
 * 之前两种问卷共用 OPIReportViewer，导致点开自定义问卷的作答却进了 OPI 报告。
 */
export default function ResponseDetailView({ survey, response, onBack }: Props) {
  const template = response.properties.template || survey.properties.template;
  if (template === 'opi') {
    return (
      <div className="bg-white border border-gray-200 rounded-xl p-6 text-sm text-gray-600">
        这是 OPI 职业个性作答，请回到「作答结果」用报告查看器打开。
        <button onClick={onBack} className="ml-2 text-blue-600 underline">返回</button>
      </div>
    );
  }

  const questions = survey.properties.questions || [];
  const sections = survey.properties.sections || [];
  const identitySpecs = survey.properties.collect_identity || [];
  const answers = (response.properties.answers || {}) as unknown as Record<string, AnswerValue>;
  const identity = (response.properties.identity || {}) as Record<string, unknown>;
  const submittedAt = response.properties.submitted_at || response.properties.started_at;
  const submittedFallback = !response.properties.submitted_at && !!response.properties.started_at;

  // 被条件隐藏的题不该出现在详情里：显示成「未作答」会让顾问以为填答人漏答了必答题。
  const visible = visibleQuestions(questions, sections, answers);
  const blocks = buildBlocks(visible, sections);

  return (
    <div className="space-y-4">
      <button onClick={onBack} className="text-sm text-gray-500 hover:text-gray-700">
        &larr; 返回作答列表
      </button>

      <div className="bg-white border border-gray-200 rounded-xl p-5">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-lg font-bold text-gray-900">
            {response.properties.participant_name || '未命名'}
          </h2>
          {survey.properties.anonymous && (
            <span className="text-xs px-2 py-0.5 rounded-full bg-gray-100 text-gray-600">匿名</span>
          )}
          <span className="text-xs px-2 py-0.5 rounded-full bg-green-100 text-green-700">已提交</span>
        </div>
        <p className="text-xs text-gray-500 mt-2">
          提交时间：{formatServerTime(submittedAt)}
          {submittedFallback && <span className="text-gray-400">（旧数据无提交时间，显示开始作答时间）</span>}
        </p>
        {Object.keys(identity).length > 0 && (
          <div className="mt-3 pt-3 border-t border-gray-100 flex flex-wrap gap-x-6 gap-y-1">
            {Object.entries(identity).map(([key, value]) => (
              <span key={key} className="text-xs text-gray-600">
                {identitySpecs.find((field) => field.id === key)?.label ?? key}：
                {typeof value === 'string' || typeof value === 'number' ? String(value) : ''}
              </span>
            ))}
          </div>
        )}
      </div>

      {blocks.map((block, blockIndex) => (
        <section key={block.section?.id || `block-${blockIndex}`} className="space-y-2">
          {block.section && (
            <h3 className="text-sm font-semibold text-gray-900 pt-2">{block.section.title}</h3>
          )}
          {block.questions.map((question) => {
            if (question.is_group_heading) {
              return (
                <h4 key={question.id} className="text-sm font-semibold text-gray-700 pt-3">
                  {question.title}
                </h4>
              );
            }
            const answer = answers[question.id];
            const empty = isAnswerEmpty(answer);
            return (
              <div key={question.id} className="bg-white border border-gray-200 rounded-xl px-4 py-3">
                <div className="flex items-start gap-2">
                  <span className="text-xs font-mono text-gray-400 mt-0.5 flex-shrink-0">
                    {question.id}
                  </span>
                  <p className="text-sm text-gray-800 leading-relaxed">{question.title}</p>
                </div>
                <div className={`mt-2 pl-6 text-sm ${empty ? 'text-gray-400' : 'text-gray-900'}`}>
                  {empty ? '未作答' : <AnswerText question={question} value={answer} />}
                </div>
              </div>
            );
          })}
        </section>
      ))}
    </div>
  );
}

function buildBlocks(questions: SurveyQuestion[], sections: SurveySection[]) {
  const blocks: Array<{ section: SurveySection | null; questions: SurveyQuestion[] }> = [];
  const bySection = new Map<string, SurveyQuestion[]>();
  for (const question of questions) {
    const key = question.section_id || '';
    if (!bySection.has(key)) bySection.set(key, []);
    bySection.get(key)!.push(question);
  }
  for (const section of sections) {
    const items = bySection.get(section.id);
    if (items?.length) blocks.push({ section, questions: items });
    bySection.delete(section.id);
  }
  for (const [key, items] of bySection.entries()) {
    if (items.length) {
      blocks.push({ section: key ? { id: key, title: '未分组' } : null, questions: items });
    }
  }
  return blocks;
}

function isAnswerEmpty(value: AnswerValue | undefined): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === 'string') return value.trim() === '';
  if (Array.isArray(value)) return value.length === 0;
  return Object.keys(value).length === 0;
}

function AnswerText({ question, value }: { question: SurveyQuestion; value: AnswerValue }) {
  const optionLabel = (raw: string) =>
    question.options?.find((option) => String(option.value) === String(raw))?.label ?? raw;
  const columnLabel = (raw: string) =>
    question.columns?.find((column) => String(column.value) === String(raw))?.label ?? raw;
  const rowLabel = (raw: string) =>
    question.rows?.find((row) => String(row.value) === String(raw))?.label ?? raw;

  if (question.type === 'matrix') {
    const grid = value as Record<string, string>;
    const rows = question.rows || Object.keys(grid).map((key) => ({ value: key, label: key }));
    return (
      <div className="space-y-1">
        {rows.map((row) => {
          const chosen = grid[row.value];
          return (
            <div key={row.value} className="flex gap-2">
              <span className="text-gray-500">{row.label}</span>
              <span className={chosen ? 'text-gray-900' : 'text-gray-300'}>
                {chosen ? columnLabel(chosen) : '未选'}
              </span>
            </div>
          );
        })}
      </div>
    );
  }

  if (Array.isArray(value)) {
    const ordered = question.type === 'rank';
    return (
      <div className="flex flex-wrap gap-x-3 gap-y-1">
        {value.map((item, index) => (
          <span key={`${item}-${index}`}>
            {ordered && <span className="text-gray-400 mr-1">{index + 1}.</span>}
            {optionLabel(item)}
          </span>
        ))}
      </div>
    );
  }

  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const grid = value as Record<string, string>;
    return (
      <div className="space-y-1">
        {Object.entries(grid).map(([row, column]) => (
          <div key={row} className="flex gap-2">
            <span className="text-gray-500">{rowLabel(row)}</span>
            <span>{columnLabel(column)}</span>
          </div>
        ))}
      </div>
    );
  }

  return <span className="whitespace-pre-line">{optionLabel(value as string)}</span>;
}
