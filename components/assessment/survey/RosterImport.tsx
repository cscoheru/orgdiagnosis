'use client';

import { useRef, useState } from 'react';
import { confirmRoster, previewRoster } from '@/lib/api/survey-tools-api';
import type { RosterImportResult, RosterPreview, RosterRow } from '@/types/survey';

interface Props {
  surveyKey: string;
  onImported: () => void;
}

const TEMPLATE_CSV = '姓名,部门,片区,层级,联系方式,邮箱,微信,工号\n张三,生产中心,华东片区,经理,13800000000,zhangsan@example.com,zhangsan,A001\n';

const emptyRow = (): RosterRow => ({
  name: '', department: '', zone: '', level: '', segment: '', phone: '', email: '', wechat: '', employee_id: '',
});

const FIELDS: Array<{ key: keyof RosterRow; label: string; width: string }> = [
  { key: 'name', label: '姓名*', width: 'w-24' },
  { key: 'department', label: '部门', width: 'w-28' },
  { key: 'zone', label: '片区', width: 'w-28' },
  { key: 'level', label: '层级', width: 'w-24' },
  { key: 'phone', label: '联系方式', width: 'w-32' },
  { key: 'email', label: '邮箱', width: 'w-44' },
  { key: 'wechat', label: '微信', width: 'w-28' },
  { key: 'employee_id', label: '工号', width: 'w-24' },
];

