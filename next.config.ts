import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  transpilePackages: ['@xyflow/react'],
  // Emit .next/standalone so the runtime image only needs node + traced deps.
  output: 'standalone',
  experimental: {},
};

export default nextConfig;
