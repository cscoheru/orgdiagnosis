'use client';

import { useState } from 'react';
import { cloneSurvey, publishSurvey, closeSurvey, deleteSurvey } from '@/lib/api/assessment-api';
import { formatServerDate } from '@/lib/utils/datetime';
import type { Survey } from '@/types/assessment';

interface Props {
  surveys: Survey[];
  onRefresh: () => void;
  onSelect: (surveyKey: string) => void;
  onCreateClick: () => void;
}

const STATUS_META: Record<string, { label: string; color: string; bg: string }> = {
  draft: { label: '草稿', color: 'text-gray-600', bg: 'bg-gray-100' },
  published: { label: '已发布', color: 'text-green-700', bg: 'bg-green-100' },
  closed: { label: '已关闭', color: 'text-red-700', bg: 'bg-red-100' },
};

const TEMPLATE_LABELS: Record<string, string> = {
  opi: 'OPI职业个性',
  custom: '导入问卷',
  likert: 'Likert量表',
  '360': '360度评估',
};

export default function SurveyList({ surveys, onRefresh, onSelect, onCreateClick }: Props) {
  const [actionKey, setActionKey] = useState<string | null>(null);

  const handleAction = async (key: string, action: 'publish' | 'close' | 'clone' | 'delete') => {
    setActionKey(key);
    try {
      if (action === 'publish') await publishSurvey(key);
      else if (action === 'close') await closeSurvey(key);
      else if (action === 'clone') await cloneSurvey(key);
      else if (action === 'delete') {
        if (!confirm('确定删除此问卷？已收到作答的问卷不能删除，需要先「关闭」保留数据。')) {
          setActionKey(null);
          return;
        }
        await deleteSurvey(key);
      }
      onRefresh();
    } catch (e) {
      alert(e instanceof Error ? e.message : '操作失败');
    } finally {
      setActionKey(null);
    }
  };

  if (surveys.length === 0) {
    return (
      <div className="text-center py-12">
        <p className="text-gray-400 text-sm mb-4">还没有创建测评问卷</p>
        <button
          onClick={onCreateClick}
          className="px-4 py-2 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700"
        >
          创建第一个测评
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <span className="text-sm text-gray-500">{surveys.length} 个测评问卷</span>
        <button
          onClick={onCreateClick}
          className="px-3 py-1.5 text-xs bg-blue-600 text-white rounded-lg hover:bg-blue-700"
        >
          + 新建测评
        </button>
      </div>

      {surveys.map(s => {
        const p = s.properties;
        const meta = STATUS_META[p.status] || STATUS_META.draft;
        const busy = actionKey === s._key;

        return (
          <div key={s._key} className="bg-white border border-gray-200 rounded-xl p-4 hover:border-blue-200 transition-colors">
            <div className="flex items-start justify-between">
              <div className="flex-1 cursor-pointer" onClick={() => onSelect(s._key)}>
                <div className="flex items-center gap-2 mb-1">
                  <h3 className="text-sm font-semibold text-gray-800">{p.title}</h3>
                  <span className={`text-xs px-2 py-0.5 rounded-full ${meta.bg} ${meta.color}`}>
                    {meta.label}
                  </span>
                  <span className="text-xs px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-600">
                    {TEMPLATE_LABELS[p.template] || p.template}
                  </span>
                </div>
                {p.description && (
                  <p className="text-xs text-gray-400 line-clamp-1">{p.description}</p>
                )}
                <p className="text-xs text-gray-400 mt-1">
                  创建于 {formatServerDate(p.created_at)}
                </p>
              </div>

              <div className="flex gap-2 ml-4">
                {p.status === 'draft' && (
                  <button
                    onClick={() => handleAction(s._key, 'publish')}
                    disabled={busy}
                    className="px-3 py-1 text-xs text-green-700 bg-green-50 rounded-lg hover:bg-green-100 disabled:opacity-50"
                  >
                    {busy ? '...' : '发布'}
                  </button>
                )}
                {p.status === 'published' && (
                  <button
                    onClick={() => handleAction(s._key, 'close')}
                    disabled={busy}
                    className="px-3 py-1 text-xs text-amber-700 bg-amber-50 rounded-lg hover:bg-amber-100 disabled:opacity-50"
                  >
                    {busy ? '...' : '关闭'}
                  </button>
                )}
                <button
                  onClick={() => handleAction(s._key, 'clone')}
                  disabled={busy}
                  className="px-3 py-1 text-xs text-indigo-700 bg-indigo-50 rounded-lg hover:bg-indigo-100 disabled:opacity-50"
                  title="复制题目与设置，不复制参与者和作答"
                >
                  {busy ? '...' : '复刻'}
                </button>
                {/* 删除的判据是「有没有收到作答」，不是状态：误点发布后也要能撤回。
                    有作答的问卷后端会拒，并提示改用「关闭」。 */}
                <button
                  onClick={() => handleAction(s._key, 'delete')}
                  disabled={busy}
                  className="px-3 py-1 text-xs text-red-600 bg-red-50 rounded-lg hover:bg-red-100 disabled:opacity-50"
                >
                  删除
                </button>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
