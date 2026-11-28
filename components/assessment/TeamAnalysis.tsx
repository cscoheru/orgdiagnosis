'use client';

import { useState, useEffect, useMemo } from 'react';
import dynamic from 'next/dynamic';
import { listSurveys, listSurveyResponses } from '@/lib/api/assessment-api';
import { REPORT_MAPPINGS } from '@/lib/api/opi-report-mappings';
import type { Survey, SurveyResponse } from '@/types/assessment';

const ScatterChart = dynamic(() => import('recharts').then(m => m.ScatterChart), { ssr: false });
const Scatter = dynamic(() => import('recharts').then(m => m.Scatter), { ssr: false });
const ResponsiveContainer = dynamic(() => import('recharts').then(m => m.ResponsiveContainer), { ssr: false });
const CartesianGrid = dynamic(() => import('recharts').then(m => m.CartesianGrid), { ssr: false });
const XAxis = dynamic(() => import('recharts').then(m => m.XAxis), { ssr: false });
const YAxis = dynamic(() => import('recharts').then(m => m.YAxis), { ssr: false });
const ZAxis = dynamic(() => import('recharts').then(m => m.ZAxis), { ssr: false });
const Tooltip = dynamic(() => import('recharts').then(m => m.Tooltip), { ssr: false });
const Cell = dynamic(() => import('recharts').then(m => m.Cell), { ssr: false });
const ReferenceLine = dynamic(() => import('recharts').then(m => m.ReferenceLine), { ssr: false });
const Legend = dynamic(() => import('recharts').then(m => m.Legend), { ssr: false });

// ─── Team Data ───

interface Team {
  id: string;
  name: string;
  label: string; // 岗位/部门/小组
  responseKeys: string[];
}

const TEAMS_KEY = (pid: string) => `teams_${pid}`;

function loadTeams(pid: string): Team[] {
  try {
    const raw = localStorage.getItem(TEAMS_KEY(pid));
    return raw ? JSON.parse(raw) : [];
  } catch { return []; }
}

function saveTeams(pid: string, teams: Team[]) {
  localStorage.setItem(TEAMS_KEY(pid), JSON.stringify(teams));
}

// ─── Stats helpers ───

function mean(vals: number[]): number {
  return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
}

function stdDev(vals: number[]): number {
  if (vals.length < 2) return 0;
  const m = mean(vals);
  return Math.sqrt(vals.reduce((sum, v) => sum + (v - m) ** 2, 0) / vals.length);
}

// ─── Quadrant definitions ───

const QUADRANTS = [
  { id: 'Q1', label: '团队优势项', desc: '均分高、离散低 — 全员强项', color: '#22c55e', bg: 'bg-green-50 border-green-200' },
  { id: 'Q2', label: '团队劣势项', desc: '均分低、离散低 — 全员弱项', color: '#ef4444', bg: 'bg-red-50 border-red-200' },
  { id: 'Q3', label: '无关项', desc: '均分低、离散高 — 差异大但偏低', color: '#9ca3af', bg: 'bg-gray-50 border-gray-200' },
  { id: 'Q4', label: '部分优势项', desc: '均分高、离散高 — 部分人强部分人弱', color: '#f59e0b', bg: 'bg-amber-50 border-amber-200' },
];

function getQuadrant(avg: number, std: number, midAvg: number, midStd: number): number {
  if (avg >= midAvg && std < midStd) return 0; // Q1
  if (avg < midAvg && std < midStd) return 1;  // Q2
  if (avg < midAvg && std >= midStd) return 2;  // Q3
  return 3; // Q4
}

// ─── Props ───

interface Props {
  projectId: string;
}

