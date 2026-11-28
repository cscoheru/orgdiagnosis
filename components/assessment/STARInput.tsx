'use client';

import { useState } from 'react';
import { createSTARAssessment } from '@/lib/api/assessment-api';

interface Props {
  projectId: string;
  onCreated: (key: string) => void;
}

export default function STARInput({ projectId, onCreated }: Props) {
  const [employeeName, setEmployeeName] = useState('');
  const [department, setDepartment] = useState('');
  const [position, setPosition] = useState('');
  const [initialLevel, setInitialLevel] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleCreate = async () => {
    if (!employeeName.trim()) return;
    setLoading(true);
    setError(null);
    try {
      const result = await createSTARAssessment(projectId, employeeName, {
        department, position, initial_level: initialLevel,
      });
      if (result.assessment?._key) {
        onCreated(result.assessment._key);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '创建失败');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="bg-white border border-gray-200 rounded-xl p-4">
      <h3 className="text-sm font-semibold text-gray-800 mb-3">被评估人信息</h3>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="block text-xs text-gray-500 mb-1">姓名 *</label>
          <input value={employeeName} onChange={e => setEmployeeName(e.target.value)}
            className="w-full px-3 py-1.5 text-sm border border-gray-200 rounded-md" placeholder="必填" />
        </div>
        <div>
          <label className="block text-xs text-gray-500 mb-1">部门</label>
          <input value={department} onChange={e => setDepartment(e.target.value)}
            className="w-full px-3 py-1.5 text-sm border border-gray-200 rounded-md" />
        </div>
        <div>
          <label className="block text-xs text-gray-500 mb-1">职位</label>
          <input value={position} onChange={e => setPosition(e.target.value)}
            className="w-full px-3 py-1.5 text-sm border border-gray-200 rounded-md" />
        </div>
        <div>
          <label className="block text-xs text-gray-500 mb-1">初始站位</label>
          <select value={initialLevel} onChange={e => setInitialLevel(e.target.value)}
            className="w-full px-3 py-1.5 text-sm border border-gray-200 rounded-md bg-white">
            <option value="">选择站位</option>
            <option value="战略决策层">战略决策层</option>
            <option value="战略执行层">战略执行层</option>
            <option value="部门运营层">部门运营层</option>
            <option value="业务执行层">业务执行层</option>
          </select>
        </div>
      </div>
      <div className="flex justify-end mt-4">
        <button
          onClick={handleCreate}
          disabled={loading || !employeeName.trim()}
          className="px-5 py-2 text-sm bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 disabled:opacity-50"
        >
          {loading ? '创建中...' : '开始评估'}
        </button>
      </div>
      {error && <p className="text-sm text-red-600 mt-2">{error}</p>}
    </div>
  );
}
