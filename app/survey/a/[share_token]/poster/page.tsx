'use client';

import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { QRCodeSVG } from 'qrcode.react';
import { getAnonymousSurvey } from '@/lib/api/survey-tools-api';

/**
 * 问卷发给员工的「物料页」：一个码、一条链接、三行说明，可直接打印。
 *
 * 为什么只有一个码：原来手机/平板/电脑三个码，发到群里总有人扫错版式；
 * 现在链接不带 view 参数，填写页按屏宽自己选版式，扫哪个都进同一份问卷。
 *
 * 口令为什么不印在这页上：这页是公开网址，谁拿到链接都能打开；
 * 口令一旦印上来就等于公开。口令单独发给发放人。
 */
export default function SurveyPosterPage() {
  const params = useParams();
  const shareToken = params.share_token as string;
  const [title, setTitle] = useState('员工调研问卷');
  const [url, setUrl] = useState('');

  useEffect(() => {
    let alive = true;
    // 链接要等挂载后才知道 origin（服务端渲染拿不到 window）；标题顺手一起取。
    const init = async () => {
      const origin = window.location.origin;
      if (!alive) return;
      setUrl(`${origin}/survey/a/${shareToken}`);
      try {
        const data = await getAnonymousSurvey(shareToken);
        if (alive && data.survey.title) setTitle(data.survey.title);
      } catch { /* 拿不到标题就用默认标题，物料页本身照常可用 */ }
    };
    void init();
    return () => { alive = false; };
  }, [shareToken]);

  return (
    <div className="min-h-[100dvh] bg-gray-50 flex items-center justify-center px-4 py-8 print:bg-white print:block">
      <div className="bg-white rounded-2xl shadow-sm p-8 sm:p-10 w-full max-w-md text-center print:shadow-none print:max-w-none">
        <h1 className="text-lg sm:text-xl font-bold text-gray-900 leading-snug">{title}</h1>
        <p className="mt-2 text-sm text-gray-500">匿名填写 · 约 8—10 分钟</p>

        {url && (
          <div className="mt-6 inline-block p-4 rounded-xl border border-gray-200">
            {/* 二维码内容就是链接本身，不带任何版式参数 */}
            <QRCodeSVG value={url} size={220} level="M" fgColor="#1C1C1C" bgColor="#FFFFFF" />
          </div>
        )}

        {/* 链接做成可点的：发到群里时有人习惯直接点文字，而不是扫码 */}
        {url && (
          <p className="mt-4 text-xs break-all">
            <a href={url} className="text-[#1C1C1C] underline underline-offset-2 hover:text-[#B23A2E]">
              {url}
            </a>
          </p>
        )}

        <ul className="mt-6 text-left text-sm text-gray-600 space-y-2 leading-relaxed">
          <li>· 手机、平板、电脑通用，打开后自动适配屏幕。</li>
          <li>· 首次打开需输入访问口令，请向发放人索取。</li>
          <li>· 中途关闭也没关系，再次扫码或点链接会自动回到上次作答的位置。</li>
        </ul>
      </div>
    </div>
  );
}
