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

/**
 * 手机优先的题型渲染。
 *
 * 字号与点击区域按「一屏一题」放大：题干 18px、选项 16px、可点区域 ≥ 44px。
 * 选项 ≥ 7 个时自动换成紧凑行距，保证 8 个选项仍能在一屏内全部露出。
 */
export default function QuestionRenderer({
  question, value, onChange, numberLabel, showIdBadge = false, error,
}: Props) {
  const type = question.type;
  // 矩阵题行数多，题干用稍小一号，给 5 行 × 6 列留出垂直空间。
  const compact = type === 'matrix';

  return (
    <div
      id={`q-${question.id}`}
      className={`bg-white rounded-2xl shadow-sm p-3 border-2 transition-colors ${
        error ? 'border-[#B23A2E]' : 'border-transparent'
      }`}
    >
      <div className="flex items-start gap-2 mb-3">
        {showIdBadge && (
          <span className="text-sm font-mono text-gray-400 mt-1 flex-shrink-0">{question.id}</span>
        )}
        <h3 className={`${compact ? 'text-base' : 'text-lg'} font-semibold text-gray-900 leading-snug`}>
          {numberLabel && <span className="text-gray-400 mr-1">{numberLabel}.</span>}
          {question.title}
          {question.required && <span className="text-[#B23A2E] ml-1">*</span>}
        </h3>
      </div>

      {question.description && (
        <p className="text-sm text-gray-500 mb-3 whitespace-pre-line leading-relaxed">
          {question.description}
        </p>
      )}

      {error && <p className="text-sm text-[#B23A2E] mb-2">此题必答</p>}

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
          minSelect={question.min_select ?? (question.max_select !== undefined && question.max_select < 2 ? 1 : 2)}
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
          required={question.required}
          onChange={(next) => onChange(next)}
        />
      )}
    </div>
  );
}

/** 7 个以上选项时收紧行高，8 个选项仍能一屏放下。 */
function optionClass(count: number, active: boolean, disabled = false): string {
  const dense = count >= 7;
  const base = `w-full flex items-center gap-3 px-3.5 rounded-xl border text-left transition-colors min-h-[44px] ${
    dense ? 'py-2 text-[15px]' : 'py-3 text-base'
  }`;
  if (disabled) return `${base} border-gray-100 text-gray-300`;
  if (active) return `${base} border-[#1C1C1C] bg-gray-50 font-medium text-gray-900`;
  return `${base} border-gray-200 text-gray-800 active:border-gray-400`;
}

