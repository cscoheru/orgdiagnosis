'use client';

import type { AnswerValue, QuestionOption, SurveyQuestion } from '@/types/survey';

interface Props {
  question: SurveyQuestion;
  value: AnswerValue | undefined;
  onChange: (value: AnswerValue) => void;
  /** 连续编号模式下显示「12.」；原题号模式留空，改由 id 徽标承担 */
  numberLabel?: string;
  /** 原题号模式（A1/F9a）才显示内部 id；默认不露给填答人 */
  showIdBadge?: boolean;
  error?: boolean;
}

export default function QuestionRenderer({
  question, value, onChange, numberLabel, showIdBadge = false, error,
}: Props) {
  const type = question.type;

  return (
    <div
      id={`q-${question.id}`}
      className={`bg-white rounded-2xl shadow-sm p-5 border-2 transition-colors ${
        error ? 'border-[#B23A2E]' : 'border-transparent'
      }`}
    >
      <div className="flex items-start gap-2 mb-3">
        {showIdBadge && (
          <span className="text-xs font-mono text-gray-400 mt-0.5 flex-shrink-0">{question.id}</span>
        )}
        <h3 className="text-sm font-semibold text-gray-800 leading-relaxed">
          {numberLabel && <span className="text-gray-400 mr-1">{numberLabel}.</span>}
          {question.title}
          {question.required && <span className="text-[#B23A2E] ml-1">*</span>}
        </h3>
      </div>

      {question.description && (
        <p className="text-xs text-gray-500 mb-3 whitespace-pre-line">{question.description}</p>
      )}

      {error && <p className="text-xs text-[#B23A2E] mb-2">此题必答</p>}

      {(type === 'single' || type === 'gate') && (
        <ChoiceList
          options={question.options || []}
          value={typeof value === 'string' ? value : ''}
          onSelect={(v) => onChange(v)}
        />
      )}

      {type === 'scale' && (
        <ScaleRow
          options={question.options || []}
          value={typeof value === 'string' ? value : ''}
          onSelect={(v) => onChange(v)}
        />
      )}

      {type === 'multi' && (
        <MultiChoice
          options={question.options || []}
          maxSelect={question.max_select}
          value={Array.isArray(value) ? value : []}
          onChange={(next) => onChange(next)}
        />
      )}

      {type === 'rank' && (
        <RankList
          options={question.options || []}
          maxSelect={question.max_select}
          value={Array.isArray(value) ? value : []}
          onChange={(next) => onChange(next)}
        />
      )}

      {type === 'matrix' && (
        <MatrixGrid
          rows={question.rows || []}
          columns={question.columns || []}
          value={(value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, string>}
          onChange={(next) => onChange(next)}
        />
      )}

      {type === 'text' && (
        <TextInput
          value={typeof value === 'string' ? value : ''}
          maxChars={question.max_chars}
          onChange={(next) => onChange(next)}
        />
      )}
    </div>
  );
}

function ChoiceList({
  options, value, onSelect,
}: { options: QuestionOption[]; value: string; onSelect: (v: string) => void }) {
  return (
    <div className="space-y-1.5">
      {options.map((option) => {
        const active = value === option.value;
        return (
          <button
            key={option.value}
            type="button"
            onClick={() => onSelect(option.value)}
            className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg border text-left text-sm transition-colors ${
              active
                ? 'border-[#1C1C1C] bg-gray-50 font-medium text-gray-900'
                : 'border-gray-200 text-gray-700 hover:border-gray-300'
            }`}
          >
            <span className={`w-4 h-4 rounded-full border-2 flex-shrink-0 ${
              active ? 'border-[#1C1C1C] bg-[#1C1C1C]' : 'border-gray-300'
            }`} />
            <span className="flex-1">{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}

function ScaleRow({
  options, value, onSelect,
}: { options: QuestionOption[]; value: string; onSelect: (v: string) => void }) {
  return (
    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
      {options.map((option) => {
        const active = value === option.value;
        return (
          <button
            key={option.value}
            type="button"
            onClick={() => onSelect(option.value)}
            className={`px-2 py-2 rounded-lg border text-xs leading-snug transition-colors ${
              active
                ? 'border-[#1C1C1C] bg-[#1C1C1C] text-white'
                : 'border-gray-200 text-gray-600 hover:border-gray-400'
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

function MultiChoice({
  options, value, maxSelect, onChange,
}: {
  options: QuestionOption[];
  value: string[];
  maxSelect?: number;
  onChange: (next: string[]) => void;
}) {
  const toggle = (optionValue: string) => {
    if (value.includes(optionValue)) {
      onChange(value.filter((v) => v !== optionValue));
      return;
    }
    if (maxSelect && value.length >= maxSelect) return;
    onChange([...value, optionValue]);
  };

  return (
    <div>
      {maxSelect ? (
        <p className="text-xs text-gray-400 mb-2">最多选择 {maxSelect} 项（已选 {value.length}）</p>
      ) : null}
      <div className="space-y-1.5">
        {options.map((option) => {
          const active = value.includes(option.value);
          const disabled = !active && !!maxSelect && value.length >= maxSelect;
          return (
            <button
              key={option.value}
              type="button"
              onClick={() => toggle(option.value)}
              disabled={disabled}
              className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg border text-left text-sm transition-colors ${
                active
                  ? 'border-[#1C1C1C] bg-gray-50 font-medium text-gray-900'
                  : disabled
                    ? 'border-gray-100 text-gray-300'
                    : 'border-gray-200 text-gray-700 hover:border-gray-300'
              }`}
            >
              <span className={`w-4 h-4 rounded border-2 flex-shrink-0 flex items-center justify-center ${
                active ? 'border-[#1C1C1C] bg-[#1C1C1C]' : 'border-gray-300'
              }`}>
                {active && <span className="text-white text-[10px] leading-none">✓</span>}
              </span>
              <span className="flex-1">{option.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function RankList({
  options, value, maxSelect, onChange,
}: {
  options: QuestionOption[];
  value: string[];
  maxSelect?: number;
  onChange: (next: string[]) => void;
}) {
  const limit = maxSelect || options.length;
  const toggle = (optionValue: string) => {
    if (value.includes(optionValue)) {
      onChange(value.filter((v) => v !== optionValue));
      return;
    }
    if (value.length >= limit) return;
    onChange([...value, optionValue]);
  };

  return (
    <div>
      <p className="text-xs text-gray-400 mb-2">
        按重要程度依次点击，最多 {limit} 项（已选 {value.length}）
      </p>
      <div className="space-y-1.5">
        {options.map((option) => {
          const order = value.indexOf(option.value);
          const active = order >= 0;
          const disabled = !active && value.length >= limit;
          return (
            <button
              key={option.value}
              type="button"
              onClick={() => toggle(option.value)}
              disabled={disabled}
              className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg border text-left text-sm transition-colors ${
                active
                  ? 'border-[#1C1C1C] bg-gray-50 font-medium text-gray-900'
                  : disabled
                    ? 'border-gray-100 text-gray-300'
                    : 'border-gray-200 text-gray-700 hover:border-gray-300'
              }`}
            >
              <span className={`w-6 h-6 rounded-full flex items-center justify-center text-xs flex-shrink-0 ${
                active ? 'bg-[#1C1C1C] text-white' : 'bg-gray-100 text-gray-400'
              }`}>
                {active ? order + 1 : '·'}
              </span>
              <span className="flex-1">{option.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function MatrixGrid({
  rows, columns, value, onChange,
}: {
  rows: Array<{ value: string; label: string }>;
  columns: QuestionOption[];
  value: Record<string, string>;
  onChange: (next: Record<string, string>) => void;
}) {
  const set = (row: string, col: string) => onChange({ ...value, [row]: col });

  return (
    <div className="overflow-x-auto -mx-1 px-1">
      <table className="w-full text-xs border-separate border-spacing-0">
        <thead>
          <tr>
            <th className="text-left font-normal text-gray-400 pb-2 pr-2 min-w-[9rem]" />
            {columns.map((col) => (
              <th key={col.value} className="font-normal text-gray-500 pb-2 px-1 align-bottom">
                <span className="block leading-tight w-14 mx-auto text-center">{col.label}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.value} className="border-t border-gray-100">
              <td className="py-2 pr-2 text-gray-700 leading-snug">{row.label}</td>
              {columns.map((col) => {
                const active = value[row.value] === col.value;
                return (
                  <td key={col.value} className="text-center align-middle">
                    <button
                      type="button"
                      onClick={() => set(row.value, col.value)}
                      aria-label={`${row.label} - ${col.label}`}
                      className={`w-6 h-6 rounded-full border-2 inline-flex items-center justify-center ${
                        active ? 'border-[#1C1C1C] bg-[#1C1C1C]' : 'border-gray-300 hover:border-gray-400'
                      }`}
                    >
                      {active && <span className="w-2 h-2 rounded-full bg-white" />}
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function TextInput({
  value, maxChars, onChange,
}: { value: string; maxChars?: number; onChange: (next: string) => void }) {
  return (
    <div>
      <textarea
        value={value}
        maxLength={maxChars}
        onChange={(e) => onChange(e.target.value)}
        rows={4}
        className="w-full text-sm border border-gray-200 rounded-lg p-3 focus:outline-none focus:border-gray-400 resize-y"
        placeholder="请填写（可不答）"
      />
      {maxChars ? (
        <p className="text-xs text-gray-400 mt-1 text-right">{value.length}/{maxChars}</p>
      ) : null}
    </div>
  );
}
