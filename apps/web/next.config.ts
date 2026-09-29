import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  transpilePackages: [
    '@by-ai-lab/shared',
    '@by-ai-lab/database',
    '@by-ai-lab/security',
    '@by-ai-lab/ai',
    '@by-ai-lab/agent',
    '@by-ai-lab/tools',
    '@by-ai-lab/ui',
  ],
};

export default nextConfig;