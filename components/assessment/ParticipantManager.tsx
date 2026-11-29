'use client';

import { useState } from 'react';
import { addParticipants, deleteParticipant } from '@/lib/api/assessment-api';
import type { SurveyParticipant } from '@/types/assessment';

interface Props {
  surveyId: string;
  participants: SurveyParticipant[];
  status: string;
  onRefresh: () => void;
}

export default function ParticipantManager({ surveyId, participants, status, onRefresh }: Props) {
  const [bulkInput, setBulkInput] = useState('');
  const [department, setDepartment] = useState('');
  const [adding, setAdding] = useState(false);

  const handleAdd = async () => {
    const names = bulkInput.split('\n').map(n => n.trim()).filter(Boolean);
    if (names.length === 0) return;
    setAdding(true);
    try {
      await addParticipants(surveyId, names, department || undefined);
      setBulkInput('');
      onRefresh();
    } catch (e) {
      alert(e instanceof Error ? e.message : '添加失败');
    } finally {
      setAdding(false);
    }
  };

  const handleDelete = async (pkey: string) => {
    if (!confirm('确定删除此参与者？')) return;
    try {
      await deleteParticipant(surveyId, pkey);
      onRefresh();
    } catch (e) {
      alert(e instanceof Error ? e.message : '删除失败');
    }
  };

  const copyLink = (token: string) => {
    const url = `${window.location.origin}/survey/${token}`;
    navigator.clipboard.writeText(url).then(
      () => alert('链接已复制'),
      () => alert(url),
    );
  };

  const STATUS_LABELS: Record<string, { label: string; color: string }> = {
    invited: { label: '未开始', color: 'text-gray-500 bg-gray-100' },
    in_progress: { label: '进行中', color: 'text-blue-600 bg-blue-100' },
    completed: { label: '已完成', color: 'text-green-600 bg-green-100' },
  };

  return (
    <div className="space-y-4">
      {/* Add participants */}
      {status === 'published' && (
        <div className="bg-white border border-gray-200 rounded-xl p-4">
          <h3 className="text-sm font-semibold text-gray-800 mb-3">添加参与者</h3>
          <div className="space-y-3">
            <input
              value={department}
              onChange={e => setDepartment(e.target.value)}
              placeholder="部门（选填）"
              className="w-full max-w-xs px-3 py-2 text-sm border border-gray-200 rounded-lg"
            />
            <textarea
              value={bulkInput}
              onChange={e => setBulkInput(e.target.value)}
              placeholder="每行一个姓名，支持批量粘贴"
              rows={4}
              className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg"
            />
            <button
              onClick={handleAdd}
              disabled={adding || !bulkInput.trim()}
              className="px-4 py-2 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50"
            >
              {adding ? '添加中...' : '添加'}
            </button>
          </div>
        </div>
      )}

      {/* Participant list */}
      <div className="bg-white border border-gray-200 rounded-xl overflow-hidden">
        <div className="px-4 py-3 border-b border-gray-100">
          <span className="text-sm font-medium text-gray-700">参与者列表 ({participants.length})</span>
        </div>
        {participants.length === 0 ? (
          <div className="p-8 text-center text-sm text-gray-400">暂无参与者</div>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-100 bg-gray-50">
                <th className="text-left px-4 py-2 text-gray-500 font-medium">姓名</th>
                <th className="text-left px-4 py-2 text-gray-500 font-medium">部门</th>
                <th className="text-left px-4 py-2 text-gray-500 font-medium">片区</th>
                <th className="text-left px-4 py-2 text-gray-500 font-medium">层级</th>
                <th className="text-left px-4 py-2 text-gray-500 font-medium">状态</th>
                <th className="text-right px-4 py-2 text-gray-500 font-medium">操作</th>
              </tr>
            </thead>
            <tbody>
              {participants.map(p => {
                const pp = p.properties;
                const sl = STATUS_LABELS[pp.status] || STATUS_LABELS.invited;
                return (
                  <tr key={p._key} className="border-b border-gray-50 hover:bg-gray-50">
                    <td className="px-4 py-2 text-gray-800">{pp.name}</td>
                    <td className="px-4 py-2 text-gray-500">{pp.department || '-'}</td>
                    <td className="px-4 py-2 text-gray-500">{pp.zone || '-'}</td>
                    <td className="px-4 py-2 text-gray-500">{pp.level || '-'}</td>
                    <td className="px-4 py-2">
                      <span className={`text-xs px-2 py-0.5 rounded-full ${sl.color}`}>{sl.label}</span>
                    </td>
                    <td className="px-4 py-2 text-right">
                      <div className="flex justify-end gap-2">
                        {status === 'published' && pp.invite_token && (
                          <button onClick={() => copyLink(pp.invite_token)} className="text-xs text-blue-600 hover:text-blue-800">
                            复制链接
                          </button>
                        )}
                        {pp.status !== 'completed' && (
                          <button onClick={() => handleDelete(p._key)} className="text-xs text-red-500 hover:text-red-700">
                            删除
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