export function ChoiceList({
  options, value, onSelect,
}: { options: QuestionOption[]; value: string; onSelect: (v: string) => void }) {
  return (
    <div className={options.length >= 7 ? 'space-y-1.5' : 'space-y-2.5'}>
      {options.map((option) => {
        const active = value === option.value;
        return (
          <button
            key={option.value}
            type="button"
            onClick={() => onSelect(option.value)}
            className={optionClass(options.length, active)}
          >
            <span className={`w-5 h-5 rounded-full border-2 flex-shrink-0 ${
              active ? 'border-[#1C1C1C] bg-[#1C1C1C]' : 'border-gray-300'
            }`} />
            <span className="flex-1 leading-snug">{option.label}</span>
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
    <div className="grid grid-cols-2 gap-2">
      {options.map((option) => {
        const active = value === option.value;
        return (
          <button
            key={option.value}
            type="button"
            onClick={() => onSelect(option.value)}
            className={`px-3 py-3 rounded-xl border text-sm leading-snug transition-colors ${
              active
                ? 'border-[#1C1C1C] bg-[#1C1C1C] text-white'
                : 'border-gray-200 text-gray-700 active:border-gray-400'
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
  options, value, maxSelect, minSelect, onChange,
}: {
  options: QuestionOption[];
  value: string[];
  maxSelect?: number;
  minSelect?: number;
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

  const hints: string[] = [];
  if (minSelect && minSelect > 1) hints.push(`至少 ${minSelect} 项`);
  if (maxSelect) hints.push(`最多 ${maxSelect} 项`);

  return (
    <div>
      {hints.length > 0 ? (
        <p className="text-sm text-gray-400 mb-2">
          {hints.join('，')}（已选 {value.length}）
        </p>
      ) : null}
      <div className={options.length >= 7 ? 'space-y-1.5' : 'space-y-2.5'}>
        {options.map((option) => {
          const active = value.includes(option.value);
          const disabled = !active && !!maxSelect && value.length >= maxSelect;
          return (
            <button
              key={option.value}
              type="button"
              onClick={() => toggle(option.value)}
              disabled={disabled}
              className={optionClass(options.length, active, disabled)}
            >
              <span className={`w-5 h-5 rounded border-2 flex-shrink-0 flex items-center justify-center ${
                active ? 'border-[#1C1C1C] bg-[#1C1C1C]' : 'border-gray-300'
              }`}>
                {active && <span className="text-white text-xs leading-none">✓</span>}
              </span>
              <span className="flex-1 leading-snug">{option.label}</span>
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
      <p className="text-sm text-gray-400 mb-2">
        按重要程度依次点击，最多 {limit} 项（已选 {value.length}）
      </p>
      <div className={options.length >= 7 ? 'space-y-1.5' : 'space-y-2.5'}>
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
              className={optionClass(options.length, active, disabled)}
            >
              <span className={`w-7 h-7 rounded-full flex items-center justify-center text-sm flex-shrink-0 ${
                active ? 'bg-[#1C1C1C] text-white' : 'bg-gray-100 text-gray-400'
              }`}>
                {active ? order + 1 : '·'}
              </span>
              <span className="flex-1 leading-snug">{option.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

/**
 * 矩阵题：列标题放上方图例，行内只放编号按钮。
 * 原实现用横向滚动表格，手机上右侧列常常被藏住，填答人以为没有这一列。
 */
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
    <div>
      {columns.length > 0 && (
        <div className="flex flex-wrap gap-x-2 gap-y-0.5 mb-1">
          {columns.map((col, index) => (
            <span key={col.value} className="text-[10px] leading-[14px] text-gray-500">
              <span className="inline-flex items-center justify-center w-3.5 h-3.5 rounded bg-gray-100 text-gray-500 text-[9px] mr-0.5">
                {index + 1}
              </span>
              {col.label}
            </span>
          ))}
        </div>
      )}
      <div className="space-y-1">
        {rows.map((row) => (
          <div key={row.value} className="rounded-xl border border-gray-100 px-1.5 py-1">
            <p className="text-[13px] text-gray-800 leading-[18px] mb-1">{row.label}</p>
            <div className="flex flex-wrap gap-1">
              {columns.map((col, index) => {
                const active = value[row.value] === col.value;
                return (
                  <button
                    key={col.value}
                    type="button"
                    onClick={() => set(row.value, col.value)}
                    aria-label={`${row.label} - ${col.label}`}
                    aria-pressed={active}
                    className={`h-9 min-w-[36px] flex-1 rounded-lg border text-xs font-medium transition-colors ${
                      active
                        ? 'border-[#1C1C1C] bg-[#1C1C1C] text-white'
                        : 'border-gray-200 text-gray-600 active:border-gray-400'
                    }`}
                  >
                    {index + 1}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function TextInput({
  value, maxChars, required, onChange,
}: { value: string; maxChars?: number; required?: boolean; onChange: (next: string) => void }) {
  return (
    <div>
      <textarea
        value={value}
        maxLength={maxChars}
        onChange={(e) => onChange(e.target.value)}
        rows={3}
        className="w-full text-base border border-gray-200 rounded-xl p-3 focus:outline-none focus:border-gray-400 resize-y"
        placeholder={required ? '请填写' : '请填写（可不答）'}
      />
      {maxChars ? (
        <p className="text-xs text-gray-400 mt-1 text-right">{value.length}/{maxChars}</p>
      ) : null}
    </div>
  );
}
