'use client';

import { useState } from 'react';
import { createSurvey } from '@/lib/api/assessment-api';

interface Props {
  projectId: string;
  onClose: () => void;
  onCreated: () => void;
}

const TEMPLATES = [
  { id: 'custom', name: '导入 Word 问卷', desc: '创建后上传 .docx，自动生成题目与量表，支持修改、发放与统计' },
  { id: 'opi', name: 'OPI 职业个性测评', desc: '104题强制选择，32维度，含Profile+能力报告' },
  { id: 'likert', name: 'Likert 量表（即将支持）', desc: '1-5/7点量表题', disabled: true },
  { id: '360', name: '360度评估（即将支持）', desc: '多评价者结构', disabled: true },
];

export default function CreateSurveyDialog({ projectId, onClose, onCreated }: Props) {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [template, setTemplate] = useState('opi');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async () => {
    if (!title.trim()) { setError('请输入问卷标题'); return; }
    setSubmitting(true);
    setError(null);
    try {
      await createSurvey(projectId, title.trim(), template, {
        description: description.trim(),
      });
      onCreated();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : '创建失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/30 flex items-center justify-center z-50" onClick={onClose}>
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-md p-6" onClick={e => e.stopPropagation()}>
        <h2 className="text-lg font-bold text-gray-900 mb-4">创建测评问卷</h2>

        <div className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">问卷标题</label>
            <input
              value={title}
              onChange={e => setTitle(e.target.value)}
              placeholder="如: 2026 Q1 管理层 OPI 测评"
              className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">说明文字</label>
            <textarea
              value={description}
              onChange={e => setDescription(e.target.value)}
              placeholder="问卷说明（选填）"
              rows={2}
              className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">问卷模板</label>
            <div className="space-y-2">
              {TEMPLATES.map(t => (
                <label key={t.id} className={`flex items-start gap-3 p-3 rounded-lg border cursor-pointer transition-colors ${
                  template === t.id ? 'border-blue-300 bg-blue-50' : 'border-gray-200 hover:border-gray-300'
                } ${t.disabled ? 'opacity-50 cursor-not-allowed' : ''}`}>
                  <input
                    type="radio"
                    name="template"
                    value={t.id}
                    checked={template === t.id}
                    onChange={() => !t.disabled && setTemplate(t.id)}
                    disabled={t.disabled}
                    className="accent-blue-600 mt-0.5"
                  />
                  <div>
                    <span className="text-sm font-medium text-gray-800">{t.name}</span>
                    <p className="text-xs text-gray-500 mt-0.5">{t.desc}</p>
                  </div>
                </label>
              ))}
            </div>
          </div>

          {error && <p className="text-xs text-red-600">{error}</p>}

          <div className="flex justify-end gap-3 pt-2">
            <button onClick={onClose} className="px-4 py-2 text-sm border border-gray-200 rounded-lg">取消</button>
            <button
              onClick={handleSubmit}
              disabled={submitting}
              className="px-4 py-2 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50"
            >
              {submitting ? '创建中...' : '创建'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
