'use client';

import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import SurveyFillForm from '@/components/assessment/survey/SurveyFillForm';
import { getAnonymousSurvey, submitAnonymousSurvey } from '@/lib/api/survey-tools-api';
import type { AnonymousSurveyData } from '@/lib/api/survey-tools-api';
import type { SurveyAnswers } from '@/types/survey';

/**
 * 匿名共享链接的填写页。
 *
 * 三道门，顺序不能换：
 *   口令 → 卷首说明（20 秒倒计时）→ 题目。
 * 口令在服务端校验：没给对时接口不下发题目，所以这里拿到的 questions 一定是空的，
 * 前端只是照着 requires_code 渲染口令页。
 *
 * 三个版式共用同一个 share_token，作答落进同一份问卷：
 *   ?view=m 手机  一屏一题，窄栏
 *   ?view=t 平板  一屏一题，宽栏 + 大字号（举在手里离眼睛更远）
 *   ?view=d 桌面  整页平铺，矩阵题用真表格
 */
type ViewMode = 'm' | 't' | 'd';
type Stage = 'loading' | 'code' | 'intro' | 'form' | 'submitted' | 'error';

/** 卷首说明的强制阅读时长：读完才放行进入题目。 */
const INTRO_SECONDS = 20;

function resolveView(): ViewMode {
  if (typeof window === 'undefined') return 'm';
  const param = new URLSearchParams(window.location.search).get('view');
  if (param === 'm' || param === 't' || param === 'd') return param;
  // 默认只有一个链接，按屏宽自动选版式：手机上「一屏一题」，平板字更大，
  // 电脑整页平铺。放在打开时判断——填答中途旋转屏幕不重排版，免得答案位置乱跳。
  const width = window.innerWidth;
  return width < 768 ? 'm' : width < 1100 ? 't' : 'd';
}

/**
 * 本地存储：口令与「已读卷首」标记都放 localStorage。
 *
 * 放 sessionStorage 时关掉浏览器就丢：人上午填一半、下午再扫码，又得重输口令、
 * 重看 20 秒说明。作答草稿（SurveyFillForm 的 draftKey）本来就在 localStorage，
 * 两处口径也该一致。按问卷 token 分键，换问卷不会串。
 */
/** 答题时长的上限：超过 4 小时按新的一次作答算（隔夜续答的空档不计入时长）。 */
const MAX_DURATION_SECONDS = 4 * 3600;

function readLocal(key: string): string {
  try {
    return window.localStorage.getItem(key) || '';
  } catch {
    return '';
  }
}

function writeLocal(key: string, value: string) {
  try {
    if (value) window.localStorage.setItem(key, value);
    else window.localStorage.removeItem(key);
  } catch { /* 隐私模式下 localStorage 不可用，重新输一次口令即可 */ }
}

