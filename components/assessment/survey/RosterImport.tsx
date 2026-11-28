'use client';

import { useRef, useState } from 'react';
import { importRoster } from '@/lib/api/survey-tools-api';
import type { RosterImportResult } from '@/types/survey';

interface Props {
  surveyKey: string;
  onImported: () => void;
}

const TEMPLATE_CSV = '姓名,部门,邮箱,微信,工号\n张三,生产中心,zhangsan@example.com,zhangsan,A001\n';

export default function RosterImport({ surveyKey, onImported }: Props) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<RosterImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const data = await importRoster(surveyKey, file);
      setResult(data);
      if (data.created > 0) onImported();
    } catch (e) {
      setError(e instanceof Error ? e.message : '导入失败');
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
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
            支持 .xlsx / .csv（旧版 .xls 请先另存为 .xlsx），首行为表头。<span className="text-gray-700">姓名</span>必填，部门、邮箱、微信、工号可选；
            表头可写「员工姓名」「所属部门」「邮箱地址」等常见叫法，系统会自动识别。
          </p>
        </div>
        <button onClick={downloadTemplate} className="text-xs text-gray-500 hover:text-gray-800 whitespace-nowrap">
          下载模板
        </button>
      </div>

      <label className="mt-3 flex items-center justify-center gap-2 border-2 border-dashed border-gray-300 rounded-lg px-4 py-6 cursor-pointer hover:border-[#1C1C1C] hover:bg-gray-50">
        <input
          ref={fileRef}
          type="file"
          accept=".xlsx,.csv"
          className="hidden"
          onChange={(e) => handleFile(e.target.files?.[0])}
        />
        <span className="text-sm text-gray-700">{busy ? '导入中…' : '选择名单文件'}</span>
      </label>

      {error && <p className="mt-2 text-xs text-[#B23A2E]">{error}</p>}

      {result && (
        <div className="mt-3 space-y-3">
          <div className="flex flex-wrap gap-4 text-xs">
            <span className="text-green-700">新建 {result.created} 人</span>
            {result.errors.length > 0 && <span className="text-[#B23A2E]">跳过 {result.errors.length} 行</span>}
            {result.duplicates.length > 0 && (
              <span className="text-amber-700">重复 {result.duplicates.length} 组</span>
            )}
          </div>

          {Object.keys(result.columns).length > 0 && (
            <p className="text-xs text-gray-400">
              列映射：
              {Object.entries(result.columns)
                .map(([field, header]) => `${field} ← ${header}`)
                .join('，')}
            </p>
          )}

          {result.errors.length > 0 && (
            <div className="bg-red-50 border border-red-200 rounded-lg p-3 max-h-40 overflow-y-auto">
              {result.errors.map((err, i) => (
                <p key={i} className="text-xs text-red-700">第 {err.row_no} 行：{err.reason}</p>
              ))}
            </div>
          )}

          {result.duplicates.length > 0 && (
            <div className="bg-amber-50 border border-amber-200 rounded-lg p-3">
              {result.duplicates.map((dup, i) => (
                <p key={i} className="text-xs text-amber-700">
                  {dup.name}（{dup.department || '未填部门'}）出现在第 {dup.rows.join('、')} 行，已保留全部记录
                </p>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
