'use client';

import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import SurveyFillForm from '@/components/assessment/survey/SurveyFillForm';
import { getAnonymousSurvey, submitAnonymousSurvey } from '@/lib/api/survey-tools-api';
import type { GenericPublicSurvey, SurveyAnswers } from '@/types/survey';

export default function AnonymousSurveyPage() {
  const params = useParams();
  const shareToken = params.share_token as string;

  const [data, setData] = useState<GenericPublicSurvey | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [deviceId, setDeviceId] = useState<string | null>(null);

  // 终端唯一识别码：浏览器生成的随机 ID，用于断点续答与「同一手机只提交一次」。
  // 同时写入 localStorage 和第一方 cookie：localStorage 被清/隐私模式时 cookie
  // 还能兜底；两者都没有才生成新 ID。不使用硬件指纹，不采集可识别信息。
  useEffect(() => {
    const KEY = 'survey_device_id';
    const readCookie = (): string => {
      const match = document.cookie.split('; ').find((item) => item.startsWith(`${KEY}=`));
      return match ? decodeURIComponent(match.split('=').slice(1).join('=')) : '';
    };
    const writeCookie = (value: string) => {
      const secure = typeof location !== 'undefined' && location.protocol === 'https:' ? '; Secure' : '';
      document.cookie = `${KEY}=${encodeURIComponent(value)}; Max-Age=31536000; Path=/; SameSite=Lax${secure}`;
    };

    let id = '';
    try {
      id = localStorage.getItem(KEY) || '';
    } catch { /* 隐私模式下 localStorage 不可用 */ }
    if (!id) id = readCookie();
    if (!id) {
      const raw = typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      id = raw.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
    }
    try {
      localStorage.setItem(KEY, id);
    } catch { /* ignore */ }
    writeCookie(id);
    setDeviceId(id);
  }, []);

  useEffect(() => {
    if (!deviceId) return;
    (async () => {
      try {
        const payload = await getAnonymousSurvey(shareToken, deviceId);
        setData(payload);
        if (payload.already_submitted) setSubmitted(true);
      } catch (e) {
        setError(e instanceof Error ? e.message : '加载失败');
      } finally {
        setLoading(false);
      }
    })();
  }, [shareToken, deviceId]);

  if (loading || !deviceId) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="w-6 h-6 border-2 border-gray-800 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center px-4">
        <div className="bg-white rounded-2xl shadow-sm p-8 max-w-md text-center">
          <p className="text-sm text-red-600">{error || '问卷不存在'}</p>
          <p className="text-xs text-gray-400 mt-2">请向项目组索取新的链接</p>
        </div>
      </div>
    );
  }

  if (submitted) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center px-4">
        <div className="bg-white rounded-2xl shadow-sm p-8 max-w-md text-center">
          <div className="text-4xl mb-4">&#10003;</div>
          <h2 className="text-xl font-bold text-gray-900 mb-2">提交成功</h2>
          <p className="text-sm text-gray-500">感谢您的配合，可以关闭此页面。</p>
        </div>
      </div>
    );
  }

  return (
    <SurveyFillForm
      title={data.survey.title}
      description={data.survey.description}
      deadline={data.survey.deadline}
      numbering={data.survey.numbering}
      sections={data.sections}
      questions={data.questions}
      identityFields={data.collect_identity}
      // 草稿按「问卷 + 设备码」隔离：同一台手机可断点续答，换设备不会串。
      draftKey={`survey_draft_anon_${shareToken}_${deviceId}`}
      draftStorage="local"
      onSubmit={async (answers: SurveyAnswers, identity) => {
        try {
          await submitAnonymousSurvey(shareToken, answers, identity, deviceId);
          setSubmitted(true);
        } catch (e) {
          // 服务端 409：本设备已经提交过。直接显示完成页，而不是停在表单上。
          const message = e instanceof Error ? e.message : '';
          if (message.includes('已完成')) {
            setSubmitted(true);
            return;
          }
          throw e;
        }
      }}
    />
  );
}