export default function AnonymousSurveyPage() {
  const params = useParams();
  const shareToken = params.share_token as string;
  const codeKey = `survey_code_${shareToken}`;
  const ackKey = `survey_intro_ack_${shareToken}`;
  // 答题计时的起点；超过 4 小时按新的一次作答重算（隔夜续答的空档不算时长）。
  const startedKey = `survey_started_${shareToken}`;

  const [view, setView] = useState<ViewMode>('m');
  const [stage, setStage] = useState<Stage>('loading');
  const [data, setData] = useState<AnonymousSurveyData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deviceId, setDeviceId] = useState<string | null>(null);
  const [accessCode, setAccessCode] = useState('');

  const [codeInput, setCodeInput] = useState('');
  const [codeError, setCodeError] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [countdown, setCountdown] = useState(INTRO_SECONDS);

  // 终端唯一识别码：浏览器生成的随机 ID，用于断点续答与「同一手机只提交一次」。
  // 同时写入 localStorage 和第一方 cookie：localStorage 被清/隐私模式时 cookie
  // 还能兜底；两者都没有才生成新 ID。不使用硬件指纹，不采集可识别信息。
  useEffect(() => {
    setView(resolveView());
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
        const saved = readLocal(codeKey);
        const payload = await getAnonymousSurvey(shareToken, deviceId, saved || null);
        setData(payload);
        if (payload.already_submitted) {
          // 这台设备已经交过卷：扫码或点链接直接给完成页，不再要口令。
          // 判断依据在服务端（作答记录里的设备码），换浏览器也认。
          setStage('submitted');
        } else if (payload.requires_code) {
          // 本次没带口令，或口令已被改过：退回口令页，并丢掉失效的缓存
          writeLocal(codeKey, '');
          setStage('code');
        } else if (readLocal(ackKey)) {
          setAccessCode(saved);
          setStage('form');
        } else {
          setAccessCode(saved);
          setStage('intro');
        }
      } catch (e) {
        const raw = e instanceof Error ? e.message : '加载失败';
        // 限流是 429：扫码当天几百人同时打开时偶发，提示要能看懂、能自己重试。
        setError(raw.includes('429') ? '当前访问人数较多，请稍等几秒刷新重试' : raw);
        setStage('error');
      }
    })();
  }, [shareToken, deviceId, codeKey, ackKey]);

  // 卷首说明的倒计时：到 0 才放开「开始填写」。
  useEffect(() => {
    if (stage !== 'intro') return;
    setCountdown(INTRO_SECONDS);
    const timer = setInterval(() => {
      setCountdown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [stage]);

  const verifyCode = async () => {
    const code = codeInput.trim();
    if (!code) {
      setCodeError('请输入访问口令');
      return;
    }
    setVerifying(true);
    setCodeError(null);
    try {
      const payload = await getAnonymousSurvey(shareToken, deviceId || undefined, code);
      if (payload.requires_code) {
        setCodeError('访问口令不正确，请核对后重试');
        return;
      }
      writeLocal(codeKey, code);
      setAccessCode(code);
      setData(payload);
      setStage(payload.already_submitted
        ? 'submitted'
        : readLocal(ackKey) ? 'form' : 'intro');
    } catch (e) {
      const raw = e instanceof Error ? e.message : '校验失败，请稍后重试';
      setCodeError(raw.includes('429') ? '尝试过于频繁，请等一分钟后再试' : raw);
    } finally {
      setVerifying(false);
    }
  };

  const startFilling = () => {
    writeLocal(ackKey, '1');
    setStage('form');
  };

  // 进入表单时记下开始时间：只在 local 存一个时间戳，不采集任何内容。
  // 中途关掉再回来（4 小时内）接着算；超过 4 小时视为新的一次作答。
  useEffect(() => {
    if (stage !== 'form') return;
    try {
      const saved = Number(window.localStorage.getItem(startedKey) || 0);
      if (!saved || Date.now() - saved > MAX_DURATION_SECONDS * 1000) {
        window.localStorage.setItem(startedKey, String(Date.now()));
      }
    } catch { /* 隐私模式下存不了：提交时按时长未知处理 */ }
  }, [stage, startedKey]);

  // 提交时算出本次答题秒数；与服务端同一区间（30 秒—4 小时），越界就当没计时。
  const readDurationSeconds = (): number | undefined => {
    try {
      const started = Number(window.localStorage.getItem(startedKey) || 0);
      if (!started) return undefined;
      const seconds = Math.round((Date.now() - started) / 1000);
      return seconds >= 30 && seconds <= MAX_DURATION_SECONDS ? seconds : undefined;
    } catch {
      return undefined;
    }
  };

  const handleSubmit = async (answers: SurveyAnswers, identity: Record<string, string>) => {
    try {
      await submitAnonymousSurvey(
        shareToken, answers, identity, deviceId || undefined, accessCode || null,
        readDurationSeconds(),
      );
      try { window.localStorage.removeItem(startedKey); } catch { /* 清不掉也不影响已完成状态 */ }
      setStage('submitted');
    } catch (e) {
      const message = e instanceof Error ? e.message : '';
      // 服务端 409：本设备已经提交过。直接显示完成页，而不是停在表单上。
      if (message.includes('已完成')) {
        setStage('submitted');
        return;
      }
      // 口令在作答期间被改过：回口令页重取，不要把人卡死在表单上。
      if (message.includes('口令')) {
        writeLocal(codeKey, '');
        setAccessCode('');
        setCodeInput('');
        setCodeError('访问口令已失效，请重新输入');
        setStage('code');
        return;
      }
      throw e;
    }
  };

  if (stage === 'loading' || !deviceId) {
    return (
      <div className="min-h-[100dvh] bg-gray-50 flex items-center justify-center">
        <div className="w-6 h-6 border-2 border-gray-800 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (stage === 'error' || !data) {
    return (
      <div className="min-h-[100dvh] bg-gray-50 flex items-center justify-center px-4">
        <div className="bg-white rounded-2xl shadow-sm p-8 max-w-md text-center">
          <p className="text-sm text-red-600">{error || '问卷不存在'}</p>
          <p className="text-xs text-gray-400 mt-2">请向项目组索取新的链接</p>
        </div>
      </div>
    );
  }

  if (stage === 'submitted') {
    return (
      <div className="min-h-[100dvh] bg-gray-50 flex items-center justify-center px-4">
        <div className="bg-white rounded-2xl shadow-sm p-8 max-w-md text-center">
          <div className="text-4xl mb-4">&#10003;</div>
          <h2 className="text-xl font-bold text-gray-900 mb-2">您已完成问卷</h2>
          <p className="text-sm text-gray-500">感谢参与！可以关闭此页面。</p>
        </div>
      </div>
    );
  }

  if (stage === 'code') {
    return (
      <div className="min-h-[100dvh] bg-gray-50 flex items-center justify-center px-4">
        <div className="bg-white rounded-2xl shadow-sm p-6 sm:p-8 w-full max-w-sm">
          <h1 className="text-base sm:text-lg font-bold text-gray-900">{data.survey.title}</h1>
          <p className="text-sm text-gray-500 mt-2">
            本问卷需要访问口令，请向发放人索取后填写。
          </p>
          <input
            type="text"
            value={codeInput}
            onChange={(e) => setCodeInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void verifyCode();
            }}
            placeholder="请输入访问口令"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            className="mt-4 w-full text-base border border-gray-200 rounded-xl px-3 py-3 focus:outline-none focus:border-gray-400"
          />
          {codeError && <p className="text-sm text-[#B23A2E] mt-2">{codeError}</p>}
          <button
            type="button"
            onClick={() => void verifyCode()}
            disabled={verifying}
            className="mt-4 w-full py-3 rounded-xl bg-[#1C1C1C] text-white text-base font-medium hover:bg-black disabled:opacity-50"
          >
            {verifying ? '校验中…' : '进入问卷'}
          </button>
        </div>
      </div>
    );
  }

  if (stage === 'intro') {
    const paragraphs = (data.survey.description || '')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    return (
      <div className="min-h-[100dvh] bg-gray-50 flex items-center justify-center px-4 py-8">
        <div className={`bg-white rounded-2xl shadow-sm p-6 sm:p-8 w-full ${
          view === 'd' ? 'max-w-2xl' : 'max-w-lg'
        }`}>
          <h1 className="text-lg sm:text-xl font-bold text-gray-900">{data.survey.title}</h1>
          <div className="mt-4 space-y-3 text-sm sm:text-base text-gray-700 leading-relaxed">
            {paragraphs.map((line, index) => (
              <p key={index}>{line}</p>
            ))}
          </div>
          {data.survey.deadline && (
            <p className="mt-4 text-xs text-gray-400">截止日期：{data.survey.deadline}</p>
          )}
          <button
            type="button"
            onClick={startFilling}
            disabled={countdown > 0}
            className="mt-6 w-full py-3 rounded-xl bg-[#1C1C1C] text-white text-base font-medium hover:bg-black disabled:bg-gray-200 disabled:text-gray-400 disabled:cursor-not-allowed"
          >
            {countdown > 0 ? `请先阅读说明（${countdown} 秒）` : '开始填写'}
          </button>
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
      layout={view === 'd' ? 'sheet' : 'step'}
      size={view === 'm' ? 'mobile' : 'large'}
      // 草稿按「问卷 + 设备码」隔离：同一台手机可断点续答，换设备不会串。
      draftKey={`survey_draft_anon_${shareToken}_${deviceId}`}
      draftStorage="local"
      onSubmit={handleSubmit}
    />
  );
}
