'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';

export default function LoginPage() {
  const router = useRouter();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: username.trim(), password }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.detail || '登录失败');
      }
      router.replace('/projects');
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : '登录失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-[100dvh] bg-gray-50 flex items-center justify-center px-4">
      <form onSubmit={submit} className="w-full max-w-sm bg-white rounded-2xl shadow-sm p-8">
        <h1 className="text-xl font-bold text-gray-900">五维诊断系统</h1>
        <p className="text-sm text-gray-500 mt-1">请使用管理员账号登录</p>

        <label className="block mt-6">
          <span className="text-sm text-gray-700">用户名</span>
          <input
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="username"
            autoFocus
            className="mt-1.5 w-full text-base border border-gray-200 rounded-xl px-3 py-3 focus:outline-none focus:border-gray-400"
          />
        </label>

        <label className="block mt-4">
          <span className="text-sm text-gray-700">密码</span>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            className="mt-1.5 w-full text-base border border-gray-200 rounded-xl px-3 py-3 focus:outline-none focus:border-gray-400"
          />
        </label>

        {error && <p className="mt-3 text-sm text-[#B23A2E]">{error}</p>}

        <button
          type="submit"
          disabled={busy || !username.trim() || !password}
          className="mt-6 w-full py-3 text-base font-medium bg-[#1C1C1C] text-white rounded-xl hover:bg-black disabled:opacity-40"
        >
          {busy ? '登录中…' : '登录'}
        </button>
      </form>
    </div>
  );
}