export default function RosterImport({ surveyKey, onImported }: Props) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<RosterPreview | null>(null);
  const [rows, setRows] = useState<RosterRow[]>([]);
  const [result, setResult] = useState<RosterImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [extraFields, setExtraFields] = useState<string[]>([]);
  const [newField, setNewField] = useState('');

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setError(null);
    setResult(null);
    setPreview(null);
    try {
      const data = await previewRoster(surveyKey, file);
      setPreview(data);
      setExtraFields(data.extra_fields || []);
      setRows(data.rows && data.rows.length > 0 ? data.rows : [emptyRow()]);
    } catch (e) {
      setError(e instanceof Error ? e.message : '解析失败');
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const updateCell = (index: number, field: keyof RosterRow, value: string) => {
    setRows((prev) => prev.map((row, i) => (i === index ? { ...row, [field]: value } : row)));
  };

  const updateExtra = (index: number, field: string, value: string) => {
    setRows((prev) => prev.map((row, i) => (
      i === index ? { ...row, extra: { ...(row.extra || {}), [field]: value } } : row
    )));
  };

  const deleteExtraField = (field: string) => {
    setExtraFields((prev) => prev.filter((item) => item !== field));
    setRows((prev) => prev.map((row) => {
      const extra = { ...(row.extra || {}) };
      delete extra[field];
      return { ...row, extra };
    }));
  };

  const addExtraField = () => {
    const name = newField.trim();
    if (!name || extraFields.includes(name)) return;
    setExtraFields((prev) => [...prev, name]);
    setNewField('');
  };

  const handleConfirm = async () => {
    setBusy(true);
    setError(null);
    try {
      const data = await confirmRoster(surveyKey, rows);
      setResult(data);
      if (data.created > 0) onImported();
    } catch (e) {
      setError(e instanceof Error ? e.message : '导入失败');
    } finally {
      setBusy(false);
    }
  };

  const reset = () => {
    setPreview(null);
    setRows([]);
    setResult(null);
    setError(null);
    setExtraFields([]);
    setNewField('');
  };

  const downloadTemplate = () => {
    // 加 BOM，Excel 打开才不乱码
    const blob = new Blob(['﻿' + TEMPLATE_CSV], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = '名单模板.csv';
    anchor.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="bg-white border border-gray-200 rounded-xl p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h4 className="text-sm font-semibold text-gray-900">批量导入名单</h4>
          <p className="text-xs text-gray-500 mt-1 leading-relaxed">
            支持 .xlsx / .xls / .csv。表头、多块表、合并单元格都会自动识别；认不出的列会原样保留为字段，
            可以在预览里改名、增删字段和行。姓名必填。
          </p>
        </div>
        <button onClick={downloadTemplate} className="text-xs text-gray-500 hover:text-gray-800 whitespace-nowrap">
          下载模板
        </button>
      </div>

      {!preview && !result && (
        <label className="mt-3 flex items-center justify-center gap-2 border-2 border-dashed border-gray-300 rounded-lg px-4 py-6 cursor-pointer hover:border-[#1C1C1C] hover:bg-gray-50">
          <input
            ref={fileRef}
            type="file"
            accept=".xlsx,.xls,.csv"
            className="hidden"
            onChange={(e) => handleFile(e.target.files?.[0])}
          />
          <span className="text-sm text-gray-700">{busy ? '解析中…' : '选择名单文件'}</span>
        </label>
      )}

      {error && <p className="mt-2 text-xs text-[#B23A2E]">{error}</p>}

      {preview && (
        <div className="mt-3 space-y-3">
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <span className={preview.header_found ? 'text-green-700' : 'text-amber-700'}>
              {preview.header_found ? '已识别表头' : '未识别表头，已按内容猜列，请核对'}
            </span>
            <span className="text-gray-400">共 {rows.length} 行</span>
            {preview.sheet_name && (
              <span className="text-gray-400">工作表：{preview.sheet_name}</span>
            )}
            {Object.keys(preview.columns).length > 0 && (
              <span className="text-gray-400">
                列映射：{Object.entries(preview.columns).map(([field, col]) => `${field} ← ${col}`).join('，')}
              </span>
            )}
            <button onClick={reset} className="text-gray-500 hover:text-gray-800 ml-auto">重新选择文件</button>
          </div>

          {preview.warnings && preview.warnings.length > 0 && (
            <div className="bg-amber-50 border border-amber-200 rounded-lg p-3">
              {preview.warnings.map((warning, i) => (
                <p key={i} className="text-xs text-amber-700">· {warning}</p>
              ))}
            </div>
          )}

          {preview.errors.length > 0 && (
            <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 max-h-32 overflow-y-auto">
              {preview.errors.map((err, i) => (
                <p key={i} className="text-xs text-amber-700">第 {err.row_no} 行：{err.reason}</p>
              ))}
            </div>
          )}

          <div className="overflow-x-auto border border-gray-100 rounded-lg">
            <table className="w-full text-xs">
              <thead className="bg-gray-50">
                <tr>
                  {FIELDS.map((field) => (
                    <th key={field.key} className={`text-left px-2 py-2 text-gray-500 font-medium ${field.width}`}>
                      {field.label}
                    </th>
                  ))}
                  {extraFields.map((field) => (
                    <th key={field} className="text-left px-2 py-2 text-gray-500 font-medium whitespace-nowrap">
                      <span className="inline-flex items-center gap-1">
                        {field}
                        <button
                          onClick={() => deleteExtraField(field)}
                          className="text-gray-400 hover:text-red-600"
                          aria-label={`删除字段 ${field}`}
                        >
                          ×
                        </button>
                      </span>
                    </th>
                  ))}
                  <th className="w-12 px-2 py-2" />
                </tr>
              </thead>
              <tbody>
                {rows.map((row, index) => (
                  <tr key={index} className="border-t border-gray-50">
                    {FIELDS.map((field) => (
                      <td key={field.key} className="px-1 py-1">
                        <input
                          value={String(row[field.key] ?? '')}
                          onChange={(e) => updateCell(index, field.key, e.target.value)}
                          className="w-full text-xs border border-transparent hover:border-gray-200 focus:border-gray-400 rounded px-1.5 py-1 focus:outline-none"
                          placeholder={field.key === 'name' ? '必填' : ''}
                        />
                      </td>
                    ))}
                    {extraFields.map((field) => (
                      <td key={field} className="px-1 py-1">
                        <input
                          value={row.extra?.[field] ?? ''}
                          onChange={(e) => updateExtra(index, field, e.target.value)}
                          className="w-full text-xs border border-transparent hover:border-gray-200 focus:border-gray-400 rounded px-1.5 py-1 focus:outline-none"
                        />
                      </td>
                    ))}
                    <td className="px-1 py-1 text-center">
                      <button
                        onClick={() => setRows((prev) => prev.filter((_, i) => i !== index))}
                        className="text-gray-400 hover:text-red-600"
                        aria-label="删除这一行"
                      >
                        ×
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              onClick={() => setRows((prev) => [...prev, emptyRow()])}
              className="text-xs px-3 py-1.5 border border-gray-200 rounded-lg hover:border-gray-400"
            >
              + 添加一行
            </button>
            <div className="flex items-center gap-1">
              <input
                value={newField}
                onChange={(e) => setNewField(e.target.value)}
                placeholder="新字段名"
                className="w-28 text-xs border border-gray-200 rounded-lg px-2 py-1.5"
              />
              <button
                onClick={addExtraField}
                disabled={!newField.trim()}
                className="text-xs px-3 py-1.5 border border-gray-200 rounded-lg hover:border-gray-400 disabled:opacity-40"
              >
                + 添加字段
              </button>
            </div>
            <span className="text-xs text-gray-400">确认后才会生成个人链接</span>
            <button
              onClick={handleConfirm}
              disabled={busy || rows.length === 0}
              className="ml-auto px-4 py-2 text-sm bg-[#1C1C1C] text-white rounded-lg hover:bg-black disabled:opacity-40"
            >
              {busy ? '导入中…' : `确认导入 ${rows.length} 人`}
            </button>
          </div>
        </div>
      )}

      {result && (
        <div className="mt-3 space-y-2">
          <p className="text-sm text-green-700">
            成功导入 {result.created} 人，已生成个人链接。
          </p>
          {result.errors.length > 0 && (
            <div className="bg-red-50 border border-red-200 rounded-lg p-3 max-h-32 overflow-y-auto">
              {result.errors.map((err, i) => (
                <p key={i} className="text-xs text-red-700">第 {err.row_no} 行：{err.reason}</p>
              ))}
            </div>
          )}
          <button onClick={reset} className="text-xs text-gray-500 hover:text-gray-800">继续导入</button>
        </div>
      )}
    </div>
  );
}