export default function TeamAnalysis({ projectId }: Props) {
  const [subTab, setSubTab] = useState<'manage' | 'chart'>('manage');
  const [teams, setTeams] = useState<Team[]>([]);
  const [responses, setResponses] = useState<SurveyResponse[]>([]);
  const [selectedTeamId, setSelectedTeamId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  // Team creation state
  const [newTeamName, setNewTeamName] = useState('');
  const [newTeamLabel, setNewTeamLabel] = useState('');
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());

  useEffect(() => {
    const t = loadTeams(projectId);
    setTeams(t);
    if (t.length > 0 && !selectedTeamId) setSelectedTeamId(t[0].id);
  }, [projectId]);

  useEffect(() => {
    setLoading(true);
    listSurveys(projectId)
      .then(surveyData => {
        const surveys = surveyData.items || [];
        if (surveys.length === 0) { setLoading(false); return; }
        return Promise.all(
          surveys.map((s: Survey) => listSurveyResponses(s._key).catch(() => ({ items: [] })))
        ).then(results => {
          const all = results.flatMap(r => (r.items || []) as SurveyResponse[]);
          setResponses(all.filter(r => r.properties.status === 'submitted' && r.properties.converted_scores));
          setLoading(false);
        });
      })
      .catch(() => setLoading(false));
  }, [projectId]);

  const selectedTeam = teams.find(t => t.id === selectedTeamId);

  const teamResponses = useMemo(() => {
    if (!selectedTeam) return [];
    return responses.filter(r => selectedTeam.responseKeys.includes(r._key));
  }, [selectedTeam, responses]);

  // Compute dimension stats for the team
  const dimStats = useMemo(() => {
    if (teamResponses.length < 2) return [];
    const dims = REPORT_MAPPINGS.profile.dimensions;
    return dims.map(dim => {
      const scores = teamResponses.map(r => r.properties.converted_scores?.[dim.code] ?? 4.5);
      const avg = Math.round(mean(scores) * 10) / 10;
      const std = Math.round(stdDev(scores) * 100) / 100;
      return { code: dim.code, name: dim.name, category: dim.category, avg, std, scores };
    });
  }, [teamResponses]);

  const midAvg = useMemo(() => {
    if (dimStats.length === 0) return 5;
    return Math.round(mean(dimStats.map(d => d.avg)) * 10) / 10;
  }, [dimStats]);

  const midStd = useMemo(() => {
    if (dimStats.length === 0) return 1;
    return Math.round(mean(dimStats.map(d => d.std)) * 100) / 100;
  }, [dimStats]);

  const scatterData = useMemo(() => {
    return dimStats.map(d => ({
      ...d,
      quadrant: getQuadrant(d.avg, d.std, midAvg, midStd),
    }));
  }, [dimStats, midAvg, midStd]);

  // Quadrant groupings
  const quadrantGroups = useMemo(() => {
    return QUADRANTS.map((q, i) => ({
      ...q,
      dims: scatterData.filter(d => d.quadrant === i),
    }));
  }, [scatterData]);

  // ─── Team CRUD ───

  const handleCreateTeam = () => {
    if (!newTeamName.trim() || selectedKeys.size < 2) return;
    const team: Team = {
      id: Date.now().toString(36),
      name: newTeamName.trim(),
      label: newTeamLabel.trim(),
      responseKeys: [...selectedKeys],
    };
    const updated = [...teams, team];
    setTeams(updated);
    saveTeams(projectId, updated);
    setSelectedTeamId(team.id);
    setNewTeamName('');
    setNewTeamLabel('');
    setSelectedKeys(new Set());
  };

  const handleDeleteTeam = (id: string) => {
    if (!confirm('确定删除此团队？')) return;
    const updated = teams.filter(t => t.id !== id);
    setTeams(updated);
    saveTeams(projectId, updated);
    if (selectedTeamId === id) setSelectedTeamId(updated[0]?.id || null);
  };

  const toggleMember = (key: string) => {
    setSelectedKeys(prev => {
      const next = new Set(prev);
      next.has(key) ? next.delete(key) : next.add(key);
      return next;
    });
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-32">
        <div className="w-5 h-5 border-2 border-blue-600 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (responses.length < 2) {
    return (
      <div className="bg-white border border-gray-200 rounded-xl p-8 text-center">
        <p className="text-gray-500 text-sm">需要至少 2 份已提交的有效作答才能进行团队分析</p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Sub-tabs */}
      <div className="flex gap-1 bg-gray-100 p-1 rounded-lg">
        {(['manage', 'chart'] as const).map(tab => {
          const labels = { manage: '团队管理', chart: '分析图表' };
          return (
            <button key={tab} onClick={() => setSubTab(tab)}
              className={`flex-1 px-3 py-1.5 text-sm rounded-md transition-colors ${
                subTab === tab ? 'bg-white shadow text-gray-800 font-medium' : 'text-gray-500'
              }`}>
              {labels[tab]}
            </button>
          );
        })}
      </div>

      {subTab === 'manage' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Left: Create team */}
          <div className="space-y-4">
            <div className="bg-white border border-gray-200 rounded-xl p-4">
              <h3 className="text-sm font-semibold text-gray-800 mb-3">新建团队</h3>
              <div className="space-y-3">
                <input
                  value={newTeamName}
                  onChange={e => setNewTeamName(e.target.value)}
                  placeholder="团队名称"
                  className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg"
                />
                <input
                  value={newTeamLabel}
                  onChange={e => setNewTeamLabel(e.target.value)}
                  placeholder="分组标签（如：技术部/管理岗/A组）"
                  className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg"
                />
                <p className="text-xs text-gray-400">
                  从右侧选择 {selectedKeys.size} 人（至少2人）
                </p>
                <button
                  onClick={handleCreateTeam}
                  disabled={!newTeamName.trim() || selectedKeys.size < 2}
                  className="w-full px-4 py-2 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50"
                >
                  创建团队
                </button>
              </div>
            </div>

            {/* Existing teams */}
            <div className="bg-white border border-gray-200 rounded-xl p-4">
              <h3 className="text-sm font-semibold text-gray-800 mb-3">已有团队 ({teams.length})</h3>
              {teams.length === 0 ? (
                <p className="text-xs text-gray-400">还没有创建团队</p>
              ) : (
                <div className="space-y-2">
                  {teams.map(t => (
                    <div key={t.id}
                      onClick={() => setSelectedTeamId(t.id)}
                      className={`p-3 rounded-lg border cursor-pointer transition-colors ${
                        selectedTeamId === t.id ? 'border-indigo-300 bg-indigo-50' : 'border-gray-200 hover:border-gray-300'
                      }`}>
                      <div className="flex items-center justify-between">
                        <div>
                          <span className="text-sm font-medium text-gray-800">{t.name}</span>
                          {t.label && <span className="text-xs text-gray-400 ml-2">{t.label}</span>}
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="text-xs text-gray-500">{t.responseKeys.length} 人</span>
                          <button onClick={e => { e.stopPropagation(); handleDeleteTeam(t.id); }}
                            className="text-xs text-red-400 hover:text-red-600">删除</button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Right: Member selection */}
          <div className="bg-white border border-gray-200 rounded-xl p-4">
            <h3 className="text-sm font-semibold text-gray-800 mb-3">
              选择成员 ({responses.length} 人可选)
            </h3>
            <div className="space-y-2 max-h-96 overflow-y-auto">
              {responses.map(r => {
                const p = r.properties;
                const isValid = p.consistency?.is_valid !== false;
                const selected = selectedKeys.has(r._key);
                return (
                  <label key={r._key}
                    className={`flex items-center gap-3 p-2.5 rounded-lg border cursor-pointer transition-colors ${
                      selected ? 'border-blue-300 bg-blue-50' : 'border-gray-100 hover:border-gray-200'
                    }`}>
                    <input
                      type="checkbox"
                      checked={selected}
                      onChange={() => toggleMember(r._key)}
                      className="accent-blue-600"
                    />
                    <span className="text-sm text-gray-700 flex-1">{p.participant_name}</span>
                    <span className={`text-xs px-1.5 py-0.5 rounded ${isValid ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>
                      {isValid ? '有效' : '无效'}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {subTab === 'chart' && (
        <>
          {!selectedTeam ? (
            <div className="bg-white border border-gray-200 rounded-xl p-8 text-center">
              <p className="text-gray-500 text-sm">请先在「团队管理」中创建并选择一个团队</p>
            </div>
          ) : teamResponses.length < 2 ? (
            <div className="bg-white border border-gray-200 rounded-xl p-8 text-center">
              <p className="text-gray-500 text-sm">团队需要至少 2 名成员</p>
            </div>
          ) : (
            <div className="space-y-4">
              {/* Team info */}
              <div className="bg-white border border-gray-200 rounded-xl p-4">
                <div className="flex items-center gap-3">
                  <h3 className="text-base font-bold text-gray-900">{selectedTeam.name}</h3>
                  {selectedTeam.label && (
                    <span className="text-xs px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-600">{selectedTeam.label}</span>
                  )}
                  <span className="text-sm text-gray-500">{teamResponses.length} 人</span>
                </div>
                <p className="text-xs text-gray-400 mt-1">
                  均分分界线: {midAvg} · 离散度分界线: {midStd}
                </p>
              </div>

              {/* Quadrant chart */}
              <div className="bg-white border border-gray-200 rounded-xl p-4">
                <h3 className="text-sm font-semibold text-gray-800 mb-3">维度均分-离散度象限图</h3>
                <p className="text-xs text-gray-400 mb-4">
                  横轴: 团队维度均分 | 纵轴: 成员维度得分标准差 | 点击圆点查看详情
                </p>
                <div style={{ width: '100%', height: 450 }}>
                  <ResponsiveContainer>
                    <ScatterChart margin={{ top: 20, right: 30, bottom: 20, left: 20 }}>
                      <CartesianGrid strokeDasharray="3 3" />
                      <XAxis
                        type="number"
                        dataKey="avg"
                        name="均分"
                        domain={[1, 10]}
                        label={{ value: '维度均分', position: 'bottom', fontSize: 12 }}
                      />
                      <YAxis
                        type="number"
                        dataKey="std"
                        name="离散度"
                        domain={[0, 'auto']}
                        label={{ value: '标准差', angle: -90, position: 'insideLeft', fontSize: 12 }}
                      />
                      <ZAxis type="number" dataKey="avg" range={[80, 200]} />
                      <ReferenceLine x={midAvg} stroke="#6366f1" strokeDasharray="6 3" />
                      <ReferenceLine y={midStd} stroke="#6366f1" strokeDasharray="6 3" />
                      <Tooltip content={<ScatterTooltip />} />
                      <Scatter data={scatterData} name="维度">
                        {scatterData.map((entry, i) => (
                          <Cell key={i} fill={QUADRANTS[entry.quadrant].color} fillOpacity={0.8} />
                        ))}
                      </Scatter>
                    </ScatterChart>
                  </ResponsiveContainer>
                </div>

                {/* Legend */}
                <div className="flex flex-wrap gap-4 mt-4 justify-center">
                  {QUADRANTS.map(q => (
                    <div key={q.id} className="flex items-center gap-1.5">
                      <div className="w-3 h-3 rounded-full" style={{ backgroundColor: q.color }} />
                      <span className="text-xs text-gray-600">{q.id}: {q.label}</span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Quadrant detail cards */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {quadrantGroups.map(qg => (
                  <div key={qg.id} className={`rounded-xl p-4 border ${qg.bg}`}>
                    <div className="flex items-center gap-2 mb-2">
                      <div className="w-3 h-3 rounded-full" style={{ backgroundColor: qg.color }} />
                      <h4 className="text-sm font-semibold text-gray-800">{qg.id}: {qg.label}</h4>
                      <span className="text-xs text-gray-400">({qg.dims.length} 项)</span>
                    </div>
                    <p className="text-xs text-gray-500 mb-3">{qg.desc}</p>
                    {qg.dims.length === 0 ? (
                      <p className="text-xs text-gray-400">无</p>
                    ) : (
                      <div className="space-y-1.5">
                        {qg.dims
                          .sort((a, b) => b.avg - a.avg)
                          .map(d => (
                          <div key={d.code} className="flex items-center justify-between text-xs">
                            <span className="text-gray-700">
                              <span className="font-mono text-gray-400 mr-1">{d.code}</span>
                              {d.name}
                            </span>
                            <div className="flex gap-3 text-gray-500">
                              <span>均分 <b className="text-gray-800">{d.avg}</b></span>
                              <span>标准差 <b className="text-gray-800">{d.std}</b></span>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>

              {/* Individual dimension detail table */}
              <div className="bg-white border border-gray-200 rounded-xl p-4">
                <h3 className="text-sm font-semibold text-gray-800 mb-3">各维度成员得分明细</h3>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-gray-100">
                        <th className="text-left px-2 py-1.5 text-gray-500 font-medium">维度</th>
                        {teamResponses.map(r => (
                          <th key={r._key} className="text-center px-2 py-1.5 text-gray-500 font-medium">
                            {r.properties.participant_name}
                          </th>
                        ))}
                        <th className="text-center px-2 py-1.5 text-indigo-600 font-medium">均分</th>
                        <th className="text-center px-2 py-1.5 text-indigo-600 font-medium">标准差</th>
                      </tr>
                    </thead>
                    <tbody>
                      {dimStats.map(d => (
                        <tr key={d.code} className="border-b border-gray-50 hover:bg-gray-50">
                          <td className="px-2 py-1.5 text-gray-700">
                            <span className="font-mono text-gray-400 mr-1">{d.code}</span>
                            {d.name}
                          </td>
                          {d.scores.map((s, i) => (
                            <td key={i} className="text-center px-2 py-1.5">
                              <span className={`font-medium ${s >= 6.5 ? 'text-green-600' : s < 3.5 ? 'text-red-500' : 'text-gray-600'}`}>
                                {s}
                              </span>
                            </td>
                          ))}
                          <td className="text-center px-2 py-1.5 font-bold text-indigo-700">{d.avg}</td>
                          <td className="text-center px-2 py-1.5 font-medium text-gray-500">{d.std}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

// ─── Custom Tooltip ───

function ScatterTooltip({ payload }: any) {
  if (!payload?.length) return null;
  const d = payload[0].payload;
  const q = QUADRANTS[d.quadrant];
  return (
    <div className="bg-white border border-gray-200 rounded-lg shadow-lg p-3 text-xs">
      <p className="font-semibold text-gray-800 mb-1">{d.code} {d.name}</p>
      <p>均分: <b>{d.avg}</b> · 标准差: <b>{d.std}</b></p>
      <p className="mt-1" style={{ color: q.color }}>{q.id}: {q.label}</p>
      <p className="text-gray-400 mt-0.5">
        成员: {d.scores.join(', ')}
      </p>
    </div>
  );
}
