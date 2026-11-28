'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { updateSurvey } from '@/lib/api/assessment-api';
import {
  downloadTracking,
  getSendChannels,
  getShareLink,
  getSurveyLinks,
  sendSurveyEmails,
  type SendChannels,
} from '@/lib/api/survey-tools-api';
import type { SurveyParticipant } from '@/types/assessment';
import type { SurveyLinks } from '@/types/survey';

interface Props {
  surveyKey: string;
  title: string;
  anonymous: boolean;
  deadline: string | null;
  participants: SurveyParticipant[];
  onRefresh: () => void;
}

export default function SendCenter({
  surveyKey, title, anonymous, deadline, participants, onRefresh,
}: Props) {
  const [links, setLinks] = useState<SurveyLinks | null>(null);
  const [share, setShare] = useState<{ share_token: string; link: string } | null>(null);
  const [channels, setChannels] = useState<SendChannels | null>(null);
  const [baseUrl, setBaseUrl] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [sending, setSending] = useState(false);
  const [sendResult, setSendResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [modeDraft, setModeDraft] = useState(anonymous);
  const [deadlineDraft, setDeadlineDraft] = useState(deadline || '');
  const [savingSettings, setSavingSettings] = useState(false);

  // 二维码编码的是对外链接；二维码本身不过期，问卷关闭/截止后链接失效。
  const apiBase = process.env.NEXT_PUBLIC_API_URL || '';
  const qrQuery = baseUrl.trim() ? `?base_url=${encodeURIComponent(baseUrl.trim())}` : '';
  const qrUrl = `${apiBase}/api/v1/assessment/surveys/${surveyKey}/qrcode${qrQuery}`;

  const loadLinks = useCallback(async (override?: string) => {
    try {
      const [linkData, channelData] = await Promise.all([
        getSurveyLinks(surveyKey, override || undefined),
        getSendChannels(surveyKey),
      ]);
      setLinks(linkData);
      setChannels(channelData);
      if (anonymous) setShare(await getShareLink(surveyKey));
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载发送信息失败');
    }
  }, [surveyKey, anonymous]);

  useEffect(() => { loadLinks(); }, [loadLinks]);

  const copy = async (text: string, tag: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // 非 https 或未授权时退回 textarea
      const area = document.createElement('textarea');
      area.value = text;
      document.body.appendChild(area);
      area.select();
      document.execCommand('copy');
      document.body.removeChild(area);
    }
    setCopied(tag);
    setTimeout(() => setCopied((prev) => (prev === tag ? null : prev)), 1500);
  };

  const wechatText = useMemo(() => {
    if (anonymous) {
      return share ? `【${title}】填写邀请\n\n请点击链接作答（匿名，约 10 分钟）：\n${share.link}` : '';
    }
    return links?.wechat_text || '';
  }, [anonymous, links, share, title]);

  const toggle = (key: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const selectAll = () => {
    const withEmail = participants.filter((p) => Boolean(p.properties.email));
    setSelected((prev) =>
      prev.size === withEmail.length ? new Set() : new Set(withEmail.map((p) => p._key)),
    );
  };

  const handleSend = async () => {
    if (!confirm(`向选中的 ${selected.size || participants.length} 人发送邮件邀请？`)) return;
    setSending(true);
    setError(null);
    setSendResult(null);
    try {
      const result = await sendSurveyEmails(surveyKey, {
        participant_keys: selected.size > 0 ? Array.from(selected) : undefined,
        subject: subject.trim() || undefined,
        body: body.trim() || undefined,
        base_url: baseUrl.trim() || undefined,
      });
      const failed = result.failed.length;
      setSendResult(
        `发送成功 ${result.sent} 封` +
          (result.skipped ? `，跳过 ${result.skipped} 人（无邮箱）` : '') +
          (failed ? `，失败 ${failed} 封` : ''),
      );
      if (failed > 0) {
        setError(result.failed.map((f) => `${f.name}（${f.email}）：${f.error}`).join('；'));
      }
      onRefresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : '发送失败');
    } finally {
      setSending(false);
    }
  };

  const handleSaveSettings = async () => {
    if (modeDraft !== anonymous) {
      const hasData = participants.some((p) => p.properties.status !== 'invited');
      const message = hasData
        ? '已经有作答记录，切换发放方式会让已发出的链接和统计口径不一致。确定切换？'
        : '切换发放方式会重建链接口径，确定继续？';
      if (!confirm(message)) return;
    }
    setSavingSettings(true);
    setError(null);
    try {
      await updateSurvey(surveyKey, {
        anonymous: modeDraft,
        deadline: deadlineDraft || null,
      });
      await loadLinks(baseUrl.trim() || undefined);
      onRefresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败');
    } finally {
      setSavingSettings(false);
    }
  };

  const withEmail = participants.filter((p) => Boolean(p.properties.email));

  return (
    <div className="space-y-4">
      {/* 发放设置 */}
      <div className="bg-white border border-gray-200 rounded-xl p-4">
        <h4 className="text-sm font-semibold text-gray-900 mb-3">发放设置</h4>
        <div className="flex flex-wrap items-center gap-5">
          <div className="flex items-center gap-2 text-xs text-gray-600">
            <span>方式</span>
            <div className="flex rounded-lg border border-gray-200 overflow-hidden">
              {[
                { value: false, label: '署名' },
                { value: true, label: '匿名' },
              ].map((option) => (
                <button
                  key={String(option.value)}
                  onClick={() => setModeDraft(option.value)}
                  className={`px-3 py-1.5 text-xs ${
                    modeDraft === option.value
                      ? 'bg-[#1C1C1C] text-white'
                      : 'bg-white text-gray-600 hover:bg-gray-50'
                  }`}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
          <label className="flex items-center gap-2 text-xs text-gray-600">
            截止日期
            <input
              type="date"
              value={deadlineDraft}
              onChange={(e) => setDeadlineDraft(e.target.value)}
              className="border border-gray-200 rounded-lg px-2 py-1.5 text-sm"
            />
          </label>
          <button
            onClick={handleSaveSettings}
            disabled={savingSettings}
            className="px-3 py-1.5 text-xs border border-gray-200 rounded-lg hover:border-gray-400 disabled:opacity-50"
          >
            {savingSettings ? '保存中…' : '保存设置'}
          </button>
        </div>
        <p className="text-xs text-gray-400 mt-2">
          署名：名单导入后每人一条独立链接，可追踪到人；匿名：一个共享链接，只能做整体和分组统计。
        </p>
      </div>

      {error && <p className="text-xs text-[#B23A2E]">{error}</p>}

      {/* 链接 */}
      <div className="bg-white border border-gray-200 rounded-xl p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <h4 className="text-sm font-semibold text-gray-900">
            {anonymous ? '共享链接' : `个人链接（${links?.total ?? participants.length} 人）`}
          </h4>
          <div className="flex items-center gap-2">
            <input
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="链接根地址（留空用服务端配置）"
              className="text-xs border border-gray-200 rounded-lg px-2 py-1.5 w-56"
            />
            <button
              onClick={() => loadLinks(baseUrl.trim() || undefined)}
              className="text-xs text-gray-500 hover:text-gray-800 whitespace-nowrap"
            >
              刷新链接
            </button>
          </div>
        </div>

        {anonymous ? (
          <>
            <div className="flex items-center gap-2">
              <code className="flex-1 text-xs bg-gray-50 border border-gray-100 rounded-lg px-3 py-2 truncate">
                {share?.link || links?.link || '尚未生成，点击刷新链接'}
              </code>
              <button
                onClick={() => share && copy(share.link, 'share')}
                className="text-xs px-3 py-1.5 border border-gray-200 rounded-lg hover:border-gray-400"
              >
                {copied === 'share' ? '已复制' : '复制'}
              </button>
            </div>
            <div className="mt-4 pt-4 border-t border-gray-100 flex items-center gap-4">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={qrUrl}
                alt="问卷二维码"
                className="w-32 h-32 border border-gray-100 rounded-lg bg-white"
              />
              <div className="text-xs text-gray-500 leading-relaxed">
                扫码即可作答。二维码与问卷有效期一致：问卷关闭或截止后链接失效。
                <a href={qrUrl} download className="block mt-1 text-blue-600 underline">
                  下载二维码 PNG
                </a>
              </div>
            </div>
          </>
        ) : (
          <div>
            <div className="flex justify-end mb-2">
              <a
                href={qrUrl}
                download
                className="text-xs px-3 py-1.5 border border-gray-200 rounded-lg hover:border-gray-400"
              >
                下载二维码包（ZIP，每人一张）
              </a>
            </div>
            <div className="max-h-72 overflow-y-auto border border-gray-100 rounded-lg">
            <table className="w-full text-xs">
              <thead className="bg-gray-50 sticky top-0">
                <tr>
                  <th className="w-8 px-2 py-2">
                    <input
                      type="checkbox"
                      checked={withEmail.length > 0 && selected.size === withEmail.length}
                      onChange={selectAll}
                      className="accent-[#1C1C1C]"
                    />
                  </th>
                  <th className="text-left px-2 py-2 text-gray-500 font-medium">姓名</th>
                  <th className="text-left px-2 py-2 text-gray-500 font-medium">部门</th>
                  <th className="text-left px-2 py-2 text-gray-500 font-medium">邮箱</th>
                  <th className="text-right px-2 py-2 text-gray-500 font-medium">链接</th>
                </tr>
              </thead>
              <tbody>
                {(links?.items || []).map((item) => {
                  const hasEmail = Boolean(item.email);
                  return (
                    <tr key={item.key} className="border-t border-gray-50">
                      <td className="px-2 py-1.5 text-center">
                        <input
                          type="checkbox"
                          checked={selected.has(item.key)}
                          onChange={() => toggle(item.key)}
                          disabled={!hasEmail}
                          className="accent-[#1C1C1C]"
                        />
                      </td>
                      <td className="px-2 py-1.5 text-gray-800">{item.name}</td>
                      <td className="px-2 py-1.5 text-gray-500">{item.department || '—'}</td>
                      <td className="px-2 py-1.5 text-gray-500">{item.email || '—'}</td>
                      <td className="px-2 py-1.5 text-right">
                        <button
                          onClick={() => copy(item.link, item.key)}
                          className="text-gray-500 hover:text-gray-900"
                        >
                          {copied === item.key ? '已复制' : '复制'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
                {(links?.items || []).length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-2 py-6 text-center text-gray-400">
                      还没有参与者，先在上方「参与者」页导入名单
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
            </div>
          </div>
        )}
      </div>

      {/* 微信 */}
      <div className="bg-white border border-gray-200 rounded-xl p-4">
        <div className="flex items-center justify-between mb-2">
          <h4 className="text-sm font-semibold text-gray-900">微信发送</h4>
          <button
            onClick={() => wechatText && copy(wechatText, 'wechat')}
            disabled={!wechatText}
            className="text-xs px-3 py-1.5 border border-gray-200 rounded-lg hover:border-gray-400 disabled:opacity-40"
          >
            {copied === 'wechat' ? '已复制' : '复制文案'}
          </button>
        </div>
        <p className="text-xs text-gray-400 mb-2">
          个人微信没有官方群发接口：复制下面这段文案，在微信/企业微信里逐人或按群发送即可。
        </p>
        <textarea
          readOnly
          value={wechatText}
          rows={anonymous ? 4 : 6}
          className="w-full text-xs font-mono bg-gray-50 border border-gray-100 rounded-lg p-3 resize-y"
        />
      </div>

      {/* 邮件 */}
      {!anonymous && (
        <div className="bg-white border border-gray-200 rounded-xl p-4">
          <div className="flex items-center justify-between mb-2">
            <h4 className="text-sm font-semibold text-gray-900">邮件发送（可选，不稳定）</h4>
            <span className={`text-xs ${channels?.email.available ? 'text-green-700' : 'text-amber-700'}`}>
              {channels
                ? channels.email.available
                  ? 'SMTP 已配置'
                  : channels.email.reason
                : '检查中…'}
            </span>
          </div>

          <p className="text-xs text-gray-500 mb-3">
            外发邮件受投递平台限制，链接容易被拦或进垃圾箱。推荐做法：在下方
            「导出链接清单」拿纯文本，由顾问逐人手动发送；邮件只作为补充渠道。
          </p>

          <div className="space-y-2">
            <input
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="邮件主题（留空用默认模板）"
              className="w-full text-sm border border-gray-200 rounded-lg px-3 py-2"
            />
            <textarea
              value={body}
              onChange={(e) => setBody(e.target.value)}
              rows={5}
              placeholder={'邮件正文（留空用默认模板）。可用变量：{name} {department} {survey_title} {link} {deadline}'}
              className="w-full text-xs border border-gray-200 rounded-lg px-3 py-2 resize-y"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 mt-3">
            <span className="text-xs text-gray-500">
              已选 {selected.size} 人{selected.size === 0 ? '（不选则发给全部有邮箱的人）' : ''}，
              共 {withEmail.length} 人有邮箱
            </span>
            <button
              onClick={handleSend}
              disabled={sending || !channels?.email.available || participants.length === 0}
              className="px-4 py-2 text-sm bg-[#1C1C1C] text-white rounded-lg hover:bg-black disabled:opacity-40"
            >
              {sending ? '发送中…' : '发送邀请邮件'}
            </button>
          </div>

          {sendResult && <p className="text-xs text-green-700 mt-2">{sendResult}</p>}
        </div>
      )}

      {/* 导出 */}
      <div className="bg-white border border-gray-200 rounded-xl p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h4 className="text-sm font-semibold text-gray-900">导出链接清单</h4>
            <p className="text-xs text-gray-500 mt-1">
              纯文本清单每人一块（姓名/部门 + 链接），可直接贴进微信逐人发送；
              Excel / CSV 另含状态、完成率与提交时间，用于催办和归档。
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              onClick={() => downloadTracking(surveyKey, 'txt', baseUrl.trim() || undefined)}
              className="px-3 py-2 text-xs bg-[#1C1C1C] text-white rounded-lg hover:bg-black"
            >
              导出链接清单（txt）
            </button>
            <button
              onClick={() => downloadTracking(surveyKey, 'xlsx', baseUrl.trim() || undefined)}
              className="px-3 py-2 text-xs border border-gray-200 rounded-lg hover:border-gray-400"
            >
              导出 Excel
            </button>
            <button
              onClick={() => downloadTracking(surveyKey, 'csv', baseUrl.trim() || undefined)}
              className="px-3 py-2 text-xs border border-gray-200 rounded-lg hover:border-gray-400"
            >
              导出 CSV
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
